/**
 * Source Engine VMF (Valve Map Format) parser, half-space convex brush geometry
 * builder, UV projector, serializer, demo map generator, map diagnostics,
 * and fast VBSP/VVIS/VRAD compile script generator.
 */

import { createZipArchive } from '../vtf/vtfCodec';
import type { HammerProjectFS } from './vpkReader';

export type Vec3 = [number, number, number];

export interface VmfAxis {
  x: number;
  y: number;
  z: number;
  offset: number;
  scale: number;
}

export interface VmfSide {
  id: number;
  plane: [Vec3, Vec3, Vec3];
  material: string;
  uaxis: VmfAxis;
  vaxis: VmfAxis;
  rotation: number;
  lightmapscale: number;
  smoothingGroups: number;
}

export interface VmfSolid {
  id: number;
  sides: VmfSide[];
  color?: string;
}

export interface VmfEntity {
  id: number;
  classname: string;
  properties: Record<string, string>;
  solids?: VmfSolid[];
}

export interface HammerMapDocument {
  mapName: string;
  mapVersion: number;
  worldProps: Record<string, string>;
  solids: VmfSolid[];
  entities: VmfEntity[];
  nextId: number;
}

export interface ClippedFace {
  sideId: number;
  material: string;
  vertices: Vec3[]; // Source space (X right, Y forward, Z up)
  uvs: Array<[number, number]>;
  normal: Vec3;
}

export interface HammerDiagnostic {
  severity: 'error' | 'warn' | 'ok';
  title: string;
  detail: string;
}

export type CompilePreset = 'fast' | 'normal' | 'entities' | 'final-hdr';

export interface CompileOptions {
  preset: CompilePreset;
  gameDir: string;
  sdkBinDir: string;
  threads: number;
  runGameAfter: boolean;
  copyToMaps: boolean;
}

// --- Coordinate Conversion ---
// Source Engine: X right, Y forward (North), Z up
// Three.js:      X right, Y up, Z backward (South)
export function sourceToThree(v: Vec3): Vec3 {
  return [v[0], v[2], -v[1]];
}

export function threeToSource(v: Vec3): Vec3 {
  return [v[0], -v[2], v[1]];
}

// --- Vector Math ---
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const normalize = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 1e-8 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};

// --- Plane & Convex Brush Clipping ---
interface PlaneEq {
  normal: Vec3; // pointing OUTWARD (consistent with Source VMF winding)
  dist: number; // dot(normal, p) = dist
}

function planeFromPoints(p1: Vec3, p2: Vec3, p3: Vec3): PlaneEq {
  // Source VMF plane points are clockwise when viewed from outside:
  // (p2 - p1) x (p3 - p1) points INWARD, so (p3 - p1) x (p2 - p1) points OUTWARD.
  const n = normalize(cross(sub(p3, p1), sub(p2, p1)));
  return { normal: n, dist: dot(n, p1) };
}

function makeInitialQuad(plane: PlaneEq, halfSize = 16384): Vec3[] {
  const n = plane.normal;
  const ref: Vec3 = Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const tangentU = normalize(cross(ref, n));
  const tangentV = normalize(cross(n, tangentU));
  const center = mul(n, plane.dist);

  return [
    add(add(center, mul(tangentU, -halfSize)), mul(tangentV, -halfSize)),
    add(add(center, mul(tangentU, halfSize)), mul(tangentV, -halfSize)),
    add(add(center, mul(tangentU, halfSize)), mul(tangentV, halfSize)),
    add(add(center, mul(tangentU, -halfSize)), mul(tangentV, halfSize)),
  ];
}

function clipPolygonByPlane(poly: Vec3[], plane: PlaneEq, eps = 0.01): Vec3[] {
  if (poly.length === 0) return [];
  const out: Vec3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const next = poly[(i + 1) % poly.length];
    const dCur = dot(plane.normal, cur) - plane.dist;
    const dNext = dot(plane.normal, next) - plane.dist;
    const curIn = dCur <= eps;
    const nextIn = dNext <= eps;

    if (curIn) {
      out.push(cur);
    }
    if ((curIn && !nextIn) || (!curIn && nextIn)) {
      const denom = dCur - dNext;
      if (Math.abs(denom) > 1e-8) {
        const t = dCur / denom;
        out.push([
          cur[0] + (next[0] - cur[0]) * t,
          cur[1] + (next[1] - cur[1]) * t,
          cur[2] + (next[2] - cur[2]) * t,
        ]);
      }
    }
  }
  return out;
}

export function buildSolidFaces(solid: VmfSolid, textureSize = 512): ClippedFace[] {
  const planes = solid.sides.map((s) => planeFromPoints(s.plane[0], s.plane[1], s.plane[2]));
  const faces: ClippedFace[] = [];

  for (let i = 0; i < solid.sides.length; i++) {
    const side = solid.sides[i];
    const plane = planes[i];
    if (len(plane.normal) < 0.5) continue;

    let poly = makeInitialQuad(plane, 16384);
    for (let j = 0; j < planes.length; j++) {
      if (i === j) continue;
      poly = clipPolygonByPlane(poly, planes[j], 0.05);
      if (poly.length < 3) break;
    }

    if (poly.length < 3) continue;

    // Ensure outward CCW winding relative to plane.normal
    const e1 = sub(poly[1], poly[0]);
    const e2 = sub(poly[2], poly[0]);
    if (dot(cross(e1, e2), plane.normal) < 0) {
      poly.reverse();
    }

    const uScale = side.uaxis.scale || 0.25;
    const vScale = side.vaxis.scale || 0.25;
    const texDim = Math.max(16, textureSize);
    const uvs: Array<[number, number]> = poly.map((v) => {
      const uRaw = v[0] * side.uaxis.x + v[1] * side.uaxis.y + v[2] * side.uaxis.z;
      const vRaw = v[0] * side.vaxis.x + v[1] * side.vaxis.y + v[2] * side.vaxis.z;
      return [
        (uRaw / uScale + side.uaxis.offset) / texDim,
        -((vRaw / vScale + side.vaxis.offset) / texDim),
      ];
    });

    faces.push({
      sideId: side.id,
      material: side.material,
      vertices: poly,
      uvs,
      normal: plane.normal,
    });
  }

  return faces;
}

export function getSolidBounds(solid: VmfSolid): { min: Vec3; max: Vec3; center: Vec3; size: Vec3 } {
  const faces = buildSolidFaces(solid);
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;

  for (const f of faces) {
    for (const v of f.vertices) {
      if (v[0] < minX) minX = v[0];
      if (v[1] < minY) minY = v[1];
      if (v[2] < minZ) minZ = v[2];
      if (v[0] > maxX) maxX = v[0];
      if (v[1] > maxY) maxY = v[1];
      if (v[2] > maxZ) maxZ = v[2];
    }
  }

  if (!Number.isFinite(minX)) {
    return {
      min: [0, 0, 0],
      max: [64, 64, 64],
      center: [32, 32, 32],
      size: [64, 64, 64],
    };
  }

  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
    size: [maxX - minX, maxY - minY, maxZ - minZ],
  };
}

export function translateSolid(solid: VmfSolid, delta: Vec3): VmfSolid {
  return {
    ...solid,
    sides: solid.sides.map((s) => ({
      ...s,
      plane: [
        add(s.plane[0], delta),
        add(s.plane[1], delta),
        add(s.plane[2], delta),
      ] as [Vec3, Vec3, Vec3],
    })),
  };
}

export function createBoxSolid(
  id: number,
  min: Vec3,
  max: Vec3,
  material = 'dev/dev_measuregeneric01b',
  startSideId = 1
): VmfSolid {
  const [x1, y1, z1] = [Math.min(min[0], max[0]), Math.min(min[1], max[1]), Math.min(min[2], max[2])];
  const [x2, y2, z2] = [Math.max(min[0], max[0]), Math.max(min[1], max[1]), Math.max(min[2], max[2])];

  const makeSide = (
    sideId: number,
    plane: [Vec3, Vec3, Vec3],
    u: VmfAxis,
    v: VmfAxis
  ): VmfSide => ({
    id: sideId,
    plane,
    material,
    uaxis: u,
    vaxis: v,
    rotation: 0,
    lightmapscale: 16,
    smoothingGroups: 0,
  });

  // 6 outward-oriented faces matching Valve Hammer box convention
  return {
    id,
    sides: [
      // Top (+Z)
      makeSide(
        startSideId,
        [[x1, y2, z2], [x2, y2, z2], [x2, y1, z2]],
        { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: -1, z: 0, offset: 0, scale: 0.25 }
      ),
      // Bottom (-Z)
      makeSide(
        startSideId + 1,
        [[x1, y1, z1], [x2, y1, z1], [x2, y2, z1]],
        { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: -1, z: 0, offset: 0, scale: 0.25 }
      ),
      // Left (-X)
      makeSide(
        startSideId + 2,
        [[x1, y2, z2], [x1, y1, z2], [x1, y1, z1]],
        { x: 0, y: 1, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }
      ),
      // Right (+X)
      makeSide(
        startSideId + 3,
        [[x2, y2, z1], [x2, y1, z1], [x2, y1, z2]],
        { x: 0, y: 1, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }
      ),
      // Front/North (+Y)
      makeSide(
        startSideId + 4,
        [[x2, y2, z2], [x1, y2, z2], [x1, y2, z1]],
        { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }
      ),
      // Back/South (-Y)
      makeSide(
        startSideId + 5,
        [[x2, y1, z1], [x1, y1, z1], [x1, y1, z2]],
        { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }
      ),
    ],
  };
}

