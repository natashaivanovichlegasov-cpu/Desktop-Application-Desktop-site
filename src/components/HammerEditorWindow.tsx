import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  Download,
  FileUp,
  FolderOpen,
  FolderSync,
  Grid,
  Hammer,
  Layers,
  Maximize2,
  MousePointer2,
  Package,
  PaintBucket,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { extractPakFileEntry, parseBsp } from '../lib/bspsrc/bspParser';
import { decompileBspToVmf, DEFAULT_BSPSRC_OPTIONS } from '../lib/bspsrc/vmfDecompiler';
import { BUILTIN_DEV_TEXTURES, HammerTextureCache } from '../lib/hammer/textureCache';
import {
  buildCompileBundleZip,
  collectUsedMaterials,
  createBoxSolid,
  createStarterHammerMap,
  formatVec3,
  generateCompileScripts,
  getSolidBounds,
  parseVec3String,
  parseVmf,
  runHammerDiagnostics,
  serializeVmf,
  translateSolid,
  type CompileOptions,
  type CompilePreset,
  type HammerMapDocument,
  type Vec3,
  type VmfEntity,
} from '../lib/hammer/vmfEngine';
import {
  HammerProjectFS,
  normalizeAssetPath,
  normalizeMaterialKey,
  type AssetSourceKind,
  type ParsedMdlInfo,
  type ParsedVmtMaterial,
} from '../lib/hammer/vpkReader';
import { HammerViewport2D } from './HammerViewport2D';
import { HammerViewport3D, type ViewportDisplayMode } from './HammerViewport3D';

type ActiveTool = 'select' | 'block' | 'texture' | 'entity';
type InspectorTab = 'textures' | 'models' | 'project' | 'properties' | 'compile';
type LayoutMode = 'quad' | '3d';

interface PickerWindow extends Window {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
    id?: string;
  }) => Promise<FileSystemDirectoryHandle>;
}

const ENTITY_TEMPLATES = [
  'info_player_start',
  'light',
  'light_environment',
  'prop_static',
  'env_cubemap',
] as const;

const GRID_STEPS = [1, 2, 4, 8, 16, 32, 64] as const;

function sanitizeSafeFileName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'mapa';
}

