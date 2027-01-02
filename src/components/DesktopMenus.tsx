import {
  Activity,
  Database,
  FolderOpen,
  Info,
  Layers,
  LogOut,
  Palette,
  RotateCcw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { ASSETS, CATEGORY_LABELS, DEFAULT_DESKTOP_SHORTCUTS } from '../lib/assets';
import type { DesktopShortcutDef, WindowKind } from '../types/desktop';
import { renderShortcutIcon } from './ShortcutIconGraphic';
import type { TaskbarMenuId } from './Taskbar';

interface DesktopMenusProps {
  activeMenu: TaskbarMenuId;
  userEmail?: string | null;
  encryptionActive?: boolean;
  isStaff?: boolean;
  onSignOut?: () => void;
  onClose: () => void;
  onOpenApp: (kind: WindowKind, opts?: { initialPath?: string; shortcutId?: string }) => void;
  onResetIcons: () => void;
  onCascadeWindows: () => void;
}

const CATEGORIES: DesktopShortcutDef['category'][] = [
  'escritorio',
  'midia',
  'engenharia',
  'utilitarios',
  'sistema',
];

export function DesktopMenus({
  activeMenu,
  userEmail,
  encryptionActive,
  isStaff = false,
  onSignOut,
  onClose,
  onOpenApp,
  onResetIcons,
  onCascadeWindows,
}: DesktopMenusProps) {
  if (!activeMenu) return null;

  const visibleShortcuts = DEFAULT_DESKTOP_SHORTCUTS.filter(
    (s) => s.actionKind !== 'adminpanel' || isStaff
  );

  const panelClass =
    'fixed bottom-14 z-[950] overflow-hidden rounded-xl border border-slate-300/80 bg-white/95 text-slate-900 shadow-2xl backdrop-blur-xl dark:border-slate-700/80 dark:bg-slate-900/95 dark:text-slate-100';
  const itemClass =
    'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-slate-100 dark:hover:bg-slate-800';

  const launch = (kind: WindowKind, opts?: { initialPath?: string }) => {
    onOpenApp(kind, opts);
    onClose();
  };

  return (
    <>
      <div
        className="fixed inset-0 z-[920]"
        onClick={onClose}
        aria-hidden="true"
      />

      {activeMenu === 'start' && (
        <div
          id="startMenu"
          className={`${panelClass} left-2.5 flex max-h-[78vh] w-[min(92vw,360px)] flex-col`}
        >
          <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-300/80 bg-slate-900 shadow-xs dark:border-slate-700">
              <img
                src={ASSETS.coreEmblem}
                alt="Emblema Wazzima Desktop"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">Wazzima Desktop</p>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                {visibleShortcuts.length} aplicativos integrados
              </p>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
            {CATEGORIES.map((cat) => {
              const items = visibleShortcuts.filter((s) => s.category === cat);
              if (items.length === 0) return null;
              return (
                <div key={cat} className="mb-3 last:mb-0">
                  <p className="px-2 pb-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {CATEGORY_LABELS[cat]}
                  </p>
                  <div className="space-y-0.5">
                    {items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => launch(item.actionKind, { initialPath: item.initialPath })}
                        className={itemClass}
                      >
                        {renderShortcutIcon(item.icon, 'h-4 w-4 shrink-0')}
                        <span className="truncate">{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {userEmail && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/90 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/70">
              <div className="min-w-0">
                <p className="truncate text-[11px] font-medium text-slate-700 dark:text-slate-200">
                  {userEmail}
                </p>
                {encryptionActive && (
                  <p className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400">
                    <ShieldCheck className="h-3 w-3" />
                    <span>Criptografia ativa</span>
                  </p>
                )}
              </div>
              {onSignOut && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSignOut();
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-slate-200/70 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <LogOut className="h-3 w-3" />
                  <span>Sair</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {activeMenu === 'tools' && (
        <div id="toolsMenu" className={`${panelClass} left-28 w-64 sm:left-64`}>
          <div className="border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800">
            <p className="text-xs font-semibold">Ferramentas do Sistema</p>
          </div>
          <div className="space-y-0.5 p-2">
            <button
              type="button"
              onClick={() => launch('filebrowser', { initialPath: 'raiz' })}
              className={itemClass}
            >
              <FolderOpen className="h-4 w-4 text-amber-500" />
              <span>Navegador de Arquivos</span>
            </button>
            <button
              type="button"
              onClick={() => launch('appearance')}
              className={itemClass}
            >
              <Palette className="h-4 w-4 text-sky-500" />
              <span>Personalização & Aparência</span>
            </button>
            <button
              type="button"
              onClick={() => launch('taskmanager')}
              className={itemClass}
            >
              <Activity className="h-4 w-4 text-sky-500" />
              <span>Gerenciador de Tarefas</span>
            </button>
            <button
              type="button"
              onClick={() => launch('console')}
              className={itemClass}
            >
              <Terminal className="h-4 w-4 text-emerald-500" />
              <span>Console do Sistema</span>
            </button>
            <button
              type="button"
              onClick={() => launch('cloudsync')}
              className={itemClass}
            >
              <Database className="h-4 w-4 text-sky-500" />
              <span>Banco Firebase (Chronus)</span>
            </button>
            {isStaff && (
              <button
                type="button"
                onClick={() => launch('adminpanel')}
                className={itemClass}
              >
                <ShieldCheck className="h-4 w-4 text-amber-500" />
                <span>Administração & CheckUser</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => launch('properties')}
              className={itemClass}
            >
              <Info className="h-4 w-4 text-slate-400" />
              <span>Propriedades</span>
            </button>

            <div className="my-1 border-t border-slate-200 dark:border-slate-800" />

            <button
              type="button"
              onClick={() => {
                onCascadeWindows();
                onClose();
              }}
              className={itemClass}
            >
              <Layers className="h-4 w-4 text-slate-400" />
              <span>Organizar janelas em cascata</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onResetIcons();
                onClose();
              }}
              className={itemClass}
            >
              <RotateCcw className="h-4 w-4 text-slate-400" />
              <span>Reorganizar ícones</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
}
