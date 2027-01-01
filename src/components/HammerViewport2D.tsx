import { useEffect, useRef, useState } from 'react';
import {
  buildSolidFaces,
  getSolidBounds,
  parseVec3String,
  type HammerMapDocument,
  type Vec3,
} from '../lib/hammer/vmfEngine';

export type OrthoAxis = 'top' | 'front' | 'side';

export interface HammerViewport2DProps {
  axis: OrthoAxis;
  doc: HammerMapDocument;
  gridSize: number;
  activeTool: 'select' | 'block' | 'texture' | 'entity';
  selectedSolidId: number | null;
  selectedEntityId: number | null;
  onSelectSolid: (solidId: number | null) => void;
  onSelectEntity: (entityId: number | null) => void;
  onMoveSolid: (solidId: number, delta: Vec3) => void;
  onMoveEntity: (entityId: number, delta: Vec3) => void;
  onCreateBox: (min: Vec3, max: Vec3) => void;
  onPlaceEntity?: (origin: Vec3) => void;
}

const AXIS_LABELS: Record<OrthoAxis, { label: string; u: string; v: string }> = {
  top: { label: 'Topo (X/Y)', u: 'X', v: 'Y' },
  front: { label: 'Frente (X/Z)', u: 'X', v: 'Z' },
  side: { label: 'Lateral (Y/Z)', u: 'Y', v: 'Z' },
};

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

function snap(val: number, step: number): number {
  const s = Math.max(1, step);
  return Math.round(val / s) * s;
}

export function HammerViewport2D({
  axis,
  doc,
  gridSize,
  activeTool,
  selectedSolidId,
  selectedEntityId,
  onSelectSolid,
  onSelectEntity,
  onMoveSolid,
  onMoveEntity,
  onCreateBox,
  onPlaceEntity,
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
  const [draftBox, setDraftBox] = useState<{
    u1: number;
    v1: number;
    u2: number;
    v2: number;
  } | null>(null);

  const dragRef = useRef<{
    mode: 'pan' | 'move-solid' | 'move-entity' | 'block';
    startScreenX: number;
    startScreenY: number;
    startCx: number;
    startCy: number;
    startU: number;
    startV: number;
    appliedU: number;
    appliedV: number;
    targetId: number | null;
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

  // Draw orthographic grid + brushes + entities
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

    // Choose readable grid step so lines never turn into solid mush
    let step = Math.max(4, gridSize);
    while (step * view.zoom < 12) step *= 2;
    const major = step * 8;

    const [minU, minV] = screenToWorld(0, 0);
    const [maxU, maxV] = screenToWorld(size.w, size.h);

    const startU = Math.floor(minU / step) * step;
    const startV = Math.floor(minV / step) * step;

    ctx.lineWidth = 1;
    // Minor grid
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

    // Major grid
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

    // Draw solids (unselected first, selected last on top)
    const drawSolid = (solid: HammerMapDocument['solids'][number], selected: boolean) => {
      const faces = buildSolidFaces(solid, 512);
      ctx.strokeStyle = selected ? '#f59e0b' : '#cbd5e1';
      ctx.lineWidth = selected ? 2 : 1;
      ctx.fillStyle = selected ? 'rgba(245, 158, 11, 0.12)' : 'rgba(255, 255, 255, 0.02)';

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

    for (const s of doc.solids) {
      if (s.id !== selectedSolidId) drawSolid(s, false);
    }
    const sel = doc.solids.find((s) => s.id === selectedSolidId);
    if (sel) drawSolid(sel, true);

    // Draw entities
    for (const ent of doc.entities) {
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

    // Draw active block creation preview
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
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);

      const wu = Math.abs(draftBox.u2 - draftBox.u1);
      const wv = Math.abs(draftBox.v2 - draftBox.v1);
      ctx.fillStyle = '#bae6fd';
      ctx.font = '600 11px monospace';
      ctx.fillText(`${wu} × ${wv} u`, rx + 6, Math.max(14, ry - 6));
    }
  }, [axis, doc, gridSize, selectedSolidId, selectedEntityId, size, view, draftBox]);

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const [wu, wv] = screenToWorld(sx, sy);
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const nextZoom = Math.max(0.06, Math.min(4.0, view.zoom * factor));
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

    // Right or middle drag pans viewport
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

    if (activeTool === 'entity' && onPlaceEntity) {
      const su = snap(wu, gridSize);
      const sv = snap(wv, gridSize);
      const origin: Vec3 =
        axis === 'top'
          ? [su, -sv, 16]
          : axis === 'front'
            ? [su, 0, -sv]
            : [0, su, -sv];
      onPlaceEntity(origin);
      return;
    }

    // Hit-test entities first
    for (let i = doc.entities.length - 1; i >= 0; i--) {
      const ent = doc.entities[i];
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
        };
        return;
      }
    }

    // Hit-test solids (topmost/smallest area first so inner crates beat large floor slab)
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
      };
      return;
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
    if (!drag) return;

    if (drag.mode === 'pan') {
      setView((prev) => ({
        ...prev,
        cx: drag.startCx - (sx - drag.startScreenX) / prev.zoom,
        cy: drag.startCy - (sy - drag.startScreenY) / prev.zoom,
      }));
    } else if (drag.mode === 'block') {
      setDraftBox({
        u1: drag.startU,
        v1: drag.startV,
        u2: snap(wu, gridSize),
        v2: snap(wv, gridSize),
      });
    } else if ((drag.mode === 'move-solid' || drag.mode === 'move-entity') && drag.targetId !== null) {
      const totalDu = snap(wu - drag.startU, gridSize);
      const totalDv = snap(wv - drag.startV, gridSize);
      const stepDu = totalDu - drag.appliedU;
      const stepDv = totalDv - drag.appliedV;
      if (stepDu !== 0 || stepDv !== 0) {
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
          activeTool === 'block'
            ? 'cursor-crosshair'
            : activeTool === 'entity'
              ? 'cursor-cell'
              : 'cursor-default'
        }`}
      />
      <div className="pointer-events-none absolute left-2 top-1.5 rounded bg-slate-950/80 px-1.5 py-0.5 font-mono-wiki text-[10px] font-semibold text-cyan-300">
        {info.label}
      </div>
      {cursorWorld && (
        <div className="pointer-events-none absolute bottom-1.5 right-2 rounded bg-slate-950/75 px-1.5 py-0.5 font-mono-wiki text-[10px] text-slate-300">
          {info.u}: {cursorWorld[0]} · {info.v}: {axis === 'top' ? -cursorWorld[1] : -cursorWorld[1]} · Grade {gridSize}
        </div>
      )}
    </div>
  );
}