function triggerDownload(content: string | Uint8Array, fileName: string, mime: string) {
  const payload: BlobPart =
    typeof content === 'string'
      ? content
      : new Uint8Array(content);
  const blob = new Blob([payload], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface HammerEditorWindowProps {
  onDirtyChange?: (dirty: boolean) => void;
}

export function HammerEditorWindow({ onDirtyChange }: HammerEditorWindowProps) {
  const projectFsRef = useRef<HammerProjectFS | null>(null);
  if (!projectFsRef.current) {
    projectFsRef.current = new HammerProjectFS();
  }
  const projectFs = projectFsRef.current;

  const textureCacheRef = useRef<HammerTextureCache | null>(null);
  if (!textureCacheRef.current) {
    textureCacheRef.current = new HammerTextureCache();
  }
  const textureCache = textureCacheRef.current;

  const [doc, setDoc] = useState<HammerMapDocument>(() => createStarterHammerMap());
  const [fsRevision, setFsRevision] = useState(0);
  const [activeTool, setActiveTool] = useState<ActiveTool>('select');
  const [entityTemplate, setEntityTemplate] = useState<string>('prop_static');
  const [activeMaterial, setActiveMaterial] = useState<string>('dev/dev_measuregeneric01b');
  const [displayMode, setDisplayMode] = useState<ViewportDisplayMode>('textured');
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('quad');
  const [gridSize, setGridSize] = useState<number>(16);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('textures');
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [resetCamSignal, setResetCamSignal] = useState(0);

  const [selectedSolidId, setSelectedSolidId] = useState<number | null>(null);
  const [selectedSideId, setSelectedSideId] = useState<number | null>(null);
  const [selectedEntityId, setSelectedEntityId] = useState<number | null>(null);

  const [textureQuery, setTextureQuery] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [thumbMap, setThumbMap] = useState<Record<string, { url: string; source: string; size?: string }>>({});
  const [inspectedVmt, setInspectedVmt] = useState<ParsedVmtMaterial | null>(null);
  const [inspectedMdl, setInspectedMdl] = useState<ParsedMdlInfo | null>(null);

  const [autoWatch, setAutoWatch] = useState(true);
  const [lastSyncMsg, setLastSyncMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ kind: 'info' | 'ok' | 'warn' | 'err'; text: string } | null>(null);

  const [newPropKey, setNewPropKey] = useState('');
  const [newPropValue, setNewPropValue] = useState('');

  const [compileOpts, setCompileOpts] = useState<CompileOptions>({
    preset: 'fast',
    gameDir: 'C:\\SteamLibrary\\steamapps\\common\\SourceSDK\\hl2',
    sdkBinDir: 'C:\\SteamLibrary\\steamapps\\common\\SourceSDK\\bin',
    threads: 4,
    runGameAfter: false,
    copyToMaps: true,
  });

  // Hidden file input refs (with webkitdirectory fallbacks)
  const mapInputRef = useRef<HTMLInputElement>(null);
  const vpkInputRef = useRef<HTMLInputElement>(null);
  const modelsInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);

  // Dispose texture cache GPU resources when closing window
  useEffect(() => {
    return () => {
      textureCache.clear();
    };
  }, [textureCache]);

  const showNotice = useCallback((kind: 'info' | 'ok' | 'warn' | 'err', text: string) => {
    setStatusNotice({ kind, text });
  }, []);

  const markDirty = useCallback(() => {
    onDirtyChange?.(true);
  }, [onDirtyChange]);

  const bumpFs = useCallback(() => {
    textureCache.clear();
    setThumbMap({});
    setFsRevision((v) => v + 1);
  }, [textureCache]);

  // Derived project summary and lists
  const fsSummary = useMemo(() => {
    void fsRevision;
    return projectFs.getSummary();
  }, [projectFs, fsRevision]);

  const allMaterialItems = useMemo(() => {
    void fsRevision;
    const builtins = BUILTIN_DEV_TEXTURES.map((name) => ({
      name,
      source: 'dev' as const,
      hasVmt: false,
      hasVtf: false,
    }));
    const mounted = projectFs.listMaterialNames().map((m) => ({
      ...m,
      source: m.source as AssetSourceKind,
    }));
    return [...mounted, ...builtins];
  }, [projectFs, fsRevision]);

  const filteredMaterials = useMemo(() => {
    const q = textureQuery.trim().toLowerCase();
    const list = q
      ? allMaterialItems.filter((item) => item.name.toLowerCase().includes(q))
      : allMaterialItems;
    return list.slice(0, 60);
  }, [allMaterialItems, textureQuery]);

  const filteredModels = useMemo(() => {
    void fsRevision;
    const models = projectFs.listModels();
    const q = modelQuery.trim().toLowerCase();
    return (q ? models.filter((m) => m.normalizedPath.includes(q)) : models).slice(0, 120);
  }, [projectFs, fsRevision, modelQuery]);

  const projectMaps = useMemo(() => {
    void fsRevision;
    return projectFs.listMaps();
  }, [projectFs, fsRevision]);

  const diagnostics = useMemo(() => {
    void fsRevision;
    return runHammerDiagnostics(doc, projectFs);
  }, [doc, projectFs, fsRevision]);

  // Lazily decode thumbnails for visible textures in Texture Browser
  useEffect(() => {
    if (!inspectorOpen || inspectorTab !== 'textures') return;
    let cancelled = false;

    const loadVisible = async () => {
      for (const item of filteredMaterials.slice(0, 36)) {
        if (cancelled) break;
        const key = normalizeMaterialKey(item.name);
        if (thumbMap[key]) continue;
        const entry =
          item.source === 'dev'
            ? textureCache.getSyncPlaceholder(key)
            : await textureCache.resolveMaterial(key, projectFs);
        if (cancelled) break;
        setThumbMap((prev) =>
          prev[key]
            ? prev
            : {
                ...prev,
                [key]: {
                  url: entry.thumbnailUrl,
                  source: entry.sourceLabel,
                  size: `${entry.width}×${entry.height}`,
                },
              }
        );
      }
    };

    void loadVisible();
    return () => {
      cancelled = true;
    };
  }, [inspectorOpen, inspectorTab, filteredMaterials, projectFs, textureCache, fsRevision, thumbMap]);

  // Live project root folder watcher (polls FileSystemDirectoryHandle every 4s)
  const rescanLiveProject = useCallback(
    async (silent = false) => {
      if (!projectFs.liveDirHandle) return;
      try {
        const res = await projectFs.mountLiveDirectoryHandle(projectFs.liveDirHandle, 'project');
        if (res.changedFiles.length > 0) {
          // Invalidate only changed materials so textures refresh live in 3D!
          for (const changed of res.changedFiles) {
            if (/\.(vmt|vtf|png|jpg|jpeg|webp)$/i.test(changed)) {
              const matKey = normalizeMaterialKey(changed.replace(/^materials\//i, ''));
              textureCache.invalidate(matKey);
            }
          }
          setThumbMap({});
          setFsRevision((v) => v + 1);
          const now = new Date().toLocaleTimeString('pt-BR');
          setLastSyncMsg(`${now} · ${res.changedFiles.length} alterado(s)`);
          showNotice(
            'ok',
            `Tempo real: ${res.changedFiles.length} arquivo(s) atualizado(s) (${res.changedFiles.slice(0, 2).join(', ')}).`
          );
        } else if (!silent) {
          setFsRevision((v) => v + 1);
          const now = new Date().toLocaleTimeString('pt-BR');
          setLastSyncMsg(`${now} · ${res.entriesAdded} arquivo(s)`);
          showNotice('info', `Pasta raiz reescaneada: ${res.entriesAdded} arquivo(s) compatíveis.`);
        }
      } catch (err) {
        if (!silent) {
          showNotice('err', `Erro ao atualizar pasta raiz: ${(err as Error).message}`);
        }
      }
    },
    [projectFs, textureCache, showNotice]
  );

  useEffect(() => {
    if (!autoWatch || !fsSummary.liveWriteSupported) return;
    const timer = window.setInterval(() => {
      void rescanLiveProject(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [autoWatch, fsSummary.liveWriteSupported, rescanLiveProject]);

  // --- File / Folder Handlers ---
  const loadMapFromBytes = useCallback(
    async (bytes: Uint8Array, fileName: string) => {
      if (/\.bsp$/i.test(fileName)) {
        const bsp = parseBsp(bytes, fileName);
        let pakImported = 0;
        if (bsp.pakFileBytes && bsp.pakEntries.length > 0) {
          for (const entry of bsp.pakEntries) {
            const norm = normalizeAssetPath(entry.name);
            const extMatch = norm.match(/\.([a-z0-9]+)$/i);
            const ext = extMatch ? extMatch[1].toLowerCase() : '';
            if (!['vmt', 'vtf', 'mdl', 'png', 'jpg'].includes(ext)) continue;
            const data = extractPakFileEntry(bsp.pakFileBytes, entry);
            if (!data) continue;
            projectFs.registerEntry({
              normalizedPath: norm,
              displayPath: entry.name,
              ext,
              source: 'bsp-pak',
              sizeBytes: data.byteLength,
              readBytes: async () => data,
            });
            pakImported++;
          }
        }
        const decomp = decompileBspToVmf(bsp, DEFAULT_BSPSRC_OPTIONS);
        const parsed = parseVmf(decomp.vmf, fileName.replace(/\.bsp$/i, ''));
        setDoc(parsed);
        setSelectedSolidId(null);
        setSelectedSideId(null);
        setSelectedEntityId(null);
        if (pakImported > 0) bumpFs();
        onDirtyChange?.(false);
        showNotice(
          'ok',
          `BSP "${fileName}" descompilado: ${parsed.solids.length} sólido(s), ${parsed.entities.length} entidade(s)${
            pakImported > 0 ? `, ${pakImported} textura(s)/asset(s) extraído(s) do pakfile.` : '.'
          }`
        );
      } else {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        const parsed = parseVmf(text, fileName);
        setDoc(parsed);
        setSelectedSolidId(null);
        setSelectedSideId(null);
        setSelectedEntityId(null);
        onDirtyChange?.(false);
        showNotice(
          'ok',
          `VMF "${fileName}" aberto: ${parsed.solids.length} sólido(s), ${parsed.entities.length} entidade(s).`
        );
      }
    },
    [projectFs, bumpFs, onDirtyChange, showNotice]
  );

  const handleOpenMapFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await loadMapFromBytes(bytes, file.name);
    } catch (err) {
      showNotice('err', `Falha ao abrir mapa: ${(err as Error).message}`);
    }
  };

  const handleMountVpk = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    try {
      const res = await projectFs.mountVpkFiles(files);
      bumpFs();
      if (res.missingArchives.length > 0) {
        showNotice(
          'warn',
          `VPK "${res.dirName}" montado (${res.entriesAdded} entradas). Selecione também: ${res.missingArchives.slice(0, 3).join(', ')} para abrir todas as texturas.`
        );
      } else {
        showNotice('ok', `VPK "${res.dirName}" montado com ${res.entriesAdded} arquivo(s)!`);
      }
      setInspectorOpen(true);
      setInspectorTab('textures');
    } catch (err) {
      showNotice('err', `Erro ao abrir VPK: ${(err as Error).message}`);
    }
  };

  const handlePickModelsFolder = async () => {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (typeof picker === 'function') {
      try {
        const handle = await picker({ mode: 'read', id: 'hammer-models' });
        const res = await projectFs.mountLiveDirectoryHandle(handle, 'models');
        bumpFs();
        showNotice('ok', `Pasta de modelos "${handle.name}" montada (${res.entriesAdded} arquivo(s)).`);
        setInspectorOpen(true);
        setInspectorTab('models');
        return;
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return;
        // Fall through to webkitdirectory fallback (e.g., restricted iframe)
      }
    }
    modelsInputRef.current?.click();
  };

  const handlePickProjectRoot = async () => {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (typeof picker === 'function') {
      try {
        const handle = await picker({ mode: 'readwrite', id: 'hammer-project-root' });
        const res = await projectFs.mountLiveDirectoryHandle(handle, 'project');
        bumpFs();
        setLastSyncMsg(`${new Date().toLocaleTimeString('pt-BR')} · ${res.entriesAdded} arquivo(s)`);
        showNotice(
          'ok',
          `Pasta raiz "${handle.name}" conectada em tempo real (${res.entriesAdded} arquivo(s)). Edições e compilação diretas habilitadas!`
        );
        setInspectorOpen(true);
        setInspectorTab('project');
        return;
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return;
        // Fall through to webkitdirectory fallback
      }
    }
    projectInputRef.current?.click();
  };

  const handleFallbackFolderInput = (
    e: React.ChangeEvent<HTMLInputElement>,
    source: 'project' | 'models'
  ) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    const count = projectFs.mountFileList(files, source);
    bumpFs();
    showNotice(
      'ok',
      `${source === 'project' ? 'Pasta raiz' : 'Pasta de modelos'} montada com ${count} arquivo(s) (modo leitura).`
    );
    setInspectorOpen(true);
    setInspectorTab(source === 'models' ? 'models' : 'project');
  };

  // --- Editing Operations ---
  const handleMoveSolid = useCallback(
    (solidId: number, delta: Vec3) => {
      setDoc((prev) => ({
        ...prev,
        solids: prev.solids.map((s) => (s.id === solidId ? translateSolid(s, delta) : s)),
      }));
      markDirty();
    },
    [markDirty]
  );

  const handleMoveEntity = useCallback(
    (entityId: number, delta: Vec3) => {
      setDoc((prev) => ({
        ...prev,
        entities: prev.entities.map((e) => {
          if (e.id !== entityId) return e;
          const orig = parseVec3String(e.properties.origin, [0, 0, 0]);
          return {
            ...e,
            properties: {
              ...e.properties,
              origin: formatVec3([orig[0] + delta[0], orig[1] + delta[1], orig[2] + delta[2]]),
            },
          };
        }),
      }));
      markDirty();
    },
    [markDirty]
  );

  const handleCreateBox = useCallback(
    (min: Vec3, max: Vec3) => {
      setDoc((prev) => {
        const solid = createBoxSolid(prev.nextId, min, max, activeMaterial, prev.nextId + 1);
        setSelectedSolidId(solid.id);
        setSelectedSideId(null);
        setSelectedEntityId(null);
        return {
          ...prev,
          solids: [...prev.solids, solid],
          nextId: prev.nextId + 10,
        };
      });
      setActiveTool('select');
      markDirty();
      showNotice('info', `Bloco sólido criado com textura "${activeMaterial}".`);
    },
    [activeMaterial, markDirty, showNotice]
  );

  const handlePlaceEntity = useCallback(
    (origin: Vec3, overrideClass?: string, extraProps?: Record<string, string>) => {
      const cls = overrideClass || entityTemplate;
      const props: Record<string, string> = {
        origin: formatVec3(origin),
        angles: '0 0 0',
        ...(cls === 'light' || cls === 'light_environment'
          ? { _light: '255 240 210 300' }
          : cls === 'prop_static'
            ? { model: 'models/props_c17/oildrum001.mdl', solid: '6' }
            : {}),
        ...extraProps,
      };
      setDoc((prev) => {
        const newEnt: VmfEntity = {
          id: prev.nextId,
          classname: cls,
          properties: props,
        };
        setSelectedEntityId(newEnt.id);
        setSelectedSolidId(null);
        setSelectedSideId(null);
        return {
          ...prev,
          entities: [...prev.entities, newEnt],
          nextId: prev.nextId + 1,
        };
      });
      setActiveTool('select');
      setInspectorOpen(true);
      setInspectorTab('properties');
      markDirty();
      showNotice('info', `Entidade "${cls}" adicionada ao mapa.`);
    },
    [entityTemplate, markDirty, showNotice]
  );

  const handleApplyMaterial = useCallback(
    (matName: string, solidId?: number, sideId?: number | null) => {
      const cleanMat = normalizeMaterialKey(matName);
      setActiveMaterial(cleanMat);
      void projectFs.loadParsedVmt(cleanMat).then((vmt) => setInspectedVmt(vmt));

      const targetSolid = solidId ?? selectedSolidId;
      const targetSide = sideId !== undefined ? sideId : selectedSideId;
      if (targetSolid === null) return;

      setDoc((prev) => ({
        ...prev,
        solids: prev.solids.map((s) => {
          if (s.id !== targetSolid) return s;
          return {
            ...s,
            sides: s.sides.map((side) =>
              targetSide === null || side.id === targetSide
                ? { ...side, material: cleanMat }
                : side
            ),
          };
        }),
      }));
      markDirty();
      showNotice(
        'ok',
        `Textura "${cleanMat}" aplicada ${targetSide === null ? 'ao sólido inteiro' : 'à face selecionada'}.`
      );
    },
    [projectFs, selectedSolidId, selectedSideId, markDirty, showNotice]
  );

  const handleDeleteSelected = useCallback(() => {
    if (selectedSolidId !== null) {
      setDoc((prev) => ({
        ...prev,
        solids: prev.solids.filter((s) => s.id !== selectedSolidId),
      }));
      setSelectedSolidId(null);
      setSelectedSideId(null);
      markDirty();
      return;
    }
    if (selectedEntityId !== null) {
      setDoc((prev) => ({
        ...prev,
        entities: prev.entities.filter((e) => e.id !== selectedEntityId),
      }));
      setSelectedEntityId(null);
      markDirty();
    }
  }, [selectedSolidId, selectedEntityId, markDirty]);

  const handleSaveVmf = async () => {
    const safeName = sanitizeSafeFileName(doc.mapName);
    const vmfText = serializeVmf(doc);
    if (projectFs.liveDirHandle) {
      try {
        const savedPath = await projectFs.writeProjectFile(`mapsrc/${safeName}.vmf`, vmfText);
        onDirtyChange?.(false);
        showNotice('ok', `VMF salvo diretamente na pasta raiz: "${savedPath}".`);
        return;
      } catch (err) {
        showNotice('warn', `Escrita direta falhou (${(err as Error).message}); iniciando download.`);
      }
    }
    triggerDownload(vmfText, `${safeName}.vmf`, 'text/plain;charset=utf-8');
    onDirtyChange?.(false);
    showNotice('ok', `Arquivo "${safeName}.vmf" baixado.`);
  };

  const handleWriteCompileToProject = async () => {
    if (!projectFs.liveDirHandle) {
      showNotice('warn', 'Conecte a Pasta Raiz (Tempo Real) para gravar o VMF e scripts diretamente nela.');
      return;
    }
    const safeName = sanitizeSafeFileName(doc.mapName);
    const vmfText = serializeVmf(doc);
    const scripts = generateCompileScripts(safeName, compileOpts);
    try {
      await projectFs.writeProjectFile(`mapsrc/${safeName}.vmf`, vmfText);
      await projectFs.writeProjectFile(`mapsrc/compile_${safeName}.bat`, scripts.bat);
      await projectFs.writeProjectFile(`mapsrc/compile_${safeName}.sh`, scripts.sh);
      onDirtyChange?.(false);
      showNotice(
        'ok',
        `Pacote de compilação gravado em mapsrc/: ${safeName}.vmf, compile_${safeName}.bat e .sh!`
      );
    } catch (err) {
      showNotice('err', `Erro ao gravar na pasta raiz: ${(err as Error).message}`);
    }
  };

  const handleDownloadCompileZip = () => {
    const safeName = sanitizeSafeFileName(doc.mapName);
    const zipBytes = buildCompileBundleZip(doc, compileOpts);
    triggerDownload(zipBytes, `${safeName}_hammer_compile.zip`, 'application/zip');
    showNotice('ok', `Pacote "${safeName}_hammer_compile.zip" baixado com VMF e scripts VBSP/VVIS/VRAD.`);
  };

  const selectedSolid = useMemo(
    () => doc.solids.find((s) => s.id === selectedSolidId) || null,
    [doc.solids, selectedSolidId]
  );

  const selectedEntity = useMemo(
    () => doc.entities.find((e) => e.id === selectedEntityId) || null,
    [doc.entities, selectedEntityId]
  );

  const usedMaterialsCount = useMemo(() => collectUsedMaterials(doc).length, [doc]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#0e131b] text-slate-100">
      {/* Hidden File Inputs */}
      <input
        ref={mapInputRef}
        type="file"
        accept=".vmf,.bsp"
        className="hidden"
        onChange={handleOpenMapFile}
      />
      <input
        ref={vpkInputRef}
        type="file"
        accept=".vpk"
        multiple
        className="hidden"
        onChange={handleMountVpk}
      />
      <input
        ref={modelsInputRef}
        type="file"
        multiple
        className="hidden"
        {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(e) => handleFallbackFolderInput(e, 'models')}
      />
      <input
        ref={projectInputRef}
        type="file"
        multiple
        className="hidden"
        {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(e) => handleFallbackFolderInput(e, 'project')}
      />

      {/* Top Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-slate-800 bg-[#141a24] px-2.5 py-1.5 text-xs">
        <div className="mr-1 flex items-center gap-1.5 border-r border-slate-700 pr-2.5">
          <Hammer className="h-4 w-4 text-amber-400" />
          <input
            type="text"
            value={doc.mapName}
            onChange={(e) => {
              setDoc((prev) => ({ ...prev, mapName: e.target.value }));
              markDirty();
            }}
            aria-label="Nome do mapa"
            className="w-32 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono-wiki text-[11px] font-semibold text-amber-200 focus:border-amber-400 focus:outline-none"
          />
        </div>

        <button
          type="button"
          onClick={() => mapInputRef.current?.click()}
          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium hover:bg-slate-700"
          title="Abrir arquivo .vmf ou .bsp (descompila automaticamente e extrai texturas do pakfile)"
        >
          <FileUp className="h-3.5 w-3.5 text-sky-400" />
          Abrir VMF/BSP
        </button>

        <button
          type="button"
          onClick={() => vpkInputRef.current?.click()}
          className="inline-flex items-center gap-1 rounded border border-amber-600/50 bg-amber-950/50 px-2 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-900/60"
          title="Abrir arquivo .vpk (selecione *_dir.vpk e *_000.vpk juntos)"
        >
          <Package className="h-3.5 w-3.5 text-amber-400" />
          Abrir VPK
        </button>

        <button
          type="button"
          onClick={() => void handlePickModelsFolder()}
          className="inline-flex items-center gap-1 rounded border border-cyan-600/50 bg-cyan-950/50 px-2 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-900/60"
          title="Abrir pasta onde estão os arquivos de modelos (.mdl)"
        >
          <Box className="h-3.5 w-3.5 text-cyan-400" />
          Pasta Modelos
        </button>

        <button
          type="button"
          onClick={() => void handlePickProjectRoot()}
          className="inline-flex items-center gap-1 rounded border border-emerald-600/50 bg-emerald-950/50 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-900/60"
          title="Abrir pasta raiz do projeto em tempo real para carregar texturas, modelos e compilar direto"
        >
          <FolderSync className="h-3.5 w-3.5 text-emerald-400" />
          Pasta Raiz
        </button>

        <div className="mx-0.5 h-5 w-px bg-slate-700" />

        <button
          type="button"
          onClick={() => void handleSaveVmf()}
          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium hover:bg-slate-700"
          title="Salvar mapa como .vmf"
        >
          <Save className="h-3.5 w-3.5 text-emerald-400" />
          Salvar
        </button>

        <button
          type="button"
          onClick={() => {
            setInspectorOpen(true);
            setInspectorTab('compile');
          }}
          className="inline-flex items-center gap-1 rounded bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-500"
          title="Diagnóstico e geração de scripts VBSP/VVIS/VRAD"
        >
          <Play className="h-3.5 w-3.5" />
          Compilar
        </button>

        <div className="ml-auto flex items-center gap-1.5">
          <div className="flex overflow-hidden rounded border border-slate-700">
            {(['textured', 'shaded', 'wireframe'] as ViewportDisplayMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setDisplayMode(m)}
                className={`px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  displayMode === m
                    ? 'bg-sky-600 text-white'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {m === 'textured' ? 'Text.' : m === 'shaded' ? 'Somb.' : 'Aram.'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setLayoutMode((l) => (l === 'quad' ? '3d' : 'quad'))}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium hover:bg-slate-700"
            title="Alternar entre 4 telas e 3D expandido"
          >
            {layoutMode === 'quad' ? <Maximize2 className="h-3 w-3" /> : <Grid className="h-3 w-3" />}
            {layoutMode === 'quad' ? '4 Telas' : '3D'}
          </button>

          <select
            value={gridSize}
            onChange={(e) => setGridSize(Number(e.target.value))}
            aria-label="Tamanho da grade"
            className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono-wiki text-[10px] text-slate-200 focus:outline-none"
          >
            {GRID_STEPS.map((g) => (
              <option key={g} value={g}>
                Grade {g}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setResetCamSignal((n) => n + 1)}
            className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
            title="Resetar câmera 3D"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setInspectorOpen((o) => !o)}
            className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
            title="Mostrar/ocultar painel lateral"
          >
            {inspectorOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Status Notice Bar */}
      {statusNotice && (
        <div
          className={`flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1 text-[11px] ${
            statusNotice.kind === 'err'
              ? 'border-rose-800 bg-rose-950/70 text-rose-200'
              : statusNotice.kind === 'warn'
                ? 'border-amber-800 bg-amber-950/70 text-amber-200'
                : statusNotice.kind === 'ok'
                  ? 'border-emerald-800 bg-emerald-950/60 text-emerald-200'
                  : 'border-sky-800 bg-sky-950/60 text-sky-200'
          }`}
        >
          <span className="truncate">{statusNotice.text}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="shrink-0 text-[10px] opacity-80 hover:opacity-100"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Main Editor Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Narrow Tool Rail */}
        <div className="flex w-11 shrink-0 flex-col items-center gap-1.5 border-r border-slate-800 bg-[#121822] py-2">
          <button
            type="button"
            onClick={() => setActiveTool('select')}
            title="Selecionar / Mover (clique e arraste)"
            className={`rounded p-2 transition-colors ${
              activeTool === 'select'
                ? 'bg-amber-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <MousePointer2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('block')}
            title="Criar bloco sólido (arraste nas vistas 2D)"
            className={`rounded p-2 transition-colors ${
              activeTool === 'block'
                ? 'bg-amber-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <Box className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTool('texture');
              setInspectorOpen(true);
              setInspectorTab('textures');
            }}
            title="Aplicar textura ativa em faces no 3D"
            className={`rounded p-2 transition-colors ${
              activeTool === 'texture'
                ? 'bg-amber-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <PaintBucket className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('entity')}
            title={`Colocar entidade (${entityTemplate}) nas vistas 2D`}
            className={`rounded p-2 transition-colors ${
              activeTool === 'entity'
                ? 'bg-amber-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <Sparkles className="h-4 w-4" />
          </button>

          <div className="my-1 h-px w-6 bg-slate-800" />

          <button
            type="button"
            onClick={handleDeleteSelected}
            disabled={selectedSolidId === null && selectedEntityId === null}
            title="Excluir sólido ou entidade selecionada"
            className="rounded p-2 text-rose-400 transition-colors hover:bg-rose-950/60 disabled:opacity-30"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>

        {/* Center Viewport Area */}
        <div className="min-w-0 flex-1 bg-slate-950">
          {layoutMode === '3d' ? (
            <HammerViewport3D
              doc={doc}
              projectFs={projectFs}
              textureCache={textureCache}
              fsRevision={fsRevision}
              displayMode={displayMode}
              selectedSolidId={selectedSolidId}
              selectedSideId={selectedSideId}
              selectedEntityId={selectedEntityId}
              onSelectSolid={(sId, sideId) => {
                setSelectedSolidId(sId);
                setSelectedSideId(sideId);
                if (sId !== null) setSelectedEntityId(null);
              }}
              onSelectEntity={(eId) => {
                setSelectedEntityId(eId);
                if (eId !== null) {
                  setSelectedSolidId(null);
                  setSelectedSideId(null);
                }
              }}
              onPaintFace={(sId, sideId) => handleApplyMaterial(activeMaterial, sId, sideId)}
              activeTool={activeTool}
              resetCameraSignal={resetCamSignal}
            />
          ) : (
            <div className="grid h-full w-full grid-cols-2 grid-rows-2 gap-px bg-slate-700">
              <HammerViewport3D
                doc={doc}
                projectFs={projectFs}
                textureCache={textureCache}
                fsRevision={fsRevision}
                displayMode={displayMode}
                selectedSolidId={selectedSolidId}
                selectedSideId={selectedSideId}
                selectedEntityId={selectedEntityId}
                onSelectSolid={(sId, sideId) => {
                  setSelectedSolidId(sId);
                  setSelectedSideId(sideId);
                  if (sId !== null) setSelectedEntityId(null);
                }}
                onSelectEntity={(eId) => {
                  setSelectedEntityId(eId);
                  if (eId !== null) {
                    setSelectedSolidId(null);
                    setSelectedSideId(null);
                  }
                }}
                onPaintFace={(sId, sideId) => handleApplyMaterial(activeMaterial, sId, sideId)}
                activeTool={activeTool}
                resetCameraSignal={resetCamSignal}
              />
              <HammerViewport2D
                axis="top"
                doc={doc}
                gridSize={gridSize}
                activeTool={activeTool}
                selectedSolidId={selectedSolidId}
                selectedEntityId={selectedEntityId}
                onSelectSolid={(id) => {
                  setSelectedSolidId(id);
                  setSelectedSideId(null);
                  if (id !== null) setSelectedEntityId(null);
                }}
                onSelectEntity={(id) => {
                  setSelectedEntityId(id);
                  if (id !== null) {
                    setSelectedSolidId(null);
                    setSelectedSideId(null);
                  }
                }}
                onMoveSolid={handleMoveSolid}
                onMoveEntity={handleMoveEntity}
                onCreateBox={handleCreateBox}
                onPlaceEntity={(origin) => handlePlaceEntity(origin)}
              />
              <HammerViewport2D
                axis="front"
                doc={doc}
                gridSize={gridSize}
                activeTool={activeTool}
                selectedSolidId={selectedSolidId}
                selectedEntityId={selectedEntityId}
                onSelectSolid={(id) => {
                  setSelectedSolidId(id);
                  setSelectedSideId(null);
                  if (id !== null) setSelectedEntityId(null);
                }}
                onSelectEntity={(id) => {
                  setSelectedEntityId(id);
                  if (id !== null) {
                    setSelectedSolidId(null);
                    setSelectedSideId(null);
                  }
                }}
                onMoveSolid={handleMoveSolid}
                onMoveEntity={handleMoveEntity}
                onCreateBox={handleCreateBox}
                onPlaceEntity={(origin) => handlePlaceEntity(origin)}
              />
              <HammerViewport2D
                axis="side"
                doc={doc}
                gridSize={gridSize}
                activeTool={activeTool}
                selectedSolidId={selectedSolidId}
                selectedEntityId={selectedEntityId}
                onSelectSolid={(id) => {
                  setSelectedSolidId(id);
                  setSelectedSideId(null);
                  if (id !== null) setSelectedEntityId(null);
                }}
                onSelectEntity={(id) => {
                  setSelectedEntityId(id);
                  if (id !== null) {
                    setSelectedSolidId(null);
                    setSelectedSideId(null);
                  }
                }}
                onMoveSolid={handleMoveSolid}
                onMoveEntity={handleMoveEntity}
                onCreateBox={handleCreateBox}
                onPlaceEntity={(origin) => handlePlaceEntity(origin)}
              />
            </div>
          )}
        </div>

        {/* Right Collapsible Tabbed Inspector */}
        {inspectorOpen && (
          <aside className="flex w-80 shrink-0 flex-col border-l border-slate-800 bg-[#121822]">
            {/* Tabs */}
            <div className="grid shrink-0 grid-cols-5 border-b border-slate-800 bg-[#161e2b] text-[10px] font-semibold">
              {(
                [
                  ['textures', 'Text.'],
                  ['models', 'MDL'],
                  ['project', 'Proj.'],
                  ['properties', 'Props'],
                  ['compile', 'Comp.'],
                ] as Array<[InspectorTab, string]>
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setInspectorTab(tab)}
                  className={`border-b-2 py-2 transition-colors ${
                    inspectorTab === tab
                      ? 'border-amber-400 bg-slate-900/70 text-amber-300'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Active entity template quick bar when entity tool is active */}
            {activeTool === 'entity' && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800 bg-amber-950/30 px-2.5 py-1.5 text-[10px]">
                <span className="text-amber-200">Inserir:</span>
                <select
                  value={entityTemplate}
                  onChange={(e) => setEntityTemplate(e.target.value)}
                  className="flex-1 rounded border border-amber-700/60 bg-slate-950 px-1.5 py-0.5 font-mono-wiki text-[10px] text-amber-100"
                >
                  {ENTITY_TEMPLATES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Tab Content */}
            <div className="min-h-0 flex-1 overflow-y-auto p-2.5 text-xs">
              {inspectorTab === 'textures' && (
                <div className="space-y-2.5">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-500" />
                    <input
                      type="text"
                      value={textureQuery}
                      onChange={(e) => setTextureQuery(e.target.value)}
                      placeholder="Buscar material / VTF..."
                      className="w-full rounded border border-slate-700 bg-slate-950 py-1.5 pl-7 pr-2 text-[11px] text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span className="truncate font-mono-wiki">
                      Ativa: <strong className="text-amber-300">{activeMaterial}</strong>
                    </span>
                    <span>{allMaterialItems.length} itens</span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    {filteredMaterials.map((item) => {
                      const key = normalizeMaterialKey(item.name);
                      const thumb = thumbMap[key];
                      const isActive = key === normalizeMaterialKey(activeMaterial);
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handleApplyMaterial(key)}
                          title={key}
                          className={`group overflow-hidden rounded border bg-slate-950 text-left transition-colors ${
                            isActive
                              ? 'border-amber-400 ring-1 ring-amber-400'
                              : 'border-slate-800 hover:border-slate-600'
                          }`}
                        >
                          <div className="relative aspect-square w-full bg-slate-900">
                            {thumb ? (
                              <img
                                src={thumb.url}
                                alt={key}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-[9px] text-slate-500">
                                VTF...
                              </div>
                            )}
                            <span className="absolute bottom-0.5 right-0.5 rounded bg-slate-950/85 px-1 font-mono-wiki text-[8px] font-semibold uppercase text-slate-200">
                              {thumb?.source || (item.source === 'vpk' ? 'VPK' : item.source === 'dev' ? 'Dev' : 'Proj')}
                            </span>
                          </div>
                          <div className="truncate px-1 py-0.5 font-mono-wiki text-[9px] text-slate-300">
                            {key.split('/').pop()}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {inspectedVmt && (
                    <div className="space-y-1 rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="font-semibold text-amber-300">VMT: {inspectedVmt.shader}</span>
                        {inspectedVmt.surfaceProp && (
                          <span className="text-slate-400">{inspectedVmt.surfaceProp}</span>
                        )}
                      </div>
                      <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all font-mono-wiki text-[9px] text-slate-300">
                        {inspectedVmt.rawSource}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {inspectorTab === 'models' && (
                <div className="space-y-2.5">
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-500" />
                      <input
                        type="text"
                        value={modelQuery}
                        onChange={(e) => setModelQuery(e.target.value)}
                        placeholder="Filtrar .mdl..."
                        className="w-full rounded border border-slate-700 bg-slate-950 py-1.5 pl-7 pr-2 text-[11px] text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void handlePickModelsFolder()}
                      className="rounded border border-cyan-700 bg-cyan-950/60 px-2 text-[10px] font-medium text-cyan-200 hover:bg-cyan-900/70"
                    >
                      Abrir
                    </button>
                  </div>

                  {filteredModels.length === 0 ? (
                    <div className="rounded border border-dashed border-slate-700 bg-slate-950/60 p-4 text-center text-[11px] text-slate-400">
                      Nenhum modelo <code className="text-cyan-300">.mdl</code> montado ainda. Clique em{' '}
                      <strong>Pasta Modelos</strong> ou <strong>Abrir VPK</strong> para carregar props reais.
                    </div>
                  ) : (
                    <div className="max-h-52 space-y-1 overflow-y-auto">
                      {filteredModels.map((entry) => (
                        <button
                          key={entry.normalizedPath}
                          type="button"
                          onClick={() => {
                            void projectFs.loadParsedMdl(entry.normalizedPath).then((info) => {
                              setInspectedMdl(info);
                              if (!info) {
                                showNotice('warn', `Não foi possível ler o cabeçalho MDL de "${entry.displayPath}".`);
                              }
                            });
                          }}
                          className="flex w-full items-center justify-between rounded border border-slate-800 bg-slate-950 px-2 py-1 text-left text-[10px] hover:border-cyan-500/60"
                        >
                          <span className="truncate font-mono-wiki text-slate-200">
                            {entry.displayPath}
                          </span>
                          <span className="ml-1 shrink-0 rounded bg-slate-800 px-1 text-[8px] uppercase text-cyan-300">
                            {entry.source}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {inspectedMdl && (
                    <div className="space-y-2 rounded border border-cyan-800/60 bg-slate-950 p-2.5 text-[10px]">
                      <div className="font-mono-wiki font-semibold text-cyan-300">
                        {inspectedMdl.name}
                      </div>
                      <div className="grid grid-cols-2 gap-1 text-slate-300">
                        <span>Versão MDL: {inspectedMdl.version}</span>
                        <span>Ossos: {inspectedMdl.boneCount}</span>
                        <span>Bodyparts: {inspectedMdl.bodyPartCount}</span>
                        <span>Sequências: {inspectedMdl.localSeqCount}</span>
                      </div>
                      <div className="font-mono-wiki text-[9px] text-slate-400">
                        Hull: [{inspectedMdl.hullMin.map((n) => n.toFixed(0)).join(', ')}] → [
                        {inspectedMdl.hullMax.map((n) => n.toFixed(0)).join(', ')}]
                      </div>
                      {inspectedMdl.textureNames.length > 0 && (
                        <div className="text-[9px] text-slate-400">
                          Texturas: {inspectedMdl.textureNames.slice(0, 6).join(', ')}
                        </div>
                      )}
                      {inspectedMdl.cdMaterials.length > 0 && (
                        <div className="text-[9px] text-slate-400">
                          Pastas: {inspectedMdl.cdMaterials.slice(0, 3).join(', ')}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          handlePlaceEntity([0, 0, 16], 'prop_static', {
                            model: inspectedMdl.modelPath,
                            solid: '6',
                          })
                        }
                        className="inline-flex w-full items-center justify-center gap-1 rounded bg-cyan-600 px-2 py-1.5 font-semibold text-white hover:bg-cyan-500"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Inserir prop_static
                      </button>
                    </div>
                  )}
                </div>
              )}

              {inspectorTab === 'project' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-1.5 text-center font-mono-wiki text-[10px]">
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-amber-300">{fsSummary.vmtCount}</div>
                      <div className="text-slate-400">VMT</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-sky-300">{fsSummary.vtfCount}</div>
                      <div className="text-slate-400">VTF</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-cyan-300">{fsSummary.mdlCount}</div>
                      <div className="text-slate-400">MDL</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-emerald-300">{fsSummary.vmfCount}</div>
                      <div className="text-slate-400">VMF</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-violet-300">{fsSummary.bspCount}</div>
                      <div className="text-slate-400">BSP</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-slate-200">{fsSummary.imageCount}</div>
                      <div className="text-slate-400">IMG</div>
                    </div>
                  </div>

                  <div className="space-y-1.5 rounded border border-slate-800 bg-slate-950 p-2.5 text-[11px]">
                    <div className="font-semibold text-slate-200">Fontes Montadas</div>
                    <div className="text-[10px] text-slate-400">
                      Raiz: <span className="text-emerald-300">{fsSummary.projectRootName || 'Não conectada'}</span>
                      {fsSummary.liveWriteSupported && ' (Tempo real + escrita)'}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      Modelos: <span className="text-cyan-300">{fsSummary.modelsFolderName || 'Não montada'}</span>
                    </div>
                    <div className="text-[10px] text-slate-400">
                      VPKs: <span className="text-amber-300">{fsSummary.vpkNames.length > 0 ? fsSummary.vpkNames.join(', ') : 'Nenhum'}</span>
                    </div>
                    {lastSyncMsg && (
                      <div className="font-mono-wiki text-[9px] text-slate-500">Última varredura: {lastSyncMsg}</div>
                    )}
                  </div>

                  {fsSummary.missingVpkArchives.length > 0 && (
                    <div className="space-y-1 rounded border border-amber-700/70 bg-amber-950/50 p-2 text-[10px] text-amber-200">
                      <div className="flex items-center gap-1 font-semibold">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Arquivos VPK complementares ausentes
                      </div>
                      <div className="font-mono-wiki text-[9px]">
                        {fsSummary.missingVpkArchives.slice(0, 6).join(', ')}
                      </div>
                    </div>
                  )}

                  {fsSummary.liveWriteSupported && (
                    <div className="flex items-center justify-between gap-2 rounded border border-emerald-800/60 bg-emerald-950/30 p-2 text-[10px]">
                      <label className="flex items-center gap-1.5 text-emerald-200">
                        <input
                          type="checkbox"
                          checked={autoWatch}
                          onChange={(e) => setAutoWatch(e.target.checked)}
                        />
                        Auto-atualizar (4s)
                      </label>
                      <button
                        type="button"
                        onClick={() => void rescanLiveProject(false)}
                        className="inline-flex items-center gap-1 rounded border border-emerald-700 bg-emerald-900/60 px-2 py-0.5 text-emerald-100 hover:bg-emerald-800"
                      >
                        <RefreshCw className="h-3 w-3" />
                        Reescanear
                      </button>
                    </div>
                  )}

                  {projectMaps.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        Mapas na Pasta ({projectMaps.length})
                      </div>
                      <div className="max-h-40 space-y-1 overflow-y-auto">
                        {projectMaps.map((m) => (
                          <button
                            key={m.normalizedPath}
                            type="button"
                            onClick={() => {
                              void m.readBytes().then((bytes) => loadMapFromBytes(bytes, m.displayPath));
                            }}
                            className="flex w-full items-center justify-between rounded border border-slate-800 bg-slate-950 px-2 py-1 text-left font-mono-wiki text-[10px] text-slate-200 hover:border-amber-400/60"
                          >
                            <span className="truncate">{m.displayPath}</span>
                            <span className="ml-1 shrink-0 uppercase text-amber-300">{m.ext}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        projectFs.clearSource('vpk');
                        bumpFs();
                        showNotice('info', 'VPKs desconectados.');
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
                    >
                      Limpar VPK
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        projectFs.clearSource('project');
                        bumpFs();
                        showNotice('info', 'Pasta raiz desconectada.');
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
                    >
                      Limpar Raiz
                    </button>
                  </div>
                </div>
              )}

              {inspectorTab === 'properties' && (
                <div className="space-y-3">
                  {selectedSolid && (
                    <div className="space-y-2 rounded border border-slate-800 bg-slate-950 p-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-amber-300">
                          Sólido #{selectedSolid.id}
                        </span>
                        <span className="font-mono-wiki text-[10px] text-slate-400">
                          {selectedSolid.sides.length} faces
                        </span>
                      </div>
                      {(() => {
                        const b = getSolidBounds(selectedSolid);
                        return (
                          <div className="font-mono-wiki text-[10px] text-slate-300">
                            Tamanho: {b.size.map((n) => Math.round(n)).join(' × ')} u
                            <br />
                            Centro: {b.center.map((n) => Math.round(n)).join(', ')}
                          </div>
                        );
                      })()}
                      <div className="space-y-1">
                        <div className="text-[10px] text-slate-400">
                          {selectedSideId !== null
                            ? `Textura da face #${selectedSideId}`
                            : 'Aplicar textura ao sólido inteiro'}
                        </div>
                        <div className="flex gap-1">
                          <input
                            type="text"
                            value={activeMaterial}
                            onChange={(e) => setActiveMaterial(e.target.value)}
                            className="flex-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                          />
                          <button
                            type="button"
                            onClick={() => handleApplyMaterial(activeMaterial, selectedSolid.id, selectedSideId)}
                            className="rounded bg-amber-600 px-2 text-[10px] font-semibold text-white hover:bg-amber-500"
                          >
                            Aplicar
                          </button>
                        </div>
                        {selectedSideId !== null && (
                          <button
                            type="button"
                            onClick={() => handleApplyMaterial(activeMaterial, selectedSolid.id, null)}
                            className="w-full rounded border border-slate-700 bg-slate-900 py-1 text-[10px] text-slate-200 hover:bg-slate-800"
                          >
                            Aplicar em todas as faces
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {selectedEntity && (
                    <div className="space-y-2 rounded border border-slate-800 bg-slate-950 p-2.5">
                      <div className="font-semibold text-emerald-300">
                        Entidade #{selectedEntity.id}
                      </div>
                      <label className="block space-y-0.5 text-[10px]">
                        <span className="text-slate-400">classname</span>
                        <input
                          type="text"
                          value={selectedEntity.classname}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDoc((prev) => ({
                              ...prev,
                              entities: prev.entities.map((ent) =>
                                ent.id === selectedEntity.id ? { ...ent, classname: val } : ent
                              ),
                            }));
                            markDirty();
                          }}
                          className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                        />
                      </label>

                      <div className="space-y-1.5">
                        {Object.entries(selectedEntity.properties).map(([k, v]) => (
                          <label key={k} className="block space-y-0.5 text-[10px]">
                            <span className="text-slate-400">{k}</span>
                            <input
                              type="text"
                              value={v}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDoc((prev) => ({
                                  ...prev,
                                  entities: prev.entities.map((ent) =>
                                    ent.id === selectedEntity.id
                                      ? { ...ent, properties: { ...ent.properties, [k]: val } }
                                      : ent
                                  ),
                                }));
                                markDirty();
                              }}
                              className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                            />
                          </label>
                        ))}
                      </div>

                      <div className="flex gap-1 pt-1">
                        <input
                          type="text"
                          value={newPropKey}
                          onChange={(e) => setNewPropKey(e.target.value)}
                          placeholder="chave"
                          className="w-20 rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                        />
                        <input
                          type="text"
                          value={newPropValue}
                          onChange={(e) => setNewPropValue(e.target.value)}
                          placeholder="valor"
                          className="flex-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const k = newPropKey.trim();
                            if (!k) return;
                            setDoc((prev) => ({
                              ...prev,
                              entities: prev.entities.map((ent) =>
                                ent.id === selectedEntity.id
                                  ? { ...ent, properties: { ...ent.properties, [k]: newPropValue } }
                                  : ent
                              ),
                            }));
                            setNewPropKey('');
                            setNewPropValue('');
                            markDirty();
                          }}
                          className="rounded border border-slate-600 bg-slate-800 px-2 text-[10px] hover:bg-slate-700"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  )}

                  {!selectedSolid && !selectedEntity && (
                    <div className="rounded border border-dashed border-slate-700 bg-slate-950/60 p-4 text-center text-[11px] text-slate-400">
                      Clique em um sólido ou entidade nas vistas 2D/3D para inspecionar e editar suas propriedades.
                      <div className="mt-2 font-mono-wiki text-[10px] text-slate-500">
                        {doc.solids.length} sólido(s) · {doc.entities.length} entidade(s) · {usedMaterialsCount} material(is)
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5 rounded border border-slate-800 bg-slate-950 p-2.5 text-[10px]">
                    <div className="font-semibold text-slate-300">Adicionar Entidade Rápida</div>
                    <div className="flex flex-wrap gap-1">
                      {ENTITY_TEMPLATES.map((tpl) => (
                        <button
                          key={tpl}
                          type="button"
                          onClick={() => handlePlaceEntity([0, 0, 32], tpl)}
                          className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono-wiki text-[9px] text-slate-200 hover:border-amber-400/60"
                        >
                          + {tpl.replace('info_player_', 'spawn_')}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {inspectorTab === 'compile' && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Diagnóstico do Mapa
                    </div>
                    {diagnostics.map((d, i) => (
                      <div
                        key={i}
                        className={`flex items-start gap-2 rounded border p-2 text-[10px] ${
                          d.severity === 'error'
                            ? 'border-rose-800 bg-rose-950/50 text-rose-200'
                            : d.severity === 'warn'
                              ? 'border-amber-800 bg-amber-950/40 text-amber-200'
                              : 'border-emerald-800 bg-emerald-950/40 text-emerald-200'
                        }`}
                      >
                        {d.severity === 'ok' ? (
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        )}
                        <div>
                          <div className="font-semibold">{d.title}</div>
                          <div className="opacity-85">{d.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="space-y-2 rounded border border-slate-800 bg-slate-950 p-2.5 text-[10px]">
                    <div className="font-semibold text-slate-200">Configuração VBSP / VVIS / VRAD</div>
                    <label className="block space-y-0.5">
                      <span className="text-slate-400">Preset</span>
                      <select
                        value={compileOpts.preset}
                        onChange={(e) =>
                          setCompileOpts((prev) => ({
                            ...prev,
                            preset: e.target.value as CompilePreset,
                          }))
                        }
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px]"
                      >
                        <option value="fast">Rápido (-fast)</option>
                        <option value="normal">Normal (equilibrado)</option>
                        <option value="entities">Apenas entidades (-onlyents)</option>
                        <option value="final-hdr">Final HDR (alta qualidade)</option>
                      </select>
                    </label>

                    <label className="block space-y-0.5">
                      <span className="text-slate-400">Pasta SDK bin</span>
                      <input
                        type="text"
                        value={compileOpts.sdkBinDir}
                        onChange={(e) =>
                          setCompileOpts((prev) => ({ ...prev, sdkBinDir: e.target.value }))
                        }
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                      />
                    </label>

                    <label className="block space-y-0.5">
                      <span className="text-slate-400">Pasta do Jogo (-game)</span>
                      <input
                        type="text"
                        value={compileOpts.gameDir}
                        onChange={(e) =>
                          setCompileOpts((prev) => ({ ...prev, gameDir: e.target.value }))
                        }
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                      />
                    </label>

                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5 text-slate-300">
                        <input
                          type="checkbox"
                          checked={compileOpts.copyToMaps}
                          onChange={(e) =>
                            setCompileOpts((prev) => ({ ...prev, copyToMaps: e.target.checked }))
                          }
                        />
                        Copiar BSP p/ maps/
                      </label>
                      <label className="flex items-center gap-1 text-slate-400">
                        Threads
                        <input
                          type="number"
                          min={1}
                          max={32}
                          value={compileOpts.threads}
                          onChange={(e) =>
                            setCompileOpts((prev) => ({
                              ...prev,
                              threads: Number(e.target.value) || 4,
                            }))
                          }
                          className="w-12 rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-center font-mono-wiki text-[10px] text-slate-200"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    {fsSummary.liveWriteSupported && (
                      <button
                        type="button"
                        onClick={() => void handleWriteCompileToProject()}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-emerald-600 px-3 py-2 text-[11px] font-semibold text-white hover:bg-emerald-500"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        Gravar VMF + Scripts na Pasta Raiz
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleDownloadCompileZip}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-amber-600 px-3 py-2 text-[11px] font-semibold text-white hover:bg-amber-500"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Baixar Pacote de Compilação (.zip)
                    </button>

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const safeName = sanitizeSafeFileName(doc.mapName);
                          const scripts = generateCompileScripts(safeName, compileOpts);
                          triggerDownload(scripts.bat, `compile_${safeName}.bat`, 'text/plain;charset=utf-8');
                        }}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-800"
                      >
                        Baixar .bat
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const safeName = sanitizeSafeFileName(doc.mapName);
                          const scripts = generateCompileScripts(safeName, compileOpts);
                          triggerDownload(scripts.sh, `compile_${safeName}.sh`, 'text/plain;charset=utf-8');
                        }}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-800"
                      >
                        Baixar .sh
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Bottom Status Bar */}
      <div className="flex shrink-0 items-center justify-between border-t border-slate-800 bg-[#141a24] px-3 py-1 font-mono-wiki text-[10px] text-slate-400">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <Layers className="h-3 w-3 text-amber-400" />
            {doc.solids.length} sólido(s)
          </span>
          <span>{doc.entities.length} entidade(s)</span>
          <span>Grade: {gridSize}u</span>
        </div>
        <div className="flex items-center gap-3">
          {fsSummary.vpkNames.length > 0 && (
            <span className="text-amber-300">{fsSummary.vpkNames.length} VPK</span>
          )}
          {fsSummary.modelsFolderName && (
            <span className="text-cyan-300">Modelos: {fsSummary.modelsFolderName}</span>
          )}
          {fsSummary.projectRootName && (
            <span className="text-emerald-300">
              Raiz: {fsSummary.projectRootName}
              {fsSummary.liveWriteSupported ? ' (ao vivo)' : ''}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
