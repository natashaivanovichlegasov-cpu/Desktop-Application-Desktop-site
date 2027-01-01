import { useEffect, useState } from 'react';
import {
  Activity,
  Database,
  Layers,
  LayoutGrid,
  Moon,
  Search,
  Sun,
  Wrench,
} from 'lucide-react';
import type { DesktopWindowState, ThemeMode } from '../types/desktop';
import { renderWindowIcon } from './ShortcutIconGraphic';

export type TaskbarMenuId = 'start' | 'tools' | null;

interface TaskbarProps {
  windows: DesktopWindowState[];
  activeWindowId: string | null;
  activeMenu: TaskbarMenuId;
  searchOpen: boolean;
  theme: ThemeMode;
  dirtyWindowIds: string[];
  onToggleMenu: (menu: Exclude<TaskbarMenuId, null>) => void;
  onOpenSearch: () => void;
  onTaskbarWindowClick: (id: string) => void;
  onShowAllWindows: () => void;
  onOpenTaskManager: () => void;
  onOpenCloudSync: () => void;
  onToggleTheme: () => void;
}

export function Taskbar({
  windows,
  activeWindowId,
  activeMenu,
  searchOpen,
  theme,
  dirtyWindowIds,
  onToggleMenu,
  onOpenSearch,
  onTaskbarWindowClick,
  onShowAllWindows,
  onOpenTaskManager,
  onOpenCloudSync,
  onToggleTheme,
}: TaskbarProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const timeLabel = now.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
  const dateLabel = now.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  const btnBase =
    'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-sky-400';

  return (
    <footer
      data-ctx-taskbar="true"
      className="taskbar os-taskbar fixed right-0 bottom-0 left-0 z-[900] flex items-center justify-between gap-2 border-t border-slate-300/70 bg-slate-100/90 px-2.5 text-slate-800 backdrop-blur-xl dark:border-slate-800/90 dark:bg-slate-950/90 dark:text-slate-100"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
        <button
          id="startBtn"
          type="button"
          onClick={() => onToggleMenu('start')}
          className={`${btnBase} ${
            activeMenu === 'start'
              ? 'bg-sky-600 text-white'
              : 'bg-slate-200/80 text-slate-900 hover:bg-slate-300/80 dark:bg-slate-800/90 dark:text-white dark:hover:bg-slate-700'
          }`}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
          <span>Iniciar</span>
        </button>

        <button
          id="globalSearchBtn"
          type="button"
          onClick={onOpenSearch}
          title="Pesquisa global (Ctrl+K)"
          aria-label="Pesquisa global"
          className={`inline-flex h-8 shrink-0 items-center gap-2 rounded-lg border px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-sky-400 md:w-48 lg:w-56 ${
            searchOpen
              ? 'border-sky-500/60 bg-sky-600 text-white'
              : 'border-slate-300/80 bg-white/80 text-slate-600 hover:bg-white hover:text-slate-900 dark:border-slate-700/80 dark:bg-slate-900/80 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
          }`}
        >
          <Search className="h-3.5 w-3.5 shrink-0" />
          <span className="hidden truncate md:inline">Buscar aplicativos...</span>
          <kbd
            className={`ml-auto hidden rounded px-1 py-0.5 font-mono-wiki text-[10px] lg:inline-block ${
              searchOpen
                ? 'bg-sky-500/40 text-white'
                : 'border border-slate-300 bg-slate-100 text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400'
            }`}
          >
            Ctrl+K
          </kbd>
        </button>

        <button
          type="button"
          onClick={() => onToggleMenu('tools')}
          className={`${btnBase} ${
            activeMenu === 'tools'
              ? 'bg-sky-600 text-white'
              : 'hover:bg-slate-200/80 dark:hover:bg-slate-800'
          }`}
        >
          <Wrench className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Ferramentas</span>
        </button>

        {windows.length > 0 && (
          <div className="mx-1 h-5 w-px shrink-0 bg-slate-300/80 dark:bg-slate-700/80" />
        )}

        <div className="flex min-w-0 items-center gap-1">
          {windows.map((win) => {
            const isActive = win.id === activeWindowId && !win.minimized;
            const isDirty = dirtyWindowIds.includes(win.id);
            return (
              <button
                key={win.id}
                type="button"
                onClick={() => onTaskbarWindowClick(win.id)}
                title={win.title}
                className={`inline-flex h-8 max-w-[175px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  isActive
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-900 dark:bg-sky-500/20 dark:text-sky-100'
                    : win.minimized
                    ? 'border-transparent bg-slate-200/40 text-slate-500 hover:bg-slate-200/80 dark:bg-slate-800/40 dark:text-slate-400 dark:hover:bg-slate-800'
                    : 'border-slate-300/60 bg-white/70 text-slate-800 hover:bg-white dark:border-slate-700/60 dark:bg-slate-900/70 dark:text-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                {renderWindowIcon(win.kind, 'h-3.5 w-3.5 shrink-0')}
                <span className="truncate">{win.title}</span>
                {isDirty && (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                    title="Alterações não salvas"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onShowAllWindows}
          title="Restaurar todas as janelas"
          aria-label="Restaurar todas as janelas"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-200/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
        >
          <Layers className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={onOpenCloudSync}
          title="Banco Firebase — Don't play fool, Chronus"
          aria-label="Banco Firebase"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-200/80 hover:text-sky-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-sky-400"
        >
          <Database className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={onOpenTaskManager}
          title="Gerenciador de Tarefas (Ctrl+Shift+Esc)"
          aria-label="Gerenciador de Tarefas"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-200/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
        >
          <Activity className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Mudar para tema claro' : 'Mudar para tema escuro'}
          aria-label={theme === 'dark' ? 'Mudar para tema claro' : 'Mudar para tema escuro'}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-200/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <div className="ml-1 flex flex-col items-end justify-center px-1.5 leading-tight">
          <span className="font-mono-wiki text-xs font-semibold tabular-nums">{timeLabel}</span>
          <span className="font-mono-wiki text-[10px] text-slate-500 tabular-nums dark:text-slate-400">
            {dateLabel}
          </span>
        </div>
      </div>
    </footer>
  );
}