export function createRampSolid(
  id: number,
  min: Vec3,
  max: Vec3,
  material = 'dev/dev_concrete',
  startSideId = 1
): VmfSolid {
  const [x1, y1, z1] = min;
  const [x2, y2, z2] = max;
  const makeSide = (
    sideId: number,
    plane: [Vec3, Vec3, Vec3],
    u: VmfAxis,
    v: VmfAxis
  ): VmfSide => ({
    id: sideId,
    plane,
    material,
    uaxis: u,
    vaxis: v,
    rotation: 0,
    lightmapscale: 16,
    smoothingGroups: 0,
  });

  return {
    id,
    sides: [
      // Bottom (-Z)
      makeSide(
        startSideId,
        [[x1, y1, z1], [x2, y1, z1], [x2, y2, z1]],
        { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: -1, z: 0, offset: 0, scale: 0.25 }
      ),
      // Slope (+Y rising to z2 at y1)
      makeSide(
        startSideId + 1,
        [[x2, y1, z2], [x1, y1, z2], [x1, y2, z1]],
        { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: -1, z: 0, offset: 0, scale: 0.25 }
      ),
      // Back (-Y vertical face)
      makeSide(
        startSideId + 2,
        [[x2, y1, z1], [x1, y1, z1], [x1, y1, z2]],
        { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }
      ),
      // Left (-X)
      makeSide(
        startSideId + 3,
        [[x1, y1, z2], [x1, y1, z1], [x1, y2, z1]],
        { x: 0, y: 1, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }
      ),
      // Right (+X)
      makeSide(
        startSideId + 4,
        [[x2, y2, z1], [x2, y1, z1], [x2, y1, z2]],
        { x: 0, y: 1, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }
      ),
    ],
  };
}

// --- VMF Tokenizer & Parser ---
interface VmfNode {
  name: string;
  props: Array<[string, string]>;
  children: VmfNode[];
}

function tokenizeVmf(source: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    if (ch <= ' ') {
      i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '{' || ch === '}') {
      tokens.push(ch);
      i++;
      continue;
    }
    if (ch === '"') {
      i++;
      let s = '';
      while (i < n && source[i] !== '"') {
        s += source[i++];
      }
      i++; // closing quote
      tokens.push(s);
      continue;
    }
    let s = '';
    while (i < n && source[i] > ' ' && source[i] !== '{' && source[i] !== '}') {
      s += source[i++];
    }
    tokens.push(s);
  }
  return tokens;
}

function parseVmfNodes(tokens: string[]): VmfNode[] {
  let pos = 0;
  const parseBlock = (name: string): VmfNode => {
    const node: VmfNode = { name: name.toLowerCase(), props: [], children: [] };
    if (tokens[pos] === '{') pos++;
    while (pos < tokens.length) {
      const tok = tokens[pos++];
      if (tok === '}') break;
      if (tokens[pos] === '{') {
        node.children.push(parseBlock(tok));
      } else {
        const val = tokens[pos++] ?? '';
        node.props.push([tok, val]);
      }
    }
    return node;
  };

  const roots: VmfNode[] = [];
  while (pos < tokens.length) {
    const tok = tokens[pos++];
    if (tok === '{' || tok === '}') continue;
    if (tokens[pos] === '{') {
      roots.push(parseBlock(tok));
    }
  }
  return roots;
}

function parsePlaneString(raw: string): [Vec3, Vec3, Vec3] | null {
  const matches = Array.from(raw.matchAll(/\(([^)]+)\)/g));
  if (matches.length < 3) return null;
  const pts: Vec3[] = [];
  for (let i = 0; i < 3; i++) {
    const nums = matches[i][1].trim().split(/\s+/).map(Number);
    if (nums.length < 3 || nums.some((v) => !Number.isFinite(v))) return null;
    pts.push([nums[0], nums[1], nums[2]]);
  }
  return [pts[0], pts[1], pts[2]];
}

function parseAxisString(raw: string, fallback: VmfAxis): VmfAxis {
  const m = raw.match(/\[([^\]]+)\]\s*([-+]?\d*\.?\d+(?:e[-+]?\d+)?)/i);
  if (!m) return fallback;
  const nums = m[1].trim().split(/\s+/).map(Number);
  if (nums.length < 4 || nums.some((v) => !Number.isFinite(v))) return fallback;
  const scale = Number(m[2]);
  return {
    x: nums[0],
    y: nums[1],
    z: nums[2],
    offset: nums[3],
    scale: Number.isFinite(scale) && Math.abs(scale) > 1e-6 ? scale : 0.25,
  };
}

function nodeToSolid(node: VmfNode, nextId: () => number): VmfSolid | null {
  const props = new Map(node.props.map(([k, v]) => [k.toLowerCase(), v]));
  const id = Number(props.get('id')) || nextId();
  const sides: VmfSide[] = [];

  for (const child of node.children) {
    if (child.name !== 'side') continue;
    const sp = new Map(child.props.map(([k, v]) => [k.toLowerCase(), v]));
    const plane = parsePlaneString(sp.get('plane') || '');
    if (!plane) continue;
    sides.push({
      id: Number(sp.get('id')) || nextId(),
      plane,
      material: (sp.get('material') || 'dev/dev_measuregeneric01b').replace(/\\/g, '/'),
      uaxis: parseAxisString(sp.get('uaxis') || '', { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 }),
      vaxis: parseAxisString(sp.get('vaxis') || '', { x: 0, y: -1, z: 0, offset: 0, scale: 0.25 }),
      rotation: Number(sp.get('rotation')) || 0,
      lightmapscale: Number(sp.get('lightmapscale')) || 16,
      smoothingGroups: Number(sp.get('smoothing_groups')) || 0,
    });
  }

  if (sides.length < 4) return null;
  return { id, sides };
}

export function parseVmf(source: string, mapName = 'mapa.vmf'): HammerMapDocument {
  const roots = parseVmfNodes(tokenizeVmf(source));
  let maxId = 1;
  const allocId = () => ++maxId;

  const worldProps: Record<string, string> = {
    mapversion: '1',
    classname: 'worldspawn',
    skyname: 'sky_day01_01',
    detailmaterial: 'detail/detailsprites',
    detailvbsp: 'detail.vbsp',
    maxpropscreenwidth: '-1',
  };
  const solids: VmfSolid[] = [];
  const entities: VmfEntity[] = [];

  for (const root of roots) {
    if (root.name === 'world') {
      for (const [k, v] of root.props) {
        worldProps[k] = v;
        if (k.toLowerCase() === 'id') maxId = Math.max(maxId, Number(v) || 0);
      }
      for (const child of root.children) {
        if (child.name === 'solid') {
          const solid = nodeToSolid(child, allocId);
          if (solid) {
            maxId = Math.max(maxId, solid.id);
            solids.push(solid);
          }
        }
      }
    } else if (root.name === 'entity') {
      const properties: Record<string, string> = {};
      for (const [k, v] of root.props) {
        properties[k] = v;
      }
      const id = Number(properties.id) || allocId();
      maxId = Math.max(maxId, id);
      const entSolids: VmfSolid[] = [];
      for (const child of root.children) {
        if (child.name === 'solid') {
          const solid = nodeToSolid(child, allocId);
          if (solid) {
            maxId = Math.max(maxId, solid.id);
            entSolids.push(solid);
          }
        }
      }
      entities.push({
        id,
        classname: properties.classname || 'info_target',
        properties,
        solids: entSolids.length > 0 ? entSolids : undefined,
      });
    }
  }

  return {
    mapName: mapName.replace(/\.vmf$/i, ''),
    mapVersion: Number(worldProps.mapversion) || 1,
    worldProps,
    solids,
    entities,
    nextId: maxId + 1,
  };
}

export function parseVec3String(raw: string | undefined, fallback: Vec3 = [0, 0, 0]): Vec3 {
  if (!raw) return fallback;
  const nums = raw.trim().split(/\s+/).map(Number);
  if (nums.length < 3 || nums.some((n) => !Number.isFinite(n))) return fallback;
  return [nums[0], nums[1], nums[2]];
}

export function formatVec3(v: Vec3): string {
  const fmt = (n: number) => (Math.abs(n - Math.round(n)) < 0.01 ? String(Math.round(n)) : n.toFixed(2));
  return `${fmt(v[0])} ${fmt(v[1])} ${fmt(v[2])}`;
}

