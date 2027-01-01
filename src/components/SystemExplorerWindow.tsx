import { useMemo, useState } from 'react';
import {
  ChevronRight,
  Folder,
  FolderOpen,
  Grid2x2,
  List,
  Search,
  HardDrive,
  ArrowLeft,
  ArrowUp,
  ExternalLink,
} from 'lucide-react';
import { CATEGORY_LABELS, DEFAULT_DESKTOP_SHORTCUTS } from '../lib/assets';
import type { DesktopShortcutDef, WindowKind } from '../types/desktop';
import { renderShortcutIcon } from './ShortcutIconGraphic';

interface SystemExplorerWindowProps {
  initialPath?: string;
  onOpenApp: (kind: WindowKind, opts?: { initialPath?: string; shortcutId?: string }) => void;
}

type FolderId =
  | 'raiz'
  | 'escritorio'
  | 'midia'
  | 'engenharia'
  | 'utilitarios'
  | 'sistema'
  | 'musica';

const FOLDERS: Array<{ id: FolderId; label: string; description: string }> = [
  { id: 'raiz', label: 'Todos os Aplicativos', description: 'Catálogo completo do ambiente desktop' },
  { id: 'escritorio', label: 'Escritório', description: 'Writer, Calc, Impress, Draw e Math' },
  { id: 'midia', label: 'Criação & Mídia', description: 'GIMP, Paint, MIDI, Alpha Player, Studio e Arena 3D' },
  { id: 'engenharia', label: 'Engenharia & CAD', description: 'CAD Studio 2D, CAD WAZ 3D, VTF e BSPSRC' },
  { id: 'utilitarios', label: 'Utilitários', description: 'Bloco de Notas, Calculadora e Dicionário' },
  { id: 'sistema', label: 'Sistema', description: 'Aparência, Gerenciador de Tarefas e Console' },
  { id: 'musica', label: 'Faixas de Áudio', description: 'Biblioteca local public/music integrada ao Alpha Player' },
];

const LOCAL_AUDIO_FILES = [
  { name: 'oceano_calmo_ambient.mp3', folder: 'ambiente', mood: 'Ambiente' },
  { name: 'trailer_epico_drone.mp3', folder: 'cinema', mood: 'Cinema' },
  { name: 'horizonte_synth_112bpm.mp3', folder: 'eletronica', mood: 'Eletrônica' },
  { name: 'pulso_neon_122bpm.mp3', folder: 'eletronica', mood: 'Eletrônica' },
  { name: 'brisa_estudo_chill.mp3', folder: 'lofi', mood: 'Lo-fi' },
  { name: 'cafe_noite_lofi.mp3', folder: 'lofi', mood: 'Lo-fi' },
];

function resolveInitialFolder(path?: string): FolderId {
  if (!path) return 'raiz';
  const norm = path.toLowerCase();
  if (FOLDERS.some((f) => f.id === norm)) return norm as FolderId;
  return 'raiz';
}

