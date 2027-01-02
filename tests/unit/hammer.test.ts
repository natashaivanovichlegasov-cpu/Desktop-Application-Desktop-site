import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VISGROUPS,
  buildSolidFaces,
  checkMapProblems,
  clipSolidByWorldPlane,
  cloneSolidWithNewIds,
  computeMapStats,
  createArchSolids,
  createBoxSolid,
  createCylinderSolid,
  createStairsSolids,
  createStarterHammerMap,
  exportMapToObj,
  extractEntityConnections,
  fitTextureToSolidFace,
  flipSolidAxis,
  generateCompileScripts,
  getSolidBounds,
  isMaterialVisible,
  justifySideTexture,
  makeSolidHollow,
  parseSourceLightColor,
  parseVmf,
  replaceMaterialInMap,
  rotateSolid90,
  runEnhancedDiagnostics,
  runHammerDiagnostics,
  serializeVmf,
  setSolidBounds,
  snapSolidToGrid,
  updateSideTextureTransform,
} from '../../src/lib/hammer/vmfEngine';
import {
  HammerProjectFS,
  VPK_SIGNATURE,
  parseMdlHeader,
  parseVmtContent,
  parseVpkDirectory,
} from '../../src/lib/hammer/vpkReader';

function buildSyntheticVpk(): Uint8Array {
  const enc = new TextEncoder();
  const pushCStr = (arr: number[], str: string) => {
    for (const b of enc.encode(str)) arr.push(b);
    arr.push(0);
  };
  const tree: number[] = [];
  pushCStr(tree, 'vmt');
  pushCStr(tree, 'materials/brick');
  pushCStr(tree, 'wall01');

  const entryBytes = new Uint8Array(18);
  const dvEntry = new DataView(entryBytes.buffer);
  dvEntry.setUint32(0, 0x12345678, true); // crc
  dvEntry.setUint16(4, 0, true); // preload
  dvEntry.setUint16(6, 0, true); // archive index 0 (pak01_000.vpk)
  dvEntry.setUint32(8, 0, true); // offset
  dvEntry.setUint32(12, 128, true); // length
  dvEntry.setUint16(16, 0xffff, true); // terminator
  tree.push(...entryBytes);
  tree.push(0, 0, 0); // close name, dir, ext

  const header = new Uint8Array(28 + tree.length);
  const dv = new DataView(header.buffer);
  dv.setUint32(0, VPK_SIGNATURE, true);
  dv.setUint32(4, 2, true); // v2
  dv.setUint32(8, tree.length, true);
  header.set(tree, 28);
  return header;
}

function buildSyntheticMdl(): Uint8Array {
  const buf = new Uint8Array(420);
  const enc = new TextEncoder();
  const dv = new DataView(buf.buffer);
  buf.set(enc.encode('IDST'), 0);
  dv.setInt32(4, 48, true); // version
  dv.setInt32(8, 999, true); // checksum
  buf.set(enc.encode('props_c17/oildrum001.mdl'), 12);
  dv.setInt32(76, 420, true); // fileLength
  // hullMin / hullMax
  dv.setFloat32(104, -14, true);
  dv.setFloat32(108, -14, true);
  dv.setFloat32(112, 0, true);
  dv.setFloat32(116, 14, true);
  dv.setFloat32(120, 14, true);
  dv.setFloat32(124, 45, true);
  dv.setInt32(156, 3, true); // boneCount
  dv.setInt32(188, 1, true); // localSeqCount
  dv.setInt32(204, 1, true); // textureCount
  dv.setInt32(208, 256, true); // textureIndex
  dv.setInt32(212, 1, true); // cdTextureCount
  dv.setInt32(216, 320, true); // cdTextureIndex
  dv.setInt32(232, 1, true); // bodyPartCount

  // mstudiotexture_t at offset 256 (name rel offset = 124 => abs 380)
  dv.setInt32(256, 124, true);
  buf.set(enc.encode('oildrum001_skin'), 380);

  // cdTexture string ptr at offset 320 => abs 324 (length 17 + NUL)
  dv.setInt32(320, 324, true);
  buf.set(enc.encode('models/props_c17/'), 324);

  return buf;
}

