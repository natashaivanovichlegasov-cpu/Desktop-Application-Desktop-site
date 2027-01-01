import type { LocalGalleryAsset } from '../types/desktop';

const STORAGE_KEY = 'wazzima_desktop_paint_gallery_v1';

export const IMAGE_CATEGORIES = [
  { id: 'geral', label: 'Geral' },
  { id: 'ilustracao', label: 'Ilustração' },
  { id: 'diagrama', label: 'Diagrama' },
  { id: 'icone', label: 'Ícone' },
  { id: 'rascunho', label: 'Rascunho' },
] as const;

export function loadLocalGallery(): LocalGalleryAsset[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LocalGalleryAsset =>
        item &&
        typeof item.id === 'string' &&
        typeof item.title === 'string' &&
        typeof item.payloadJson === 'string'
    );
  } catch {
    return [];
  }
}

export function saveLocalGalleryAsset(asset: LocalGalleryAsset): LocalGalleryAsset[] {
  const existing = loadLocalGallery();
  const idx = existing.findIndex((i) => i.id === asset.id);
  const next =
    idx >= 0
      ? existing.map((item, i) => (i === idx ? asset : item))
      : [asset, ...existing];
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // quota fallback: trim oldest if needed
    const trimmed = next.slice(0, Math.max(1, next.length - 1));
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore if storage full
    }
    return trimmed;
  }
  return next;
}

export function deleteLocalGalleryAsset(id: string): LocalGalleryAsset[] {
  const next = loadLocalGallery().filter((item) => item.id !== id);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}
