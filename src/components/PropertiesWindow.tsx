import { HardDrive, Monitor, Layers, RotateCcw } from 'lucide-react';
import { CATEGORY_LABELS, DEFAULT_DESKTOP_SHORTCUTS, WALLPAPERS } from '../lib/assets';
import type { DesktopShortcutDef, ThemeMode, WallpaperId } from '../types/desktop';
import { renderShortcutIcon } from './ShortcutIconGraphic';

interface PropertiesWindowProps {
  shortcutId?: string;
  theme: ThemeMode;
  wallpaper: WallpaperId;
  openWindowCount: number;
  onResetIcons: () => void;
  onOpenAppearance: () => void;
}

function getLocalStorageSize(): string {
  try {
    let total = 0;
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i) ?? '';
      const v = window.localStorage.getItem(k) ?? '';
      total += (k.length + v.length) * 2;
    }
    if (total < 1024) return `${total} B`;
    if (total < 1024 * 1024) return `${(total / 1024).toFixed(1)} KB`;
    return `${(total / (1024 * 1024)).toFixed(2)} MB`;
  } catch {
    return '0 B';
  }
}

export function PropertiesWindow({
  shortcutId,
  theme,
  wallpaper,
  openWindowCount,
  onResetIcons,
  onOpenAppearance,
}: PropertiesWindowProps) {
  const shortcut: DesktopShortcutDef | undefined = shortcutId
    ? DEFAULT_DESKTOP_SHORTCUTS.find((s) => s.id === shortcutId)
    : undefined;

  if (shortcut) {
    return (
      <div className="h-full overflow-y-auto bg-slate-50 p-5 text-xs text-slate-800 dark:bg-slate-950 dark:text-slate-100">
        <div className="flex items-center gap-3.5 border-b border-slate-200 pb-4 dark:border-slate-800">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-200 bg-slate-900 dark:border-slate-700">
            {renderShortcutIcon(shortcut.icon, 'h-6 w-6')}
          </div>
          <div>
            <h2 className="text-base font-semibold">{shortcut.label}</h2>
            <p className="text-slate-500 dark:text-slate-400">
              {CATEGORY_LABELS[shortcut.category]} · Atalho de aplicativo
            </p>
          </div>
        </div>

        <dl className="mt-4 divide-y divide-slate-200 dark:divide-slate-800">
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-slate-500 dark:text-slate-400">Identificador</dt>
            <dd className="font-mono-wiki">{shortcut.id}</dd>
          </div>
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-slate-500 dark:text-slate-400">Tipo de janela</dt>
            <dd className="font-mono-wiki">{shortcut.actionKind}</dd>
          </div>
          <div className="flex justify-between gap-4 py-2.5">
            <dt className="text-slate-500 dark:text-slate-400">Posição padrão</dt>
            <dd className="font-mono-wiki tabular-nums">
              {shortcut.defaultX}px, {shortcut.defaultY}px
            </dd>
          </div>
          <div className="py-2.5">
            <dt className="mb-1 text-slate-500 dark:text-slate-400">Descrição</dt>
            <dd className="leading-relaxed text-slate-700 dark:text-slate-300">
              {shortcut.description}
            </dd>
          </div>
        </dl>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-5 text-xs text-slate-800 dark:bg-slate-950 dark:text-slate-100">
      <div className="border-b border-slate-200 pb-4 dark:border-slate-800">
        <h2 className="text-base font-semibold">Propriedades do Sistema</h2>
        <p className="mt-0.5 text-slate-500 dark:text-slate-400">
          Wazzima Desktop · Ambiente local em TypeScript e React
        </p>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
            <Monitor className="h-4 w-4 text-sky-500" />
            <span>Viewport</span>
          </div>
          <p className="mt-2 font-mono-wiki text-sm font-semibold tabular-nums">
            {window.innerWidth}×{window.innerHeight}
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
            <Layers className="h-4 w-4 text-emerald-500" />
            <span>Janelas abertas</span>
          </div>
          <p className="mt-2 font-mono-wiki text-sm font-semibold tabular-nums">
            {openWindowCount}
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2 text-slate-500 dark:text-slate-400">
            <HardDrive className="h-4 w-4 text-amber-500" />
            <span>Uso localStorage</span>
          </div>
          <p className="mt-2 font-mono-wiki text-sm font-semibold tabular-nums">
            {getLocalStorageSize()}
          </p>
        </div>
      </div>

      <dl className="mt-5 divide-y divide-slate-200 dark:divide-slate-800">
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-slate-500 dark:text-slate-400">Tema</dt>
          <dd className="font-medium">{theme === 'dark' ? 'Escuro' : 'Claro'}</dd>
        </div>
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-slate-500 dark:text-slate-400">Papel de parede</dt>
          <dd className="font-medium">{WALLPAPERS[wallpaper].label}</dd>
        </div>
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-slate-500 dark:text-slate-400">Aplicativos instalados</dt>
          <dd className="font-mono-wiki tabular-nums">{DEFAULT_DESKTOP_SHORTCUTS.length}</dd>
        </div>
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-slate-500 dark:text-slate-400">Persistência</dt>
          <dd className="font-medium">Local no navegador (sem conta obrigatória)</dd>
        </div>
      </dl>

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onOpenAppearance}
          className="rounded-lg bg-sky-600 px-4 py-2 font-medium text-white transition-colors hover:bg-sky-500"
        >
          Personalizar Aparência
        </button>
        <button
          type="button"
          onClick={onResetIcons}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-4 py-2 font-medium transition-colors hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reorganizar Ícones
        </button>
      </div>
    </div>
  );
}
