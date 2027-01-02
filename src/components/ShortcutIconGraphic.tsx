import {
  Activity,
  BookA,
  Box,
  Calculator,
  Clapperboard,
  Compass,
  Database,
  FileCode,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Gamepad2,
  Hammer,
  Image as ImageIcon,
  Layers,
  Music,
  NotebookPen,
  Palette,
  Presentation,
  Radio,
  Settings,
  Shapes,
  ShieldCheck,
  Sigma,
  Terminal,
} from 'lucide-react';
import type { ShortcutIconName, WindowKind } from '../types/desktop';

export function renderShortcutIcon(icon: ShortcutIconName, className = 'h-5 w-5') {
  switch (icon) {
    case 'folder':
      return <FolderOpen className={`${className} text-amber-400`} />;
    case 'fileText':
      return <FileText className={`${className} text-blue-400`} />;
    case 'spreadsheet':
      return <FileSpreadsheet className={`${className} text-emerald-400`} />;
    case 'presentation':
      return <Presentation className={`${className} text-orange-400`} />;
    case 'shapes':
      return <Shapes className={`${className} text-amber-300`} />;
    case 'sigma':
      return <Sigma className={`${className} text-rose-400`} />;
    case 'image':
      return <ImageIcon className={`${className} text-sky-400`} />;
    case 'layers':
      return <Layers className={`${className} text-violet-400`} />;
    case 'music':
      return <Music className={`${className} text-emerald-400`} />;
    case 'clapperboard':
      return <Clapperboard className={`${className} text-indigo-400`} />;
    case 'calculator':
      return <Calculator className={`${className} text-cyan-400`} />;
    case 'bookA':
      return <BookA className={`${className} text-amber-300`} />;
    case 'notebookPen':
      return <NotebookPen className={`${className} text-lime-400`} />;
    case 'palette':
      return <Palette className={`${className} text-sky-300`} />;
    case 'compass':
      return <Compass className={`${className} text-cyan-300`} />;
    case 'box':
      return <Box className={`${className} text-amber-400`} />;
    case 'fileCode':
      return <FileCode className={`${className} text-orange-300`} />;
    case 'hammer':
      return <Hammer className={`${className} text-amber-400`} />;
    case 'radio':
      return <Radio className={`${className} text-rose-400`} />;
    case 'gamepad':
      return <Gamepad2 className={`${className} text-amber-400`} />;
    case 'activity':
      return <Activity className={`${className} text-sky-400`} />;
    case 'terminal':
      return <Terminal className={`${className} text-emerald-400`} />;
    case 'settings':
      return <Settings className={`${className} text-slate-300`} />;
    case 'database':
      return <Database className={`${className} text-sky-400`} />;
    case 'shield':
      return <ShieldCheck className={`${className} text-amber-400`} />;
  }
}

export function renderWindowIcon(kind: WindowKind, className = 'h-3.5 w-3.5') {
  switch (kind) {
    case 'filebrowser':
      return <FolderOpen className={`${className} text-amber-500`} />;
    case 'docs':
      return <FileText className={`${className} text-blue-500`} />;
    case 'sheets':
      return <FileSpreadsheet className={`${className} text-emerald-500`} />;
    case 'impress':
      return <Presentation className={`${className} text-orange-500`} />;
    case 'draw':
      return <Shapes className={`${className} text-amber-500`} />;
    case 'math':
      return <Sigma className={`${className} text-rose-500`} />;
    case 'gimp':
      return <Layers className={`${className} text-violet-500`} />;
    case 'paint':
      return <ImageIcon className={`${className} text-sky-500`} />;
    case 'midi':
      return <Music className={`${className} text-emerald-500`} />;
    case 'alphaPlayerV1':
      return <Clapperboard className={`${className} text-indigo-500`} />;
    case 'ytlive':
      return <Radio className={`${className} text-rose-500`} />;
    case 'sourcegame':
      return <Gamepad2 className={`${className} text-amber-500`} />;
    case 'cad':
      return <Compass className={`${className} text-cyan-500`} />;
    case 'inventor3d':
      return <Box className={`${className} text-amber-500`} />;
    case 'vtf':
      return <ImageIcon className={`${className} text-orange-500`} />;
    case 'bspsrc':
      return <FileCode className={`${className} text-orange-500`} />;
    case 'hammer':
      return <Hammer className={`${className} text-amber-500`} />;
    case 'notepad':
      return <NotebookPen className={`${className} text-lime-500`} />;
    case 'calculator':
      return <Calculator className={`${className} text-sky-500`} />;
    case 'dictionary':
      return <BookA className={`${className} text-amber-500`} />;
    case 'appearance':
      return <Palette className={`${className} text-sky-500`} />;
    case 'taskmanager':
      return <Activity className={`${className} text-sky-500`} />;
    case 'console':
      return <Terminal className={`${className} text-emerald-500`} />;
    case 'properties':
      return <Settings className={`${className} text-slate-400`} />;
    case 'cloudsync':
      return <Database className={`${className} text-sky-500`} />;
    case 'adminpanel':
      return <ShieldCheck className={`${className} text-amber-500`} />;
  }
}