function serializeSolid(solid: VmfSolid, indent: string): string {
  const lines = [`${indent}solid`, `${indent}{`, `${indent}\t"id" "${solid.id}"`];
  for (const s of solid.sides) {
    const p = s.plane.map((pt) => `(${formatVec3(pt)})`).join(' ');
    const u = `[${s.uaxis.x} ${s.uaxis.y} ${s.uaxis.z} ${s.uaxis.offset}] ${s.uaxis.scale}`;
    const v = `[${s.vaxis.x} ${s.vaxis.y} ${s.vaxis.z} ${s.vaxis.offset}] ${s.vaxis.scale}`;
    lines.push(
      `${indent}\tside`,
      `${indent}\t{`,
      `${indent}\t\t"id" "${s.id}"`,
      `${indent}\t\t"plane" "${p}"`,
      `${indent}\t\t"material" "${s.material.toUpperCase()}"`,
      `${indent}\t\t"uaxis" "${u}"`,
      `${indent}\t\t"vaxis" "${v}"`,
      `${indent}\t\t"rotation" "${s.rotation}"`,
      `${indent}\t\t"lightmapscale" "${s.lightmapscale}"`,
      `${indent}\t\t"smoothing_groups" "${s.smoothingGroups}"`,
      `${indent}\t}`
    );
  }
  lines.push(`${indent}}`);
  return lines.join('\n');
}

export function serializeVmf(doc: HammerMapDocument): string {
  const lines: string[] = [
    'versioninfo',
    '{',
    '\t"editorversion" "400"',
    '\t"editorbuild" "9600"',
    `\t"mapversion" "${doc.mapVersion}"`,
    '\t"formatversion" "100"',
    '\t"prefab" "0"',
    '}',
    'world',
    '{',
    '\t"id" "1"',
  ];

  for (const [k, v] of Object.entries(doc.worldProps)) {
    if (k.toLowerCase() === 'id') continue;
    lines.push(`\t"${k}" "${v}"`);
  }

  for (const solid of doc.solids) {
    lines.push(serializeSolid(solid, '\t'));
  }
  lines.push('}');

  for (const ent of doc.entities) {
    lines.push('entity', '{', `\t"id" "${ent.id}"`);
    for (const [k, v] of Object.entries(ent.properties)) {
      if (k.toLowerCase() === 'id' || k.toLowerCase() === 'classname') continue;
      lines.push(`\t"${k}" "${v}"`);
    }
    lines.push(`\t"classname" "${ent.classname}"`);
    if (ent.solids) {
      for (const s of ent.solids) {
        lines.push(serializeSolid(s, '\t'));
      }
    }
    lines.push('}');
  }

  lines.push(
    'cameras',
    '{',
    '\t"activecamera" "0"',
    '\tcamera',
    '\t{',
    '\t\t"position" "[512 -512 280]"',
    '\t\t"look" "[0 0 64]"',
    '\t}',
    '}'
  );

  return lines.join('\n');
}

export function createStarterHammerMap(): HammerMapDocument {
  let id = 10;
  let sideId = 100;
  const nextSolid = (min: Vec3, max: Vec3, mat: string) => {
    const s = createBoxSolid(id++, min, max, mat, sideId);
    sideId += 6;
    return s;
  };

  const solids: VmfSolid[] = [
    // Floor slab
    nextSolid([-512, -512, -32], [512, 512, 0], 'dev/dev_concrete'),
    // North brick wall
    nextSolid([-512, 480, 0], [512, 512, 256], 'dev/dev_brick'),
    // West concrete wall
    nextSolid([-512, -480, 0], [-480, 480, 256], 'dev/dev_measurewall01a'),
    // East low retaining wall
    nextSolid([480, -480, 0], [512, 480, 128], 'dev/dev_measurewall01a'),
    // Raised platform
    nextSolid([-480, 160, 0], [160, 480, 96], 'dev/dev_measuregeneric01b'),
    // Ramp leading up to platform
    (() => {
      const r = createRampSolid(id++, [-224, -32, 0], [-64, 160, 96], 'dev/dev_concrete', sideId);
      sideId += 6;
      return r;
    })(),
    // Industrial crates
    nextSolid([160, -160, 0], [240, -80, 80], 'dev/dev_crate'),
    nextSolid([248, -140, 0], [312, -76, 64], 'dev/dev_crate'),
    nextSolid([180, -150, 80], [236, -94, 136], 'dev/dev_crate'),
    // Steel pillar
    nextSolid([256, 224, 0], [320, 288, 256], 'dev/dev_metal'),
  ];

  const entities: VmfEntity[] = [
    {
      id: id++,
      classname: 'info_player_start',
      properties: { origin: '-160 -280 8', angles: '0 90 0' },
    },
    {
      id: id++,
      classname: 'light_environment',
      properties: {
        origin: '0 0 360',
        angles: '-45 215 0',
        _light: '255 244 220 420',
        _ambient: '140 165 205 160',
      },
    },
    {
      id: id++,
      classname: 'light',
      properties: { origin: '-160 320 200', _light: '255 218 158 260' },
    },
    {
      id: id++,
      classname: 'prop_static',
      properties: {
        origin: '32 320 96',
        angles: '0 225 0',
        model: 'models/props_c17/oildrum001.mdl',
        solid: '6',
      },
    },
    {
      id: id++,
      classname: 'env_cubemap',
      properties: { origin: '0 0 64' },
    },
  ];

  return {
    mapName: 'de_studio_demo',
    mapVersion: 1,
    worldProps: {
      mapversion: '1',
      classname: 'worldspawn',
      skyname: 'sky_day01_01',
      detailmaterial: 'detail/detailsprites',
      detailvbsp: 'detail.vbsp',
      maxpropscreenwidth: '-1',
    },
    solids,
    entities,
    nextId: id + 10,
  };
}

export function collectUsedMaterials(doc: HammerMapDocument): string[] {
  const set = new Set<string>();
  for (const s of doc.solids) {
    for (const side of s.sides) {
      set.add(side.material.toLowerCase());
    }
  }
  for (const e of doc.entities) {
    if (e.solids) {
      for (const s of e.solids) {
        for (const side of s.sides) {
          set.add(side.material.toLowerCase());
        }
      }
    }
  }
  return Array.from(set).sort();
}

export function runHammerDiagnostics(
  doc: HammerMapDocument,
  fs: HammerProjectFS
): HammerDiagnostic[] {
  const issues: HammerDiagnostic[] = [];

  if (doc.solids.length === 0) {
    issues.push({
      severity: 'error',
      title: 'Mapa sem sólidos (brushes)',
      detail: 'Adicione ao menos um bloco sólido para gerar geometria compilável.',
    });
  } else {
    issues.push({
      severity: 'ok',
      title: `${doc.solids.length} sólido(s) carregado(s)`,
      detail: 'Geometria convexa validada e pronta para exportação VMF.',
    });
  }

  const hasPlayerSpawn = doc.entities.some((e) =>
    ['info_player_start', 'info_player_terrorist', 'info_player_counterterrorist'].includes(
      e.classname.toLowerCase()
    )
  );
  if (!hasPlayerSpawn) {
    issues.push({
      severity: 'warn',
      title: 'Sem ponto de spawn do jogador',
      detail: 'Adicione uma entidade info_player_start para evitar erros ao testar o mapa.',
    });
  }

  const hasLight = doc.entities.some((e) =>
    e.classname.toLowerCase().startsWith('light')
  );
  if (!hasLight) {
    issues.push({
      severity: 'warn',
      title: 'Sem fontes de iluminação',
      detail: 'Adicione light ou light_environment para habilitar o VRAD.',
    });
  }

  const usedMats = collectUsedMaterials(doc);
  const BUILTIN = new Set([
    'dev/dev_measuregeneric01b',
    'dev/dev_measurewall01a',
    'dev/dev_concrete',
    'dev/dev_brick',
    'dev/dev_crate',
    'dev/dev_metal',
    'tools/toolsnodraw',
    'tools/toolsskybox',
    'tools/toolstrigger',
    'tools/toolsclip',
  ]);
  const missingMats = usedMats.filter(
    (m) => !BUILTIN.has(m) && !fs.findMaterialVmt(m) && !fs.findTextureEntry(m)
  );
  if (missingMats.length > 0) {
    issues.push({
      severity: 'warn',
      title: `${missingMats.length} textura(s) não localizada(s) no projeto/VPK`,
      detail: `Exemplos: ${missingMats.slice(0, 4).join(', ')}. Abra o VPK ou a pasta raiz do projeto para visualizá-las.`,
    });
  }

  const missingModels = doc.entities
    .filter((e) => e.properties.model)
    .map((e) => e.properties.model)
    .filter((m) => !fs.getEntry(m) && !fs.getEntry(`models/${m}`));

  if (missingModels.length > 0) {
    issues.push({
      severity: 'warn',
      title: `${missingModels.length} modelo(s) .mdl externo(s) não montado(s)`,
      detail: `Exemplos: ${missingModels.slice(0, 3).join(', ')}. Abra a pasta "models/" ou o VPK para exibir dimensões reais.`,
    });
  }

  return issues;
}

