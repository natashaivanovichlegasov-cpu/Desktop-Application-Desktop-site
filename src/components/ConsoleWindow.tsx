import { useEffect, useRef, useState } from 'react';
import { Terminal } from 'lucide-react';
import { DEFAULT_DESKTOP_SHORTCUTS, WALLPAPERS } from '../lib/assets';
import type { DesktopWindowState, ThemeMode, WallpaperId, WindowKind } from '../types/desktop';

interface ConsoleWindowProps {
  windows: DesktopWindowState[];
  theme: ThemeMode;
  wallpaper: WallpaperId;
  onOpenApp: (kind: WindowKind, opts?: { initialPath?: string }) => void;
  onCloseWindow: (id: string) => void;
  onToggleTheme: (next?: ThemeMode) => void;
  onChangeWallpaper: (wp: WallpaperId) => void;
  onResetIcons: () => void;
}

interface LogLine {
  id: number;
  kind: 'cmd' | 'out' | 'err';
  text: string;
}

const APP_ALIASES: Record<string, WindowKind> = {
  arquivos: 'filebrowser',
  explorer: 'filebrowser',
  filebrowser: 'filebrowser',
  writer: 'docs',
  docs: 'docs',
  calc: 'sheets',
  sheets: 'sheets',
  impress: 'impress',
  draw: 'draw',
  math: 'math',
  gimp: 'gimp',
  paint: 'paint',
  midi: 'midi',
  video: 'alphaPlayerV1',
  alpha: 'alphaPlayerV1',
  alphaplayer: 'alphaPlayerV1',
  cad: 'cad',
  inventor: 'inventor3d',
  cad3d: 'inventor3d',
  inventor3d: 'inventor3d',
  vtf: 'vtf',
  bspsrc: 'bspsrc',
  hammer: 'hammer',
  vmf: 'hammer',
  valve: 'hammer',
  arena: 'sourcegame',
  source: 'sourcegame',
  sourcegame: 'sourcegame',
  live: 'ytlive',
  ytlive: 'ytlive',
  studio: 'ytlive',
  notas: 'notepad',
  notepad: 'notepad',
  calculadora: 'calculator',
  calculator: 'calculator',
  dicionario: 'dictionary',
  dictionary: 'dictionary',
  aparencia: 'appearance',
  appearance: 'appearance',
  tarefas: 'taskmanager',
  taskmanager: 'taskmanager',
  propriedades: 'properties',
  properties: 'properties',
  cloud: 'cloudsync',
  firebase: 'cloudsync',
  chronus: 'cloudsync',
  db: 'cloudsync',
  admin: 'adminpanel',
  burocrata: 'adminpanel',
  checkuser: 'adminpanel',
  usuarios: 'adminpanel',
  adminpanel: 'adminpanel',
};

const INITIAL_LINES: LogLine[] = [
  { id: 1, kind: 'out', text: 'Wazzima Desktop Shell — Console do Sistema' },
  { id: 2, kind: 'out', text: 'Digite "help" para listar os comandos disponíveis.' },
];

