export type WallpaperId = 'horizon' | 'studio' | 'slate' | 'midnight';
export type ThemeMode = 'dark' | 'light';

export type WindowKind =
  | 'filebrowser'
  | 'paint'
  | 'gimp'
  | 'midi'
  | 'docs'
  | 'sheets'
  | 'impress'
  | 'draw'
  | 'math'
  | 'calculator'
  | 'dictionary'
  | 'notepad'
  | 'appearance'
  | 'vtf'
  | 'bspsrc'
  | 'hammer'
  | 'cad'
  | 'inventor3d'
  | 'ytlive'
  | 'sourcegame'
  | 'alphaPlayerV1'
  | 'taskmanager'
  | 'console'
  | 'properties'
  | 'cloudsync'
  | 'adminpanel';

export interface DesktopWindowState {
  id: string;
  kind: WindowKind;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  minimized: boolean;
  maximized: boolean;
  initialPath?: string;
  shortcutId?: string;
  openedAt?: number;
}

export interface DesktopIconCoord {
  iconId: string;
  x: number;
  y: number;
}

export type ShortcutIconName =
  | 'folder'
  | 'fileText'
  | 'spreadsheet'
  | 'presentation'
  | 'shapes'
  | 'sigma'
  | 'image'
  | 'layers'
  | 'music'
  | 'clapperboard'
  | 'calculator'
  | 'bookA'
  | 'notebookPen'
  | 'palette'
  | 'compass'
  | 'box'
  | 'fileCode'
  | 'hammer'
  | 'radio'
  | 'gamepad'
  | 'activity'
  | 'terminal'
  | 'settings'
  | 'database'
  | 'shield';

export interface DesktopShortcutDef {
  id: string;
  label: string;
  description: string;
  category: 'sistema' | 'escritorio' | 'midia' | 'engenharia' | 'utilitarios';
  icon: ShortcutIconName;
  actionKind: WindowKind;
  initialPath?: string;
  defaultX: number;
  defaultY: number;
}

export interface LocalGalleryAsset {
  id: string;
  title: string;
  description: string;
  category: string;
  width: number;
  height: number;
  sizeBytes: number;
  payloadJson: string;
  dataUrl: string;
  updatedAt: number;
}