export function generateCompileScripts(
  mapName: string,
  opts: CompileOptions
): { bat: string; sh: string } {
  const safeName = mapName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'mapa';
  const threads = Math.max(1, Math.min(32, Math.round(opts.threads || 4)));

  const vbspArgs = opts.preset === 'entities' ? `-onlyents` : ``;
  const vvisArgs = opts.preset === 'fast' ? `-fast` : opts.preset === 'entities' ? `` : ``;
  const vradArgs =
    opts.preset === 'fast'
      ? `-fast -both`
      : opts.preset === 'final-hdr'
        ? `-both -final -StaticPropPolys -TextureShadows`
        : opts.preset === 'entities'
          ? ``
          : `-both`;

  const batLines = [
    '@echo off',
    `REM Script de compilacao gerado pelo Hammer Online (Wazzima Desktop)`,
    `set "BIN=${opts.sdkBinDir}"`,
    `set "GAME=${opts.gameDir}"`,
    `set "MAP=${safeName}"`,
    `echo [1/3] Compilando VBSP (%MAP%)...`,
    `"%BIN%\\vbsp.exe" -game "%GAME%" ${vbspArgs} "%MAP%.vmf" || exit /b 1`,
  ];
  if (opts.preset !== 'entities') {
    batLines.push(
      `echo [2/3] Calculando visibilidade VVIS...`,
      `"%BIN%\\vvis.exe" -game "%GAME%" -threads ${threads} ${vvisArgs} "%MAP%.bsp" || exit /b 1`,
      `echo [3/3] Calculando iluminacao VRAD...`,
      `"%BIN%\\vrad.exe" -game "%GAME%" -threads ${threads} ${vradArgs} "%MAP%.bsp" || exit /b 1`
    );
  }
  if (opts.copyToMaps) {
    batLines.push(`copy /Y "%MAP%.bsp" "%GAME%\\maps\\%MAP%.bsp"`);
  }
  if (opts.runGameAfter) {
    batLines.push(`echo Iniciando jogo...`, `"%BIN%\\hl2.exe" -game "%GAME%" -dev +map "%MAP%"`);
  }
  batLines.push(`echo Compilacao concluida!`);

  const shLines = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `BIN="${opts.sdkBinDir}"`,
    `GAME="${opts.gameDir}"`,
    `MAP="${safeName}"`,
    `echo "[1/3] Compilando VBSP ($MAP)..."`,
    `"$BIN/vbsp" -game "$GAME" ${vbspArgs} "$MAP.vmf"`,
  ];
  if (opts.preset !== 'entities') {
    shLines.push(
      `echo "[2/3] Calculando visibilidade VVIS..."`,
      `"$BIN/vvis" -game "$GAME" -threads ${threads} ${vvisArgs} "$MAP.bsp"`,
      `echo "[3/3] Calculando iluminacao VRAD..."`,
      `"$BIN/vrad" -game "$GAME" -threads ${threads} ${vradArgs} "$MAP.bsp"`
    );
  }
  if (opts.copyToMaps) {
    shLines.push(`cp -f "$MAP.bsp" "$GAME/maps/$MAP.bsp"`);
  }
  shLines.push(`echo "Compilacao concluida!"`);

  return {
    bat: batLines.join('\r\n'),
    sh: shLines.join('\n'),
  };
}

export function buildCompileBundleZip(doc: HammerMapDocument, opts: CompileOptions): Uint8Array {
  const safeName = doc.mapName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'mapa';
  const vmfText = serializeVmf(doc);
  const scripts = generateCompileScripts(safeName, opts);
  const enc = new TextEncoder();

  return createZipArchive([
    { name: `${safeName}.vmf`, data: enc.encode(vmfText) },
    { name: `compile_${safeName}.bat`, data: enc.encode(scripts.bat) },
    { name: `compile_${safeName}.sh`, data: enc.encode(scripts.sh) },
  ]);
}

// ============================================================
// Advanced Hammer Geometry, UV, VisGroup & Analysis Helpers
// ============================================================

export type BrushShape = 'box' | 'ramp' | 'cylinder8' | 'cylinder12' | 'cylinder16';

export interface VisGroupFlags {
  world: boolean;
  brushEntities: boolean;
  props: boolean;
  lights: boolean;
  spawns: boolean;
  nodraw: boolean;
  clip: boolean;
  trigger: boolean;
  skybox: boolean;
}

export const DEFAULT_VISGROUPS: VisGroupFlags = {
  world: true,
  brushEntities: true,
  props: true,
  lights: true,
  spawns: true,
  nodraw: true,
  clip: true,
  trigger: true,
  skybox: true,
};

export interface HammerMapStats {
  worldSolids: number;
  brushEntities: number;
  pointEntities: number;
  totalFaces: number;
  uniqueMaterials: number;
  lightCount: number;
  propCount: number;
  boundsMin: Vec3;
  boundsMax: Vec3;
  boundsSize: Vec3;
  estimatedLightmapMB: number;
}

export function isMaterialVisible(material: string, vis: VisGroupFlags): boolean {
  const m = material.toLowerCase();
  if (!vis.nodraw && m.includes('toolsnodraw')) return false;
  if (!vis.clip && (m.includes('toolsclip') || m.includes('toolsplayerclip'))) return false;
  if (!vis.trigger && m.includes('toolstrigger')) return false;
  if (!vis.skybox && m.includes('toolsskybox')) return false;
  return true;
}

export function isEntityVisible(entity: VmfEntity, vis: VisGroupFlags): boolean {
  if (entity.solids && entity.solids.length > 0) {
    return vis.brushEntities;
  }
  const cls = entity.classname.toLowerCase();
  if (cls.startsWith('prop_')) return vis.props;
  if (cls.startsWith('light')) return vis.lights;
  if (cls.startsWith('info_player_')) return vis.spawns;
  return true;
}

export function cloneSolidWithNewIds(solid: VmfSolid, startId: number): { solid: VmfSolid; nextId: number } {
  let next = startId;
  const newId = next++;
  const sides: VmfSide[] = solid.sides.map((s) => ({
    ...s,
    id: next++,
    plane: [
      [...s.plane[0]] as Vec3,
      [...s.plane[1]] as Vec3,
      [...s.plane[2]] as Vec3,
    ],
    uaxis: { ...s.uaxis },
    vaxis: { ...s.vaxis },
  }));
  return { solid: { ...solid, id: newId, sides }, nextId: next };
}

export function cloneEntityWithNewIds(entity: VmfEntity, startId: number): { entity: VmfEntity; nextId: number } {
  let next = startId;
  const id = next++;
  const clonedSolids = entity.solids?.map((s) => {
    const res = cloneSolidWithNewIds(s, next);
    next = res.nextId;
    return res.solid;
  });
  return {
    entity: {
      id,
      classname: entity.classname,
      properties: { ...entity.properties },
      solids: clonedSolids,
    },
    nextId: next,
  };
}

/** Creates an N-sided vertical prism (cylinder approximation) compatible with convex BSP rules. */
export function createCylinderSolid(
  id: number,
  min: Vec3,
  max: Vec3,
  segments = 8,
  material = 'dev/dev_concrete',
  startSideId = 1
): VmfSolid {
  const n = Math.max(5, Math.min(24, Math.round(segments)));
  const [x1, y1, z1] = [Math.min(min[0], max[0]), Math.min(min[1], max[1]), Math.min(min[2], max[2])];
  const [x2, y2, z2] = [Math.max(min[0], max[0]), Math.max(min[1], max[1]), Math.max(min[2], max[2])];
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const rx = Math.max(4, (x2 - x1) / 2);
  const ry = Math.max(4, (y2 - y1) / 2);

  const makeSide = (sideId: number, plane: [Vec3, Vec3, Vec3], u: VmfAxis, v: VmfAxis): VmfSide => ({
    id: sideId,
    plane,
    material,
    uaxis: u,
    vaxis: v,
    rotation: 0,
    lightmapscale: 16,
    smoothingGroups: 0,
  });

  const sides: VmfSide[] = [];
  let sid = startSideId;

  // Top (+Z)
  sides.push(
    makeSide(
      sid++,
      [[x1, y2, z2], [x2, y2, z2], [x2, y1, z2]],
      { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 },
      { x: 0, y: -1, z: 0, offset: 0, scale: 0.25 }
    )
  );
  // Bottom (-Z)
  sides.push(
    makeSide(
      sid++,
      [[x1, y1, z1], [x2, y1, z1], [x2, y2, z1]],
      { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 },
      { x: 0, y: -1, z: 0, offset: 0, scale: 0.25 }
    )
  );

  // Side walls (clockwise when viewed from outside for outward normals)
  for (let i = 0; i < n; i++) {
    const a1 = (i / n) * Math.PI * 2;
    const a2 = ((i + 1) / n) * Math.PI * 2;
    const p1x = cx + Math.cos(a1) * rx;
    const p1y = cy + Math.sin(a1) * ry;
    const p2x = cx + Math.cos(a2) * rx;
    const p2y = cy + Math.sin(a2) * ry;

    const tx = p2x - p1x;
    const ty = p2y - p1y;
    const tLen = Math.hypot(tx, ty) || 1;
    const ux = tx / tLen;
    const uy = ty / tLen;

    sides.push(
      makeSide(
        sid++,
        [[p1x, p1y, z2], [p2x, p2y, z2], [p2x, p2y, z1]],
        { x: ux, y: uy, z: 0, offset: 0, scale: 0.25 },
        { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }
      )
    );
  }

  return { id, sides };
}

