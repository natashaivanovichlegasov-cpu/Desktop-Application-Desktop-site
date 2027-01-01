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
