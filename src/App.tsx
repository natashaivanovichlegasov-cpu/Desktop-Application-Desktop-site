import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  FolderOpen,
  Info,
  Layers,
  Palette,
  RotateCcw,
  Terminal,
} from 'lucide-react';
import { DesktopMenus } from './components/DesktopMenus';
import { DesktopWindow } from './components/DesktopWindow';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GlobalContextMenu, type GlobalContextMenuState } from './components/GlobalContextMenu';
import { GlobalSearchPopup } from './components/GlobalSearchPopup';
import { renderShortcutIcon, renderWindowIcon } from './components/ShortcutIconGraphic';
import { Taskbar, type TaskbarMenuId } from './components/Taskbar';
import { UnsavedChangesModal } from './components/UnsavedChangesModal';
import { DEFAULT_DESKTOP_SHORTCUTS, WALLPAPERS } from './lib/assets';
import { applyAppearanceToDocument, useAppearancePrefs } from './lib/appearanceStore';
import { logPromptwAction } from './lib/promptwLogger';
import type {
  DesktopIconCoord,
  DesktopWindowState,
  ThemeMode,
  WallpaperId,
  WindowKind,
} from './types/desktop';

// Lazy-load heavy desktop applications for fast initial shell boot
const SystemExplorerWindow = lazy(() =>
  import('./components/SystemExplorerWindow').then((m) => ({ default: m.SystemExplorerWindow }))
);
const AppearanceWindow = lazy(() =>
  import('./components/AppearanceWindow').then((m) => ({ default: m.AppearanceWindow }))
);
const TaskManagerWindow = lazy(() =>
  import('./components/TaskManagerWindow').then((m) => ({ default: m.TaskManagerWindow }))
);
const ConsoleWindow = lazy(() =>
  import('./components/ConsoleWindow').then((m) => ({ default: m.ConsoleWindow }))
);
const PropertiesWindow = lazy(() =>
  import('./components/PropertiesWindow').then((m) => ({ default: m.PropertiesWindow }))
);
const NotepadWindow = lazy(() =>
  import('./components/NotepadWindow').then((m) => ({ default: m.NotepadWindow }))
);
const CalculatorWindow = lazy(() =>
  import('./components/CalculatorWindow').then((m) => ({ default: m.CalculatorWindow }))
);
const DictionaryWindow = lazy(() =>
  import('./components/DictionaryWindow').then((m) => ({ default: m.DictionaryWindow }))
);
const DocsEditorWindow = lazy(() =>
  import('./components/DocsEditorWindow').then((m) => ({ default: m.DocsEditorWindow }))
);
const SheetsEditorWindow = lazy(() =>
  import('./components/SheetsEditorWindow').then((m) => ({ default: m.SheetsEditorWindow }))
);
const ImpressEditorWindow = lazy(() =>
  import('./components/ImpressEditorWindow').then((m) => ({ default: m.ImpressEditorWindow }))
);
const DrawEditorWindow = lazy(() =>
  import('./components/DrawEditorWindow').then((m) => ({ default: m.DrawEditorWindow }))
);
const MathEditorWindow = lazy(() =>
  import('./components/MathEditorWindow').then((m) => ({ default: m.MathEditorWindow }))
);
const GimpEditorWindow = lazy(() =>
  import('./components/GimpEditorWindow').then((m) => ({ default: m.GimpEditorWindow }))
);
const PaintEditorWindow = lazy(() =>
  import('./components/PaintEditorWindow').then((m) => ({ default: m.PaintEditorWindow }))
);
const MidiEditorWindow = lazy(() =>
  import('./components/MidiEditorWindow').then((m) => ({ default: m.MidiEditorWindow }))
);
const AlphaPlayerV1Window = lazy(() =>
  import('./components/AlphaPlayerV1Window').then((m) => ({ default: m.AlphaPlayerV1Window }))
);
const CadStudioWindow = lazy(() => import('./components/CadStudioWindow'));
const Inventor3DWindow = lazy(() => import('./components/Inventor3DWindow'));
const VtfEditorWindow = lazy(() =>
  import('./components/VtfEditorWindow').then((m) => ({ default: m.VtfEditorWindow }))
);
const BspSrcWindow = lazy(() =>
  import('./components/BspSrcWindow').then((m) => ({ default: m.BspSrcWindow }))
);
const YouTubeLiveWindow = lazy(() => import('./components/YouTubeLiveWindow'));
const SourceGameWindow = lazy(() =>
  import('./components/SourceGameWindow').then((m) => ({ default: m.SourceGameWindow }))
);

