import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, ArrowRight, Sun, Moon, RotateCcw } from 'lucide-react';
import { CATEGORY_LABELS, DEFAULT_DESKTOP_SHORTCUTS } from '../lib/assets';
import type { WindowKind } from '../types/desktop';
import { renderShortcutIcon } from './ShortcutIconGraphic';

interface GlobalSearchPopupProps {
  open: boolean;
  isStaff?: boolean;
  onClose: () => void;
  onOpenApp: (kind: WindowKind, opts?: { initialPath?: string }) => void;
  onToggleTheme: () => void;
  onResetIcons: () => void;
}

export function GlobalSearchPopup({
  open,
  isStaff = false,
  onClose,
  onOpenApp,
  onToggleTheme,
  onResetIcons,
}: GlobalSearchPopupProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const appItems = DEFAULT_DESKTOP_SHORTCUTS.filter(
      (s) =>
        (s.actionKind !== 'adminpanel' || isStaff) &&
        (!q ||
          s.label.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q) ||
          CATEGORY_LABELS[s.category].toLowerCase().includes(q))
    ).map((s) => ({
      id: s.id,
      title: s.label,
      subtitle: `${CATEGORY_LABELS[s.category]} · ${s.description}`,
      icon: renderShortcutIcon(s.icon, 'h-4 w-4'),
      run: () => onOpenApp(s.actionKind, { initialPath: s.initialPath }),
    }));

    const quickActions = [
      {
        id: 'act-theme',
        title: 'Alternar tema claro / escuro',
        subtitle: 'Ação rápida do sistema',
        icon: <Sun className="h-4 w-4 text-amber-400 dark:hidden" />,
        altIcon: <Moon className="hidden h-4 w-4 text-sky-400 dark:block" />,
        run: onToggleTheme,
      },
      {
        id: 'act-reset-icons',
        title: 'Reorganizar atalhos da área de trabalho',
        subtitle: 'Ação rápida do sistema',
        icon: <RotateCcw className="h-4 w-4 text-slate-400" />,
        altIcon: null,
        run: onResetIcons,
      },
    ].filter((a) => !q || a.title.toLowerCase().includes(q));

    return [
      ...appItems,
      ...quickActions.map((a) => ({
        id: a.id,
        title: a.title,
        subtitle: a.subtitle,
        icon: (
          <span className="inline-flex">
            {a.icon}
            {a.altIcon}
          </span>
        ),
        run: a.run,
      })),
    ];
  }, [query, isStaff, onOpenApp, onToggleTheme, onResetIcons]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => Math.min(results.length - 1, prev + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
    } else if (e.key === 'Enter' && results[activeIndex]) {
      e.preventDefault();
      results[activeIndex].run();
      onClose();
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-[940] bg-slate-950/35 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-label="Pesquisa global do sistema"
        className="fixed bottom-16 left-1/2 z-[960] flex max-h-[68vh] w-[min(92vw,560px)] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-slate-300/80 bg-white/95 text-slate-900 shadow-2xl backdrop-blur-xl dark:border-slate-700/80 dark:bg-slate-900/95 dark:text-slate-100"
      >
        <div className="flex items-center gap-2.5 border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Buscar aplicativos, ferramentas ou ações..."
            className="w-full bg-transparent text-sm focus:outline-none"
          />
          <kbd className="rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 font-mono-wiki text-[10px] text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
            Esc
          </kbd>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {results.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              Nenhum resultado para "{query}".
            </p>
          ) : (
            results.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  item.run();
                  onClose();
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors ${
                  idx === activeIndex
                    ? 'bg-sky-500/15 text-sky-900 dark:bg-sky-500/20 dark:text-sky-100'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-900/90 dark:border-slate-700 dark:bg-slate-950">
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold">{item.title}</span>
                  <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
                    {item.subtitle}
                  </span>
                </span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>
            ))
          )}
        </div>
      </div>
    </>
  );
}