export function ConsoleWindow({
  windows,
  theme,
  wallpaper,
  onOpenApp,
  onCloseWindow,
  onToggleTheme,
  onChangeWallpaper,
  onResetIcons,
}: ConsoleWindowProps) {
  const [lines, setLines] = useState<LogLine[]>(INITIAL_LINES);
  const [input, setInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const nextIdRef = useRef(3);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lines]);

  const append = (kind: LogLine['kind'], text: string) => {
    const id = nextIdRef.current++;
    setLines((prev) => [...prev.slice(-240), { id, kind, text }]);
  };

  const runCommand = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    append('cmd', `> ${trimmed}`);
    setHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
    setHistoryIdx(-1);

    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const arg = parts.slice(1).join(' ');

    switch (cmd) {
      case 'help':
      case 'ajuda':
        append(
          'out',
          [
            'Comandos disponíveis:',
            '  help / ajuda              — Exibe esta lista',
            '  apps / ls                 — Lista todos os aplicativos desktop',
            '  open <app>                — Abre um aplicativo (ex.: open cad, open midi, open gimp)',
            '  windows / ps              — Lista janelas abertas no momento',
            '  close <id|all>            — Fecha uma janela pelo ID ou todas',
            '  theme <dark|light|toggle> — Alterna o tema visual',
            '  wallpaper <id>            — Troca papel de parede (horizon, studio, slate, midnight)',
            '  reset-icons               — Reorganiza os atalhos na área de trabalho',
            '  date                      — Mostra data e hora atuais',
            '  sysinfo                   — Exibe informações do ambiente local',
            '  echo <texto>              — Imprime uma mensagem',
            '  clear / cls               — Limpa o terminal',
          ].join('\n')
        );
        return;

      case 'clear':
      case 'cls':
        setLines([]);
        return;

      case 'apps':
      case 'ls':
        append(
          'out',
          DEFAULT_DESKTOP_SHORTCUTS.map(
            (s) => `  ${s.actionKind.padEnd(14)} · ${s.label} — ${s.description}`
          ).join('\n')
        );
        return;

      case 'open':
      case 'abrir': {
        const key = arg.toLowerCase();
        const kind = APP_ALIASES[key];
        if (!kind) {
          append('err', `Aplicativo "${arg || '(vazio)'}" não encontrado. Use "apps" para ver a lista.`);
          return;
        }
        onOpenApp(kind);
        append('out', `Abrindo "${kind}"...`);
        return;
      }

      case 'windows':
      case 'ps':
        if (windows.length === 0) {
          append('out', 'Nenhuma janela aberta.');
        } else {
          append(
            'out',
            windows
              .map(
                (w) =>
                  `  ${w.id} · ${w.kind} · "${w.title}" ${w.minimized ? '(minimizada)' : w.maximized ? '(maximizada)' : ''}`
              )
              .join('\n')
          );
        }
        return;

      case 'close':
      case 'fechar':
        if (!arg) {
          append('err', 'Informe o ID da janela ou "all".');
          return;
        }
        if (arg.toLowerCase() === 'all') {
          windows.forEach((w) => onCloseWindow(w.id));
          append('out', `Fechando ${windows.length} janela(s).`);
          return;
        }
        const match = windows.find((w) => w.id === arg || w.kind === arg.toLowerCase());
        if (!match) {
          append('err', `Janela "${arg}" não encontrada.`);
          return;
        }
        onCloseWindow(match.id);
        append('out', `Janela "${match.title}" encerrada.`);
        return;

      case 'theme':
      case 'tema': {
        const next = arg.toLowerCase();
        if (next === 'dark' || next === 'light') {
          onToggleTheme(next);
          append('out', `Tema alterado para ${next}.`);
        } else {
          onToggleTheme();
          append('out', `Tema alternado (atual anterior: ${theme}).`);
        }
        return;
      }

      case 'wallpaper': {
        const wp = arg.toLowerCase() as WallpaperId;
        if (!(wp in WALLPAPERS)) {
          append('err', `Use um dos papéis de parede: ${Object.keys(WALLPAPERS).join(', ')}`);
          return;
        }
        onChangeWallpaper(wp);
        append('out', `Papel de parede alterado para "${WALLPAPERS[wp].label}".`);
        return;
      }

      case 'reset-icons':
        onResetIcons();
        append('out', 'Posição dos atalhos restaurada para o padrão.');
        return;

      case 'date':
      case 'data':
        append('out', new Date().toLocaleString('pt-BR'));
        return;

      case 'sysinfo':
        append(
          'out',
          [
            `Resolução: ${window.innerWidth}×${window.innerHeight} px`,
            `Tema ativo: ${theme}`,
            `Papel de parede: ${wallpaper} (${WALLPAPERS[wallpaper].label})`,
            `Janelas abertas: ${windows.length}`,
            `Aplicativos disponíveis: ${DEFAULT_DESKTOP_SHORTCUTS.length}`,
            `Idioma do navegador: ${navigator.language}`,
          ].join('\n')
        );
        return;

      case 'echo':
        append('out', arg);
        return;

      default:
        append('err', `Comando não reconhecido: "${cmd}". Digite "help" para ajuda.`);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      runCommand(input);
      setInput('');
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(history.length - 1, historyIdx + 1);
      setHistoryIdx(next);
      setInput(history[next] ?? '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setInput('');
        return;
      }
      const next = historyIdx - 1;
      setHistoryIdx(next);
      setInput(history[next] ?? '');
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const parts = input.split(/\s+/);
      if (parts.length === 2 && (parts[0] === 'open' || parts[0] === 'abrir')) {
        const prefix = parts[1].toLowerCase();
        const found = Object.keys(APP_ALIASES).find((k) => k.startsWith(prefix));
        if (found) setInput(`${parts[0]} ${found}`);
      }
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950 font-mono-wiki text-xs text-slate-100">
      <div className="flex shrink-0 items-center justify-between border-b border-slate-800 bg-slate-900/90 px-3 py-2">
        <div className="flex items-center gap-2 text-slate-300">
          <Terminal className="h-3.5 w-3.5 text-emerald-400" />
          <span className="font-semibold">Console do Sistema</span>
        </div>
        <button
          type="button"
          onClick={() => setLines([])}
          className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 transition-colors hover:bg-slate-800"
        >
          Limpar
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3 leading-relaxed">
        {lines.map((line) => (
          <pre
            key={line.id}
            className={`whitespace-pre-wrap break-words font-mono-wiki ${
              line.kind === 'cmd'
                ? 'text-sky-400'
                : line.kind === 'err'
                ? 'text-rose-400'
                : 'text-slate-200'
            }`}
          >
            {line.text}
          </pre>
        ))}
        <div ref={endRef} />
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-slate-800 bg-slate-900/80 px-3 py-2">
        <span className="text-emerald-400">$</span>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          autoFocus
          placeholder='Digite um comando (ex.: help, open cad, theme light)...'
          className="w-full bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
        />
      </div>
    </div>
  );
}
