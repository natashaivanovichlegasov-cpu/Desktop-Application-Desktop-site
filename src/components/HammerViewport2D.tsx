import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_VISGROUPS,
  buildSolidFaces,
  extractEntityConnections,
  getSolidBounds,
  isEntityVisible,
  parseVec3String,
  type CordonBounds,
  type ExtendedBrushShape,
  type HammerMapDocument,
  type Vec3,
  type VisGroupFlags,
} from '../lib/hammer/vmfEngine';

export type OrthoAxis = 'top' | 'front' | 'side';

export interface HammerViewport2DProps {
  axis: OrthoAxis;
  doc: HammerMapDocument;
  gridSize: number;
  activeTool: 'select' | 'block' | 'texture' | 'entity' | 'clip';
  brushShape?: ExtendedBrushShape;
  visGroups?: VisGroupFlags;
  cordon?: CordonBounds;
  selectedSolidId: number | null;
  selectedEntityId: number | null;
  onSelectSolid: (solidId: number | null) => void;
  onSelectEntity: (entityId: number | null) => void;
  onDragStart?: () => void;
  onMoveSolid: (solidId: number, delta: Vec3) => void;
  onResizeSolid?: (solidId: number, newMin: Vec3, newMax: Vec3) => void;
  onMoveEntity: (entityId: number, delta: Vec3) => void;
  onCreateBox: (min: Vec3, max: Vec3) => void;
  onPlaceEntity?: (origin: Vec3) => void;
  onClipLine?: (point: Vec3, normal: Vec3) => void;
}

const AXIS_LABELS: Record<OrthoAxis, { label: string; u: string; v: string }> = {
  top: { label: 'Topo (X/Y)', u: 'X', v: 'Y' },
  front: { label: 'Frente (X/Z)', u: 'X', v: 'Z' },
  side: { label: 'Lateral (Y/Z)', u: 'Y', v: 'Z' },
};

type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

function projectTo2D(pt: Vec3, axis: OrthoAxis): [number, number] {
  if (axis === 'top') return [pt[0], -pt[1]];
  if (axis === 'front') return [pt[0], -pt[2]];
  return [pt[1], -pt[2]];
}

function unprojectDelta(du: number, dv: number, axis: OrthoAxis): Vec3 {
  if (axis === 'top') return [du, -dv, 0];
  if (axis === 'front') return [du, 0, -dv];
  return [0, du, -dv];
}

function apply2DBoundsTo3D(
  origMin: Vec3,
  origMax: Vec3,
  minU: number,
  maxU: number,
  minV: number,
  maxV: number,
  axis: OrthoAxis
): [Vec3, Vec3] {
  if (axis === 'top') {
    return [
      [minU, -maxV, origMin[2]],
      [maxU, -minV, origMax[2]],
    ];
  }
  if (axis === 'front') {
    return [
      [minU, origMin[1], -maxV],
      [maxU, origMax[1], -minV],
    ];
  }
  return [
    [origMin[0], minU, -maxV],
    [origMax[0], maxU, -minV],
  ];
}

function snap(val: number, step: number): number {
  const s = Math.max(1, step);
  return Math.round(val / s) * s;
}

