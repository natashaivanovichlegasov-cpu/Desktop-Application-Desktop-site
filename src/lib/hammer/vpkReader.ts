/**
 * Valve VPK (v1 & v2), VMT Material, and MDL (v44–v49) pure TypeScript parsers
 * plus a unified Virtual Asset File System (`HammerProjectFS`) supporting:
 *   - Standalone or multi-part VPK archives (*_dir.vpk + *_000.vpk...)
 *   - Mounted Models folder
 *   - Live Project Root folder (File System Access API with webkitdirectory fallback)
 *   - Embedded BSP pakfile assets
 */

export const VPK_SIGNATURE = 0x55aa1234;

export type AssetSourceKind = 'project' | 'models' | 'vpk' | 'bsp-pak';

export interface VirtualAssetEntry {
  /** Normalized lowercase path with forward slashes, e.g. "materials/brick/wall01.vmt" */
  normalizedPath: string;
  /** Original relative path */
  displayPath: string;
  ext: string;
  source: AssetSourceKind;
  sizeBytes: number;
  lastModified?: number;
  readBytes: () => Promise<Uint8Array>;
}

export interface VpkEntryMeta {
  path: string;
  ext: string;
  dir: string;
  name: string;
  crc: number;
  preloadBytes: Uint8Array;
  archiveIndex: number; // 0x7fff => embedded right after directory tree
  entryOffset: number;
  entryLength: number;
}

export interface ParsedVpkDirectory {
  version: 1 | 2;
  treeSize: number;
  dataOffset: number;
  basePrefix: string; // e.g. "pak01" for "pak01_dir.vpk"
  dirFileName: string;
  entries: VpkEntryMeta[];
  referencedArchives: number[];
}

export interface ParsedVmtMaterial {
  materialPath: string;
  shader: string;
  baseTexture: string | null;
  bumpMap: string | null;
  translucent: boolean;
  alphaTest: boolean;
  noCull: boolean;
  selfIllum: boolean;
  colorTint: [number, number, number];
  surfaceProp: string | null;
  rawSource: string;
}

export interface ParsedMdlInfo {
  modelPath: string;
  version: number;
  name: string;
  checksum: number;
  fileLength: number;
  hullMin: [number, number, number];
  hullMax: [number, number, number];
  viewMin: [number, number, number];
  viewMax: [number, number, number];
  boneCount: number;
  textureCount: number;
  cdTextureCount: number;
  bodyPartCount: number;
  localSeqCount: number;
  textureNames: string[];
  cdMaterials: string[];
}

export function normalizeAssetPath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+/, '')
    .trim()
    .toLowerCase();
}

export function normalizeMaterialKey(raw: string): string {
  return normalizeAssetPath(raw).replace(/\.vmt$/i, '').replace(/\.vtf$/i, '');
}

function readCString(bytes: Uint8Array, offset: number, maxLen = 512): { text: string; next: number } {
  let end = offset;
  const limit = Math.min(bytes.length, offset + maxLen);
  while (end < limit && bytes[end] !== 0) {
    end++;
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(offset, end));
  return { text, next: end < bytes.length ? end + 1 : bytes.length };
}

function readFixedCString(view: Uint8Array, offset: number, length: number): string {
  const slice = view.subarray(offset, Math.min(view.length, offset + length));
  const nul = slice.indexOf(0);
  const clean = nul >= 0 ? slice.subarray(0, nul) : slice;
  return new TextDecoder('utf-8', { fatal: false }).decode(clean).trim();
}