describe('Valve Hammer parsers & VMF engine', () => {
  it('parses VPK v2 directory entries and referenced companion archives', () => {
    const vpk = parseVpkDirectory(buildSyntheticVpk(), 'pak01_dir.vpk');
    expect(vpk.version).toBe(2);
    expect(vpk.basePrefix).toBe('pak01');
    expect(vpk.entries).toHaveLength(1);
    expect(vpk.entries[0].path).toBe('materials/brick/wall01.vmt');
    expect(vpk.referencedArchives).toEqual([0]);
  });

  it('parses VMT shader parameters, base texture, tint, and flags', () => {
    const raw = `
      "LightmappedGeneric"
      {
        "$basetexture" "brick/wall01"
        "$bumpmap" "brick/wall01_normal"
        "$surfaceprop" "brick"
        "$translucent" "1"
        "$nocull" "1"
        "$color2" "{255 128 0}"
      }
    `;
    const parsed = parseVmtContent(raw, 'materials/brick/wall01.vmt');
    expect(parsed.shader).toBe('LightmappedGeneric');
    expect(parsed.baseTexture).toBe('brick/wall01');
    expect(parsed.bumpMap).toBe('brick/wall01_normal');
    expect(parsed.surfaceProp).toBe('brick');
    expect(parsed.translucent).toBe(true);
    expect(parsed.noCull).toBe(true);
    expect(parsed.colorTint[0]).toBeCloseTo(1, 2);
    expect(parsed.colorTint[1]).toBeCloseTo(128 / 255, 2);
    expect(parsed.colorTint[2]).toBeCloseTo(0, 2);
  });

  it('parses Source MDL v48 header, hull bounds, textures, and cdmaterials', () => {
    const mdl = parseMdlHeader(buildSyntheticMdl(), 'models/props_c17/oildrum001.mdl');
    expect(mdl.version).toBe(48);
    expect(mdl.boneCount).toBe(3);
    expect(mdl.bodyPartCount).toBe(1);
    expect(mdl.hullMax).toEqual([14, 14, 45]);
    expect(mdl.textureNames).toEqual(['oildrum001_skin']);
    expect(mdl.cdMaterials).toEqual(['models/props_c17/']);
  });

  it('builds a valid convex cube brush with 6 faces and 4 vertices per face', () => {
    const box = createBoxSolid(1, [-64, -64, 0], [64, 64, 96], 'dev/dev_brick');
    const faces = buildSolidFaces(box, 256);
    expect(faces).toHaveLength(6);
    for (const face of faces) {
      expect(face.vertices).toHaveLength(4);
      expect(face.uvs).toHaveLength(4);
    }
  });

  it('round-trips starter VMF map through serializeVmf and parseVmf', () => {
    const starter = createStarterHammerMap();
    const vmfText = serializeVmf(starter);
    const parsed = parseVmf(vmfText, 'de_studio_demo.vmf');
    expect(parsed.solids.length).toBe(starter.solids.length);
    expect(parsed.entities.length).toBe(starter.entities.length);
    expect(parsed.entities.some((e) => e.classname === 'info_player_start')).toBe(true);
  });

  it('generates VBSP/VVIS/VRAD compile scripts and detects missing external assets', () => {
    const starter = createStarterHammerMap();
    const fs = new HammerProjectFS();
    const diags = runHammerDiagnostics(starter, fs);
    expect(diags.some((d) => d.severity === 'ok')).toBe(true);
    expect(diags.some((d) => d.title.includes('.mdl'))).toBe(true);

    const scripts = generateCompileScripts('de_studio_demo', {
      preset: 'fast',
      gameDir: 'C:\\hl2',
      sdkBinDir: 'C:\\bin',
      threads: 6,
      runGameAfter: false,
      copyToMaps: true,
    });
    expect(scripts.bat).toContain('vbsp.exe');
    expect(scripts.bat).toContain('-threads 6 -fast');
    expect(scripts.sh).toContain('#!/usr/bin/env bash');
  });

  it('creates convex cylinder brushes with N side walls plus top and bottom caps', () => {
    const cyl = createCylinderSolid(10, [-64, -64, 0], [64, 64, 128], 8, 'dev/dev_metal', 11);
    const faces = buildSolidFaces(cyl, 256);
    expect(faces).toHaveLength(10); // 8 sides + top + bottom
    const b = getSolidBounds(cyl);
    expect(Math.round(b.size[2])).toBe(128);
  });

  it('makes a solid hollow into 6 enclosing wall brushes', () => {
    const room = createBoxSolid(1, [-128, -128, 0], [128, 128, 128], 'dev/dev_concrete', 2);
    const { solids } = makeSolidHollow(room, 16, 100);
    expect(solids).toHaveLength(6);
    const ids = new Set(solids.map((s) => s.id));
    expect(ids.size).toBe(6);
  });

  it('resizes, snaps to grid, and clones solids with unique IDs', () => {
    const box = createBoxSolid(1, [0, 0, 0], [64, 64, 64], 'dev/dev_crate', 2);
    const resized = setSolidBounds(box, [0, 0, 0], [128, 96, 32]);
    expect(getSolidBounds(resized).size).toEqual([128, 96, 32]);

    const oddBox = createBoxSolid(2, [3, 5, 7], [67, 69, 71], 'dev/dev_crate', 10);
    const snapped = snapSolidToGrid(oddBox, 16);
    expect(getSolidBounds(snapped).min).toEqual([0, 0, 0]);

    const { solid: cloned } = cloneSolidWithNewIds(box, 500);
    expect(cloned.id).toBe(500);
    expect(cloned.sides.every((s) => s.id > 500)).toBe(true);
  });

  it('supports face UV rotation/scale, Fit, and batch material replace', () => {
    const box = createBoxSolid(1, [0, 0, 0], [256, 256, 128], 'dev/dev_brick', 2);
    const fitted = fitTextureToSolidFace(box, 2, 256, 256);
    const topSide = fitted.sides.find((s) => s.id === 2)!;
    expect(topSide.uaxis.scale).toBeCloseTo(1, 3);
    expect(topSide.vaxis.scale).toBeCloseTo(1, 3);

    const rotated = updateSideTextureTransform(topSide, { rotation: 90, lightmapscale: 8 });
    expect(rotated.rotation).toBe(90);
    expect(rotated.lightmapscale).toBe(8);

    const starter = createStarterHammerMap();
    const { doc: updated, replacedFaces } = replaceMaterialInMap(
      starter,
      'dev/dev_crate',
      'dev/dev_metal'
    );
    expect(replacedFaces).toBeGreaterThanOrEqual(18);
    expect(updated.solids.some((s) => s.sides.some((sd) => sd.material === 'dev/dev_crate'))).toBe(false);
  });

  it('filters VisGroups, parses Source _light color, computes stats, and detects potential leaks', () => {
    expect(isMaterialVisible('tools/toolsnodraw', { ...DEFAULT_VISGROUPS, nodraw: false })).toBe(false);
    expect(isMaterialVisible('dev/dev_concrete', { ...DEFAULT_VISGROUPS, nodraw: false })).toBe(true);

    const light = parseSourceLightColor('255 128 0 320');
    expect(light.colorHex).toBe('#ff8000');
    expect(light.intensity).toBeCloseTo(2, 2);

    const starter = createStarterHammerMap();
    const stats = computeMapStats(starter);
    expect(stats.worldSolids).toBe(starter.solids.length);
    expect(stats.totalFaces).toBeGreaterThan(50);
    expect(stats.estimatedLightmapMB).toBeGreaterThan(0);

    // Move an entity way outside map bounds to trigger leak heuristic
    const leakingMap = {
      ...starter,
      entities: [
        ...starter.entities,
        { id: 999, classname: 'info_target', properties: { origin: '5000 5000 5000' } },
      ],
    };
    const fs = new HammerProjectFS();
    const diags = runEnhancedDiagnostics(leakingMap, fs);
    expect(diags.some((d) => d.severity === 'error' && d.title.includes('leak'))).toBe(true);
  });

  it('rotates solids 90 degrees and flips axes while keeping valid outward convex faces', () => {
    const box = createBoxSolid(20, [0, 0, 0], [128, 64, 32], 'dev/dev_concrete', 21);
    const rotatedZ = rotateSolid90(box, 'z');
    const rb = getSolidBounds(rotatedZ);
    expect(Math.round(rb.size[0])).toBe(64);
    expect(Math.round(rb.size[1])).toBe(128);
    expect(Math.round(rb.size[2])).toBe(32);
    expect(buildSolidFaces(rotatedZ, 256)).toHaveLength(6);

    const flippedX = flipSolidAxis(box, 'x');
    const fb = getSolidBounds(flippedX);
    expect(Math.round(fb.size[0])).toBe(128);
    expect(buildSolidFaces(flippedX, 256)).toHaveLength(6);
  });

  it('clips convex solids into front, back, or both valid halves', () => {
    const box = createBoxSolid(30, [0, 0, 0], [128, 64, 64], 'dev/dev_brick', 31);
    const both = clipSolidByWorldPlane(box, [64, 0, 0], [1, 0, 0], 'both', 'dev/dev_measuregeneric01b', 100);
    expect(both.solids).toHaveLength(2);
    for (const part of both.solids) {
      expect(buildSolidFaces(part, 256).length).toBeGreaterThanOrEqual(6);
    }

    const frontOnly = clipSolidByWorldPlane(box, [64, 0, 0], [1, 0, 0], 'front', 'dev/dev_measuregeneric01b', 200);
    expect(frontOnly.solids).toHaveLength(1);
    expect(Math.round(getSolidBounds(frontOnly.solids[0]).min[0])).toBe(64);

    const backOnly = clipSolidByWorldPlane(box, [64, 0, 0], [1, 0, 0], 'back', 'dev/dev_measuregeneric01b', 300);
    expect(backOnly.solids).toHaveLength(1);
    expect(Math.round(getSolidBounds(backOnly.solids[0]).max[0])).toBe(64);
  });

  it('generates multi-step stairs and convex curved arch brush assemblies', () => {
    const stairs = createStairsSolids(10, [0, 0, 0], [96, 160, 80], 5, 'dev/dev_concrete');
    expect(stairs.solids).toHaveLength(5);
    for (const step of stairs.solids) {
      expect(buildSolidFaces(step, 256)).toHaveLength(6);
    }

    const arch = createArchSolids(100, [-128, 0, 0], [128, 32, 128], 6, 24, 180, 'dev/dev_brick');
    expect(arch.solids).toHaveLength(6);
    for (const wedge of arch.solids) {
      expect(buildSolidFaces(wedge, 256).length).toBeGreaterThanOrEqual(5);
    }
  });

  it('justifies face UVs, extracts entity target links, checks map problems, and exports Wavefront OBJ', () => {
    const box = createBoxSolid(1, [0, 0, 0], [128, 128, 64], 'dev/dev_concrete', 2);
    const leftAligned = justifySideTexture(box, 2, 'left', 256, 256);
    const centered = justifySideTexture(box, 2, 'center', 256, 256);
    expect(leftAligned.sides[0].uaxis.offset).not.toBe(centered.sides[0].uaxis.offset);

    const starter = createStarterHammerMap();
    expect(checkMapProblems(starter)).toEqual([]);

    const brokenMap = {
      ...starter,
      solids: [
        ...starter.solids,
        { id: starter.solids[0].id, sides: starter.solids[0].sides.slice(0, 2) },
      ],
      entities: [
        ...starter.entities,
        { id: 801, classname: 'trigger_multiple', properties: { origin: '0 0 16', target: 'porta_a' } },
        { id: 802, classname: 'func_door', properties: { origin: '128 0 16', targetname: 'porta_a' } },
      ],
    };
    const links = extractEntityConnections(brokenMap);
    expect(links).toHaveLength(1);
    expect(links[0].label).toBe('porta_a');

    const problems = checkMapProblems(brokenMap);
    expect(problems.some((p) => p.title.includes('duplicado'))).toBe(true);
    expect(problems.some((p) => p.title.includes('degenerado'))).toBe(true);

    const obj = exportMapToObj(starter);
    expect(obj).toContain('# Exported from Valve Hammer Online');
    expect(obj).toContain('v ');
    expect(obj).toContain('f ');
  });
});