export function createBrushByShape(
  shape: BrushShape,
  id: number,
  min: Vec3,
  max: Vec3,
  material: string,
  startSideId: number
): { solid: VmfSolid; nextId: number } {
  if (shape === 'ramp') {
    const solid = createRampSolid(id, min, max, material, startSideId);
    return { solid, nextId: startSideId + solid.sides.length + 1 };
  }
  if (shape === 'cylinder8' || shape === 'cylinder12' || shape === 'cylinder16') {
    const seg = shape === 'cylinder8' ? 8 : shape === 'cylinder12' ? 12 : 16;
    const solid = createCylinderSolid(id, min, max, seg, material, startSideId);
    return { solid, nextId: startSideId + solid.sides.length + 1 };
  }
  const solid = createBoxSolid(id, min, max, material, startSideId);
  return { solid, nextId: startSideId + solid.sides.length + 1 };
}

/** Resizes a solid proportionally by mapping its current AABB to newMin..newMax. */
export function setSolidBounds(solid: VmfSolid, newMin: Vec3, newMax: Vec3): VmfSolid {
  const cur = getSolidBounds(solid);
  const targetMin: Vec3 = [
    Math.min(newMin[0], newMax[0]),
    Math.min(newMin[1], newMax[1]),
    Math.min(newMin[2], newMax[2]),
  ];
  const targetMax: Vec3 = [
    Math.max(newMin[0], newMax[0]),
    Math.max(newMin[1], newMax[1]),
    Math.max(newMin[2], newMax[2]),
  ];

  const mapCoord = (val: number, axis: 0 | 1 | 2): number => {
    const span = cur.size[axis];
    if (Math.abs(span) < 1e-4) return targetMin[axis];
    const t = (val - cur.min[axis]) / span;
    return targetMin[axis] + t * (targetMax[axis] - targetMin[axis]);
  };

  return {
    ...solid,
    sides: solid.sides.map((s) => ({
      ...s,
      plane: s.plane.map((pt) => [
        mapCoord(pt[0], 0),
        mapCoord(pt[1], 1),
        mapCoord(pt[2], 2),
      ]) as [Vec3, Vec3, Vec3],
    })),
  };
}

/** Snaps all plane coordinates of a solid to the active grid step. */
export function snapSolidToGrid(solid: VmfSolid, gridSize: number): VmfSolid {
  const g = Math.max(1, gridSize);
  const s = (n: number) => Math.round(n / g) * g;
  return {
    ...solid,
    sides: solid.sides.map((side) => ({
      ...side,
      plane: side.plane.map((pt) => [s(pt[0]), s(pt[1]), s(pt[2])]) as [Vec3, Vec3, Vec3],
    })),
  };
}

/** Hammer "Make Hollow": replaces a box solid with 6 walls enclosing its interior. */
export function makeSolidHollow(
  solid: VmfSolid,
  wallThickness: number,
  startId: number
): { solids: VmfSolid[]; nextId: number } {
  const b = getSolidBounds(solid);
  const t = Math.max(1, Math.min(wallThickness, Math.min(b.size[0], b.size[1], b.size[2]) / 2 - 1));
  if (b.size[0] <= t * 2 || b.size[1] <= t * 2 || b.size[2] <= t * 2) {
    return { solids: [solid], nextId: startId };
  }
  const mat = solid.sides[0]?.material || 'dev/dev_measuregeneric01b';
  const [x1, y1, z1] = b.min;
  const [x2, y2, z2] = b.max;
  let next = startId;

  const box = (mn: Vec3, mx: Vec3) => {
    const s = createBoxSolid(next, mn, mx, mat, next + 1);
    next += 8;
    return s;
  };

  return {
    solids: [
      box([x1, y1, z1], [x2, y2, z1 + t]), // Floor
      box([x1, y1, z2 - t], [x2, y2, z2]), // Ceiling
      box([x1, y1, z1 + t], [x1 + t, y2, z2 - t]), // West
      box([x2 - t, y1, z1 + t], [x2, y2, z2 - t]), // East
      box([x1 + t, y1, z1 + t], [x2 - t, y1 + t, z2 - t]), // South
      box([x1 + t, y2 - t, z1 + t], [x2 - t, y2, z2 - t]), // North
    ],
    nextId: next,
  };
}