const ICON_COORDS_KEY = 'wazzima_desktop_icon_coords_v1';
const THEME_KEY = 'wazzima_desktop_theme_v1';
const WALLPAPER_KEY = 'wazzima_desktop_wallpaper_v1';

const WINDOW_DEFAULTS: Record<WindowKind, { title: string; w: number; h: number }> = {
  filebrowser: { title: 'Navegador de Arquivos', w: 1080, h: 680 },
  docs: { title: 'Writer — Editor de Documentos', w: 1180, h: 720 },
  sheets: { title: 'Calc — Planilhas', w: 1180, h: 720 },
  impress: { title: 'Impress — Apresentações', w: 1180, h: 720 },
  draw: { title: 'Draw — Diagramas Vetoriais', w: 1180, h: 720 },
  math: { title: 'Math — Fórmulas Matemáticas', w: 1040, h: 660 },
  gimp: { title: 'GIMP — Editor de Imagem', w: 1220, h: 760 },
  paint: { title: 'Paint — Editor de Imagens JSON', w: 1080, h: 680 },
  midi: { title: 'Estúdio MIDI & Sintetizador', w: 1180, h: 720 },
  alphaPlayerV1: { title: 'Alpha Player V1 — Editor de Vídeo', w: 1240, h: 760 },
  ytlive: { title: 'livrewww V0.1 — Estúdio ao Vivo', w: 1180, h: 740 },
  sourcegame: { title: 'Source Engine — Arena 3D', w: 1220, h: 740 },
  cad: { title: 'CAD Studio — DWG / DXF', w: 1240, h: 760 },
  inventor3d: { title: 'CAD WAZ — Modelagem Paramétrica 3D', w: 1240, h: 760 },
  vtf: { title: 'Editor VTF — Valve Texture Format', w: 1180, h: 740 },
  bspsrc: { title: 'BSPSRC — Descompilador BSP → VMF', w: 1180, h: 740 },
  notepad: { title: 'Bloco de Notas', w: 1040, h: 680 },
  calculator: { title: 'Calculadora', w: 680, h: 620 },
  dictionary: { title: 'Dicionário da Língua Portuguesa', w: 1000, h: 660 },
  appearance: { title: 'Personalização & Aparência', w: 1000, h: 680 },
  taskmanager: { title: 'Gerenciador de Tarefas', w: 940, h: 600 },
  console: { title: 'Console do Sistema', w: 880, h: 540 },
  properties: { title: 'Propriedades do Sistema', w: 660, h: 520 },
};

function loadIconCoords(): Record<string, { x: number; y: number }> {
  try {
    const raw = window.localStorage.getItem(ICON_COORDS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as DesktopIconCoord[];
    if (!Array.isArray(parsed)) return {};
    const map: Record<string, { x: number; y: number }> = {};
    for (const item of parsed) {
      if (item && typeof item.iconId === 'string' && typeof item.x === 'number' && typeof item.y === 'number') {
        map[item.iconId] = { x: item.x, y: item.y };
      }
    }
    return map;
  } catch {
    return {};
  }
}

function persistIconCoords(coords: Record<string, { x: number; y: number }>) {
  try {
    const list: DesktopIconCoord[] = Object.entries(coords).map(([iconId, p]) => ({
      iconId,
      x: p.x,
      y: p.y,
    }));
    window.localStorage.setItem(ICON_COORDS_KEY, JSON.stringify(list));
  } catch {
    // ignore storage errors
  }
}

function AppLoadingFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-slate-50 text-xs text-slate-500 dark:bg-slate-950 dark:text-slate-400">
      Carregando aplicativo...
    </div>
  );
}