export function parseVpkDirectory(
  buffer: Uint8Array,
  dirFileName = 'pak01_dir.vpk'
): ParsedVpkDirectory {
  if (buffer.byteLength < 12) {
    throw new Error('Arquivo VPK inválido ou truncado.');
  }
  const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const signature = dv.getUint32(0, true);
  if (signature !== VPK_SIGNATURE) {
    throw new Error('Assinatura VPK inválida (esperado 0x55AA1234).');
  }
  const version = dv.getUint32(4, true);
  if (version !== 1 && version !== 2) {
    throw new Error(`Versão VPK não suportada: ${version}.`);
  }
  const treeSize = dv.getUint32(8, true);
  const headerSize = version === 2 ? 28 : 12;
  if (buffer.byteLength < headerSize + treeSize) {
    throw new Error('Cabeçalho VPK excede o tamanho do arquivo carregado.');
  }

  const dataOffset = headerSize + treeSize;
  const entries: VpkEntryMeta[] = [];
  const archiveSet = new Set<number>();
  let cursor = headerSize;
  const treeEnd = headerSize + treeSize;

  while (cursor < treeEnd) {
    const extRes = readCString(buffer, cursor);
    cursor = extRes.next;
    const ext = extRes.text.trim();
    if (!ext) break;

    while (cursor < treeEnd) {
      const dirRes = readCString(buffer, cursor);
      cursor = dirRes.next;
      const dir = dirRes.text.trim();
      if (!dir) break;

      while (cursor < treeEnd) {
        const nameRes = readCString(buffer, cursor);
        cursor = nameRes.next;
        const name = nameRes.text.trim();
        if (!name) break;

        if (cursor + 18 > treeEnd) {
          throw new Error('Entrada VPK corrompida na árvore de diretórios.');
        }

        const crc = dv.getUint32(cursor, true);
        const preloadLen = dv.getUint16(cursor + 4, true);
        const archiveIndex = dv.getUint16(cursor + 6, true);
        const entryOffset = dv.getUint32(cursor + 8, true);
        const entryLength = dv.getUint32(cursor + 12, true);
        const terminator = dv.getUint16(cursor + 16, true);
        cursor += 18;

        if (terminator !== 0xffff) {
          throw new Error('Terminador VPK inválido.');
        }
        if (cursor + preloadLen > treeEnd) {
          throw new Error('Dados de preload VPK excedem a árvore.');
        }

        const preloadBytes =
          preloadLen > 0 ? buffer.slice(cursor, cursor + preloadLen) : new Uint8Array(0);
        cursor += preloadLen;

        const cleanDir = dir === ' ' ? '' : `${dir}/`;
        const cleanExt = ext === ' ' ? '' : `.${ext}`;
        const fullPath = `${cleanDir}${name}${cleanExt}`;

        if (archiveIndex !== 0x7fff && entryLength > 0) {
          archiveSet.add(archiveIndex);
        }

        entries.push({
          path: fullPath,
          ext: ext === ' ' ? '' : ext.toLowerCase(),
          dir: dir === ' ' ? '' : dir,
          name,
          crc,
          preloadBytes,
          archiveIndex,
          entryOffset,
          entryLength,
        });
      }
    }
  }

  const basePrefix = dirFileName
    .replace(/_dir\.vpk$/i, '')
    .replace(/\.vpk$/i, '')
    .toLowerCase();

  return {
    version,
    treeSize,
    dataOffset,
    basePrefix,
    dirFileName,
    entries,
    referencedArchives: Array.from(archiveSet).sort((a, b) => a - b),
  };
}

export async function readVpkEntryBytes(
  dir: ParsedVpkDirectory,
  dirFile: File | null,
  dirBuffer: Uint8Array | null,
  archiveFiles: Map<number, File>,
  entry: VpkEntryMeta
): Promise<Uint8Array> {
  if (entry.entryLength === 0) {
    return entry.preloadBytes.slice();
  }

  let body: Uint8Array;
  if (entry.archiveIndex === 0x7fff) {
    const start = dir.dataOffset + entry.entryOffset;
    const end = start + entry.entryLength;
    if (dirFile) {
      const slice = await dirFile.slice(start, end).arrayBuffer();
      body = new Uint8Array(slice);
    } else if (dirBuffer && end <= dirBuffer.byteLength) {
      body = dirBuffer.slice(start, end);
    } else {
      throw new Error(`Não foi possível ler dados embutidos de "${entry.path}".`);
    }
  } else {
    const archive = archiveFiles.get(entry.archiveIndex);
    if (!archive) {
      const padded = String(entry.archiveIndex).padStart(3, '0');
      throw new Error(
        `Arquivo complementar "${dir.basePrefix}_${padded}.vpk" não foi aberto junto com "${dir.dirFileName}".`
      );
    }
    const slice = await archive
      .slice(entry.entryOffset, entry.entryOffset + entry.entryLength)
      .arrayBuffer();
    body = new Uint8Array(slice);
  }

  if (entry.preloadBytes.byteLength === 0) {
    return body;
  }

  const combined = new Uint8Array(entry.preloadBytes.byteLength + body.byteLength);
  combined.set(entry.preloadBytes, 0);
  combined.set(body, entry.preloadBytes.byteLength);
  return combined;
}

