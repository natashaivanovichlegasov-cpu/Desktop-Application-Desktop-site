/**
 * Decodes Valve VTF/VMT materials (via existing vtfCodec.decodeVtf) or direct
 * image files from HammerProjectFS, with crisp procedural Source dev textures
 * as instant zero-404 fallbacks.
 */

import * as THREE from 'three';
import { decodeVtf } from '../vtf/vtfCodec';
import {
  normalizeMaterialKey,
  type HammerProjectFS,
  type ParsedVmtMaterial,
} from './vpkReader';

export interface CachedMaterialEntry {
  key: string;
  material: THREE.MeshStandardMaterial;
  texture: THREE.Texture | null;
  thumbnailUrl: string;
  vmt: ParsedVmtMaterial | null;
  sourceLabel: 'VPK' | 'Projeto' | 'Dev' | 'Ausente';
  width: number;
  height: number;
}

export const BUILTIN_DEV_TEXTURES = [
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
] as const;

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function drawProceduralDevCanvas(name: string): HTMLCanvasElement {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const key = normalizeMaterialKey(name);

  if (key.includes('measuregeneric')) {
    ctx.fillStyle = '#5c6670';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 2;
    for (let i = 0; i <= size; i += 64) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(size, i);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, size - 4, size - 4);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.font = '600 18px monospace';
    ctx.fillText('DEV', 14, 28);
  } else if (key.includes('measurewall')) {
    ctx.fillStyle = '#d9822b';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    for (let y = 0; y < size; y += 64) {
      ctx.fillRect(0, y, size, 2);
      for (let x = 0; x < size; x += 64) {
        ctx.fillRect(x, y, 2, 64);
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, size - 4, size - 4);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '600 16px monospace';
    ctx.fillText('WALL', 14, 26);
  } else if (key.includes('concrete')) {
    ctx.fillStyle = '#737980';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 900; i++) {
      const rx = (i * 73) % size;
      const ry = (i * 137) % size;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.09)';
      ctx.fillRect(rx, ry, 4, 4);
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, size - 3, size - 3);
  } else if (key.includes('brick')) {
    ctx.fillStyle = '#8b8378';
    ctx.fillRect(0, 0, size, size);
    const rows = 8;
    const rh = size / rows;
    const bw = 64;
    for (let r = 0; r < rows; r++) {
      const off = r % 2 === 0 ? 0 : bw / 2;
      for (let x = -bw; x < size + bw; x += bw) {
        const shade = ((r * 31 + x) & 3) * 8;
        ctx.fillStyle = `rgb(${132 + shade}, ${66 + Math.floor(shade * 0.5)}, ${54 + Math.floor(shade * 0.4)})`;
        ctx.fillRect(x + off + 2, r * rh + 2, bw - 4, rh - 4);
      }
    }
  } else if (key.includes('crate')) {
    ctx.fillStyle = '#9a7147';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(0,0,0,0.14)';
    for (let y = 0; y < size; y += 32) {
      ctx.fillRect(0, y, size, 2);
    }
    ctx.strokeStyle = '#6d4b2b';
    ctx.lineWidth = 24;
    ctx.strokeRect(12, 12, size - 24, size - 24);
    ctx.beginPath();
    ctx.moveTo(20, 20);
    ctx.lineTo(size - 20, size - 20);
    ctx.lineWidth = 16;
    ctx.stroke();
  } else if (key.includes('metal')) {
    ctx.fillStyle = '#4f5963';
    ctx.fillRect(0, 0, size, size);
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, 'rgba(255,255,255,0.14)');
    grad.addColorStop(0.5, 'rgba(0,0,0,0.08)');
    grad.addColorStop(1, 'rgba(255,255,255,0.12)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 3;
    ctx.strokeRect(8, 8, size - 16, size - 16);
    for (const [rx, ry] of [[24, 24], [size - 24, 24], [24, size - 24], [size - 24, size - 24]]) {
      ctx.fillStyle = '#2d343c';
      ctx.beginPath();
      ctx.arc(rx, ry, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (key.includes('nodraw')) {
    ctx.fillStyle = '#e6c229';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#b59412';
    for (let i = -size; i < size * 2; i += 48) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + 24, 0);
      ctx.lineTo(i + 24 - size, size);
      ctx.lineTo(i - size, size);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = '#1e293b';
    ctx.font = 'bold 28px monospace';
    ctx.fillText('NODRAW', 72, 138);
  } else if (key.includes('skybox')) {
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, '#38bdf8');
    grad.addColorStop(1, '#bae6fd');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(15,23,42,0.5)';
    ctx.font = 'bold 30px monospace';
    ctx.fillText('SKYBOX', 66, 138);
  } else if (key.includes('trigger')) {
    ctx.fillStyle = '#f97316';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, size - 16, size - 16);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 28px monospace';
    ctx.fillText('TRIGGER', 64, 138);
  } else if (key.includes('clip')) {
    ctx.fillStyle = '#ec4899';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px monospace';
    ctx.fillText('CLIP', 86, 138);
  } else {
    // Missing texture checkerboard tinted with deterministic hue so users recognize distinct materials
    const hue = hashString(key) % 360;
    const tile = 32;
    for (let y = 0; y < size; y += tile) {
      for (let x = 0; x < size; x += tile) {
        const dark = ((x / tile + y / tile) & 1) === 0;
        ctx.fillStyle = dark ? '#18181b' : `hsl(${hue}, 70%, 48%)`;
        ctx.fillRect(x, y, tile, tile);
      }
    }
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(0, size - 44, size, 44);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 13px monospace';
    ctx.fillText(key.split('/').pop()?.slice(0, 26) || 'missing', 10, size - 17);
  }

  return canvas;
}