export default function App() {
  const appearancePrefs = useAppearancePrefs();

  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = window.localStorage.getItem(THEME_KEY);
      return saved === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  const [wallpaper, setWallpaper] = useState<WallpaperId>(() => {
    try {
      const saved = window.localStorage.getItem(WALLPAPER_KEY) as WallpaperId | null;
      return saved && saved in WALLPAPERS ? saved : 'horizon';
    } catch {
      return 'horizon';
    }
  });

  const [iconCoords, setIconCoords] = useState<Record<string, { x: number; y: number }>>(() =>
    loadIconCoords()
  );
  const [selectedIconId, setSelectedIconId] = useState<string | null>(null);
  const [windows, setWindows] = useState<DesktopWindowState[]>([]);
  const [activeWindowId, setActiveWindowId] = useState<string | null>(null);
  const [dirtyMap, setDirtyMap] = useState<Record<string, boolean>>({});
  const [pendingCloseIds, setPendingCloseIds] = useState<string[]>([]);
  const [activeMenu, setActiveMenu] = useState<TaskbarMenuId>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<GlobalContextMenuState | null>(null);
  const zCounterRef = useRef(20);
  const dragIconRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    applyAppearanceToDocument(appearancePrefs);
  }, [appearancePrefs]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      window.localStorage.setItem(WALLPAPER_KEY, wallpaper);
    } catch {
      // ignore
    }
  }, [wallpaper]);

  const setWindowDirty = useCallback((winId: string, dirty: boolean) => {
    setDirtyMap((prev) => {
      if (Boolean(prev[winId]) === dirty) return prev;
      const next = { ...prev };
      if (dirty) next[winId] = true;
      else delete next[winId];
      return next;
    });
  }, []);

  const dirtyWindowIds = useMemo(() => Object.keys(dirtyMap), [dirtyMap]);

  const openWindow = useCallback(
    (kind: WindowKind, opts?: { initialPath?: string; shortcutId?: string }) => {
      logPromptwAction('window', `Abrir "${kind}"`, 'action');
      const nextZ = ++zCounterRef.current;

      setWindows((prev) => {
        const existing = prev.find((w) => w.kind === kind);
        if (existing) {
          setActiveWindowId(existing.id);
          return prev.map((w) =>
            w.id === existing.id
              ? {
                  ...w,
                  minimized: false,
                  zIndex: nextZ,
                  initialPath: opts?.initialPath ?? w.initialPath,
                  shortcutId: opts?.shortcutId ?? w.shortcutId,
                }
              : w
          );
        }

        const vw = window.innerWidth;
        const vh = Math.max(400, window.innerHeight - 48);
        const def = WINDOW_DEFAULTS[kind];
        const offset = (prev.length % 6) * 24;
        const width = Math.max(360, Math.min(def.w, vw - 48));
        const height = Math.max(300, Math.min(def.h, vh - 36));
        const x = Math.max(16, Math.min(vw - width - 16, Math.round((vw - width) / 2) + offset));
        const y = Math.max(14, Math.min(vh - height - 12, Math.round((vh - height) / 2) + offset - 8));
        const id = `win-${kind}-${Date.now().toString(36)}`;

        const shortcutMeta = opts?.shortcutId
          ? DEFAULT_DESKTOP_SHORTCUTS.find((s) => s.id === opts.shortcutId)
          : undefined;

        const created: DesktopWindowState = {
          id,
          kind,
          title: shortcutMeta ? `Propriedades — ${shortcutMeta.label}` : def.title,
          x,
          y,
          width,
          height,
          zIndex: nextZ,
          minimized: false,
          maximized: vw < 768,
          initialPath: opts?.initialPath,
          shortcutId: opts?.shortcutId,
          openedAt: Date.now(),
        };
        setActiveWindowId(id);
        return [...prev, created];
      });
    },
    []
  );

  const focusWindow = useCallback((id: string) => {
    const nextZ = ++zCounterRef.current;
    setActiveWindowId(id);
    setWindows((prev) =>
      prev.map((w) => (w.id === id ? { ...w, zIndex: nextZ, minimized: false } : w))
    );
  }, []);

  const minimizeWindow = useCallback((id: string) => {
    setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, minimized: true } : w)));
    setActiveWindowId((cur) => (cur === id ? null : cur));
  }, []);

  const toggleMaximize = useCallback((id: string) => {
    const nextZ = ++zCounterRef.current;
    setWindows((prev) =>
      prev.map((w) =>
        w.id === id ? { ...w, maximized: !w.maximized, minimized: false, zIndex: nextZ } : w
      )
    );
    setActiveWindowId(id);
  }, []);

  const forceCloseIds = useCallback((ids: string[]) => {
    const idSet = new Set(ids);
    setWindows((prev) => prev.filter((w) => !idSet.has(w.id)));
    setDirtyMap((prev) => {
      const next = { ...prev };
      ids.forEach((id) => delete next[id]);
      return next;
    });
    setActiveWindowId((cur) => (cur && idSet.has(cur) ? null : cur));
    setPendingCloseIds([]);
  }, []);

  const requestCloseWindow = useCallback(
    (id: string) => {
      if (dirtyMap[id]) {
        setPendingCloseIds([id]);
        return;
      }
      forceCloseIds([id]);
    },
    [dirtyMap, forceCloseIds]
  );

  const updateBounds = useCallback(
    (id: string, bounds: Partial<Pick<DesktopWindowState, 'x' | 'y' | 'width' | 'height'>>) => {
      setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, ...bounds } : w)));
    },
    []
  );

  const cascadeWindows = useCallback(() => {
    const vw = window.innerWidth;
    const vh = Math.max(400, window.innerHeight - 48);
    setWindows((prev) =>
      prev.map((w, idx) => ({
        ...w,
        minimized: false,
        maximized: false,
        x: Math.min(Math.max(20, 40 + idx * 28), Math.max(20, vw - 420)),
        y: Math.min(Math.max(20, 30 + idx * 24), Math.max(20, vh - 320)),
        zIndex: ++zCounterRef.current,
      }))
    );
  }, []);

  const minimizeAll = useCallback(() => {
    setWindows((prev) => prev.map((w) => ({ ...w, minimized: true })));
    setActiveWindowId(null);
  }, []);

  const restoreAll = useCallback(() => {
    setWindows((prev) => prev.map((w) => ({ ...w, minimized: false })));
  }, []);

  const handleTaskbarWindowClick = useCallback(
    (id: string) => {
      const win = windows.find((w) => w.id === id);
      if (!win) return;
      if (activeWindowId === id && !win.minimized) {
        minimizeWindow(id);
      } else {
        focusWindow(id);
      }
    },
    [windows, activeWindowId, focusWindow, minimizeWindow]
  );

  const resetIcons = useCallback(() => {
    setIconCoords({});
    try {
      window.localStorage.removeItem(ICON_COORDS_KEY);
    } catch {
      // ignore
    }
  }, []);

  const toggleTheme = useCallback((next?: ThemeMode) => {
    setTheme((prev) => next ?? (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
        setActiveMenu(null);
      } else if (e.ctrlKey && e.shiftKey && e.key === 'Escape') {
        e.preventDefault();
        openWindow('taskmanager');
      } else if ((e.ctrlKey || e.metaKey) && e.key === '`') {
        e.preventDefault();
        openWindow('console');
      } else if (e.key === 'Escape') {
        setActiveMenu(null);
        setContextMenu(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openWindow]);

  // Drag handlers for desktop shortcuts
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragIconRef.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (Math.hypot(dx, dy) < 4) return;
      const maxX = Math.max(24, window.innerWidth - 104);
      const maxY = Math.max(24, window.innerHeight - 130);
      const nx = Math.max(8, Math.min(maxX, d.origX + dx));
      const ny = Math.max(8, Math.min(maxY, d.origY + dy));
      setIconCoords((prev) => ({ ...prev, [d.id]: { x: nx, y: ny } }));
    };
    const onUp = () => {
      if (!dragIconRef.current) return;
      dragIconRef.current = null;
      setIconCoords((prev) => {
        persistIconCoords(prev);
        return prev;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  const handleDesktopContextMenu = (e: React.MouseEvent) => {
    if (e.shiftKey) return; // Allow native browser menu with Shift+Right-Click
    const target = e.target as HTMLElement;
    if (target.closest('.os-window-frame') || target.closest('.os-shortcut-tile')) return;
    e.preventDefault();
    setActiveMenu(null);
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      entries: [
        { kind: 'header', id: 'hdr', label: 'Área de Trabalho' },
        {
          kind: 'action',
          id: 'open-explorer',
          label: 'Abrir Navegador de Arquivos',
          icon: <FolderOpen className="h-3.5 w-3.5 text-amber-500" />,
          onSelect: () => openWindow('filebrowser', { initialPath: 'raiz' }),
        },
        {
          kind: 'action',
          id: 'open-appearance',
          label: 'Personalizar Aparência',
          icon: <Palette className="h-3.5 w-3.5 text-sky-500" />,
          onSelect: () => openWindow('appearance'),
        },
        {
          kind: 'action',
          id: 'open-console',
          label: 'Abrir Console',
          icon: <Terminal className="h-3.5 w-3.5 text-emerald-500" />,
          shortcut: 'Ctrl+`',
          onSelect: () => openWindow('console'),
        },
        {
          kind: 'action',
          id: 'open-tm',
          label: 'Gerenciador de Tarefas',
          icon: <Activity className="h-3.5 w-3.5 text-sky-500" />,
          shortcut: 'Ctrl+Shift+Esc',
          onSelect: () => openWindow('taskmanager'),
        },
        { kind: 'separator', id: 'sep1' },
        {
          kind: 'action',
          id: 'cascade',
          label: 'Janelas em cascata',
          icon: <Layers className="h-3.5 w-3.5" />,
          onSelect: cascadeWindows,
        },
        {
          kind: 'action',
          id: 'reset-icons',
          label: 'Reorganizar atalhos',
          icon: <RotateCcw className="h-3.5 w-3.5" />,
          onSelect: resetIcons,
        },
        {
          kind: 'action',
          id: 'props',
          label: 'Propriedades do sistema',
          icon: <Info className="h-3.5 w-3.5" />,
          onSelect: () => openWindow('properties'),
        },
      ],
    });
  };

  const renderWindowBody = (win: DesktopWindowState) => {
    const onDirty = (dirty: boolean) => setWindowDirty(win.id, dirty);
    switch (win.kind) {
      case 'filebrowser':
        return <SystemExplorerWindow initialPath={win.initialPath} onOpenApp={openWindow} />;
      case 'appearance':
        return (
          <AppearanceWindow
            theme={theme}
            wallpaper={wallpaper}
            onChangeTheme={toggleTheme}
            onChangeWallpaper={setWallpaper}
          />
        );
      case 'taskmanager':
        return (
          <TaskManagerWindow
            windows={windows}
            activeWindowId={activeWindowId}
            onFocusWindow={focusWindow}
            onMinimizeWindow={minimizeWindow}
            onToggleMaximize={toggleMaximize}
            onCloseWindow={requestCloseWindow}
            onCascadeWindows={cascadeWindows}
            onMinimizeAll={minimizeAll}
            onRestoreAll={restoreAll}
          />
        );
      case 'console':
        return (
          <ConsoleWindow
            windows={windows}
            theme={theme}
            wallpaper={wallpaper}
            onOpenApp={openWindow}
            onCloseWindow={requestCloseWindow}
            onToggleTheme={toggleTheme}
            onChangeWallpaper={setWallpaper}
            onResetIcons={resetIcons}
          />
        );
      case 'properties':
        return (
          <PropertiesWindow
            shortcutId={win.shortcutId}
            theme={theme}
            wallpaper={wallpaper}
            openWindowCount={windows.length}
            onResetIcons={resetIcons}
            onOpenAppearance={() => openWindow('appearance')}
          />
        );
      case 'notepad':
        return <NotepadWindow onDirtyChange={onDirty} />;
      case 'calculator':
        return <CalculatorWindow />;
      case 'dictionary':
        return <DictionaryWindow />;
      case 'docs':
        return <DocsEditorWindow onDirtyChange={onDirty} />;
      case 'sheets':
        return <SheetsEditorWindow onDirtyChange={onDirty} />;
      case 'impress':
        return <ImpressEditorWindow onDirtyChange={onDirty} />;
      case 'draw':
        return <DrawEditorWindow onDirtyChange={onDirty} />;
      case 'math':
        return <MathEditorWindow onDirtyChange={onDirty} />;
      case 'gimp':
        return <GimpEditorWindow onDirtyChange={onDirty} />;
      case 'paint':
        return <PaintEditorWindow onDirtyChange={onDirty} />;
      case 'midi':
        return <MidiEditorWindow onDirtyChange={onDirty} />;
      case 'alphaPlayerV1':
        return <AlphaPlayerV1Window onDirtyChange={onDirty} />;
      case 'cad':
        return <CadStudioWindow />;
      case 'inventor3d':
        return <Inventor3DWindow />;
      case 'vtf':
        return <VtfEditorWindow onDirtyChange={onDirty} />;
      case 'bspsrc':
        return <BspSrcWindow />;
      case 'ytlive':
        return <YouTubeLiveWindow />;
      case 'sourcegame':
        return <SourceGameWindow />;
    }
  };

  const wp = WALLPAPERS[wallpaper];
  const pendingTitles = windows
    .filter((w) => pendingCloseIds.includes(w.id))
    .map((w) => w.title);

  return (
    <div
      className={`relative h-screen w-screen overflow-hidden select-none ${wp.className}`}
      onContextMenu={handleDesktopContextMenu}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          setSelectedIconId(null);
          setActiveMenu(null);
        }
      }}
    >
      {/* Wallpaper Image & Scrim */}
      {wp.image && (
        <img
          src={wp.image}
          alt={wp.label}
          referrerPolicy="no-referrer"
          className="os-wallpaper-img pointer-events-none fixed inset-0 h-full w-full object-cover"
        />
      )}
      <div className="os-wallpaper-scrim pointer-events-none fixed inset-0" />

      {/* Desktop Surface with Shortcuts */}
      <main
        className="os-desktop-area relative w-full overflow-hidden"
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            setSelectedIconId(null);
            setActiveMenu(null);
          }
        }}
      >
        {DEFAULT_DESKTOP_SHORTCUTS.map((sc) => {
          const pos = iconCoords[sc.id] ?? { x: sc.defaultX, y: sc.defaultY };
          const selected = selectedIconId === sc.id;
          return (
            <button
              key={sc.id}
              type="button"
              style={{ left: pos.x, top: pos.y }}
              onClick={() => setSelectedIconId(sc.id)}
              onDoubleClick={() => openWindow(sc.actionKind, { initialPath: sc.initialPath })}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                dragIconRef.current = {
                  id: sc.id,
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: pos.x,
                  origY: pos.y,
                };
              }}
              onContextMenu={(e) => {
                if (e.shiftKey) return;
                e.preventDefault();
                e.stopPropagation();
                setSelectedIconId(sc.id);
                setContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  entries: [
                    {
                      kind: 'action',
                      id: 'open',
                      label: `Abrir ${sc.label}`,
                      icon: renderShortcutIcon(sc.icon, 'h-3.5 w-3.5'),
                      onSelect: () => openWindow(sc.actionKind, { initialPath: sc.initialPath }),
                    },
                    { kind: 'separator', id: 'sep' },
                    {
                      kind: 'action',
                      id: 'props',
                      label: 'Propriedades',
                      icon: <Info className="h-3.5 w-3.5" />,
                      onSelect: () => openWindow('properties', { shortcutId: sc.id }),
                    },
                  ],
                });
              }}
              title={sc.description}
              className={`os-shortcut-tile absolute flex flex-col items-center gap-1.5 rounded-xl px-1.5 py-2 text-center transition-colors focus-visible:outline-2 focus-visible:outline-sky-400 ${
                selected
                  ? 'bg-sky-500/30 ring-1 ring-sky-400/70'
                  : 'hover:bg-white/10'
              }`}
            >
              <span className="os-shortcut-box flex items-center justify-center border border-white/15 bg-slate-950/65 shadow-lg backdrop-blur-md">
                {renderShortcutIcon(sc.icon, 'h-6 w-6')}
              </span>
              <span className="os-shortcut-label line-clamp-2 w-full leading-tight font-medium text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]">
                {sc.label}
              </span>
            </button>
          );
        })}

        {/* Open Desktop Windows */}
        {windows.map((win) => (
          <DesktopWindow
            key={win.id}
            win={win}
            isActive={win.id === activeWindowId}
            icon={renderWindowIcon(win.kind, 'h-4 w-4')}
            dirty={Boolean(dirtyMap[win.id])}
            onFocus={focusWindow}
            onMinimize={minimizeWindow}
            onToggleMaximize={toggleMaximize}
            onClose={requestCloseWindow}
            onMoveResize={updateBounds}
          >
            <ErrorBoundary>
              <Suspense fallback={<AppLoadingFallback />}>
                {renderWindowBody(win)}
              </Suspense>
            </ErrorBoundary>
          </DesktopWindow>
        ))}
      </main>

      {/* Menus, Global Search & Context Menu */}
      <DesktopMenus
        activeMenu={activeMenu}
        onClose={() => setActiveMenu(null)}
        onOpenApp={openWindow}
        onResetIcons={resetIcons}
        onCascadeWindows={cascadeWindows}
      />

      <GlobalSearchPopup
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onOpenApp={openWindow}
        onToggleTheme={() => toggleTheme()}
        onResetIcons={resetIcons}
      />

      <GlobalContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      <UnsavedChangesModal
        open={pendingCloseIds.length > 0}
        windowTitles={pendingTitles}
        onCancel={() => setPendingCloseIds([])}
        onDiscard={() => forceCloseIds(pendingCloseIds)}
      />

      <Taskbar
        windows={windows}
        activeWindowId={activeWindowId}
        activeMenu={activeMenu}
        searchOpen={searchOpen}
        theme={theme}
        dirtyWindowIds={dirtyWindowIds}
        onToggleMenu={(menu) => {
          setSearchOpen(false);
          setActiveMenu((cur) => (cur === menu ? null : menu));
        }}
        onOpenSearch={() => {
          setActiveMenu(null);
          setSearchOpen((prev) => !prev);
        }}
        onTaskbarWindowClick={handleTaskbarWindowClick}
        onShowAllWindows={restoreAll}
        onOpenTaskManager={() => openWindow('taskmanager')}
        onToggleTheme={() => toggleTheme()}
      />
    </div>
  );
}