export function parseVmtContent(rawSource: string, materialPath: string): ParsedVmtMaterial {
  const withoutComments = rawSource.replace(/\/\/[^\r\n]*/g, '');
  const shaderMatch = withoutComments.match(/^\s*"?([A-Za-z0-9_]+)"?\s*\{/m);
  const shader = shaderMatch ? shaderMatch[1] : 'LightmappedGeneric';

  const kv = new Map<string, string>();
  const kvRegex = /"?(\$[A-Za-z0-9_]+)"?\s+(?:"([^"]*)"|([^\s{}"]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = kvRegex.exec(withoutComments)) !== null) {
    const key = match[1].toLowerCase();
    if (!kv.has(key)) {
      kv.set(key, (match[2] ?? match[3] ?? '').trim());
    }
  }

  // Parse color tint `[r g b]` or `{r g b}`
  let colorTint: [number, number, number] = [1, 1, 1];
  const colorRaw = kv.get('$color2') || kv.get('$color');
  if (colorRaw) {
    const isByte = /\{/.test(colorRaw);
    const nums = colorRaw
      .replace(/[{}\[\]]/g, '')
      .trim()
      .split(/\s+/)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    if (nums.length >= 3) {
      const scale = isByte || nums.some((n) => n > 1.5) ? 1 / 255 : 1;
      colorTint = [
        Math.max(0, Math.min(1, nums[0] * scale)),
        Math.max(0, Math.min(1, nums[1] * scale)),
        Math.max(0, Math.min(1, nums[2] * scale)),
      ];
    }
  }

  const baseRaw = kv.get('$basetexture') || null;
  const bumpRaw = kv.get('$bumpmap') || null;

  return {
    materialPath: normalizeMaterialKey(materialPath.replace(/^materials\//i, '')),
    shader,
    baseTexture: baseRaw ? normalizeMaterialKey(baseRaw.replace(/^materials\//i, '')) : null,
    bumpMap: bumpRaw ? normalizeMaterialKey(bumpRaw.replace(/^materials\//i, '')) : null,
    translucent: kv.get('$translucent') === '1',
    alphaTest: kv.get('$alphatest') === '1',
    noCull: kv.get('$nocull') === '1',
    selfIllum: kv.get('$selfillum') === '1',
    colorTint,
    surfaceProp: kv.get('$surfaceprop') || null,
    rawSource,
  };
}

export function parseMdlHeader(buffer: Uint8Array, modelPath: string): ParsedMdlInfo {
  if (buffer.byteLength < 248) {
    throw new Error('Arquivo MDL muito pequeno ou corrompido.');
  }
  const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const magic = readFixedCString(buffer, 0, 4);
  if (magic !== 'IDST') {
    throw new Error(`Assinatura MDL inválida ("${magic}", esperado "IDST").`);
  }

  const version = dv.getInt32(4, true);
  const checksum = dv.getInt32(8, true);
  const name = readFixedCString(buffer, 12, 64) || modelPath;
  const fileLength = dv.getInt32(76, true);

  const readVec3 = (offset: number): [number, number, number] => [
    dv.getFloat32(offset, true),
    dv.getFloat32(offset + 4, true),
    dv.getFloat32(offset + 8, true),
  ];

  // Standard studiohdr_t layout (Source Engine v44–v49)
  const hullMin = readVec3(104);
  const hullMax = readVec3(116);
  const viewMin = readVec3(128);
  const viewMax = readVec3(140);

  const boneCount = dv.getInt32(156, true);
  const localSeqCount = dv.getInt32(188, true);
  const textureCount = dv.getInt32(204, true);
  const textureIndex = dv.getInt32(208, true);
  const cdTextureCount = dv.getInt32(212, true);
  const cdTextureIndex = dv.getInt32(216, true);
  const bodyPartCount = dv.getInt32(232, true);

  const textureNames: string[] = [];
  if (textureCount > 0 && textureCount <= 256 && textureIndex > 0) {
    // mstudiotexture_t size is 64 bytes; first int32 is sznameindex relative to struct start
    for (let i = 0; i < textureCount; i++) {
      const structOff = textureIndex + i * 64;
      if (structOff + 4 > buffer.byteLength) break;
      const nameRel = dv.getInt32(structOff, true);
      const absOff = structOff + nameRel;
      if (absOff >= 0 && absOff < buffer.byteLength) {
        const res = readCString(buffer, absOff, 128);
        if (res.text) textureNames.push(res.text);
      }
    }
  }

  const cdMaterials: string[] = [];
  if (cdTextureCount > 0 && cdTextureCount <= 64 && cdTextureIndex > 0) {
    for (let i = 0; i < cdTextureCount; i++) {
      const ptrOff = cdTextureIndex + i * 4;
      if (ptrOff + 4 > buffer.byteLength) break;
      const strOff = dv.getInt32(ptrOff, true);
      if (strOff >= 0 && strOff < buffer.byteLength) {
        const res = readCString(buffer, strOff, 256);
        if (res.text) cdMaterials.push(res.text.replace(/\\/g, '/'));
      }
    }
  }

  return {
    modelPath: normalizeAssetPath(modelPath),
    version,
    name,
    checksum,
    fileLength,
    hullMin,
    hullMax,
    viewMin,
    viewMax,
    boneCount: Math.max(0, boneCount),
    textureCount: Math.max(0, textureCount),
    cdTextureCount: Math.max(0, cdTextureCount),
    bodyPartCount: Math.max(0, bodyPartCount),
    localSeqCount: Math.max(0, localSeqCount),
    textureNames,
    cdMaterials,
  };
}

export interface ProjectFsSummary {
  totalFiles: number;
  vmtCount: number;
  vtfCount: number;
  imageCount: number;
  mdlCount: number;
  vmfCount: number;
  bspCount: number;
  vpkNames: string[];
  missingVpkArchives: string[];
  projectRootName: string | null;
  liveWriteSupported: boolean;
  modelsFolderName: string | null;
}

export class HammerProjectFS {
  private entries = new Map<string, VirtualAssetEntry>();
  private vmtCache = new Map<string, ParsedVmtMaterial>();
  private mdlCache = new Map<string, ParsedMdlInfo>();
  private vpkNames: string[] = [];
  private missingVpkArchives: string[] = [];
  public projectRootName: string | null = null;
  public modelsFolderName: string | null = null;
  public liveDirHandle: FileSystemDirectoryHandle | null = null;
  private liveTimestamps = new Map<string, number>();

  clearSource(source: AssetSourceKind) {
    for (const [k, entry] of this.entries) {
      if (entry.source === source) {
        this.entries.delete(k);
        if (k.endsWith('.vmt')) this.vmtCache.delete(normalizeMaterialKey(k.replace(/^materials\//, '')));
        if (k.endsWith('.mdl')) this.mdlCache.delete(k);
      }
    }
    if (source === 'vpk') {
      this.vpkNames = [];
      this.missingVpkArchives = [];
    }
    if (source === 'project') {
      this.projectRootName = null;
      this.liveDirHandle = null;
      this.liveTimestamps.clear();
    }
    if (source === 'models') {
      this.modelsFolderName = null;
    }
  }

  registerEntry(entry: VirtualAssetEntry) {
    // Priority: project > models > vpk > bsp-pak
    const priority: Record<AssetSourceKind, number> = {
      project: 4,
      models: 3,
      vpk: 2,
      'bsp-pak': 1,
    };
    const existing = this.entries.get(entry.normalizedPath);
    if (existing && priority[existing.source] > priority[entry.source]) {
      return;
    }
    this.entries.set(entry.normalizedPath, entry);
    if (entry.ext === 'vmt') {
      this.vmtCache.delete(normalizeMaterialKey(entry.normalizedPath.replace(/^materials\//, '')));
    }
    if (entry.ext === 'mdl') {
      this.mdlCache.delete(entry.normalizedPath);
    }
  }

  async mountVpkFiles(files: File[]): Promise<{
    entriesAdded: number;
    missingArchives: string[];
    dirName: string;
  }> {
    if (files.length === 0) {
      throw new Error('Nenhum arquivo VPK selecionado.');
    }
    // Find *_dir.vpk or first .vpk
    const vpkFiles = files.filter((f) => /\.vpk$/i.test(f.name));
    if (vpkFiles.length === 0) {
      throw new Error('Selecione ao menos um arquivo com extensão .vpk.');
    }
    const dirFile =
      vpkFiles.find((f) => /_dir\.vpk$/i.test(f.name)) ||
      vpkFiles.sort((a, b) => a.name.localeCompare(b.name))[0];

    const headerProbe = new Uint8Array(await dirFile.slice(0, 28).arrayBuffer());
    const dv = new DataView(headerProbe.buffer, headerProbe.byteOffset, headerProbe.byteLength);
    if (headerProbe.byteLength < 12 || dv.getUint32(0, true) !== VPK_SIGNATURE) {
      throw new Error(`"${dirFile.name}" não é um arquivo de diretório VPK válido.`);
    }
    const version = dv.getUint32(4, true);
    const treeSize = dv.getUint32(8, true);
    const headerSize = version === 2 ? 28 : 12;
    const treeSlice = new Uint8Array(await dirFile.slice(0, headerSize + treeSize).arrayBuffer());
    const parsedDir = parseVpkDirectory(treeSlice, dirFile.name);

    const archiveFiles = new Map<number, File>();
    for (const f of vpkFiles) {
      const m = f.name.match(/_(\d{3})\.vpk$/i);
      if (m) {
        archiveFiles.set(Number(m[1]), f);
      }
    }

    const missing: string[] = [];
    for (const idx of parsedDir.referencedArchives) {
      if (!archiveFiles.has(idx)) {
        missing.push(`${parsedDir.basePrefix}_${String(idx).padStart(3, '0')}.vpk`);
      }
    }

    if (!this.vpkNames.includes(dirFile.name)) {
      this.vpkNames.push(dirFile.name);
    }
    this.missingVpkArchives = Array.from(new Set([...this.missingVpkArchives, ...missing]));

    let added = 0;
    for (const entry of parsedDir.entries) {
      const norm = normalizeAssetPath(entry.path);
      this.registerEntry({
        normalizedPath: norm,
        displayPath: entry.path,
        ext: entry.ext,
        source: 'vpk',
        sizeBytes: entry.preloadBytes.byteLength + entry.entryLength,
        readBytes: () => readVpkEntryBytes(parsedDir, dirFile, null, archiveFiles, entry),
      });
      added++;
    }

    return { entriesAdded: added, missingArchives: missing, dirName: dirFile.name };
  }

  mountFileList(files: File[], source: 'project' | 'models', rootLabel?: string): number {
    let added = 0;
    const inferredRoot =
      rootLabel ||
      (files[0] && 'webkitRelativePath' in files[0] && files[0].webkitRelativePath
        ? files[0].webkitRelativePath.split('/')[0]
        : source === 'models'
          ? 'models'
          : 'projeto');

    if (source === 'project') {
      this.projectRootName = inferredRoot;
    } else {
      this.modelsFolderName = inferredRoot;
    }

    for (const file of files) {
      const rawRel =
        'webkitRelativePath' in file && file.webkitRelativePath
          ? file.webkitRelativePath
          : file.name;
      // Strip top root folder name so "my_mod/materials/..." becomes "materials/..."
      const parts = rawRel.replace(/\\/g, '/').split('/');
      let rel = parts.length > 1 ? parts.slice(1).join('/') : parts[0];

      // If mounting a dedicated models folder, ensure paths start with "models/"
      if (source === 'models' && !/^models\//i.test(rel)) {
        rel = `models/${rel}`;
      }

      const norm = normalizeAssetPath(rel);
      const extMatch = norm.match(/\.([a-z0-9]+)$/i);
      const ext = extMatch ? extMatch[1].toLowerCase() : '';
      if (!['vmt', 'vtf', 'mdl', 'vtx', 'vvd', 'phy', 'vmf', 'bsp', 'png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
        continue;
      }

      this.registerEntry({
        normalizedPath: norm,
        displayPath: rel,
        ext,
        source,
        sizeBytes: file.size,
        lastModified: file.lastModified,
        readBytes: async () => new Uint8Array(await file.arrayBuffer()),
      });
      added++;
    }
    return added;
  }

  async mountLiveDirectoryHandle(
    handle: FileSystemDirectoryHandle,
    source: 'project' | 'models'
  ): Promise<{ entriesAdded: number; changedFiles: string[] }> {
    const changedFiles: string[] = [];
    let added = 0;

    if (source === 'project') {
      this.liveDirHandle = handle;
      this.projectRootName = handle.name;
    } else {
      this.modelsFolderName = handle.name;
    }

    const ALLOWED_EXT = new Set([
      'vmt',
      'vtf',
      'mdl',
      'vtx',
      'vvd',
      'phy',
      'vmf',
      'bsp',
      'png',
      'jpg',
      'jpeg',
      'webp',
    ]);

    const walk = async (dir: FileSystemDirectoryHandle, prefix: string, depth: number) => {
      if (depth > 8) return;
      const iterable = (dir as unknown as {
        values?: () => AsyncIterable<FileSystemHandle>;
      }).values?.();
      if (!iterable) return;

      for await (const item of iterable) {
        if (item.name.startsWith('.')) continue;
        const rel = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.kind === 'directory') {
          if (item.name === 'node_modules' || item.name === '.git' || item.name === 'dist') {
            continue;
          }
          await walk(item as FileSystemDirectoryHandle, rel, depth + 1);
        } else {
          const extMatch = item.name.match(/\.([a-z0-9]+)$/i);
          const ext = extMatch ? extMatch[1].toLowerCase() : '';
          if (!ALLOWED_EXT.has(ext)) continue;

          const fileHandle = item as FileSystemFileHandle;
          const file = await fileHandle.getFile();
          const finalRel = source === 'models' && !/^models\//i.test(rel) ? `models/${rel}` : rel;
          const norm = normalizeAssetPath(finalRel);

          const prevTs = this.liveTimestamps.get(norm);
          if (prevTs !== undefined && file.lastModified > prevTs) {
            changedFiles.push(finalRel);
          }
          this.liveTimestamps.set(norm, file.lastModified);

          this.registerEntry({
            normalizedPath: norm,
            displayPath: finalRel,
            ext,
            source,
            sizeBytes: file.size,
            lastModified: file.lastModified,
            readBytes: async () => new Uint8Array(await (await fileHandle.getFile()).arrayBuffer()),
          });
          added++;
        }
      }
    };

    await walk(handle, '', 0);
    return { entriesAdded: added, changedFiles };
  }

  async writeProjectFile(relativePath: string, content: string | Uint8Array): Promise<string> {
    if (!this.liveDirHandle) {
      throw new Error('Nenhuma pasta raiz em tempo real com permissão de escrita está aberta.');
    }
    const cleanParts = relativePath
      .replace(/\\/g, '/')
      .split('/')
      .filter((s) => s && s !== '.' && s !== '..');
    if (cleanParts.length === 0) {
      throw new Error('Caminho de arquivo inválido.');
    }

    let currentDir = this.liveDirHandle;
    for (let i = 0; i < cleanParts.length - 1; i++) {
      currentDir = await currentDir.getDirectoryHandle(cleanParts[i], { create: true });
    }
    const fileName = cleanParts[cleanParts.length - 1];
    const fileHandle = await currentDir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    const payload =
      typeof content === 'string'
        ? content
        : content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength);
    await writable.write(payload as unknown as BufferSource | string);
    await writable.close();
    return cleanParts.join('/');
  }

  getEntry(rawPath: string): VirtualAssetEntry | null {
    return this.entries.get(normalizeAssetPath(rawPath)) ?? null;
  }

  findMaterialVmt(materialName: string): VirtualAssetEntry | null {
    const key = normalizeMaterialKey(materialName).replace(/^materials\//i, '');
    return (
      this.entries.get(`materials/${key}.vmt`) ??
      this.entries.get(`${key}.vmt`) ??
      null
    );
  }

  findTextureEntry(texturePath: string): VirtualAssetEntry | null {
    const key = normalizeMaterialKey(texturePath).replace(/^materials\//i, '');
    const candidates = [
      `materials/${key}.vtf`,
      `${key}.vtf`,
      `materials/${key}.png`,
      `materials/${key}.jpg`,
      `materials/${key}.jpeg`,
      `materials/${key}.webp`,
      `${key}.png`,
      `${key}.jpg`,
    ];
    for (const c of candidates) {
      const hit = this.entries.get(c);
      if (hit) return hit;
    }
    return null;
  }

  async loadParsedVmt(materialName: string): Promise<ParsedVmtMaterial | null> {
    const key = normalizeMaterialKey(materialName).replace(/^materials\//i, '');
    const cached = this.vmtCache.get(key);
    if (cached) return cached;
    const entry = this.findMaterialVmt(key);
    if (!entry) return null;
    try {
      const bytes = await entry.readBytes();
      const raw = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      const parsed = parseVmtContent(raw, entry.displayPath);
      this.vmtCache.set(key, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  async loadParsedMdl(modelPath: string): Promise<ParsedMdlInfo | null> {
    const norm = normalizeAssetPath(modelPath);
    const cached = this.mdlCache.get(norm);
    if (cached) return cached;
    const entry =
      this.entries.get(norm) ??
      this.entries.get(norm.startsWith('models/') ? norm : `models/${norm}`);
    if (!entry) return null;
    try {
      const bytes = await entry.readBytes();
      const info = parseMdlHeader(bytes, entry.displayPath);
      this.mdlCache.set(norm, info);
      return info;
    } catch {
      return null;
    }
  }

  listMaterialNames(): Array<{ name: string; source: AssetSourceKind; hasVmt: boolean; hasVtf: boolean }> {
    const map = new Map<
      string,
      { name: string; source: AssetSourceKind; hasVmt: boolean; hasVtf: boolean }
    >();
    for (const entry of this.entries.values()) {
      if (entry.ext !== 'vmt' && entry.ext !== 'vtf' && entry.ext !== 'png' && entry.ext !== 'jpg') {
        continue;
      }
      if (!entry.normalizedPath.startsWith('materials/') && entry.ext !== 'vmt' && entry.ext !== 'vtf') {
        continue;
      }
      const key = normalizeMaterialKey(entry.normalizedPath.replace(/^materials\//, ''));
      if (!key) continue;
      const cur = map.get(key) ?? { name: key, source: entry.source, hasVmt: false, hasVtf: false };
      if (entry.ext === 'vmt') cur.hasVmt = true;
      if (entry.ext === 'vtf' || entry.ext === 'png' || entry.ext === 'jpg') cur.hasVtf = true;
      cur.source = entry.source;
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  listModels(): VirtualAssetEntry[] {
    return Array.from(this.entries.values())
      .filter((e) => e.ext === 'mdl')
      .sort((a, b) => a.normalizedPath.localeCompare(b.normalizedPath));
  }

  listMaps(): VirtualAssetEntry[] {
    return Array.from(this.entries.values())
      .filter((e) => e.ext === 'vmf' || e.ext === 'bsp')
      .sort((a, b) => a.normalizedPath.localeCompare(b.normalizedPath));
  }

  getSummary(): ProjectFsSummary {
    let vmtCount = 0;
    let vtfCount = 0;
    let imageCount = 0;
    let mdlCount = 0;
    let vmfCount = 0;
    let bspCount = 0;
    for (const e of this.entries.values()) {
      if (e.ext === 'vmt') vmtCount++;
      else if (e.ext === 'vtf') vtfCount++;
      else if (e.ext === 'png' || e.ext === 'jpg' || e.ext === 'jpeg' || e.ext === 'webp') imageCount++;
      else if (e.ext === 'mdl') mdlCount++;
      else if (e.ext === 'vmf') vmfCount++;
      else if (e.ext === 'bsp') bspCount++;
    }
    return {
      totalFiles: this.entries.size,
      vmtCount,
      vtfCount,
      imageCount,
      mdlCount,
      vmfCount,
      bspCount,
      vpkNames: [...this.vpkNames],
      missingVpkArchives: [...this.missingVpkArchives],
      projectRootName: this.projectRootName,
      liveWriteSupported: Boolean(this.liveDirHandle),
      modelsFolderName: this.modelsFolderName,
    };
  }
}