export function SystemExplorerWindow({ initialPath, onOpenApp }: SystemExplorerWindowProps) {
  const [currentFolder, setCurrentFolder] = useState<FolderId>(() => resolveInitialFolder(initialPath));
  const [history, setHistory] = useState<FolderId[]>([resolveInitialFolder(initialPath)]);
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const navigate = (folder: FolderId) => {
    setCurrentFolder(folder);
    setSelectedId(null);
    setHistory((prev) => (prev[prev.length - 1] === folder ? prev : [...prev.slice(-15), folder]));
  };

  const goBack = () => {
    setHistory((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.slice(0, -1);
      setCurrentFolder(next[next.length - 1]);
      return next;
    });
  };

  const apps = useMemo(() => {
    const q = query.trim().toLowerCase();
    return DEFAULT_DESKTOP_SHORTCUTS.filter((item) => {
      if (item.actionKind === 'filebrowser') return false;
      if (currentFolder !== 'raiz' && currentFolder !== 'musica' && item.category !== currentFolder) {
        return false;
      }
      if (!q) return true;
      return (
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        CATEGORY_LABELS[item.category].toLowerCase().includes(q)
      );
    });
  }, [currentFolder, query]);

  const activeFolderMeta = FOLDERS.find((f) => f.id === currentFolder) ?? FOLDERS[0];
  const selectedApp: DesktopShortcutDef | undefined = apps.find((a) => a.id === selectedId);

  const filteredMusic = useMemo(() => {
    const q = query.trim().toLowerCase();
    return LOCAL_AUDIO_FILES.filter(
      (f) => !q || f.name.toLowerCase().includes(q) || f.mood.toLowerCase().includes(q)
    );
  }, [query]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Address / Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={goBack}
            disabled={history.length <= 1}
            title="Voltar"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => navigate('raiz')}
            disabled={currentFolder === 'raiz'}
            title="Subir para raiz"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950">
          <HardDrive className="h-3.5 w-3.5 shrink-0 text-sky-500" />
          <button
            type="button"
            onClick={() => navigate('raiz')}
            className="whitespace-nowrap font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
          >
            Sistema
          </button>
          {currentFolder !== 'raiz' && (
            <>
              <ChevronRight className="h-3 w-3 shrink-0 text-slate-400" />
              <span className="truncate font-semibold">{activeFolderMeta.label}</span>
            </>
          )}
        </div>

        <div className="relative w-48 sm:w-56">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filtrar aplicativos..."
            className="h-8 w-full rounded-md border border-slate-200 bg-slate-50 pr-2.5 pl-8 text-xs focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div className="flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            title="Visualização em grade"
            className={`inline-flex h-7 w-7 items-center justify-center rounded transition-colors ${
              viewMode === 'grid'
                ? 'bg-white text-sky-600 shadow-xs dark:bg-slate-900 dark:text-sky-400'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
            }`}
          >
            <Grid2x2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('list')}
            title="Visualização em lista"
            className={`inline-flex h-7 w-7 items-center justify-center rounded transition-colors ${
              viewMode === 'list'
                ? 'bg-white text-sky-600 shadow-xs dark:bg-slate-900 dark:text-sky-400'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
            }`}
          >
            <List className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Main Split */}
      <div className="flex min-h-0 flex-1">
        {/* Sidebar Tree */}
        <aside className="hidden w-56 shrink-0 flex-col border-r border-slate-200 bg-white/70 p-2.5 md:flex dark:border-slate-800 dark:bg-slate-900/60">
          <p className="px-2 pb-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
            Pastas do Sistema
          </p>
          <nav className="space-y-0.5">
            {FOLDERS.map((folder) => {
              const active = currentFolder === folder.id;
              return (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => navigate(folder.id)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                    active
                      ? 'bg-sky-500/15 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
                  }`}
                >
                  {active ? (
                    <FolderOpen className="h-4 w-4 shrink-0 text-amber-500" />
                  ) : (
                    <Folder className="h-4 w-4 shrink-0 text-amber-500/80" />
                  )}
                  <span className="truncate">{folder.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="mt-auto border-t border-slate-200 pt-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <p className="px-2">
              {currentFolder === 'musica'
                ? `${filteredMusic.length} faixas MP3`
                : `${apps.length} aplicativos`}
            </p>
          </div>
        </aside>

        {/* Content Viewport */}
        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-2.5 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-semibold">{activeFolderMeta.label}</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {activeFolderMeta.description}
              </p>
            </div>
            <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
              {currentFolder === 'musica'
                ? `${filteredMusic.length} arquivos`
                : `${apps.length} itens`}
            </span>
          </div>

          {currentFolder === 'musica' ? (
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2 font-medium">Arquivo</th>
                    <th className="px-3 py-2 font-medium">Pasta</th>
                    <th className="px-3 py-2 font-medium">Estilo</th>
                    <th className="px-3 py-2 text-right font-medium">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredMusic.map((track) => (
                    <tr
                      key={track.name}
                      className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50"
                    >
                      <td className="px-3 py-2 font-mono-wiki">{track.name}</td>
                      <td className="px-3 py-2 text-slate-500 dark:text-slate-400">
                        public/music/{track.folder}
                      </td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{track.mood}</td>
                      <td className="px-3 py-2 text-right">
                        <a
                          href={`/music/${track.folder}/${track.name}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Ouvir
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : apps.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
              Nenhum aplicativo corresponde à busca "{query}".
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {apps.map((app) => {
                const selected = selectedId === app.id;
                return (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => setSelectedId(app.id)}
                    onDoubleClick={() => onOpenApp(app.actionKind, { initialPath: app.initialPath })}
                    className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors ${
                      selected
                        ? 'border-sky-500 bg-sky-500/10'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700 dark:hover:bg-slate-800/80'
                    }`}
                  >
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-900 dark:border-slate-700 dark:bg-slate-950">
                      {renderShortcutIcon(app.icon, 'h-5 w-5')}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{app.label}</p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {CATEGORY_LABELS[app.category]}
                      </p>
                      <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                        {app.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2 font-medium">Aplicativo</th>
                    <th className="px-3 py-2 font-medium">Categoria</th>
                    <th className="px-3 py-2 font-medium">Descrição</th>
                    <th className="px-3 py-2 text-right font-medium">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {apps.map((app) => (
                    <tr
                      key={app.id}
                      onDoubleClick={() => onOpenApp(app.actionKind, { initialPath: app.initialPath })}
                      className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50"
                    >
                      <td className="whitespace-nowrap px-3 py-2 font-semibold">
                        <div className="flex items-center gap-2">
                          {renderShortcutIcon(app.icon, 'h-4 w-4')}
                          <span>{app.label}</span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-slate-500 dark:text-slate-400">
                        {CATEGORY_LABELS[app.category]}
                      </td>
                      <td className="max-w-md truncate px-3 py-2 text-slate-600 dark:text-slate-300">
                        {app.description}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => onOpenApp(app.actionKind, { initialPath: app.initialPath })}
                          className="rounded-md bg-sky-600 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-sky-500"
                        >
                          Abrir
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </main>

        {/* Details Footer/Pane */}
        {selectedApp && currentFolder !== 'musica' && (
          <aside className="hidden w-64 shrink-0 flex-col border-l border-slate-200 bg-white p-4 xl:flex dark:border-slate-800 dark:bg-slate-900">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-200 bg-slate-900 dark:border-slate-700 dark:bg-slate-950">
              {renderShortcutIcon(selectedApp.icon, 'h-6 w-6')}
            </div>
            <h3 className="mt-3 text-sm font-semibold">{selectedApp.label}</h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {CATEGORY_LABELS[selectedApp.category]} · Aplicativo Desktop
            </p>
            <p className="mt-3 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {selectedApp.description}
            </p>
            <button
              type="button"
              onClick={() => onOpenApp(selectedApp.actionKind, { initialPath: selectedApp.initialPath })}
              className="mt-4 w-full rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-sky-500"
            >
              Abrir {selectedApp.label}
            </button>
          </aside>
        )}
      </div>
    </div>
  );
}