/** Updates UV shift/scale/rotation on a side or all sides of a solid. */
export function updateSideTextureTransform(
  side: VmfSide,
  patch: {
    uOffset?: number;
    vOffset?: number;
    uScale?: number;
    vScale?: number;
    rotation?: number;
    lightmapscale?: number;
  }
): VmfSide {
  let uaxis = { ...side.uaxis };
  let vaxis = { ...side.vaxis };

  if (patch.uOffset !== undefined && Number.isFinite(patch.uOffset)) uaxis.offset = patch.uOffset;
  if (patch.vOffset !== undefined && Number.isFinite(patch.vOffset)) vaxis.offset = patch.vOffset;
  if (patch.uScale !== undefined && Number.isFinite(patch.uScale) && Math.abs(patch.uScale) > 1e-4) {
    uaxis.scale = patch.uScale;
  }
  if (patch.vScale !== undefined && Number.isFinite(patch.vScale) && Math.abs(patch.vScale) > 1e-4) {
    vaxis.scale = patch.vScale;
  }

  let rotation = side.rotation;
  if (patch.rotation !== undefined && Number.isFinite(patch.rotation)) {
    const deltaDeg = patch.rotation - side.rotation;
    rotation = ((patch.rotation % 360) + 360) % 360;
    if (Math.abs(deltaDeg) > 1e-4) {
      // Rotate u/v tangent vectors around face normal
      const plane = planeFromPoints(side.plane[0], side.plane[1], side.plane[2]);
      const n = plane.normal;
      const rad = (deltaDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rotVec = (vec: Vec3): Vec3 => {
        const kDotV = dot(n, vec);
        const kCrossV = cross(n, vec);
        return [
          vec[0] * cos + kCrossV[0] * sin + n[0] * kDotV * (1 - cos),
          vec[1] * cos + kCrossV[1] * sin + n[1] * kDotV * (1 - cos),
          vec[2] * cos + kCrossV[2] * sin + n[2] * kDotV * (1 - cos),
        ];
      };
      const nu = rotVec([uaxis.x, uaxis.y, uaxis.z]);
      const nv = rotVec([vaxis.x, vaxis.y, vaxis.z]);
      uaxis = { ...uaxis, x: Number(nu[0].toFixed(4)), y: Number(nu[1].toFixed(4)), z: Number(nu[2].toFixed(4)) };
      vaxis = { ...vaxis, x: Number(nv[0].toFixed(4)), y: Number(nv[1].toFixed(4)), z: Number(nv[2].toFixed(4)) };
    }
  }

  return {
    ...side,
    uaxis,
    vaxis,
    rotation,
    lightmapscale:
      patch.lightmapscale !== undefined && Number.isFinite(patch.lightmapscale)
        ? Math.max(1, Math.min(256, Math.round(patch.lightmapscale)))
        : side.lightmapscale,
  };
}

/** Hammer "Fit" button: scales and shifts texture UVs so 1 tile covers the entire face. */
export function fitTextureToSolidFace(solid: VmfSolid, sideId: number, texWidth = 256, texHeight = 256): VmfSolid {
  const faces = buildSolidFaces(solid, 1);
  const face = faces.find((f) => f.sideId === sideId);
  if (!face || face.vertices.length < 3) return solid;

  return {
    ...solid,
    sides: solid.sides.map((side) => {
      if (side.id !== sideId) return side;
      let minU = Infinity;
      let maxU = -Infinity;
      let minV = Infinity;
      let maxV = -Infinity;
      for (const v of face.vertices) {
        const uProj = v[0] * side.uaxis.x + v[1] * side.uaxis.y + v[2] * side.uaxis.z;
        const vProj = v[0] * side.vaxis.x + v[1] * side.vaxis.y + v[2] * side.vaxis.z;
        if (uProj < minU) minU = uProj;
        if (uProj > maxU) maxU = uProj;
        if (vProj < minV) minV = vProj;
        if (vProj > maxV) maxV = vProj;
      }
      const spanU = Math.max(1, maxU - minU);
      const spanV = Math.max(1, maxV - minV);
      const uScale = Number((spanU / Math.max(16, texWidth)).toFixed(4));
      const vScale = Number((spanV / Math.max(16, texHeight)).toFixed(4));
      const uOffset = Number((-minU / uScale).toFixed(2));
      const vOffset = Number((-minV / vScale).toFixed(2));
      return {
        ...side,
        uaxis: { ...side.uaxis, scale: uScale, offset: uOffset },
        vaxis: { ...side.vaxis, scale: vScale, offset: vOffset },
      };
    }),
  };
}

/** Batch find-and-replace material name across all world & entity brushes. */
export function replaceMaterialInMap(
  doc: HammerMapDocument,
  fromMat: string,
  toMat: string
): { doc: HammerMapDocument; replacedFaces: number } {
  const fromNorm = fromMat.trim().toLowerCase().replace(/\\/g, '/');
  const toNorm = toMat.trim().toLowerCase().replace(/\\/g, '/');
  if (!fromNorm || !toNorm) return { doc, replacedFaces: 0 };

  let replacedFaces = 0;
  const mapSolid = (s: VmfSolid): VmfSolid => ({
    ...s,
    sides: s.sides.map((side) => {
      if (side.material.toLowerCase().replace(/\\/g, '/') === fromNorm) {
        replacedFaces++;
        return { ...side, material: toNorm };
      }
      return side;
    }),
  });

  return {
    doc: {
      ...doc,
      solids: doc.solids.map(mapSolid),
      entities: doc.entities.map((e) =>
        e.solids ? { ...e, solids: e.solids.map(mapSolid) } : e
      ),
    },
    replacedFaces,
  };
}

export function computeMapStats(doc: HammerMapDocument): HammerMapStats {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  let totalFaces = 0;
  let brushEntities = 0;
  let lightmapTexels = 0;

  const inspectSolid = (solid: VmfSolid) => {
    const b = getSolidBounds(solid);
    if (b.min[0] < minX) minX = b.min[0];
    if (b.min[1] < minY) minY = b.min[1];
    if (b.min[2] < minZ) minZ = b.min[2];
    if (b.max[0] > maxX) maxX = b.max[0];
    if (b.max[1] > maxY) maxY = b.max[1];
    if (b.max[2] > maxZ) maxZ = b.max[2];
    const faces = buildSolidFaces(solid, 512);
    totalFaces += faces.length;
    for (const f of faces) {
      const side = solid.sides.find((s) => s.id === f.sideId);
      const lms = Math.max(1, side?.lightmapscale || 16);
      // Rough face area via fan triangulation
      let area = 0;
      for (let i = 1; i < f.vertices.length - 1; i++) {
        area += len(cross(sub(f.vertices[i], f.vertices[0]), sub(f.vertices[i + 1], f.vertices[0]))) * 0.5;
      }
      lightmapTexels += area / (lms * lms);
    }
  };

  for (const s of doc.solids) inspectSolid(s);
  for (const e of doc.entities) {
    if (e.solids && e.solids.length > 0) {
      brushEntities++;
      for (const s of e.solids) inspectSolid(s);
    }
  }

  if (!Number.isFinite(minX)) {
    minX = minY = minZ = 0;
    maxX = maxY = maxZ = 0;
  }

  const lightCount = doc.entities.filter((e) => e.classname.toLowerCase().startsWith('light')).length;
  const propCount = doc.entities.filter((e) => e.classname.toLowerCase().startsWith('prop_')).length;

  return {
    worldSolids: doc.solids.length,
    brushEntities,
    pointEntities: doc.entities.length - brushEntities,
    totalFaces,
    uniqueMaterials: collectUsedMaterials(doc).length,
    lightCount,
    propCount,
    boundsMin: [minX, minY, minZ],
    boundsMax: [maxX, maxY, maxZ],
    boundsSize: [maxX - minX, maxY - minY, maxZ - minZ],
    estimatedLightmapMB: Number(((lightmapTexels * 4) / (1024 * 1024)).toFixed(2)),
  };
}

/** Checks for potential Source map leaks (e.g. entities outside world bbox or missing skybox). */
export function runEnhancedDiagnostics(doc: HammerMapDocument, fs: HammerProjectFS): HammerDiagnostic[] {
  const base = runHammerDiagnostics(doc, fs);
  const stats = computeMapStats(doc);

  if (doc.solids.length > 0) {
    const pad = 16;
    const outsideEntities = doc.entities.filter((e) => {
      if (e.solids && e.solids.length > 0) return false;
      const o = parseVec3String(e.properties.origin, [0, 0, 0]);
      return (
        o[0] < stats.boundsMin[0] - pad ||
        o[0] > stats.boundsMax[0] + pad ||
        o[1] < stats.boundsMin[1] - pad ||
        o[1] > stats.boundsMax[1] + pad ||
        o[2] < stats.boundsMin[2] - pad ||
        o[2] > stats.boundsMax[2] + 512
      );
    });
    if (outsideEntities.length > 0) {
      base.push({
        severity: 'error',
        title: `Possível leak: ${outsideEntities.length} entidade(s) fora do mapa`,
        detail: `Entidades fora dos limites dos brushes: ${outsideEntities.slice(0, 3).map((e) => e.classname).join(', ')}.`,
      });
    }

    const usedMats = collectUsedMaterials(doc);
    if (!usedMats.some((m) => m.includes('toolsskybox'))) {
      base.push({
        severity: 'warn',
        title: 'Sem brushes tools/toolsskybox',
        detail: 'Se o mapa for externo, feche-o com skybox para evitar leaks no VBSP.',
      });
    }
  }

  // Invalid / extreme coordinate check
  const hasExtremeCoords =
    Math.max(
      Math.abs(stats.boundsMin[0]),
      Math.abs(stats.boundsMin[1]),
      Math.abs(stats.boundsMin[2]),
      Math.abs(stats.boundsMax[0]),
      Math.abs(stats.boundsMax[1]),
      Math.abs(stats.boundsMax[2])
    ) > 16000;
  if (hasExtremeCoords) {
    base.push({
      severity: 'error',
      title: 'Geometria próxima ou fora do limite (±16384 u)',
      detail: 'Reduza ou centralize o mapa para evitar falhas no VBSP.',
    });
  }

  return base;
}

/** Parses Source _light "R G B [intensity]" string into hex color + scalar intensity. */
export function parseSourceLightColor(raw?: string): { colorHex: string; intensity: number } {
  if (!raw) return { colorHex: '#ffe4b5', intensity: 1.5 };
  const nums = raw.trim().split(/\s+/).map(Number).filter((n) => Number.isFinite(n));
  const r = Math.max(0, Math.min(255, Math.round(nums[0] ?? 255)));
  const g = Math.max(0, Math.min(255, Math.round(nums[1] ?? 228)));
  const b = Math.max(0, Math.min(255, Math.round(nums[2] ?? 181)));
  const rawInt = nums[3] ?? 250;
  const toHex = (c: number) => c.toString(16).padStart(2, '0');
  return {
    colorHex: `#${toHex(r)}${toHex(g)}${toHex(b)}`,
    intensity: Math.max(0.25, Math.min(6, rawInt / 160)),
  };
}

// ============================================================
// Wave 3 Pro Hammer Tools: Rotate, Flip, Clip, Stairs, Arch,
// UV Justify, Check for Problems (Alt+P), Cordon, OBJ Export
// ============================================================

export type TransformAxis = 'x' | 'y' | 'z';
export type ClipKeepMode = 'front' | 'back' | 'both';
export type UvJustifyMode = 'left' | 'right' | 'top' | 'bottom' | 'center';
export type ExtendedBrushShape = BrushShape | 'stairs' | 'arch';

export interface CordonBounds {
  enabled: boolean;
  min: Vec3;
  max: Vec3;
}

export interface EntityConnectionLink {
  fromId: number;
  toId: number;
  fromOrigin: Vec3;
  toOrigin: Vec3;
  label: string;
}

export interface MapProblemItem {
  severity: 'error' | 'warn';
  code: string;
  title: string;
  detail: string;
  solidId?: number;
  entityId?: number;
}

/** Rotates a solid 90 degrees clockwise around its own bounding-box center on axis X, Y, or Z. */
export function rotateSolid90(solid: VmfSolid, axis: TransformAxis): VmfSolid {
  const { center } = getSolidBounds(solid);
  const rotVec = (v: Vec3): Vec3 => {
    if (axis === 'z') return [v[1], -v[0], v[2]];
    if (axis === 'x') return [v[0], -v[2], v[1]];
    return [v[2], v[1], -v[0]];
  };
  const rotPt = (p: Vec3): Vec3 => {
    const rel: Vec3 = [p[0] - center[0], p[1] - center[1], p[2] - center[2]];
    const r = rotVec(rel);
    return [r[0] + center[0], r[1] + center[1], r[2] + center[2]];
  };

  return {
    ...solid,
    sides: solid.sides.map((side) => {
      const nu = rotVec([side.uaxis.x, side.uaxis.y, side.uaxis.z]);
      const nv = rotVec([side.vaxis.x, side.vaxis.y, side.vaxis.z]);
      return {
        ...side,
        plane: [rotPt(side.plane[0]), rotPt(side.plane[1]), rotPt(side.plane[2])] as [Vec3, Vec3, Vec3],
        uaxis: { ...side.uaxis, x: nu[0], y: nu[1], z: nu[2] },
        vaxis: { ...side.vaxis, x: nv[0], y: nv[1], z: nv[2] },
      };
    }),
  };
}

/** Mirrors a solid across its bounding-box center while preserving outward face winding. */
export function flipSolidAxis(solid: VmfSolid, axis: TransformAxis): VmfSolid {
  const { center } = getSolidBounds(solid);
  const flipPt = (p: Vec3): Vec3 => {
    if (axis === 'x') return [center[0] * 2 - p[0], p[1], p[2]];
    if (axis === 'y') return [p[0], center[1] * 2 - p[1], p[2]];
    return [p[0], p[1], center[2] * 2 - p[2]];
  };
  const flipDir = (v: Vec3): Vec3 => {
    if (axis === 'x') return [-v[0], v[1], v[2]];
    if (axis === 'y') return [v[0], -v[1], v[2]];
    return [v[0], v[1], -v[2]];
  };

  return {
    ...solid,
    sides: solid.sides.map((side) => {
      // Mirroring reverses handedness, so swap p1 and p3 to keep outward plane normals
      const p1 = flipPt(side.plane[2]);
      const p2 = flipPt(side.plane[1]);
      const p3 = flipPt(side.plane[0]);
      const nu = flipDir([side.uaxis.x, side.uaxis.y, side.uaxis.z]);
      const nv = flipDir([side.vaxis.x, side.vaxis.y, side.vaxis.z]);
      return {
        ...side,
        plane: [p1, p2, p3] as [Vec3, Vec3, Vec3],
        uaxis: { ...side.uaxis, x: nu[0], y: nu[1], z: nu[2] },
        vaxis: { ...side.vaxis, x: nv[0], y: nv[1], z: nv[2] },
      };
    }),
  };
}

function makeCapSideFromNormal(
  sideId: number,
  point: Vec3,
  outwardNormal: Vec3,
  material: string
): VmfSide {
  const n = normalize(outwardNormal);
  const ref: Vec3 = Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const uDir = normalize(cross(ref, n));
  const vDir = normalize(cross(n, uDir));
  // Clockwise when viewed from outside: (p2 - p1) x (p3 - p1) points inward (-n)
  const p1 = point;
  const p2 = add(point, mul(vDir, 64));
  const p3 = add(point, mul(uDir, 64));
  return {
    id: sideId,
    plane: [p1, p2, p3],
    material,
    uaxis: { x: Number(uDir[0].toFixed(4)), y: Number(uDir[1].toFixed(4)), z: Number(uDir[2].toFixed(4)), offset: 0, scale: 0.25 },
    vaxis: { x: Number(vDir[0].toFixed(4)), y: Number(vDir[1].toFixed(4)), z: Number(vDir[2].toFixed(4)), offset: 0, scale: 0.25 },
    rotation: 0,
    lightmapscale: 16,
    smoothingGroups: 0,
  };
}

/**
 * Hammer Clipping Tool: slices a convex solid by a world-space plane (point + normal).
 * Returns 0, 1, or 2 valid convex solids depending on `keep` mode and intersection.
 */
export function clipSolidByWorldPlane(
  solid: VmfSolid,
  planePoint: Vec3,
  planeNormal: Vec3,
  keep: ClipKeepMode,
  capMaterial: string,
  startId: number
): { solids: VmfSolid[]; nextId: number } {
  const n = normalize(planeNormal);
  if (len(n) < 0.5) return { solids: [solid], nextId: startId };

  // Check if plane actually cuts across the solid's vertices
  const faces = buildSolidFaces(solid, 256);
  let hasFront = false;
  let hasBack = false;
  const dPlane = dot(n, planePoint);
  for (const f of faces) {
    for (const v of f.vertices) {
      const dist = dot(n, v) - dPlane;
      if (dist > 0.5) hasFront = true;
      if (dist < -0.5) hasBack = true;
    }
  }
  if (!hasFront || !hasBack) {
    // Plane does not slice through the solid
    if (keep === 'front' && !hasFront) return { solids: [], nextId: startId };
    if (keep === 'back' && !hasBack) return { solids: [], nextId: startId };
    return { solids: [solid], nextId: startId };
  }

  let next = startId;
  const buildHalf = (outwardCapNormal: Vec3): VmfSolid | null => {
    const cloned = cloneSolidWithNewIds(solid, next);
    next = cloned.nextId;
    const cap = makeCapSideFromNormal(next++, planePoint, outwardCapNormal, capMaterial);
    const candidate: VmfSolid = {
      ...cloned.solid,
      sides: [...cloned.solid.sides, cap],
    };
    // Discard sides completely clipped away
    const keptFaces = new Set(buildSolidFaces(candidate, 256).map((f) => f.sideId));
    const prunedSides = candidate.sides.filter((s) => keptFaces.has(s.id));
    if (prunedSides.length < 4) return null;
    return { ...candidate, sides: prunedSides };
  };

  const results: VmfSolid[] = [];
  if (keep === 'back' || keep === 'both') {
    // Back half lies where dot(n, p) <= dPlane, so its cap outward normal is +n
    const back = buildHalf(n);
    if (back) results.push(back);
  }
  if (keep === 'front' || keep === 'both') {
    // Front half lies where dot(n, p) >= dPlane, so its cap outward normal is -n
    const front = buildHalf([-n[0], -n[1], -n[2]]);
    if (front) results.push(front);
  }
  return { solids: results.length > 0 ? results : [solid], nextId: next };
}

/** Generates a staircase composed of `steps` stacked solid brushes within min..max. */
export function createStairsSolids(
  startId: number,
  min: Vec3,
  max: Vec3,
  steps = 6,
  material = 'dev/dev_concrete'
): { solids: VmfSolid[]; nextId: number } {
  const count = Math.max(2, Math.min(24, Math.round(steps)));
  const [x1, y1, z1] = [Math.min(min[0], max[0]), Math.min(min[1], max[1]), Math.min(min[2], max[2])];
  const [x2, y2, z2] = [Math.max(min[0], max[0]), Math.max(min[1], max[1]), Math.max(min[2], max[2])];
  const spanY = Math.max(8, y2 - y1);
  const spanZ = Math.max(8, z2 - z1);
  const stepDepth = spanY / count;
  const stepHeight = spanZ / count;

  let next = startId;
  const solids: VmfSolid[] = [];
  for (let i = 0; i < count; i++) {
    const sy1 = Math.round(y1 + i * stepDepth);
    const sy2 = Math.round(i === count - 1 ? y2 : y1 + (i + 1) * stepDepth);
    const sz2 = Math.round(i === count - 1 ? z2 : z1 + (i + 1) * stepHeight);
    const solid = createBoxSolid(next, [x1, sy1, z1], [x2, sy2, sz2], material, next + 1);
    next += 8;
    solids.push(solid);
  }
  return { solids, nextId: next };
}

/** Generates a convex curved arch made of `segments` wedge brushes inside min..max. */
export function createArchSolids(
  startId: number,
  min: Vec3,
  max: Vec3,
  segments = 8,
  wallWidth = 24,
  arcDegrees = 180,
  material = 'dev/dev_brick'
): { solids: VmfSolid[]; nextId: number } {
  const count = Math.max(3, Math.min(24, Math.round(segments)));
  const [x1, y1, z1] = [Math.min(min[0], max[0]), Math.min(min[1], max[1]), Math.min(min[2], max[2])];
  const [x2, y2, z2] = [Math.max(min[0], max[0]), Math.max(min[1], max[1]), Math.max(min[2], max[2])];

  const cx = (x1 + x2) / 2;
  const outerRx = Math.max(24, (x2 - x1) / 2);
  const outerRz = Math.max(24, z2 - z1);
  const thickness = Math.max(4, Math.min(wallWidth, Math.min(outerRx, outerRz) - 8));
  const innerRx = Math.max(8, outerRx - thickness);
  const innerRz = Math.max(8, outerRz - thickness);
  const totalRad = (Math.max(30, Math.min(360, arcDegrees)) * Math.PI) / 180;
  const startAngle = Math.PI; // start left going up over top to right

  let next = startId;
  const solids: VmfSolid[] = [];
  const makeSide = (sideId: number, plane: [Vec3, Vec3, Vec3], u: VmfAxis, v: VmfAxis): VmfSide => ({
    id: sideId,
    plane,
    material,
    uaxis: u,
    vaxis: v,
    rotation: 0,
    lightmapscale: 16,
    smoothingGroups: 0,
  });

  for (let i = 0; i < count; i++) {
    const a0 = startAngle - (i / count) * totalRad;
    const a1 = startAngle - ((i + 1) / count) * totalRad;
    const pOut0: [number, number] = [cx + Math.cos(a0) * outerRx, z1 + Math.sin(a0) * outerRz];
    const pOut1: [number, number] = [cx + Math.cos(a1) * outerRx, z1 + Math.sin(a1) * outerRz];
    const pIn0: [number, number] = [cx + Math.cos(a0) * innerRx, z1 + Math.sin(a0) * innerRz];
    const pIn1: [number, number] = [cx + Math.cos(a1) * innerRx, z1 + Math.sin(a1) * innerRz];

    const midA = (a0 + a1) / 2;
    const midR = (outerRx + innerRx) / 2;
    const midRz = (outerRz + innerRz) / 2;
    const centroid: Vec3 = [
      cx + Math.cos(midA) * midR,
      (y1 + y2) / 2,
      z1 + Math.sin(midA) * midRz,
    ];
    // Valve Hammer convention: outward normal = cross(p2 - p0, p1 - p0)
    const orientPlane = (p0: Vec3, p1: Vec3, p2: Vec3): [Vec3, Vec3, Vec3] => {
      const e1 = sub(p2, p0);
      const e2 = sub(p1, p0);
      const outward = cross(e1, e2);
      const toFace = sub(p0, centroid);
      return dot(outward, toFace) >= 0 ? [p0, p1, p2] : [p0, p2, p1];
    };

    const id = next++;
    const sides: VmfSide[] = [
      // Back (-Y)
      makeSide(next++, orientPlane([pOut1[0], y1, pOut1[1]], [pOut0[0], y1, pOut0[1]], [pIn0[0], y1, pIn0[1]]),
        { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 }, { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }),
      // Front (+Y)
      makeSide(next++, orientPlane([pOut0[0], y2, pOut0[1]], [pOut1[0], y2, pOut1[1]], [pIn1[0], y2, pIn1[1]]),
        { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 }, { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }),
      // Outer rim
      makeSide(next++, orientPlane([pOut0[0], y1, pOut0[1]], [pOut1[0], y1, pOut1[1]], [pOut1[0], y2, pOut1[1]]),
        { x: 0, y: 1, z: 0, offset: 0, scale: 0.25 }, { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 }),
      // Inner rim
      makeSide(next++, orientPlane([pIn1[0], y1, pIn1[1]], [pIn0[0], y1, pIn0[1]], [pIn0[0], y2, pIn0[1]]),
        { x: 0, y: 1, z: 0, offset: 0, scale: 0.25 }, { x: 1, y: 0, z: 0, offset: 0, scale: 0.25 }),
      // Radial cap a0
      makeSide(next++, orientPlane([pIn0[0], y1, pIn0[1]], [pOut0[0], y1, pOut0[1]], [pOut0[0], y2, pOut0[1]]),
        { x: 0, y: 1, z: 0, offset: 0, scale: 0.25 }, { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }),
      // Radial cap a1
      makeSide(next++, orientPlane([pOut1[0], y1, pOut1[1]], [pIn1[0], y1, pIn1[1]], [pIn1[0], y2, pIn1[1]]),
        { x: 0, y: 1, z: 0, offset: 0, scale: 0.25 }, { x: 0, y: 0, z: -1, offset: 0, scale: 0.25 }),
    ];
    solids.push({ id, sides });
  }
  return { solids, nextId: next };
}

/** Hammer Face Edit Sheet Justify buttons (Left / Right / Top / Bottom / Center). */
export function justifySideTexture(
  solid: VmfSolid,
  sideId: number,
  align: UvJustifyMode,
  texWidth = 256,
  texHeight = 256
): VmfSolid {
  const faces = buildSolidFaces(solid, 1);
  const face = faces.find((f) => f.sideId === sideId);
  if (!face || face.vertices.length < 3) return solid;

  return {
    ...solid,
    sides: solid.sides.map((side) => {
      if (side.id !== sideId) return side;
      let minU = Infinity,
        maxU = -Infinity,
        minV = Infinity,
        maxV = -Infinity;
      for (const v of face.vertices) {
        const up = v[0] * side.uaxis.x + v[1] * side.uaxis.y + v[2] * side.uaxis.z;
        const vp = v[0] * side.vaxis.x + v[1] * side.vaxis.y + v[2] * side.vaxis.z;
        if (up < minU) minU = up;
        if (up > maxU) maxU = up;
        if (vp < minV) minV = vp;
        if (vp > maxV) maxV = vp;
      }
      const us = side.uaxis.scale || 0.25;
      const vs = side.vaxis.scale || 0.25;
      let uOff = side.uaxis.offset;
      let vOff = side.vaxis.offset;

      if (align === 'left') uOff = -minU / us;
      else if (align === 'right') uOff = texWidth - maxU / us;
      else if (align === 'top') vOff = -minV / vs;
      else if (align === 'bottom') vOff = texHeight - maxV / vs;
      else if (align === 'center') {
        uOff = texWidth / 2 - ((minU + maxU) / 2) / us;
        vOff = texHeight / 2 - ((minV + maxV) / 2) / vs;
      }

      return {
        ...side,
        uaxis: { ...side.uaxis, offset: Number(uOff.toFixed(2)) },
        vaxis: { ...side.vaxis, offset: Number(vOff.toFixed(2)) },
      };
    }),
  };
}

/** Extracts visual connection arrows between entities using `target` / `targetname` keys. */
export function extractEntityConnections(doc: HammerMapDocument): EntityConnectionLink[] {
  const byTargetName = new Map<string, VmfEntity[]>();
  for (const e of doc.entities) {
    const tn = e.properties.targetname?.trim().toLowerCase();
    if (!tn) continue;
    const list = byTargetName.get(tn) ?? [];
    list.push(e);
    byTargetName.set(tn, list);
  }
  const links: EntityConnectionLink[] = [];
  for (const src of doc.entities) {
    const target = src.properties.target?.trim().toLowerCase();
    if (!target) continue;
    const dests = byTargetName.get(target);
    if (!dests) continue;
    const fromOrigin = parseVec3String(src.properties.origin, [0, 0, 0]);
    for (const dst of dests) {
      if (dst.id === src.id) continue;
      links.push({
        fromId: src.id,
        toId: dst.id,
        fromOrigin,
        toOrigin: parseVec3String(dst.properties.origin, [0, 0, 0]),
        label: target,
      });
    }
  }
  return links;
}

/** Hammer Alt+P "Check for Problems": validates solids, IDs, planes, and entities. */
export function checkMapProblems(doc: HammerMapDocument): MapProblemItem[] {
  const problems: MapProblemItem[] = [];
  const seenSolidIds = new Set<number>();

  const checkSolid = (solid: VmfSolid) => {
    if (seenSolidIds.has(solid.id)) {
      problems.push({
        severity: 'error',
        code: 'DUP_ID',
        title: `ID de sólido duplicado (#${solid.id})`,
        detail: 'IDs duplicados podem causar corrupção no arquivo VMF.',
        solidId: solid.id,
      });
    }
    seenSolidIds.add(solid.id);

    const faces = buildSolidFaces(solid, 256);
    if (faces.length < 4) {
      problems.push({
        severity: 'error',
        code: 'INVALID_SOLID',
        title: `Sólido inválido ou degenerado (#${solid.id})`,
        detail: `Apenas ${faces.length} face(s) válida(s) gerada(s) (mínimo 4).`,
        solidId: solid.id,
      });
      return;
    }
    const b = getSolidBounds(solid);
    if (b.size[0] < 0.5 || b.size[1] < 0.5 || b.size[2] < 0.5) {
      problems.push({
        severity: 'warn',
        code: 'THIN_SOLID',
        title: `Sólido extremamente fino (#${solid.id})`,
        detail: `Dimensões: ${b.size.map((n) => n.toFixed(1)).join(' × ')} u.`,
        solidId: solid.id,
      });
    }
  };

  for (const s of doc.solids) checkSolid(s);
  for (const e of doc.entities) {
    if (e.solids) {
      if (e.solids.length === 0) {
        problems.push({
          severity: 'warn',
          code: 'EMPTY_BRUSH_ENT',
          title: `Entidade brush vazia (${e.classname} #${e.id})`,
          detail: 'Entidade sem sólidos associados.',
          entityId: e.id,
        });
      }
      for (const s of e.solids) checkSolid(s);
    }
    if (!e.classname?.trim()) {
      problems.push({
        severity: 'error',
        code: 'NO_CLASSNAME',
        title: `Entidade #${e.id} sem classname`,
        detail: 'Defina uma classname válida (ex.: info_player_start).',
        entityId: e.id,
      });
    }
  }

  return problems;
}

/** Exports all map brushes into a Wavefront .obj mesh ready for Blender / 3D DCC apps. */
export function exportMapToObj(doc: HammerMapDocument): string {
  const lines: string[] = [
    `# Exported from Valve Hammer Online (Wazzima Desktop)`,
    `# Map: ${doc.mapName}`,
    '',
  ];
  let vertOffset = 1;
  let uvOffset = 1;
  let normOffset = 1;

  const allSolids: Array<{ label: string; solid: VmfSolid }> = [
    ...doc.solids.map((s) => ({ label: `world_solid_${s.id}`, solid: s })),
    ...doc.entities.flatMap((e) =>
      (e.solids || []).map((s) => ({ label: `${e.classname}_${e.id}_solid_${s.id}`, solid: s }))
    ),
  ];

  for (const item of allSolids) {
    const faces = buildSolidFaces(item.solid, 256);
    if (faces.length === 0) continue;
    lines.push(`o ${item.label}`);
    let currentMat = '';
    for (const face of faces) {
      if (face.material !== currentMat) {
        currentMat = face.material;
        lines.push(`usemtl ${currentMat.replace(/[^a-zA-Z0-9_/-]/g, '_')}`);
      }
      const n = sourceToThree(face.normal);
      lines.push(`vn ${n[0].toFixed(4)} ${n[1].toFixed(4)} ${n[2].toFixed(4)}`);
      const nIdx = normOffset++;

      const faceRefs: string[] = [];
      for (let i = 0; i < face.vertices.length; i++) {
        const p = sourceToThree(face.vertices[i]);
        const uv = face.uvs[i];
        lines.push(`v ${p[0].toFixed(3)} ${p[1].toFixed(3)} ${p[2].toFixed(3)}`);
        lines.push(`vt ${uv[0].toFixed(4)} ${uv[1].toFixed(4)}`);
        faceRefs.push(`${vertOffset++}/${uvOffset++}/${nIdx}`);
      }
      lines.push(`f ${faceRefs.join(' ')}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}