async function decodeImageBytesToCanvas(bytes: Uint8Array, ext: string): Promise<HTMLCanvasElement> {
  if (ext === 'vtf') {
    const decoded = decodeVtf(bytes);
    const mip = decoded.mips[0];
    const rgba = mip?.frames[0];
    if (!mip || !rgba) {
      throw new Error('VTF sem mipmaps legíveis.');
    }
    const canvas = document.createElement('canvas');
    canvas.width = mip.width;
    canvas.height = mip.height;
    const ctx = canvas.getContext('2d')!;
    const imageData = new ImageData(new Uint8ClampedArray(rgba), mip.width, mip.height);
    ctx.putImageData(imageData, 0, 0);
    return canvas;
  }

  const mime =
    ext === 'png'
      ? 'image/png'
      : ext === 'webp'
        ? 'image/webp'
        : 'image/jpeg';
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

export type TextureFilterMode = 'smooth' | 'pixel';

export class HammerTextureCache {
  private cache = new Map<string, CachedMaterialEntry>();
  private normalTextures = new Map<string, THREE.Texture>();
  private inflight = new Map<string, Promise<CachedMaterialEntry>>();
  private maxAnisotropy = 4;
  private filterMode: TextureFilterMode = 'smooth';

  setMaxAnisotropy(value: number) {
    this.maxAnisotropy = Math.max(1, Math.min(16, value || 4));
  }

  setFilterMode(mode: TextureFilterMode) {
    if (this.filterMode === mode) return;
    this.filterMode = mode;
    for (const item of this.cache.values()) {
      if (item.texture) {
        this.applyFiltering(item.texture);
      }
    }
    for (const nTex of this.normalTextures.values()) {
      this.applyFiltering(nTex);
    }
  }

  getFilterMode(): TextureFilterMode {
    return this.filterMode;
  }

  private applyFiltering(tex: THREE.Texture) {
    if (this.filterMode === 'pixel') {
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestMipmapLinearFilter;
      tex.anisotropy = 1;
    } else {
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.anisotropy = this.maxAnisotropy;
    }
    tex.needsUpdate = true;
  }

  clear() {
    for (const item of this.cache.values()) {
      item.texture?.dispose();
      item.material.dispose();
    }
    for (const nTex of this.normalTextures.values()) {
      nTex.dispose();
    }
    this.cache.clear();
    this.normalTextures.clear();
    this.inflight.clear();
  }

  invalidate(materialName?: string) {
    if (!materialName) {
      this.clear();
      return;
    }
    const key = normalizeMaterialKey(materialName);
    const existing = this.cache.get(key);
    if (existing) {
      existing.texture?.dispose();
      existing.material.dispose();
      this.cache.delete(key);
    }
    const normTex = this.normalTextures.get(key);
    if (normTex) {
      normTex.dispose();
      this.normalTextures.delete(key);
    }
    this.inflight.delete(key);
  }

  getCachedEntry(materialName: string): CachedMaterialEntry | null {
    const key = normalizeMaterialKey(materialName).replace(/^materials\//i, '');
    return this.cache.get(key) ?? null;
  }

  getSyncPlaceholder(materialName: string): CachedMaterialEntry {
    const key = normalizeMaterialKey(materialName);
    const hit = this.cache.get(key);
    if (hit) return hit;

    const canvas = drawProceduralDevCanvas(key);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    this.applyFiltering(tex);

    const isTool =
      key.startsWith('tools/toolstrigger') ||
      key.startsWith('tools/toolsclip');

    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      roughness: key.includes('metal') ? 0.35 : 0.85,
      metalness: key.includes('metal') ? 0.72 : 0.04,
      transparent: isTool,
      opacity: isTool ? 0.42 : 1,
    });

    const isDev = (BUILTIN_DEV_TEXTURES as readonly string[]).includes(key);
    const entry: CachedMaterialEntry = {
      key,
      material: mat,
      texture: tex,
      thumbnailUrl: canvas.toDataURL('image/png'),
      vmt: null,
      sourceLabel: isDev ? 'Dev' : 'Ausente',
      width: canvas.width,
      height: canvas.height,
    };
    this.cache.set(key, entry);
    return entry;
  }

  async resolveMaterial(
    materialName: string,
    fs: HammerProjectFS
  ): Promise<CachedMaterialEntry> {
    const key = normalizeMaterialKey(materialName).replace(/^materials\//i, '');
    const cached = this.cache.get(key);
    if (cached && cached.sourceLabel !== 'Ausente') {
      return cached;
    }

    const pending = this.inflight.get(key);
    if (pending) return pending;

    const task = this.decodeMaterialInternal(key, fs).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, task);
    return task;
  }

  private async decodeMaterialInternal(
    key: string,
    fs: HammerProjectFS
  ): Promise<CachedMaterialEntry> {
    const vmt = await fs.loadParsedVmt(key);
    const texTarget = vmt?.baseTexture || key;
    const texEntry = fs.findTextureEntry(texTarget);

    if (!texEntry) {
      const fallback = this.getSyncPlaceholder(key);
      if (vmt) {
        fallback.vmt = vmt;
        fallback.material.color.setRGB(vmt.colorTint[0], vmt.colorTint[1], vmt.colorTint[2]);
        if (vmt.noCull) fallback.material.side = THREE.DoubleSide;
      }
      return fallback;
    }

    try {
      const bytes = await texEntry.readBytes();
      const canvas = await decodeImageBytesToCanvas(bytes, texEntry.ext);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      this.applyFiltering(tex);

      // Optional VMT $bumpmap normal texture decoding
      let normalMap: THREE.Texture | null = null;
      if (vmt?.bumpMap) {
        const bumpEntry = fs.findTextureEntry(vmt.bumpMap);
        if (bumpEntry) {
          try {
            const bumpBytes = await bumpEntry.readBytes();
            const bumpCanvas = await decodeImageBytesToCanvas(bumpBytes, bumpEntry.ext);
            const nTex = new THREE.CanvasTexture(bumpCanvas);
            nTex.colorSpace = THREE.NoColorSpace;
            nTex.wrapS = THREE.RepeatWrapping;
            nTex.wrapT = THREE.RepeatWrapping;
            this.applyFiltering(nTex);
            const prevNorm = this.normalTextures.get(key);
            if (prevNorm) prevNorm.dispose();
            this.normalTextures.set(key, nTex);
            normalMap = nTex;
          } catch {
            // Skip unreadable bump maps without blocking base diffuse material
          }
        }
      }

      const transparent = Boolean(vmt?.translucent);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        normalMap: normalMap ?? undefined,
        normalScale: normalMap ? new THREE.Vector2(0.8, 0.8) : undefined,
        roughness: key.includes('metal') ? 0.35 : 0.82,
        metalness: key.includes('metal') ? 0.65 : 0.05,
        transparent,
        alphaTest: vmt?.alphaTest ? 0.5 : 0,
        side: vmt?.noCull ? THREE.DoubleSide : THREE.FrontSide,
      });
      if (vmt) {
        mat.color.setRGB(vmt.colorTint[0], vmt.colorTint[1], vmt.colorTint[2]);
      }

      // Generate small thumbnail for the Texture Browser
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = 96;
      thumbCanvas.height = 96;
      const tCtx = thumbCanvas.getContext('2d')!;
      tCtx.drawImage(canvas, 0, 0, 96, 96);

      const old = this.cache.get(key);
      if (old) {
        old.texture?.dispose();
        old.material.dispose();
      }

      const resolved: CachedMaterialEntry = {
        key,
        material: mat,
        texture: tex,
        thumbnailUrl: thumbCanvas.toDataURL('image/png'),
        vmt,
        sourceLabel: texEntry.source === 'vpk' ? 'VPK' : 'Projeto',
        width: canvas.width,
        height: canvas.height,
      };
      this.cache.set(key, resolved);
      return resolved;
    } catch {
      return this.getSyncPlaceholder(key);
    }
  }
}