export function HammerViewport2D({
  axis,
  doc,
  gridSize,
  activeTool,
  brushShape = 'box',
  visGroups = DEFAULT_VISGROUPS,
  cordon,
  selectedSolidId,
  selectedEntityId,
  onSelectSolid,
  onSelectEntity,
  onDragStart,
  onMoveSolid,
  onResizeSolid,
  onMoveEntity,
  onCreateBox,
  onPlaceEntity,
  onClipLine,
}: HammerViewport2DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [view, setView] = useState<{ cx: number; cy: number; zoom: number }>({
    cx: 0,
    cy: axis === 'top' ? 0 : -80,
    zoom: 0.36,
  });
  const [size, setSize] = useState({ w: 400, h: 300 });
  const [cursorWorld, setCursorWorld] = useState<[number, number] | null>(null);
  const [hoverCursor, setHoverCursor] = useState<string>('default');
  const [draftBox, setDraftBox] = useState<{
    u1: number;
    v1: number;
    u2: number;
    v2: number;
  } | null>(null);
  const [draftClip, setDraftClip] = useState<{
    u1: number;
    v1: number;
    u2: number;
    v2: number;
  } | null>(null);

  const dragRef = useRef<{
    mode: 'pan' | 'move-solid' | 'resize-solid' | 'move-entity' | 'block' | 'clip';
    startScreenX: number;
    startScreenY: number;
    startCx: number;
    startCy: number;
    startU: number;
    startV: number;
    appliedU: number;
    appliedV: number;
    targetId: number | null;
    handleId?: HandleId;
    origMin?: Vec3;
    origMax?: Vec3;
    origMinU?: number;
    origMaxU?: number;
    origMinV?: number;
    origMaxV?: number;
    dirtyCommitted?: boolean;
  } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      const e = entries[0];
      if (!e) return;
      setSize({
        w: Math.max(64, Math.floor(e.contentRect.width)),
        h: Math.max(64, Math.floor(e.contentRect.height)),
      });
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const worldToScreen = (u: number, v: number): [number, number] => [
    (u - view.cx) * view.zoom + size.w / 2,
    (v - view.cy) * view.zoom + size.h / 2,
  ];

  const screenToWorld = (sx: number, sy: number): [number, number] => [
    (sx - size.w / 2) / view.zoom + view.cx,
    (sy - size.h / 2) / view.zoom + view.cy,
  ];

  const getSelectionHandles = (solidId: number | null) => {
    if (solidId === null) return null;
    const solid = doc.solids.find((s) => s.id === solidId);
    if (!solid) return null;
    const b = getSolidBounds(solid);
    const [u1, v1] = projectTo2D(b.min, axis);
    const [u2, v2] = projectTo2D(b.max, axis);
    const minU = Math.min(u1, u2);
    const maxU = Math.max(u1, u2);
    const minV = Math.min(v1, v2);
    const maxV = Math.max(v1, v2);
    const midU = (minU + maxU) / 2;
    const midV = (minV + maxV) / 2;

    const list: Array<{ id: HandleId; u: number; v: number; cursor: string }> = [
      { id: 'nw', u: minU, v: minV, cursor: 'nwse-resize' },
      { id: 'n', u: midU, v: minV, cursor: 'ns-resize' },
      { id: 'ne', u: maxU, v: minV, cursor: 'nesw-resize' },
      { id: 'e', u: maxU, v: midV, cursor: 'ew-resize' },
      { id: 'se', u: maxU, v: maxV, cursor: 'nwse-resize' },
      { id: 's', u: midU, v: maxV, cursor: 'ns-resize' },
      { id: 'sw', u: minU, v: maxV, cursor: 'nesw-resize' },
      { id: 'w', u: minU, v: midV, cursor: 'ew-resize' },
    ];
    return { solid, bounds: b, minU, maxU, minV, maxV, list };
  };

  // Draw orthographic grid + brushes + resize handles + entities
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size.w * dpr;
    canvas.height = size.h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#090d13';
    ctx.fillRect(0, 0, size.w, size.h);

    let step = Math.max(4, gridSize);
    while (step * view.zoom < 12) step *= 2;
    const major = step * 8;

    const [minU, minV] = screenToWorld(0, 0);
    const [maxU, maxV] = screenToWorld(size.w, size.h);

    const startU = Math.floor(minU / step) * step;
    const startV = Math.floor(minV / step) * step;

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.11)';
    ctx.beginPath();
    for (let u = startU; u <= maxU; u += step) {
      if (u % major === 0) continue;
      const [sx] = worldToScreen(u, 0);
      ctx.moveTo(Math.round(sx) + 0.5, 0);
      ctx.lineTo(Math.round(sx) + 0.5, size.h);
    }
    for (let v = startV; v <= maxV; v += step) {
      if (v % major === 0) continue;
      const [, sy] = worldToScreen(0, v);
      ctx.moveTo(0, Math.round(sy) + 0.5);
      ctx.lineTo(size.w, Math.round(sy) + 0.5);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.beginPath();
    for (let u = Math.floor(minU / major) * major; u <= maxU; u += major) {
      const [sx] = worldToScreen(u, 0);
      ctx.moveTo(Math.round(sx) + 0.5, 0);
      ctx.lineTo(Math.round(sx) + 0.5, size.h);
    }
    for (let v = Math.floor(minV / major) * major; v <= maxV; v += major) {
      const [, sy] = worldToScreen(0, v);
      ctx.moveTo(0, Math.round(sy) + 0.5);
      ctx.lineTo(size.w, Math.round(sy) + 0.5);
    }
    ctx.stroke();

    // Origin crosshairs
    const [ox, oy] = worldToScreen(0, 0);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.beginPath();
    ctx.moveTo(Math.round(ox) + 0.5, 0);
    ctx.lineTo(Math.round(ox) + 0.5, size.h);
    ctx.moveTo(0, Math.round(oy) + 0.5);
    ctx.lineTo(size.w, Math.round(oy) + 0.5);
    ctx.stroke();

    // Cordon Bounds dashed yellow box
    if (cordon?.enabled) {
      const [cu1, cv1] = projectTo2D(cordon.min, axis);
      const [cu2, cv2] = projectTo2D(cordon.max, axis);
      const [sx1, sy1] = worldToScreen(Math.min(cu1, cu2), Math.min(cv1, cv2));
      const [sx2, sy2] = worldToScreen(Math.max(cu1, cu2), Math.max(cv1, cv2));
      ctx.save();
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(sx1, sy1, sx2 - sx1, sy2 - sy1);
      ctx.fillStyle = '#fde047';
      ctx.font = '600 9px monospace';
      ctx.fillText('CORDON', sx1 + 4, Math.max(12, sy1 - 4));
      ctx.restore();
    }

    // Entity I/O target connections
    const connections = extractEntityConnections(doc);
    if (connections.length > 0) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(192, 132, 252, 0.8)';
      ctx.lineWidth = 1.25;
      for (const link of connections) {
        const [u1, v1] = projectTo2D(link.fromOrigin, axis);
        const [u2, v2] = projectTo2D(link.toOrigin, axis);
        const [sx1, sy1] = worldToScreen(u1, v1);
        const [sx2, sy2] = worldToScreen(u2, v2);
        ctx.beginPath();
        ctx.moveTo(sx1, sy1);
        ctx.lineTo(sx2, sy2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Draw solids
    const drawSolid = (solid: HammerMapDocument['solids'][number], selected: boolean) => {
      const faces = buildSolidFaces(solid, 512);
      ctx.strokeStyle = selected ? '#f59e0b' : '#cbd5e1';
      ctx.lineWidth = selected ? 2 : 1;
      ctx.fillStyle = selected ? 'rgba(245, 158, 11, 0.14)' : 'rgba(255, 255, 255, 0.02)';

      for (const face of faces) {
        if (face.vertices.length < 3) continue;
        ctx.beginPath();
        face.vertices.forEach((pt, idx) => {
          const [u, v] = projectTo2D(pt, axis);
          const [sx, sy] = worldToScreen(u, v);
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.closePath();
        if (selected) ctx.fill();
        ctx.stroke();
      }
    };

    if (visGroups.world) {
      for (const s of doc.solids) {
        if (s.id !== selectedSolidId) drawSolid(s, false);
      }
    }
    if (visGroups.brushEntities) {
      for (const ent of doc.entities) {
        if (ent.solids) {
          for (const s of ent.solids) {
            if (s.id !== selectedSolidId) drawSolid(s, false);
          }
        }
      }
    }

    const sel = doc.solids.find((s) => s.id === selectedSolidId);
    if (sel) {
      drawSolid(sel, true);
      // 8 interactive resize handles
      const selInfo = getSelectionHandles(sel.id);
      if (selInfo) {
        const [sx1, sy1] = worldToScreen(selInfo.minU, selInfo.minV);
        const [sx2, sy2] = worldToScreen(selInfo.maxU, selInfo.maxV);
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.8)';
        ctx.lineWidth = 1;
        ctx.strokeRect(sx1 - 2, sy1 - 2, sx2 - sx1 + 4, sy2 - sy1 + 4);
        ctx.setLineDash([]);

        for (const h of selInfo.list) {
          const [hx, hy] = worldToScreen(h.u, h.v);
          ctx.fillStyle = '#0f172a';
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 1.5;
          ctx.fillRect(hx - 4, hy - 4, 8, 8);
          ctx.strokeRect(hx - 4, hy - 4, 8, 8);
        }

        const wu = Math.round(selInfo.maxU - selInfo.minU);
        const wv = Math.round(selInfo.maxV - selInfo.minV);
        ctx.fillStyle = '#fde68a';
        ctx.font = '600 10px monospace';
        ctx.fillText(`${wu} × ${wv} u`, sx1 + 4, Math.max(14, sy1 - 6));
      }
    }

    // Draw point entities
    for (const ent of doc.entities) {
      if (ent.solids && ent.solids.length > 0) continue;
      if (!isEntityVisible(ent, visGroups)) continue;
      const origin = parseVec3String(ent.properties.origin, [0, 0, 0]);
      const [u, v] = projectTo2D(origin, axis);
      const [sx, sy] = worldToScreen(u, v);
      const isSel = ent.id === selectedEntityId;
      const cls = ent.classname.toLowerCase();

      const color = cls.startsWith('info_player_')
        ? '#10b981'
        : cls.startsWith('light')
          ? '#facc15'
          : cls === 'env_cubemap'
            ? '#cbd5e1'
            : cls.startsWith('prop_')
              ? '#38bdf8'
              : '#c084fc';

      const half = isSel ? 7 : 5;
      ctx.fillStyle = color;
      ctx.strokeStyle = isSel ? '#f59e0b' : '#0f172a';
      ctx.lineWidth = isSel ? 2 : 1;
      ctx.fillRect(sx - half, sy - half, half * 2, half * 2);
      ctx.strokeRect(sx - half, sy - half, half * 2, half * 2);

      if (view.zoom >= 0.28 || isSel) {
        ctx.font = '10px monospace';
        ctx.fillStyle = isSel ? '#fde68a' : 'rgba(226, 232, 240, 0.72)';
        ctx.fillText(cls.replace('info_player_', 'spawn_'), sx + half + 4, sy + 3);
      }
    }

    // Draw active shape creation preview
    if (draftBox) {
      const [sx1, sy1] = worldToScreen(draftBox.u1, draftBox.v1);
      const [sx2, sy2] = worldToScreen(draftBox.u2, draftBox.v2);
      const rx = Math.min(sx1, sx2);
      const ry = Math.min(sy1, sy2);
      const rw = Math.abs(sx2 - sx1);
      const rh = Math.abs(sy2 - sy1);

      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';

      if (axis === 'top' && brushShape.startsWith('cylinder')) {
        const seg = brushShape === 'cylinder8' ? 8 : brushShape === 'cylinder12' ? 12 : 16;
        const cx = rx + rw / 2;
        const cy = ry + rh / 2;
        ctx.beginPath();
        for (let i = 0; i <= seg; i++) {
          const a = (i / seg) * Math.PI * 2;
          const px = cx + (Math.cos(a) * rw) / 2;
          const py = cy + (Math.sin(a) * rh) / 2;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
        if (brushShape === 'ramp') {
          ctx.beginPath();
          ctx.moveTo(rx, ry + rh);
          ctx.lineTo(rx + rw, ry);
          ctx.stroke();
        } else if (brushShape === 'stairs') {
          const steps = 6;
          ctx.beginPath();
          for (let i = 1; i < steps; i++) {
            const frac = i / steps;
            ctx.moveTo(rx, ry + rh * (1 - frac));
            ctx.lineTo(rx + rw, ry + rh * (1 - frac));
          }
          ctx.stroke();
        } else if (brushShape === 'arch') {
          ctx.beginPath();
          ctx.ellipse(rx + rw / 2, ry + rh, Math.max(4, rw / 2), Math.max(4, rh), 0, Math.PI, 0, false);
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);

      const wu = Math.abs(draftBox.u2 - draftBox.u1);
      const wv = Math.abs(draftBox.v2 - draftBox.v1);
      ctx.fillStyle = '#bae6fd';
      ctx.font = '600 11px monospace';
      ctx.fillText(`${wu} × ${wv} u`, rx + 6, Math.max(14, ry - 6));
    }

    // Draw active clipping plane line
    if (draftClip) {
      const [sx1, sy1] = worldToScreen(draftClip.u1, draftClip.v1);
      const [sx2, sy2] = worldToScreen(draftClip.u2, draftClip.v2);
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#fb7185';
      for (const [px, py] of [[sx1, sy1], [sx2, sy2]]) {
        ctx.beginPath();
        ctx.arc(px, py, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.font = '600 10px monospace';
      ctx.fillText('CORTE', (sx1 + sx2) / 2 + 6, (sy1 + sy2) / 2 - 6);
      ctx.restore();
    }
  }, [axis, doc, gridSize, visGroups, cordon, brushShape, selectedSolidId, selectedEntityId, size, view, draftBox, draftClip]);

  const fitViewToMap = () => {
    if (doc.solids.length === 0) {
      setView({ cx: 0, cy: 0, zoom: 0.36 });
      return;
    }
    let minU = Infinity,
      maxU = -Infinity,
      minV = Infinity,
      maxV = -Infinity;
    for (const s of doc.solids) {
      const b = getSolidBounds(s);
      const [u1, v1] = projectTo2D(b.min, axis);
      const [u2, v2] = projectTo2D(b.max, axis);
      minU = Math.min(minU, u1, u2);
      maxU = Math.max(maxU, u1, u2);
      minV = Math.min(minV, v1, v2);
      maxV = Math.max(maxV, v1, v2);
    }
    const spanU = Math.max(128, maxU - minU);
    const spanV = Math.max(128, maxV - minV);
    const zoom = Math.max(0.06, Math.min(2.0, Math.min((size.w * 0.8) / spanU, (size.h * 0.8) / spanV)));
    setView({
      cx: (minU + maxU) / 2,
      cy: (minV + maxV) / 2,
      zoom,
    });
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [wu, wv] = screenToWorld(sx, sy);
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const nextZoom = Math.max(0.04, Math.min(5.0, view.zoom * factor));
    setView({
      zoom: nextZoom,
      cx: wu - (sx - size.w / 2) / nextZoom,
      cy: wv - (sy - size.h / 2) / nextZoom,
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [wu, wv] = screenToWorld(sx, sy);
    e.currentTarget.setPointerCapture(e.pointerId);

    if (e.button === 1 || e.button === 2) {
      dragRef.current = {
        mode: 'pan',
        startScreenX: sx,
        startScreenY: sy,
        startCx: view.cx,
        startCy: view.cy,
        startU: wu,
        startV: wv,
        appliedU: 0,
        appliedV: 0,
        targetId: null,
      };
      return;
    }

    if (e.button !== 0) return;

    if (activeTool === 'block') {
      const su = snap(wu, gridSize);
      const sv = snap(wv, gridSize);
      setDraftBox({ u1: su, v1: sv, u2: su, v2: sv });
      dragRef.current = {
        mode: 'block',
        startScreenX: sx,
        startScreenY: sy,
        startCx: view.cx,
        startCy: view.cy,
        startU: su,
        startV: sv,
        appliedU: 0,
        appliedV: 0,
        targetId: null,
      };
      return;
    }

    if (activeTool === 'clip' && onClipLine) {
      const su = snap(wu, gridSize);
      const sv = snap(wv, gridSize);
      setDraftClip({ u1: su, v1: sv, u2: su, v2: sv });
      dragRef.current = {
        mode: 'clip',
        startScreenX: sx,
        startScreenY: sy,
        startCx: view.cx,
        startCy: view.cy,
        startU: su,
        startV: sv,
        appliedU: 0,
        appliedV: 0,
        targetId: null,
      };
      return;
    }

    if (activeTool === 'entity' && onPlaceEntity) {
      const su = snap(wu, gridSize);
      const sv = snap(wv, gridSize);
      const origin: Vec3 =
        axis === 'top' ? [su, -sv, 16] : axis === 'front' ? [su, 0, -sv] : [0, su, -sv];
      onPlaceEntity(origin);
      return;
    }

    // Check resize handles on currently selected solid first
    if (activeTool === 'select' && onResizeSolid && selectedSolidId !== null) {
      const selInfo = getSelectionHandles(selectedSolidId);
      if (selInfo) {
        for (const h of selInfo.list) {
          const [hx, hy] = worldToScreen(h.u, h.v);
          if (Math.abs(sx - hx) <= 8 && Math.abs(sy - hy) <= 8) {
            dragRef.current = {
              mode: 'resize-solid',
              startScreenX: sx,
              startScreenY: sy,
              startCx: view.cx,
              startCy: view.cy,
              startU: wu,
              startV: wv,
              appliedU: 0,
              appliedV: 0,
              targetId: selInfo.solid.id,
              handleId: h.id,
              origMin: selInfo.bounds.min,
              origMax: selInfo.bounds.max,
              origMinU: selInfo.minU,
              origMaxU: selInfo.maxU,
              origMinV: selInfo.minV,
              origMaxV: selInfo.maxV,
              dirtyCommitted: false,
            };
            return;
          }
        }
      }
    }

    // Hit-test entities first
    for (let i = doc.entities.length - 1; i >= 0; i--) {
      const ent = doc.entities[i];
      if (ent.solids && ent.solids.length > 0) continue;
      if (!isEntityVisible(ent, visGroups)) continue;
      const [eu, ev] = projectTo2D(parseVec3String(ent.properties.origin, [0, 0, 0]), axis);
      const [esx, esy] = worldToScreen(eu, ev);
      if (Math.abs(sx - esx) <= 9 && Math.abs(sy - esy) <= 9) {
        onSelectEntity(ent.id);
        dragRef.current = {
          mode: 'move-entity',
          startScreenX: sx,
          startScreenY: sy,
          startCx: view.cx,
          startCy: view.cy,
          startU: wu,
          startV: wv,
          appliedU: 0,
          appliedV: 0,
          targetId: ent.id,
          dirtyCommitted: false,
        };
        return;
      }
    }

    // Hit-test world solids (smallest area wins so crates beat floor slab)
    if (visGroups.world) {
      const candidates = doc.solids
        .map((s) => {
          const b = getSolidBounds(s);
          const [u1, v1] = projectTo2D(b.min, axis);
          const [u2, v2] = projectTo2D(b.max, axis);
          const minU = Math.min(u1, u2);
          const maxU = Math.max(u1, u2);
          const minV = Math.min(v1, v2);
          const maxV = Math.max(v1, v2);
          return {
            solid: s,
            inside: wu >= minU && wu <= maxU && wv >= minV && wv <= maxV,
            area: (maxU - minU) * (maxV - minV),
          };
        })
        .filter((c) => c.inside)
        .sort((a, b) => a.area - b.area);

      if (candidates.length > 0) {
        const hit = candidates[0].solid;
        onSelectSolid(hit.id);
        dragRef.current = {
          mode: 'move-solid',
          startScreenX: sx,
          startScreenY: sy,
          startCx: view.cx,
          startCy: view.cy,
          startU: wu,
          startV: wv,
          appliedU: 0,
          appliedV: 0,
          targetId: hit.id,
          dirtyCommitted: false,
        };
        return;
      }
    }

    onSelectSolid(null);
    onSelectEntity(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [wu, wv] = screenToWorld(sx, sy);
    setCursorWorld([snap(wu, gridSize), snap(wv, gridSize)]);

    const drag = dragRef.current;
    if (!drag) {
      // Update cursor when hovering a resize handle
      if (activeTool === 'select' && onResizeSolid && selectedSolidId !== null) {
        const selInfo = getSelectionHandles(selectedSolidId);
        if (selInfo) {
          const hit = selInfo.list.find((h) => {
            const [hx, hy] = worldToScreen(h.u, h.v);
            return Math.abs(sx - hx) <= 8 && Math.abs(sy - hy) <= 8;
          });
          setHoverCursor(hit ? hit.cursor : 'default');
          return;
        }
      }
      setHoverCursor(
        activeTool === 'block' || activeTool === 'clip'
          ? 'crosshair'
          : activeTool === 'entity'
            ? 'cell'
            : 'default'
      );
      return;
    }

    if (drag.mode === 'pan') {
      setView((prev) => ({
        ...prev,
        cx: drag.startCx - (sx - drag.startScreenX) / prev.zoom,
        cy: drag.startCy - (sy - drag.startScreenY) / prev.zoom,
      }));
    } else if (drag.mode === 'clip') {
      setDraftClip({
        u1: drag.startU,
        v1: drag.startV,
        u2: snap(wu, gridSize),
        v2: snap(wv, gridSize),
      });
    } else if (drag.mode === 'block') {
      setDraftBox({
        u1: drag.startU,
        v1: drag.startV,
        u2: snap(wu, gridSize),
        v2: snap(wv, gridSize),
      });
    } else if (
      drag.mode === 'resize-solid' &&
      drag.targetId !== null &&
      drag.handleId &&
      drag.origMin &&
      drag.origMax &&
      drag.origMinU !== undefined &&
      drag.origMaxU !== undefined &&
      drag.origMinV !== undefined &&
      drag.origMaxV !== undefined &&
      onResizeSolid
    ) {
      const su = snap(wu, gridSize);
      const sv = snap(wv, gridSize);
      let nextMinU = drag.origMinU;
      let nextMaxU = drag.origMaxU;
      let nextMinV = drag.origMinV;
      let nextMaxV = drag.origMaxV;
      const minSpan = Math.max(4, gridSize);
      if (drag.handleId.includes('w')) nextMinU = Math.min(su, nextMaxU - minSpan);
      if (drag.handleId.includes('e')) nextMaxU = Math.max(su, nextMinU + minSpan);
      if (drag.handleId.includes('n')) nextMinV = Math.min(sv, nextMaxV - minSpan);
      if (drag.handleId.includes('s')) nextMaxV = Math.max(sv, nextMinV + minSpan);

      if (!drag.dirtyCommitted) {
        drag.dirtyCommitted = true;
        onDragStart?.();
      }
      const [newMin, newMax] = apply2DBoundsTo3D(
        drag.origMin,
        drag.origMax,
        nextMinU,
        nextMaxU,
        nextMinV,
        nextMaxV,
        axis
      );
      onResizeSolid(drag.targetId, newMin, newMax);
    } else if ((drag.mode === 'move-solid' || drag.mode === 'move-entity') && drag.targetId !== null) {
      const totalDu = snap(wu - drag.startU, gridSize);
      const totalDv = snap(wv - drag.startV, gridSize);
      const stepDu = totalDu - drag.appliedU;
      const stepDv = totalDv - drag.appliedV;
      if (stepDu !== 0 || stepDv !== 0) {
        if (!drag.dirtyCommitted) {
          drag.dirtyCommitted = true;
          onDragStart?.();
        }
        drag.appliedU = totalDu;
        drag.appliedV = totalDv;
        const delta = unprojectDelta(stepDu, stepDv, axis);
        if (drag.mode === 'move-solid') {
          onMoveSolid(drag.targetId, delta);
        } else {
          onMoveEntity(drag.targetId, delta);
        }
      }
    }
  };

  const handlePointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.mode === 'clip' && draftClip) {
      const du = draftClip.u2 - draftClip.u1;
      const dv = draftClip.v2 - draftClip.v1;
      const len2d = Math.hypot(du, dv);
      const { u1, v1 } = draftClip;
      setDraftClip(null);
      if (len2d >= gridSize && onClipLine) {
        const pt: Vec3 =
          axis === 'top' ? [u1, -v1, 0] : axis === 'front' ? [u1, 0, -v1] : [0, u1, -v1];
        const normal: Vec3 = unprojectDelta(-dv / len2d, du / len2d, axis);
        onClipLine(pt, normal);
      }
      return;
    }
    if (drag?.mode === 'block' && draftBox) {
      const minU = Math.min(draftBox.u1, draftBox.u2);
      const maxU = Math.max(draftBox.u1, draftBox.u2);
      const minV = Math.min(draftBox.v1, draftBox.v2);
      const maxV = Math.max(draftBox.v1, draftBox.v2);
      setDraftBox(null);
      if (maxU - minU >= gridSize && maxV - minV >= gridSize) {
        const min: Vec3 =
          axis === 'top'
            ? [minU, -maxV, 0]
            : axis === 'front'
              ? [minU, -64, -maxV]
              : [-64, minU, -maxV];
        const max: Vec3 =
          axis === 'top'
            ? [maxU, -minV, 96]
            : axis === 'front'
              ? [maxU, 64, -minV]
              : [64, maxU, -minV];
        onCreateBox(min, max);
      }
    }
  };

  const info = AXIS_LABELS[axis];

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#090d13]">
      <canvas
        ref={canvasRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => setCursorWorld(null)}
        onContextMenu={(e) => e.preventDefault()}
        className={`h-full w-full select-none ${
          hoverCursor === 'crosshair'
            ? 'cursor-crosshair'
            : hoverCursor === 'cell'
              ? 'cursor-cell'
              : hoverCursor === 'nwse-resize'
                ? 'cursor-nwse-resize'
                : hoverCursor === 'nesw-resize'
                  ? 'cursor-nesw-resize'
                  : hoverCursor === 'ew-resize'
                    ? 'cursor-ew-resize'
                    : hoverCursor === 'ns-resize'
                      ? 'cursor-ns-resize'
                      : 'cursor-default'
        }`}
      />
      <div className="pointer-events-none absolute left-2 top-1.5 rounded bg-slate-950/80 px-1.5 py-0.5 font-mono-wiki text-[10px] font-semibold text-cyan-300">
        {info.label}
      </div>
      <button
        type="button"
        onClick={fitViewToMap}
        title="Enquadrar mapa inteiro nesta vista"
        className="absolute right-1.5 top-1.5 rounded border border-slate-700/80 bg-slate-950/80 px-1.5 py-0.5 font-mono-wiki text-[9px] text-slate-300 hover:border-cyan-400/70 hover:text-cyan-200"
      >
        Enquadrar
      </button>
      {cursorWorld && (
        <div className="pointer-events-none absolute bottom-1.5 right-2 rounded bg-slate-950/75 px-1.5 py-0.5 font-mono-wiki text-[10px] text-slate-300">
          {info.u}: {cursorWorld[0]} · {info.v}: {-cursorWorld[1]} · Grade {gridSize}
        </div>
      )}
    </div>
  );
}
