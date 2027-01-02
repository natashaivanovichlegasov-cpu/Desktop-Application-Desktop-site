import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  Copy,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FileUp,
  FlipHorizontal2,
  FolderOpen,
  FolderSync,
  Grid,
  Grid3x3,
  Hammer,
  Layers,
  Magnet,
  Maximize2,
  MousePointer2,
  Package,
  PaintBucket,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  Replace,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Star,
  Sun,
  Trash2,
  Undo2,
} from 'lucide-react';
import { extractPakFileEntry, parseBsp } from '../lib/bspsrc/bspParser';
import { decompileBspToVmf, DEFAULT_BSPSRC_OPTIONS } from '../lib/bspsrc/vmfDecompiler';
import {
  BUILTIN_DEV_TEXTURES,
  HammerTextureCache,
  type TextureFilterMode,
} from '../lib/hammer/textureCache';
import {
  DEFAULT_VISGROUPS,
  buildCompileBundleZip,
  checkMapProblems,
  clipSolidByWorldPlane,
  cloneEntityWithNewIds,
  cloneSolidWithNewIds,
  collectUsedMaterials,
  computeMapStats,
  createArchSolids,
  createBrushByShape,
  createStairsSolids,
  createStarterHammerMap,
  exportMapToObj,
  extractEntityConnections,
  fitTextureToSolidFace,
  flipSolidAxis,
  formatVec3,
  generateCompileScripts,
  getSolidBounds,
  justifySideTexture,
  makeSolidHollow,
  parseVec3String,
  parseVmf,
  replaceMaterialInMap,
  rotateSolid90,
  runEnhancedDiagnostics,
  serializeVmf,
  setSolidBounds,
  snapSolidToGrid,
  translateSolid,
  updateSideTextureTransform,
  type ClipKeepMode,
  type CompileOptions,
  type CompilePreset,
  type CordonBounds,
  type ExtendedBrushShape,
  type HammerMapDocument,
  type MapProblemItem,
  type TransformAxis,
  type UvJustifyMode,
  type Vec3,
  type VisGroupFlags,
  type VmfEntity,
  type VmfSolid,
} from '../lib/hammer/vmfEngine';
import {
  HammerProjectFS,
  normalizeAssetPath,
  normalizeMaterialKey,
  type AssetSourceKind,
  type ParsedMdlInfo,
  type ParsedVmtMaterial,
} from '../lib/hammer/vpkReader';
import { HammerViewport2D } from './HammerViewport2D';
import { HammerViewport3D, type SkyPreset, type ViewportDisplayMode } from './HammerViewport3D';

type ActiveTool = 'select' | 'block' | 'texture' | 'entity' | 'clip';
type InspectorTab = 'textures' | 'models' | 'scene' | 'properties' | 'project' | 'compile';
type LayoutMode = 'quad' | '3d';
type TextureFilterScope = 'all' | 'used' | 'favorites';

interface PickerWindow extends Window {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
    id?: string;
  }) => Promise<FileSystemDirectoryHandle>;
}

const ENTITY_TEMPLATES = [
  'info_player_start',
  'light',
  'light_environment',
  'prop_static',
  'env_cubemap',
] as const;

const BRUSH_SHAPES: Array<{ id: ExtendedBrushShape; label: string }> = [
  { id: 'box', label: 'Bloco' },
  { id: 'ramp', label: 'Rampa' },
  { id: 'stairs', label: 'Escada' },
  { id: 'arch', label: 'Arco' },
  { id: 'cylinder8', label: 'Cil. 8' },
  { id: 'cylinder12', label: 'Cil. 12' },
  { id: 'cylinder16', label: 'Cil. 16' },
];

const GRID_STEPS = [1, 2, 4, 8, 16, 32, 64, 128] as const;
const MAX_HISTORY = 60;
const DRAFT_STORAGE_KEY = 'wazzima_hammer_draft_v1';

function sanitizeSafeFileName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'mapa';
}

function triggerDownload(content: string | Uint8Array, fileName: string, mime: string) {
  const payload: BlobPart =
    typeof content === 'string' ? content : new Uint8Array(content);
  const blob = new Blob([payload], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function cloneDocSnapshot(d: HammerMapDocument): HammerMapDocument {
  return JSON.parse(JSON.stringify(d)) as HammerMapDocument;
}

interface HammerEditorWindowProps {
  onDirtyChange?: (dirty: boolean) => void;
}

export function HammerEditorWindow({ onDirtyChange }: HammerEditorWindowProps) {
  const projectFsRef = useRef<HammerProjectFS | null>(null);
  if (!projectFsRef.current) {
    projectFsRef.current = new HammerProjectFS();
  }
  const projectFs = projectFsRef.current;

  const textureCacheRef = useRef<HammerTextureCache | null>(null);
  if (!textureCacheRef.current) {
    textureCacheRef.current = new HammerTextureCache();
  }
  const textureCache = textureCacheRef.current;

  const [doc, setDoc] = useState<HammerMapDocument>(() => createStarterHammerMap());
  const docRef = useRef(doc);
  docRef.current = doc;

  const undoStackRef = useRef<HammerMapDocument[]>([]);
  const redoStackRef = useRef<HammerMapDocument[]>([]);
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });

  const [fsRevision, setFsRevision] = useState(0);
  const [activeTool, setActiveTool] = useState<ActiveTool>('select');
  const [brushShape, setBrushShape] = useState<ExtendedBrushShape>('box');
  const [clipKeep, setClipKeep] = useState<ClipKeepMode>('both');
  const [entityTemplate, setEntityTemplate] = useState<string>('prop_static');
  const [activeMaterial, setActiveMaterial] = useState<string>('dev/dev_measuregeneric01b');
  const [displayMode, setDisplayMode] = useState<ViewportDisplayMode>('textured');
  const [skyPreset, setSkyPreset] = useState<SkyPreset>('studio');
  const [wireOverlay, setWireOverlay] = useState(false);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('quad');
  const [gridSize, setGridSize] = useState<number>(16);
  const [visGroups, setVisGroups] = useState<VisGroupFlags>(DEFAULT_VISGROUPS);
  const [cordon, setCordon] = useState<CordonBounds>({
    enabled: false,
    min: [-512, -512, -256],
    max: [512, 512, 256],
  });
  const [mapProblems, setMapProblems] = useState<MapProblemItem[] | null>(null);
  const [hasSavedDraft, setHasSavedDraft] = useState<boolean>(() => {
    try {
      return Boolean(window.localStorage.getItem(DRAFT_STORAGE_KEY));
    } catch {
      return false;
    }
  });
  const [previewLights, setPreviewLights] = useState(false);
  const [showGrid3D, setShowGrid3D] = useState(true);
  const [filterMode, setFilterMode] = useState<TextureFilterMode>('smooth');

  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('textures');
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [resetCamSignal, setResetCamSignal] = useState(0);
  const [frameSelSignal, setFrameSelSignal] = useState(0);

  const [selectedSolidId, setSelectedSolidId] = useState<number | null>(null);
  const [selectedSideId, setSelectedSideId] = useState<number | null>(null);
  const [selectedEntityId, setSelectedEntityId] = useState<number | null>(null);

  const [textureQuery, setTextureQuery] = useState('');
  const [textureScope, setTextureScope] = useState<TextureFilterScope>('all');
  const [favoriteMats, setFavoriteMats] = useState<string[]>([
    'dev/dev_measuregeneric01b',
    'dev/dev_concrete',
    'dev/dev_brick',
    'tools/toolsnodraw',
    'tools/toolsskybox',
  ]);
  const [replaceFrom, setReplaceFrom] = useState('');
  const [replaceTo, setReplaceTo] = useState('');
  const [showReplaceBox, setShowReplaceBox] = useState(false);

  const [modelQuery, setModelQuery] = useState('');
  const [sceneQuery, setSceneQuery] = useState('');
  const [thumbMap, setThumbMap] = useState<Record<string, { url: string; source: string; size?: string }>>({});
  const thumbMapRef = useRef(thumbMap);
  thumbMapRef.current = thumbMap;
  const [inspectedVmt, setInspectedVmt] = useState<ParsedVmtMaterial | null>(null);
  const [inspectedMdl, setInspectedMdl] = useState<ParsedMdlInfo | null>(null);
  const [showScriptPreview, setShowScriptPreview] = useState(false);

  const [autoWatch, setAutoWatch] = useState(true);
  const [lastSyncMsg, setLastSyncMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{ kind: 'info' | 'ok' | 'warn' | 'err'; text: string } | null>(null);

  const [newPropKey, setNewPropKey] = useState('');
  const [newPropValue, setNewPropValue] = useState('');

  const [compileOpts, setCompileOpts] = useState<CompileOptions>({
    preset: 'fast',
    gameDir: 'C:\\SteamLibrary\\steamapps\\common\\SourceSDK\\hl2',
    sdkBinDir: 'C:\\SteamLibrary\\steamapps\\common\\SourceSDK\\bin',
    threads: 4,
    runGameAfter: false,
    copyToMaps: true,
  });

  const mapInputRef = useRef<HTMLInputElement>(null);
  const vpkInputRef = useRef<HTMLInputElement>(null);
  const modelsInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      textureCache.clear();
    };
  }, [textureCache]);

  // Debounced local draft autosave once user has edited the map
  const draftTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (historyCounts.undo === 0) return;
    if (draftTimerRef.current !== null) window.clearTimeout(draftTimerRef.current);
    draftTimerRef.current = window.setTimeout(() => {
      try {
        window.localStorage.setItem(
          DRAFT_STORAGE_KEY,
          JSON.stringify({ doc, savedAt: Date.now() })
        );
      } catch {
        // Ignore storage quota errors
      }
    }, 900);
    return () => {
      if (draftTimerRef.current !== null) window.clearTimeout(draftTimerRef.current);
    };
  }, [doc, historyCounts.undo]);

  const showNotice = useCallback((kind: 'info' | 'ok' | 'warn' | 'err', text: string) => {
    setStatusNotice({ kind, text });
  }, []);

  const markDirty = useCallback(() => {
    onDirtyChange?.(true);
  }, [onDirtyChange]);

  const syncHistoryCounts = useCallback(() => {
    setHistoryCounts({
      undo: undoStackRef.current.length,
      redo: redoStackRef.current.length,
    });
  }, []);

  const pushUndoSnapshot = useCallback(() => {
    undoStackRef.current.push(cloneDocSnapshot(docRef.current));
    if (undoStackRef.current.length > MAX_HISTORY) {
      undoStackRef.current.shift();
    }
    redoStackRef.current = [];
    syncHistoryCounts();
  }, [syncHistoryCounts]);

  const commitDoc = useCallback(
    (updater: (prev: HammerMapDocument) => HammerMapDocument) => {
      pushUndoSnapshot();
      setDoc((prev) => updater(prev));
      markDirty();
    },
    [pushUndoSnapshot, markDirty]
  );

  const handleUndo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    redoStackRef.current.push(cloneDocSnapshot(docRef.current));
    setDoc(prev);
    syncHistoryCounts();
    markDirty();
    showNotice('info', 'Ação desfeita.');
  }, [syncHistoryCounts, markDirty, showNotice]);

  const handleRedo = useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push(cloneDocSnapshot(docRef.current));
    setDoc(next);
    syncHistoryCounts();
    markDirty();
    showNotice('info', 'Ação refeita.');
  }, [syncHistoryCounts, markDirty, showNotice]);

  const bumpFs = useCallback(() => {
    textureCache.clear();
    setThumbMap({});
    setFsRevision((v) => v + 1);
  }, [textureCache]);

  const toggleFilterMode = useCallback(() => {
    const next: TextureFilterMode = filterMode === 'smooth' ? 'pixel' : 'smooth';
    setFilterMode(next);
    textureCache.setFilterMode(next);
    setFsRevision((v) => v + 1);
    showNotice('info', `Filtro de texturas: ${next === 'pixel' ? 'Pixelado (Nearest)' : 'Suave (Anisotrópico)'}.`);
  }, [filterMode, textureCache, showNotice]);

  // Derived project summary and lists
  const fsSummary = useMemo(() => {
    void fsRevision;
    return projectFs.getSummary();
  }, [projectFs, fsRevision]);

  const usedMaterials = useMemo(() => collectUsedMaterials(doc), [doc]);
  const entityConnections = useMemo(() => extractEntityConnections(doc), [doc]);

  const allMaterialItems = useMemo<
    Array<{ name: string; source: AssetSourceKind | 'dev'; hasVmt: boolean; hasVtf: boolean }>
  >(() => {
    void fsRevision;
    const builtins: Array<{ name: string; source: AssetSourceKind | 'dev'; hasVmt: boolean; hasVtf: boolean }> =
      BUILTIN_DEV_TEXTURES.map((name) => ({
        name,
        source: 'dev',
        hasVmt: false,
        hasVtf: false,
      }));
    const mounted = projectFs.listMaterialNames().map((m) => ({
      ...m,
      source: m.source as AssetSourceKind | 'dev',
    }));
    return [...mounted, ...builtins];
  }, [projectFs, fsRevision]);

  const filteredMaterials = useMemo(() => {
    const usedSet = new Set(usedMaterials.map((m) => normalizeMaterialKey(m)));
    const favSet = new Set(favoriteMats.map((m) => normalizeMaterialKey(m)));
    let list = allMaterialItems.slice();
    if (textureScope === 'used') {
      list = list.filter((item) => usedSet.has(normalizeMaterialKey(item.name)));
      // Include used materials not yet in projectFs (e.g. missing from VPK)
      for (const um of usedMaterials) {
        const key = normalizeMaterialKey(um);
        if (!list.some((i) => normalizeMaterialKey(i.name) === key)) {
          list.push({ name: key, source: 'dev', hasVmt: false, hasVtf: false });
        }
      }
    } else if (textureScope === 'favorites') {
      list = list.filter((item) => favSet.has(normalizeMaterialKey(item.name)));
    }
    const q = textureQuery.trim().toLowerCase();
    return (q ? list.filter((item) => item.name.toLowerCase().includes(q)) : list).slice(0, 72);
  }, [allMaterialItems, textureQuery, textureScope, usedMaterials, favoriteMats]);

  const filteredModels = useMemo(() => {
    void fsRevision;
    const models = projectFs.listModels();
    const q = modelQuery.trim().toLowerCase();
    return (q ? models.filter((m) => m.normalizedPath.includes(q)) : models).slice(0, 120);
  }, [projectFs, fsRevision, modelQuery]);

  const projectMaps = useMemo(() => {
    void fsRevision;
    return projectFs.listMaps();
  }, [projectFs, fsRevision]);

  const mapStats = useMemo(() => computeMapStats(doc), [doc]);

  const diagnostics = useMemo(() => {
    void fsRevision;
    return runEnhancedDiagnostics(doc, projectFs);
  }, [doc, projectFs, fsRevision]);

  // Lazily decode thumbnails for visible textures
  useEffect(() => {
    if (!inspectorOpen || inspectorTab !== 'textures') return;
    let cancelled = false;

    const loadVisible = async () => {
      for (const item of filteredMaterials.slice(0, 48)) {
        if (cancelled) break;
        const key = normalizeMaterialKey(item.name);
        if (thumbMapRef.current[key]) continue;
        const entry =
          item.source === 'dev'
            ? textureCache.getSyncPlaceholder(key)
            : await textureCache.resolveMaterial(key, projectFs);
        if (cancelled) break;
        setThumbMap((prev) =>
          prev[key]
            ? prev
            : {
                ...prev,
                [key]: {
                  url: entry.thumbnailUrl,
                  source: entry.sourceLabel,
                  size: `${entry.width}×${entry.height}`,
                },
              }
        );
      }
    };

    void loadVisible();
    return () => {
      cancelled = true;
    };
  }, [inspectorOpen, inspectorTab, filteredMaterials, projectFs, textureCache, fsRevision]);

  // Live project root folder watcher
  const rescanLiveProject = useCallback(
    async (silent = false) => {
      if (!projectFs.liveDirHandle) return;
      try {
        const res = await projectFs.mountLiveDirectoryHandle(projectFs.liveDirHandle, 'project');
        if (res.changedFiles.length > 0) {
          for (const changed of res.changedFiles) {
            if (/\.(vmt|vtf|png|jpg|jpeg|webp)$/i.test(changed)) {
              const matKey = normalizeMaterialKey(changed.replace(/^materials\//i, ''));
              textureCache.invalidate(matKey);
            }
          }
          setThumbMap({});
          setFsRevision((v) => v + 1);
          const now = new Date().toLocaleTimeString('pt-BR');
          setLastSyncMsg(`${now} · ${res.changedFiles.length} alterado(s)`);
          showNotice(
            'ok',
            `Tempo real: ${res.changedFiles.length} arquivo(s) atualizado(s) (${res.changedFiles.slice(0, 2).join(', ')}).`
          );
        } else if (!silent) {
          setFsRevision((v) => v + 1);
          const now = new Date().toLocaleTimeString('pt-BR');
          setLastSyncMsg(`${now} · ${res.entriesAdded} arquivo(s)`);
          showNotice('info', `Pasta raiz reescaneada: ${res.entriesAdded} arquivo(s) compatíveis.`);
        }
      } catch (err) {
        if (!silent) {
          showNotice('err', `Erro ao atualizar pasta raiz: ${(err as Error).message}`);
        }
      }
    },
    [projectFs, textureCache, showNotice]
  );

  useEffect(() => {
    if (!autoWatch || !fsSummary.liveWriteSupported) return;
    const timer = window.setInterval(() => {
      void rescanLiveProject(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [autoWatch, fsSummary.liveWriteSupported, rescanLiveProject]);

  // --- File / Folder Handlers ---
  const loadMapFromBytes = useCallback(
    async (bytes: Uint8Array, fileName: string) => {
      if (/\.bsp$/i.test(fileName)) {
        const bsp = parseBsp(bytes, fileName);
        let pakImported = 0;
        if (bsp.pakFileBytes && bsp.pakEntries.length > 0) {
          for (const entry of bsp.pakEntries) {
            const norm = normalizeAssetPath(entry.name);
            const extMatch = norm.match(/\.([a-z0-9]+)$/i);
            const ext = extMatch ? extMatch[1].toLowerCase() : '';
            if (!['vmt', 'vtf', 'mdl', 'png', 'jpg'].includes(ext)) continue;
            const data = extractPakFileEntry(bsp.pakFileBytes, entry);
            if (!data) continue;
            projectFs.registerEntry({
              normalizedPath: norm,
              displayPath: entry.name,
              ext,
              source: 'bsp-pak',
              sizeBytes: data.byteLength,
              readBytes: async () => data,
            });
            pakImported++;
          }
        }
        const decomp = decompileBspToVmf(bsp, DEFAULT_BSPSRC_OPTIONS);
        const parsed = parseVmf(decomp.vmf, fileName.replace(/\.bsp$/i, ''));
        undoStackRef.current = [];
        redoStackRef.current = [];
        syncHistoryCounts();
        setDoc(parsed);
        setSelectedSolidId(null);
        setSelectedSideId(null);
        setSelectedEntityId(null);
        if (pakImported > 0) bumpFs();
        onDirtyChange?.(false);
        showNotice(
          'ok',
          `BSP "${fileName}" descompilado: ${parsed.solids.length} sólido(s), ${parsed.entities.length} entidade(s)${
            pakImported > 0 ? `, ${pakImported} textura(s)/asset(s) extraído(s) do pakfile.` : '.'
          }`
        );
      } else {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        const parsed = parseVmf(text, fileName);
        undoStackRef.current = [];
        redoStackRef.current = [];
        syncHistoryCounts();
        setDoc(parsed);
        setSelectedSolidId(null);
        setSelectedSideId(null);
        setSelectedEntityId(null);
        onDirtyChange?.(false);
        showNotice(
          'ok',
          `VMF "${fileName}" aberto: ${parsed.solids.length} sólido(s), ${parsed.entities.length} entidade(s).`
        );
      }
    },
    [projectFs, bumpFs, onDirtyChange, showNotice, syncHistoryCounts]
  );

  const handleOpenMapFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await loadMapFromBytes(bytes, file.name);
    } catch (err) {
      showNotice('err', `Falha ao abrir mapa: ${(err as Error).message}`);
    }
  };

  const handleMountVpk = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    try {
      const res = await projectFs.mountVpkFiles(files);
      bumpFs();
      if (res.missingArchives.length > 0) {
        showNotice(
          'warn',
          `VPK "${res.dirName}" montado (${res.entriesAdded} entradas). Selecione também: ${res.missingArchives.slice(0, 3).join(', ')}.`
        );
      } else {
        showNotice('ok', `VPK "${res.dirName}" montado com ${res.entriesAdded} arquivo(s)!`);
      }
      setInspectorOpen(true);
      setInspectorTab('textures');
    } catch (err) {
      showNotice('err', `Erro ao abrir VPK: ${(err as Error).message}`);
    }
  };

  const handlePickModelsFolder = async () => {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (typeof picker === 'function') {
      try {
        const handle = await picker({ mode: 'read', id: 'hammer-models' });
        const res = await projectFs.mountLiveDirectoryHandle(handle, 'models');
        bumpFs();
        showNotice('ok', `Pasta de modelos "${handle.name}" montada (${res.entriesAdded} arquivo(s)).`);
        setInspectorOpen(true);
        setInspectorTab('models');
        return;
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return;
      }
    }
    modelsInputRef.current?.click();
  };

  const handlePickProjectRoot = async () => {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (typeof picker === 'function') {
      try {
        const handle = await picker({ mode: 'readwrite', id: 'hammer-project-root' });
        const res = await projectFs.mountLiveDirectoryHandle(handle, 'project');
        bumpFs();
        setLastSyncMsg(`${new Date().toLocaleTimeString('pt-BR')} · ${res.entriesAdded} arquivo(s)`);
        showNotice(
          'ok',
          `Pasta raiz "${handle.name}" conectada em tempo real (${res.entriesAdded} arquivo(s)).`
        );
        setInspectorOpen(true);
        setInspectorTab('project');
        return;
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return;
      }
    }
    projectInputRef.current?.click();
  };

  const handleFallbackFolderInput = (
    e: React.ChangeEvent<HTMLInputElement>,
    source: 'project' | 'models'
  ) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    const count = projectFs.mountFileList(files, source);
    bumpFs();
    showNotice(
      'ok',
      `${source === 'project' ? 'Pasta raiz' : 'Pasta de modelos'} montada com ${count} arquivo(s) (modo leitura).`
    );
    setInspectorOpen(true);
    setInspectorTab(source === 'models' ? 'models' : 'project');
  };

  // --- Editing Operations ---
  const handleMoveSolid = useCallback(
    (solidId: number, delta: Vec3) => {
      setDoc((prev) => ({
        ...prev,
        solids: prev.solids.map((s) => (s.id === solidId ? translateSolid(s, delta) : s)),
      }));
      markDirty();
    },
    [markDirty]
  );

  const handleResizeSolid = useCallback(
    (solidId: number, newMin: Vec3, newMax: Vec3) => {
      setDoc((prev) => ({
        ...prev,
        solids: prev.solids.map((s) => (s.id === solidId ? setSolidBounds(s, newMin, newMax) : s)),
      }));
      markDirty();
    },
    [markDirty]
  );

  const handleMoveEntity = useCallback(
    (entityId: number, delta: Vec3) => {
      setDoc((prev) => ({
        ...prev,
        entities: prev.entities.map((e) => {
          if (e.id !== entityId) return e;
          const orig = parseVec3String(e.properties.origin, [0, 0, 0]);
          return {
            ...e,
            properties: {
              ...e.properties,
              origin: formatVec3([orig[0] + delta[0], orig[1] + delta[1], orig[2] + delta[2]]),
            },
          };
        }),
      }));
      markDirty();
    },
    [markDirty]
  );

  const handleCreateBox = useCallback(
    (min: Vec3, max: Vec3) => {
      commitDoc((prev) => {
        if (brushShape === 'stairs') {
          const res = createStairsSolids(prev.nextId, min, max, 6, activeMaterial);
          const last = res.solids[res.solids.length - 1];
          if (last) setSelectedSolidId(last.id);
          setSelectedSideId(null);
          setSelectedEntityId(null);
          return {
            ...prev,
            solids: [...prev.solids, ...res.solids],
            nextId: res.nextId + 2,
          };
        }
        if (brushShape === 'arch') {
          const res = createArchSolids(prev.nextId, min, max, 8, 24, 180, activeMaterial);
          const last = res.solids[res.solids.length - 1];
          if (last) setSelectedSolidId(last.id);
          setSelectedSideId(null);
          setSelectedEntityId(null);
          return {
            ...prev,
            solids: [...prev.solids, ...res.solids],
            nextId: res.nextId + 2,
          };
        }
        const { solid, nextId } = createBrushByShape(
          brushShape,
          prev.nextId,
          min,
          max,
          activeMaterial,
          prev.nextId + 1
        );
        setSelectedSolidId(solid.id);
        setSelectedSideId(null);
        setSelectedEntityId(null);
        return {
          ...prev,
          solids: [...prev.solids, solid],
          nextId: nextId + 2,
        };
      });
      setActiveTool('select');
      const label = BRUSH_SHAPES.find((b) => b.id === brushShape)?.label || 'Bloco';
      showNotice('info', `${label} criado com textura "${activeMaterial}".`);
    },
    [brushShape, activeMaterial, commitDoc, showNotice]
  );

  const handleRotateSelected = useCallback(
    (axis: TransformAxis) => {
      if (selectedSolidId === null) return;
      commitDoc((prev) => ({
        ...prev,
        solids: prev.solids.map((s) =>
          s.id === selectedSolidId ? rotateSolid90(s, axis) : s
        ),
      }));
      showNotice('info', `Sólido #${selectedSolidId} rotacionado 90° no eixo ${axis.toUpperCase()}.`);
    },
    [selectedSolidId, commitDoc, showNotice]
  );

  const handleFlipSelected = useCallback(
    (axis: TransformAxis) => {
      if (selectedSolidId === null) return;
      commitDoc((prev) => ({
        ...prev,
        solids: prev.solids.map((s) =>
          s.id === selectedSolidId ? flipSolidAxis(s, axis) : s
        ),
      }));
      showNotice('info', `Sólido #${selectedSolidId} espelhado no eixo ${axis.toUpperCase()}.`);
    },
    [selectedSolidId, commitDoc, showNotice]
  );

  const handleClipLine = useCallback(
    (point: Vec3, normal: Vec3) => {
      let clippedCount = 0;
      let producedCount = 0;
      commitDoc((prev) => {
        let nextId = prev.nextId;
        const targetSolids =
          selectedSolidId !== null
            ? prev.solids.filter((s) => s.id === selectedSolidId)
            : prev.solids;
        const targetIds = new Set(targetSolids.map((s) => s.id));
        const nextSolids: VmfSolid[] = [];
        let lastCreatedId: number | null = null;
        for (const s of prev.solids) {
          if (!targetIds.has(s.id)) {
            nextSolids.push(s);
            continue;
          }
          const res = clipSolidByWorldPlane(s, point, normal, clipKeep, activeMaterial, nextId);
          nextId = res.nextId;
          if (res.solids.length !== 1 || res.solids[0].id !== s.id) {
            clippedCount++;
            producedCount += res.solids.length;
            if (res.solids.length > 0) lastCreatedId = res.solids[0].id;
          }
          nextSolids.push(...res.solids);
        }
        if (lastCreatedId !== null) setSelectedSolidId(lastCreatedId);
        return { ...prev, solids: nextSolids, nextId };
      });
      if (clippedCount > 0) {
        showNotice('ok', `Corte aplicado: ${clippedCount} sólido(s) → ${producedCount} parte(s) (${clipKeep}).`);
      } else {
        showNotice('info', 'O plano de corte não interceptou o sólido selecionado.');
      }
    },
    [selectedSolidId, clipKeep, activeMaterial, commitDoc, showNotice]
  );

  const handleNewMap = useCallback(() => {
    undoStackRef.current = [];
    redoStackRef.current = [];
    syncHistoryCounts();
    setDoc(createStarterHammerMap());
    setSelectedSolidId(null);
    setSelectedSideId(null);
    setSelectedEntityId(null);
    setMapProblems(null);
    try {
      window.localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {
      // ignore
    }
    setHasSavedDraft(false);
    onDirtyChange?.(false);
    showNotice('info', 'Novo mapa inicial criado.');
  }, [syncHistoryCounts, onDirtyChange, showNotice]);

  const handleRestoreDraft = useCallback(() => {
    try {
      const raw = window.localStorage.getItem(DRAFT_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { doc?: HammerMapDocument };
      if (!parsed.doc || !Array.isArray(parsed.doc.solids) || !Array.isArray(parsed.doc.entities)) {
        return;
      }
      setDoc(parsed.doc);
      setHasSavedDraft(false);
      onDirtyChange?.(true);
      showNotice('ok', `Rascunho "${parsed.doc.mapName}" restaurado com sucesso.`);
    } catch {
      showNotice('warn', 'Não foi possível restaurar o rascunho local.');
    }
  }, [onDirtyChange, showNotice]);

  const handleDismissDraft = useCallback(() => {
    try {
      window.localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {
      // ignore
    }
    setHasSavedDraft(false);
  }, []);

  const handlePlaceEntity = useCallback(
    (origin: Vec3, overrideClass?: string, extraProps?: Record<string, string>) => {
      const cls = overrideClass || entityTemplate;
      const props: Record<string, string> = {
        origin: formatVec3(origin),
        angles: '0 0 0',
        ...(cls === 'light' || cls === 'light_environment'
          ? { _light: '255 240 210 300' }
          : cls === 'prop_static'
            ? { model: 'models/props_c17/oildrum001.mdl', solid: '6' }
            : {}),
        ...extraProps,
      };
      commitDoc((prev) => {
        const newEnt: VmfEntity = {
          id: prev.nextId,
          classname: cls,
          properties: props,
        };
        setSelectedEntityId(newEnt.id);
        setSelectedSolidId(null);
        setSelectedSideId(null);
        return {
          ...prev,
          entities: [...prev.entities, newEnt],
          nextId: prev.nextId + 1,
        };
      });
      setActiveTool('select');
      setInspectorOpen(true);
      setInspectorTab('properties');
      showNotice('info', `Entidade "${cls}" adicionada ao mapa.`);
    },
    [entityTemplate, commitDoc, showNotice]
  );

  const handleDuplicateSelected = useCallback(() => {
    const offset: Vec3 = [gridSize * 2, gridSize * 2, 0];
    if (selectedSolidId !== null) {
      const orig = docRef.current.solids.find((s) => s.id === selectedSolidId);
      if (!orig) return;
      commitDoc((prev) => {
        const { solid, nextId } = cloneSolidWithNewIds(orig, prev.nextId);
        const shifted = translateSolid(solid, offset);
        setSelectedSolidId(shifted.id);
        setSelectedSideId(null);
        return {
          ...prev,
          solids: [...prev.solids, shifted],
          nextId: nextId + 2,
        };
      });
      showNotice('ok', 'Sólido duplicado (Ctrl+D).');
      return;
    }
    if (selectedEntityId !== null) {
      const orig = docRef.current.entities.find((e) => e.id === selectedEntityId);
      if (!orig) return;
      commitDoc((prev) => {
        const { entity, nextId } = cloneEntityWithNewIds(orig, prev.nextId);
        const o = parseVec3String(entity.properties.origin, [0, 0, 0]);
        entity.properties.origin = formatVec3([o[0] + offset[0], o[1] + offset[1], o[2]]);
        setSelectedEntityId(entity.id);
        return {
          ...prev,
          entities: [...prev.entities, entity],
          nextId: nextId + 2,
        };
      });
      showNotice('ok', 'Entidade duplicada (Ctrl+D).');
    }
  }, [selectedSolidId, selectedEntityId, gridSize, commitDoc, showNotice]);

  const handleMakeHollow = useCallback(() => {
    if (selectedSolidId === null) {
      showNotice('warn', 'Selecione um sólido para tornar oco (Make Hollow).');
      return;
    }
    const target = docRef.current.solids.find((s) => s.id === selectedSolidId);
    if (!target) return;
    const thickness = Math.max(8, Math.min(32, gridSize));
    const { solids: walls, nextId } = makeSolidHollow(target, thickness, docRef.current.nextId);
    if (walls.length <= 1) {
      showNotice('warn', 'O sólido é pequeno demais para a espessura da parede atual.');
      return;
    }
    commitDoc((prev) => ({
      ...prev,
      solids: [...prev.solids.filter((s) => s.id !== selectedSolidId), ...walls],
      nextId: nextId + 2,
    }));
    setSelectedSolidId(walls[0].id);
    setSelectedSideId(null);
    showNotice('ok', `Sólido transformado em sala oca com ${walls.length} paredes (${thickness}u).`);
  }, [selectedSolidId, gridSize, commitDoc, showNotice]);

  const handleSnapSelectedToGrid = useCallback(() => {
    if (selectedSolidId === null) return;
    commitDoc((prev) => ({
      ...prev,
      solids: prev.solids.map((s) =>
        s.id === selectedSolidId ? snapSolidToGrid(s, gridSize) : s
      ),
    }));
    showNotice('info', `Sólido alinhado à grade de ${gridSize}u.`);
  }, [selectedSolidId, gridSize, commitDoc, showNotice]);

  const handleTieSolidToEntity = useCallback(
    (classname: string) => {
      if (selectedSolidId === null) return;
      const solid = docRef.current.solids.find((s) => s.id === selectedSolidId);
      if (!solid) return;
      commitDoc((prev) => {
        const newEnt: VmfEntity = {
          id: prev.nextId,
          classname,
          properties:
            classname === 'trigger_multiple'
              ? { StartDisabled: '0', wait: '1' }
              : {},
          solids: [solid],
        };
        setSelectedEntityId(newEnt.id);
        setSelectedSolidId(null);
        setSelectedSideId(null);
        return {
          ...prev,
          solids: prev.solids.filter((s) => s.id !== solid.id),
          entities: [...prev.entities, newEnt],
          nextId: prev.nextId + 1,
        };
      });
      showNotice('ok', `Sólido convertido para entidade "${classname}".`);
    },
    [selectedSolidId, commitDoc, showNotice]
  );

  const handleMoveEntityToWorld = useCallback(
    (entityId: number) => {
      const ent = docRef.current.entities.find((e) => e.id === entityId);
      if (!ent?.solids || ent.solids.length === 0) return;
      commitDoc((prev) => ({
        ...prev,
        solids: [...prev.solids, ...ent.solids!],
        entities: prev.entities.filter((e) => e.id !== entityId),
      }));
      setSelectedEntityId(null);
      setSelectedSolidId(ent.solids[0].id);
      showNotice('ok', 'Entidade brush devolvida ao mundo (worldspawn).');
    },
    [commitDoc, showNotice]
  );

  const handleApplyMaterial = useCallback(
    (matName: string, solidId?: number, sideId?: number | null) => {
      const cleanMat = normalizeMaterialKey(matName);
      setActiveMaterial(cleanMat);
      void projectFs.loadParsedVmt(cleanMat).then((vmt) => setInspectedVmt(vmt));

      const targetSolid = solidId ?? selectedSolidId;
      const targetSide = sideId !== undefined ? sideId : selectedSideId;
      if (targetSolid === null) return;

      commitDoc((prev) => ({
        ...prev,
        solids: prev.solids.map((s) => {
          if (s.id !== targetSolid) return s;
          return {
            ...s,
            sides: s.sides.map((side) =>
              targetSide === null || side.id === targetSide
                ? { ...side, material: cleanMat }
                : side
            ),
          };
        }),
        entities: prev.entities.map((e) =>
          e.solids
            ? {
                ...e,
                solids: e.solids.map((s) =>
                  s.id === targetSolid
                    ? {
                        ...s,
                        sides: s.sides.map((side) =>
                          targetSide === null || side.id === targetSide
                            ? { ...side, material: cleanMat }
                            : side
                        ),
                      }
                    : s
                ),
              }
            : e
        ),
      }));
      showNotice(
        'ok',
        `Textura "${cleanMat}" aplicada ${targetSide === null ? 'ao sólido inteiro' : 'à face selecionada'}.`
      );
    },
    [projectFs, selectedSolidId, selectedSideId, commitDoc, showNotice]
  );

  const handleUpdateFaceUv = useCallback(
    (patch: {
      uOffset?: number;
      vOffset?: number;
      uScale?: number;
      vScale?: number;
      rotation?: number;
      lightmapscale?: number;
    }) => {
      if (selectedSolidId === null) return;
      commitDoc((prev) => ({
        ...prev,
        solids: prev.solids.map((s) =>
          s.id !== selectedSolidId
            ? s
            : {
                ...s,
                sides: s.sides.map((side) =>
                  selectedSideId === null || side.id === selectedSideId
                    ? updateSideTextureTransform(side, patch)
                    : side
                ),
              }
        ),
      }));
    },
    [selectedSolidId, selectedSideId, commitDoc]
  );

  const handleFitFaceTexture = useCallback(() => {
    if (selectedSolidId === null) return;
    const solid = docRef.current.solids.find((s) => s.id === selectedSolidId);
    if (!solid) return;
    const targetSides =
      selectedSideId !== null ? [selectedSideId] : solid.sides.map((s) => s.id);
    commitDoc((prev) => ({
      ...prev,
      solids: prev.solids.map((s) => {
        if (s.id !== selectedSolidId) return s;
        let updated = s;
        for (const sid of targetSides) {
          const matName = updated.sides.find((sd) => sd.id === sid)?.material || '';
          const cached = textureCache.getCachedEntry(matName);
          updated = fitTextureToSolidFace(
            updated,
            sid,
            cached?.width || 256,
            cached?.height || 256
          );
        }
        return updated;
      }),
    }));
    showNotice('ok', 'Textura ajustada (Fit) à face selecionada.');
  }, [selectedSolidId, selectedSideId, textureCache, commitDoc, showNotice]);

  const handleJustifyFace = useCallback(
    (align: UvJustifyMode) => {
      if (selectedSolidId === null) return;
      const solid = docRef.current.solids.find((s) => s.id === selectedSolidId);
      if (!solid) return;
      const targetSides =
        selectedSideId !== null ? [selectedSideId] : solid.sides.map((s) => s.id);
      commitDoc((prev) => ({
        ...prev,
        solids: prev.solids.map((s) => {
          if (s.id !== selectedSolidId) return s;
          let updated = s;
          for (const sid of targetSides) {
            const matName = updated.sides.find((sd) => sd.id === sid)?.material || '';
            const cached = textureCache.getCachedEntry(matName);
            updated = justifySideTexture(
              updated,
              sid,
              align,
              cached?.width || 256,
              cached?.height || 256
            );
          }
          return updated;
        }),
      }));
      showNotice('info', `Alinhamento UV aplicado (${align.toUpperCase()}).`);
    },
    [selectedSolidId, selectedSideId, textureCache, commitDoc, showNotice]
  );

  const handleFitCordonToMap = useCallback(() => {
    const solids = docRef.current.solids;
    if (solids.length === 0) return;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const s of solids) {
      const b = getSolidBounds(s);
      if (b.min[0] < minX) minX = b.min[0];
      if (b.min[1] < minY) minY = b.min[1];
      if (b.min[2] < minZ) minZ = b.min[2];
      if (b.max[0] > maxX) maxX = b.max[0];
      if (b.max[1] > maxY) maxY = b.max[1];
      if (b.max[2] > maxZ) maxZ = b.max[2];
    }
    const pad = 64;
    setCordon({
      enabled: true,
      min: [Math.round(minX - pad), Math.round(minY - pad), Math.round(minZ - pad)],
      max: [Math.round(maxX + pad), Math.round(maxY + pad), Math.round(maxZ + pad)],
    });
    showNotice('ok', 'Cordon Bounds ajustado e ativado ao redor do mapa.');
  }, [showNotice]);

  const handleCheckProblems = useCallback(() => {
    const problems = checkMapProblems(docRef.current);
    setMapProblems(problems);
    setInspectorOpen(true);
    setInspectorTab('compile');
    if (problems.length === 0) {
      showNotice('ok', 'Nenhum problema estrutural encontrado (Alt+P).');
    } else {
      showNotice('warn', `${problems.length} problema(s) detectado(s) no mapa (Alt+P).`);
    }
  }, [showNotice]);

  const handleExportObj = useCallback(() => {
    const safeName = sanitizeSafeFileName(docRef.current.mapName);
    const objText = exportMapToObj(docRef.current);
    triggerDownload(objText, `${safeName}.obj`, 'text/plain;charset=utf-8');
    showNotice('ok', `Malha 3D "${safeName}.obj" exportada (compatível com Blender).`);
  }, [showNotice]);

  const handleReplaceMaterial = useCallback(() => {
    if (!replaceFrom.trim() || !replaceTo.trim()) {
      showNotice('warn', 'Informe a textura de origem e a textura de destino.');
      return;
    }
    const res = replaceMaterialInMap(docRef.current, replaceFrom, replaceTo);
    if (res.replacedFaces === 0) {
      showNotice('info', `Nenhuma face encontrada com "${replaceFrom}".`);
      return;
    }
    commitDoc(() => res.doc);
    showNotice('ok', `${res.replacedFaces} face(s) substituída(s) por "${replaceTo}".`);
  }, [replaceFrom, replaceTo, commitDoc, showNotice]);

  const handleDeleteSelected = useCallback(() => {
    if (selectedSolidId !== null) {
      commitDoc((prev) => ({
        ...prev,
        solids: prev.solids.filter((s) => s.id !== selectedSolidId),
      }));
      setSelectedSolidId(null);
      setSelectedSideId(null);
      return;
    }
    if (selectedEntityId !== null) {
      commitDoc((prev) => ({
        ...prev,
        entities: prev.entities.filter((e) => e.id !== selectedEntityId),
      }));
      setSelectedEntityId(null);
    }
  }, [selectedSolidId, selectedEntityId, commitDoc]);

  // Global Hammer keyboard shortcuts (scoped inside window while focused/active)
  const containerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const isEditable =
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          (active as HTMLElement).isContentEditable);
      if (isEditable) return;

      // Ignore if focus belongs to a completely different desktop window
      const root = containerRef.current;
      if (root && active && active !== document.body && !root.contains(active)) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        handleDuplicateSelected();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedSolidId !== null || selectedEntityId !== null) {
          e.preventDefault();
          handleDeleteSelected();
        }
      } else if (e.key === '[') {
        setGridSize((g) => {
          const idx = GRID_STEPS.indexOf(g as (typeof GRID_STEPS)[number]);
          return GRID_STEPS[Math.max(0, idx - 1)];
        });
      } else if (e.key === ']') {
        setGridSize((g) => {
          const idx = GRID_STEPS.indexOf(g as (typeof GRID_STEPS)[number]);
          return GRID_STEPS[Math.min(GRID_STEPS.length - 1, idx + 1)];
        });
      } else if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey) {
        setFrameSelSignal((n) => n + 1);
      } else if (e.key === 'Escape') {
        setActiveTool('select');
      } else if (e.key === '1') {
        setActiveTool('select');
      } else if (e.key === '2') {
        setActiveTool('block');
      } else if (e.key === '3') {
        setActiveTool('texture');
      } else if (e.key === '4') {
        setActiveTool('entity');
      } else if (e.key === '5') {
        setActiveTool('clip');
      } else if (e.altKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        handleCheckProblems();
      } else if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (selectedSolidId !== null) {
          e.preventDefault();
          handleRotateSelected('z');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    handleDuplicateSelected,
    handleDeleteSelected,
    handleCheckProblems,
    handleRotateSelected,
    selectedSolidId,
    selectedEntityId,
  ]);

  const handleSaveVmf = async () => {
    const safeName = sanitizeSafeFileName(doc.mapName);
    const vmfText = serializeVmf(doc);
    if (projectFs.liveDirHandle) {
      try {
        const savedPath = await projectFs.writeProjectFile(`mapsrc/${safeName}.vmf`, vmfText);
        onDirtyChange?.(false);
        showNotice('ok', `VMF salvo diretamente na pasta raiz: "${savedPath}".`);
        return;
      } catch (err) {
        showNotice('warn', `Escrita direta falhou (${(err as Error).message}); iniciando download.`);
      }
    }
    triggerDownload(vmfText, `${safeName}.vmf`, 'text/plain;charset=utf-8');
    onDirtyChange?.(false);
    showNotice('ok', `Arquivo "${safeName}.vmf" baixado.`);
  };

  const handleWriteCompileToProject = async () => {
    if (!projectFs.liveDirHandle) {
      showNotice('warn', 'Conecte a Pasta Raiz (Tempo Real) para gravar o VMF e scripts diretamente nela.');
      return;
    }
    const safeName = sanitizeSafeFileName(doc.mapName);
    const vmfText = serializeVmf(doc);
    const scripts = generateCompileScripts(safeName, compileOpts);
    try {
      await projectFs.writeProjectFile(`mapsrc/${safeName}.vmf`, vmfText);
      await projectFs.writeProjectFile(`mapsrc/compile_${safeName}.bat`, scripts.bat);
      await projectFs.writeProjectFile(`mapsrc/compile_${safeName}.sh`, scripts.sh);
      onDirtyChange?.(false);
      showNotice('ok', `Pacote de compilação gravado em mapsrc/${safeName}.vmf + scripts!`);
    } catch (err) {
      showNotice('err', `Erro ao gravar na pasta raiz: ${(err as Error).message}`);
    }
  };

  const handleDownloadCompileZip = () => {
    const safeName = sanitizeSafeFileName(doc.mapName);
    const zipBytes = buildCompileBundleZip(doc, compileOpts);
    triggerDownload(zipBytes, `${safeName}_hammer_compile.zip`, 'application/zip');
    showNotice('ok', `Pacote "${safeName}_hammer_compile.zip" baixado.`);
  };

  const selectedSolid = useMemo(
    () =>
      doc.solids.find((s) => s.id === selectedSolidId) ||
      doc.entities.flatMap((e) => e.solids || []).find((s) => s.id === selectedSolidId) ||
      null,
    [doc.solids, doc.entities, selectedSolidId]
  );

  const selectedSide = useMemo(() => {
    if (!selectedSolid) return null;
    if (selectedSideId !== null) {
      return selectedSolid.sides.find((sd) => sd.id === selectedSideId) || selectedSolid.sides[0];
    }
    return selectedSolid.sides[0] || null;
  }, [selectedSolid, selectedSideId]);

  const selectedEntity = useMemo(
    () => doc.entities.find((e) => e.id === selectedEntityId) || null,
    [doc.entities, selectedEntityId]
  );

  const isFavoriteActive = favoriteMats.includes(normalizeMaterialKey(activeMaterial));
  const toggleFavoriteActive = () => {
    const key = normalizeMaterialKey(activeMaterial);
    setFavoriteMats((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [key, ...prev]
    );
  };

  const compilePreviewScripts = useMemo(
    () => generateCompileScripts(sanitizeSafeFileName(doc.mapName), compileOpts),
    [doc.mapName, compileOpts]
  );

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="flex h-full min-h-0 flex-col bg-[#0e131b] text-slate-100 focus:outline-none"
    >
      {/* Hidden File Inputs */}
      <input ref={mapInputRef} type="file" accept=".vmf,.bsp" className="hidden" onChange={handleOpenMapFile} />
      <input ref={vpkInputRef} type="file" accept=".vpk" multiple className="hidden" onChange={handleMountVpk} />
      <input
        ref={modelsInputRef}
        type="file"
        multiple
        className="hidden"
        {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(e) => handleFallbackFolderInput(e, 'models')}
      />
      <input
        ref={projectInputRef}
        type="file"
        multiple
        className="hidden"
        {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(e) => handleFallbackFolderInput(e, 'project')}
      />

      {/* Top Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-slate-800 bg-[#141a24] px-2 py-1.5 text-xs">
        <div className="mr-1 flex items-center gap-1.5 border-r border-slate-700 pr-2">
          <Hammer className="h-4 w-4 text-amber-400" />
          <input
            type="text"
            value={doc.mapName}
            onChange={(e) => {
              setDoc((prev) => ({ ...prev, mapName: e.target.value }));
              markDirty();
            }}
            aria-label="Nome do mapa"
            className="w-28 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono-wiki text-[11px] font-semibold text-amber-200 focus:border-amber-400 focus:outline-none"
          />
        </div>

        <button
          type="button"
          onClick={handleNewMap}
          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium hover:bg-slate-700"
          title="Novo mapa vazio"
        >
          <FilePlus2 className="h-3.5 w-3.5 text-slate-300" />
          Novo
        </button>

        <button
          type="button"
          onClick={() => mapInputRef.current?.click()}
          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium hover:bg-slate-700"
          title="Abrir .vmf ou .bsp (auto-descompila e importa pakfile)"
        >
          <FileUp className="h-3.5 w-3.5 text-sky-400" />
          VMF/BSP
        </button>

        <button
          type="button"
          onClick={() => vpkInputRef.current?.click()}
          className="inline-flex items-center gap-1 rounded border border-amber-600/50 bg-amber-950/50 px-2 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-900/60"
          title="Abrir arquivo .vpk (*_dir.vpk + *_000.vpk)"
        >
          <Package className="h-3.5 w-3.5 text-amber-400" />
          VPK
        </button>

        <button
          type="button"
          onClick={() => void handlePickModelsFolder()}
          className="inline-flex items-center gap-1 rounded border border-cyan-600/50 bg-cyan-950/50 px-2 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-900/60"
          title="Abrir pasta de modelos (.mdl)"
        >
          <Box className="h-3.5 w-3.5 text-cyan-400" />
          Modelos
        </button>

        <button
          type="button"
          onClick={() => void handlePickProjectRoot()}
          className="inline-flex items-center gap-1 rounded border border-emerald-600/50 bg-emerald-950/50 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-900/60"
          title="Conectar pasta raiz em tempo real"
        >
          <FolderSync className="h-3.5 w-3.5 text-emerald-400" />
          Raiz
        </button>

        <div className="mx-0.5 h-5 w-px bg-slate-700" />

        <button
          type="button"
          onClick={handleUndo}
          disabled={historyCounts.undo === 0}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-30"
          title="Desfazer (Ctrl+Z)"
        >
          <Undo2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={handleRedo}
          disabled={historyCounts.redo === 0}
          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-200 hover:bg-slate-700 disabled:opacity-30"
          title="Refazer (Ctrl+Y)"
        >
          <Redo2 className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => void handleSaveVmf()}
          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium hover:bg-slate-700"
          title="Salvar .vmf"
        >
          <Save className="h-3.5 w-3.5 text-emerald-400" />
          Salvar
        </button>

        <button
          type="button"
          onClick={() => {
            setInspectorOpen(true);
            setInspectorTab('compile');
          }}
          className="inline-flex items-center gap-1 rounded bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-500"
          title="Diagnóstico, estatísticas e compilação VBSP/VVIS/VRAD"
        >
          <Play className="h-3.5 w-3.5" />
          Compilar
        </button>

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => setPreviewLights((v) => !v)}
            className={`rounded border p-1 transition-colors ${
              previewLights
                ? 'border-amber-400 bg-amber-950/70 text-amber-300'
                : 'border-slate-700 bg-slate-800 text-slate-400 hover:bg-slate-700'
            }`}
            title="Pré-visualizar luzes reais (light) no 3D"
          >
            <Sun className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setWireOverlay((v) => !v)}
            className={`rounded border p-1 transition-colors ${
              wireOverlay
                ? 'border-sky-400 bg-sky-950/70 text-sky-300'
                : 'border-slate-700 bg-slate-800 text-slate-400 hover:bg-slate-700'
            }`}
            title="Sobreposição de arestas (Wireframe Overlay) no 3D"
          >
            <Grid3x3 className="h-3.5 w-3.5" />
          </button>

          <select
            value={skyPreset}
            onChange={(e) => setSkyPreset(e.target.value as SkyPreset)}
            aria-label="Ambiente de céu 3D"
            title="Iluminação e céu do viewport 3D"
            className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-[10px] text-slate-200 focus:outline-none"
          >
            <option value="studio">Estúdio</option>
            <option value="day">Dia</option>
            <option value="sunset">Pôr do Sol</option>
            <option value="night">Noite</option>
          </select>

          <button
            type="button"
            onClick={toggleFilterMode}
            className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono-wiki text-[10px] text-slate-200 hover:bg-slate-700"
            title="Alternar filtragem de textura: Suave vs Pixelado"
          >
            {filterMode === 'pixel' ? 'PX' : 'AA'}
          </button>

          <div className="flex overflow-hidden rounded border border-slate-700">
            {(['textured', 'shaded', 'wireframe'] as ViewportDisplayMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setDisplayMode(m)}
                className={`px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                  displayMode === m
                    ? 'bg-sky-600 text-white'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {m === 'textured' ? 'Text.' : m === 'shaded' ? 'Somb.' : 'Aram.'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setLayoutMode((l) => (l === 'quad' ? '3d' : 'quad'))}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium hover:bg-slate-700"
            title="Alternar 4 telas / 3D expandido"
          >
            {layoutMode === 'quad' ? <Maximize2 className="h-3 w-3" /> : <Grid className="h-3 w-3" />}
            {layoutMode === 'quad' ? '4' : '3D'}
          </button>

          <select
            value={gridSize}
            onChange={(e) => setGridSize(Number(e.target.value))}
            aria-label="Tamanho da grade"
            title="Tamanho da grade (atalhos [ e ])"
            className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 font-mono-wiki text-[10px] text-slate-200 focus:outline-none"
          >
            {GRID_STEPS.map((g) => (
              <option key={g} value={g}>
                {g}u
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setFrameSelSignal((n) => n + 1)}
            className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
            title="Focar seleção no 3D (F)"
          >
            <Crosshair className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setResetCamSignal((n) => n + 1)}
            className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
            title="Resetar câmera 3D"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setInspectorOpen((o) => !o)}
            className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
            title="Mostrar/ocultar painel lateral"
          >
            {inspectorOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Local Draft Recovery Banner */}
      {hasSavedDraft && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-sky-800/70 bg-sky-950/60 px-3 py-1 text-[11px] text-sky-100">
          <span>Rascunho automático salvo localmente encontrado. Deseja restaurá-lo?</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleRestoreDraft}
              className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-sky-500"
            >
              Restaurar Rascunho
            </button>
            <button
              type="button"
              onClick={handleDismissDraft}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
            >
              Descartar
            </button>
          </div>
        </div>
      )}

      {/* Contextual Tool Options Strip (Block shape, Entity class, or Clip mode) */}
      {(activeTool === 'block' || activeTool === 'entity' || activeTool === 'clip') && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-900/50 bg-amber-950/35 px-3 py-1 text-[11px]">
          {activeTool === 'block' ? (
            <>
              <span className="font-semibold text-amber-200">Forma do Brush:</span>
              <div className="flex flex-wrap items-center gap-1">
                {BRUSH_SHAPES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setBrushShape(s.id)}
                    className={`rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      brushShape === s.id
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-900/80 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              <span className="ml-auto text-[10px] text-amber-200/80">
                Arraste em qualquer vista 2D para criar
              </span>
            </>
          ) : activeTool === 'clip' ? (
            <>
              <span className="font-semibold text-rose-200">Modo de Corte (Clip):</span>
              <div className="flex items-center gap-1">
                {(
                  [
                    ['both', 'Ambos'],
                    ['front', 'Frente'],
                    ['back', 'Trás'],
                  ] as Array<[ClipKeepMode, string]>
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setClipKeep(mode)}
                    className={`rounded px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      clipKeep === mode
                        ? 'bg-rose-600 text-white'
                        : 'bg-slate-900/80 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="ml-auto text-[10px] text-rose-200/80">
                Arraste uma linha em qualquer vista 2D para fatiar o sólido
              </span>
            </>
          ) : (
            <>
              <span className="font-semibold text-amber-200">Entidade:</span>
              <select
                value={entityTemplate}
                onChange={(e) => setEntityTemplate(e.target.value)}
                className="rounded border border-amber-700/60 bg-slate-950 px-2 py-0.5 font-mono-wiki text-[10px] text-amber-100"
              >
                {ENTITY_TEMPLATES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <span className="ml-auto text-[10px] text-amber-200/80">
                Clique em qualquer vista 2D para posicionar
              </span>
            </>
          )}
        </div>
      )}

      {/* Status Notice Bar */}
      {statusNotice && (
        <div
          className={`flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1 text-[11px] ${
            statusNotice.kind === 'err'
              ? 'border-rose-800 bg-rose-950/70 text-rose-200'
              : statusNotice.kind === 'warn'
                ? 'border-amber-800 bg-amber-950/70 text-amber-200'
                : statusNotice.kind === 'ok'
                  ? 'border-emerald-800 bg-emerald-950/60 text-emerald-200'
                  : 'border-sky-800 bg-sky-950/60 text-sky-200'
          }`}
        >
          <span className="truncate">{statusNotice.text}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="shrink-0 text-[10px] opacity-80 hover:opacity-100"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Main Editor Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Narrow Tool Rail */}
        <div className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-slate-800 bg-[#121822] py-2">
          <button
            type="button"
            onClick={() => setActiveTool('select')}
            title="Selecionar / Mover / Redimensionar (1)"
            className={`rounded p-2 transition-colors ${
              activeTool === 'select'
                ? 'bg-amber-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <MousePointer2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('block')}
            title="Criar brush: Bloco / Rampa / Cilindro (2)"
            className={`rounded p-2 transition-colors ${
              activeTool === 'block'
                ? 'bg-amber-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <Box className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTool('texture');
              setInspectorOpen(true);
              setInspectorTab('textures');
            }}
            title="Aplicar textura em faces no 3D (3)"
            className={`rounded p-2 transition-colors ${
              activeTool === 'texture'
                ? 'bg-amber-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <PaintBucket className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('entity')}
            title="Inserir entidade nas vistas 2D (4)"
            className={`rounded p-2 transition-colors ${
              activeTool === 'entity'
                ? 'bg-amber-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <Sparkles className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTool('clip')}
            title="Cortar sólido (Clipping Tool) nas vistas 2D (5)"
            className={`rounded p-2 transition-colors ${
              activeTool === 'clip'
                ? 'bg-rose-600 text-white'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            <Scissors className="h-4 w-4" />
          </button>

          <div className="my-1 h-px w-6 bg-slate-800" />

          <button
            type="button"
            onClick={() => handleRotateSelected('z')}
            disabled={selectedSolidId === null}
            title="Girar sólido 90° em Z (R)"
            className="rounded p-2 text-sky-300 transition-colors hover:bg-slate-800 disabled:opacity-30"
          >
            <RotateCw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleDuplicateSelected}
            disabled={selectedSolidId === null && selectedEntityId === null}
            title="Duplicar seleção (Ctrl+D)"
            className="rounded p-2 text-slate-300 transition-colors hover:bg-slate-800 disabled:opacity-30"
          >
            <Copy className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleMakeHollow}
            disabled={selectedSolidId === null}
            title="Tornar oco (Make Hollow)"
            className="rounded p-2 text-amber-300 transition-colors hover:bg-slate-800 disabled:opacity-30"
          >
            <Square className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleSnapSelectedToGrid}
            disabled={selectedSolidId === null}
            title={`Ajustar à grade (${gridSize}u)`}
            className="rounded p-2 text-cyan-300 transition-colors hover:bg-slate-800 disabled:opacity-30"
          >
            <Magnet className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleDeleteSelected}
            disabled={selectedSolidId === null && selectedEntityId === null}
            title="Excluir seleção (Delete)"
            className="rounded p-2 text-rose-400 transition-colors hover:bg-rose-950/60 disabled:opacity-30"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>

        {/* Center Viewport Area */}
        <div className="min-w-0 flex-1 bg-slate-950">
          {layoutMode === '3d' ? (
            <HammerViewport3D
              doc={doc}
              projectFs={projectFs}
              textureCache={textureCache}
              fsRevision={fsRevision}
              displayMode={displayMode}
              skyPreset={skyPreset}
              wireOverlay={wireOverlay}
              cordon={cordon}
              visGroups={visGroups}
              previewLights={previewLights}
              showGrid={showGrid3D}
              selectedSolidId={selectedSolidId}
              selectedSideId={selectedSideId}
              selectedEntityId={selectedEntityId}
              onSelectSolid={(sId, sideId) => {
                setSelectedSolidId(sId);
                setSelectedSideId(sideId);
                if (sId !== null) setSelectedEntityId(null);
              }}
              onSelectEntity={(eId) => {
                setSelectedEntityId(eId);
                if (eId !== null) {
                  setSelectedSolidId(null);
                  setSelectedSideId(null);
                }
              }}
              onPaintFace={(sId, sideId) => handleApplyMaterial(activeMaterial, sId, sideId)}
              activeTool={activeTool}
              resetCameraSignal={resetCamSignal}
              frameSelectionSignal={frameSelSignal}
            />
          ) : (
            <div className="grid h-full w-full grid-cols-2 grid-rows-2 gap-px bg-slate-700">
              <HammerViewport3D
                doc={doc}
                projectFs={projectFs}
                textureCache={textureCache}
                fsRevision={fsRevision}
                displayMode={displayMode}
                skyPreset={skyPreset}
                wireOverlay={wireOverlay}
                cordon={cordon}
                visGroups={visGroups}
                previewLights={previewLights}
                showGrid={showGrid3D}
                selectedSolidId={selectedSolidId}
                selectedSideId={selectedSideId}
                selectedEntityId={selectedEntityId}
                onSelectSolid={(sId, sideId) => {
                  setSelectedSolidId(sId);
                  setSelectedSideId(sideId);
                  if (sId !== null) setSelectedEntityId(null);
                }}
                onSelectEntity={(eId) => {
                  setSelectedEntityId(eId);
                  if (eId !== null) {
                    setSelectedSolidId(null);
                    setSelectedSideId(null);
                  }
                }}
                onPaintFace={(sId, sideId) => handleApplyMaterial(activeMaterial, sId, sideId)}
                activeTool={activeTool}
                resetCameraSignal={resetCamSignal}
                frameSelectionSignal={frameSelSignal}
              />
              {(['top', 'front', 'side'] as const).map((axis) => (
                <HammerViewport2D
                  key={axis}
                  axis={axis}
                  doc={doc}
                  gridSize={gridSize}
                  activeTool={activeTool}
                  brushShape={brushShape}
                  visGroups={visGroups}
                  cordon={cordon}
                  selectedSolidId={selectedSolidId}
                  selectedEntityId={selectedEntityId}
                  onSelectSolid={(id) => {
                    setSelectedSolidId(id);
                    setSelectedSideId(null);
                    if (id !== null) setSelectedEntityId(null);
                  }}
                  onSelectEntity={(id) => {
                    setSelectedEntityId(id);
                    if (id !== null) {
                      setSelectedSolidId(null);
                      setSelectedSideId(null);
                    }
                  }}
                  onDragStart={pushUndoSnapshot}
                  onMoveSolid={handleMoveSolid}
                  onResizeSolid={handleResizeSolid}
                  onMoveEntity={handleMoveEntity}
                  onCreateBox={handleCreateBox}
                  onPlaceEntity={(origin) => handlePlaceEntity(origin)}
                  onClipLine={handleClipLine}
                />
              ))}
            </div>
          )}
        </div>

        {/* Right Collapsible Tabbed Inspector */}
        {inspectorOpen && (
          <aside className="flex w-80 shrink-0 flex-col border-l border-slate-800 bg-[#121822]">
            {/* 6 Compact Tabs */}
            <div className="grid shrink-0 grid-cols-6 border-b border-slate-800 bg-[#161e2b] text-[10px] font-semibold">
              {(
                [
                  ['textures', 'Text.'],
                  ['models', 'MDL'],
                  ['scene', 'Cena'],
                  ['properties', 'Props'],
                  ['project', 'Proj.'],
                  ['compile', 'Comp.'],
                ] as Array<[InspectorTab, string]>
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setInspectorTab(tab)}
                  className={`border-b-2 py-2 transition-colors ${
                    inspectorTab === tab
                      ? 'border-amber-400 bg-slate-900/70 text-amber-300'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Tab Content */}
            <div className="min-h-0 flex-1 overflow-y-auto p-2.5 text-xs">
              {inspectorTab === 'textures' && (
                <div className="space-y-2.5">
                  <div className="flex gap-1">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-500" />
                      <input
                        type="text"
                        value={textureQuery}
                        onChange={(e) => setTextureQuery(e.target.value)}
                        placeholder="Buscar material / VTF..."
                        className="w-full rounded border border-slate-700 bg-slate-950 py-1.5 pl-7 pr-2 text-[11px] text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setReplaceFrom(activeMaterial);
                        setShowReplaceBox((v) => !v);
                      }}
                      title="Substituir textura no mapa inteiro"
                      className={`rounded border px-2 transition-colors ${
                        showReplaceBox
                          ? 'border-amber-500 bg-amber-950/60 text-amber-200'
                          : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      <Replace className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Scope chips */}
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <div className="flex gap-1">
                      {(
                        [
                          ['all', 'Todas'],
                          ['used', `Mapa (${usedMaterials.length})`],
                          ['favorites', 'Fav.'],
                        ] as Array<[TextureFilterScope, string]>
                      ).map(([scope, label]) => (
                        <button
                          key={scope}
                          type="button"
                          onClick={() => setTextureScope(scope)}
                          className={`rounded px-2 py-0.5 font-medium transition-colors ${
                            textureScope === scope
                              ? 'bg-amber-600 text-white'
                              : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={toggleFavoriteActive}
                      title="Favoritar textura ativa"
                      className={`rounded p-1 ${isFavoriteActive ? 'text-amber-400' : 'text-slate-500 hover:text-slate-300'}`}
                    >
                      <Star className="h-3.5 w-3.5" fill={isFavoriteActive ? 'currentColor' : 'none'} />
                    </button>
                  </div>

                  {showReplaceBox && (
                    <div className="space-y-1.5 rounded border border-amber-700/60 bg-slate-950 p-2 text-[10px]">
                      <div className="font-semibold text-amber-300">Substituir Textura no Mapa</div>
                      <input
                        type="text"
                        value={replaceFrom}
                        onChange={(e) => setReplaceFrom(e.target.value)}
                        placeholder="De (ex.: dev/dev_brick)"
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                      />
                      <input
                        type="text"
                        value={replaceTo}
                        onChange={(e) => setReplaceTo(e.target.value)}
                        placeholder="Para (ex.: dev/dev_concrete)"
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                      />
                      <button
                        type="button"
                        onClick={handleReplaceMaterial}
                        className="w-full rounded bg-amber-600 py-1 font-semibold text-white hover:bg-amber-500"
                      >
                        Substituir Todas as Faces
                      </button>
                    </div>
                  )}

                  {/* Texture Grid */}
                  <div className="grid grid-cols-3 gap-1.5">
                    {filteredMaterials.map((item) => {
                      const key = normalizeMaterialKey(item.name);
                      const thumb = thumbMap[key];
                      const isActive = key === normalizeMaterialKey(activeMaterial);
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handleApplyMaterial(key)}
                          title={key}
                          className={`group overflow-hidden rounded border bg-slate-950 text-left transition-colors ${
                            isActive
                              ? 'border-amber-400 ring-1 ring-amber-400'
                              : 'border-slate-800 hover:border-slate-600'
                          }`}
                        >
                          <div className="relative aspect-square w-full bg-slate-900">
                            {thumb ? (
                              <img src={thumb.url} alt={key} className="h-full w-full object-cover" />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-[9px] text-slate-500">
                                VTF...
                              </div>
                            )}
                            <span className="absolute bottom-0.5 right-0.5 rounded bg-slate-950/85 px-1 font-mono-wiki text-[8px] font-semibold uppercase text-slate-200">
                              {thumb?.source || (item.source === 'vpk' ? 'VPK' : item.source === 'dev' ? 'Dev' : 'Proj')}
                            </span>
                          </div>
                          <div className="truncate px-1 py-0.5 font-mono-wiki text-[9px] text-slate-300">
                            {key.split('/').pop()}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Face Edit Sheet (UV alignment / scale / rotation / lightmap scale) */}
                  {selectedSolid && selectedSide && (
                    <div className="space-y-2 rounded border border-sky-800/60 bg-slate-950 p-2 text-[10px]">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-sky-300">
                          Face Edit ({selectedSideId !== null ? `#${selectedSideId}` : 'Todas'})
                        </span>
                        <button
                          type="button"
                          onClick={handleFitFaceTexture}
                          className="rounded border border-sky-700 bg-sky-950 px-1.5 py-0.5 text-[9px] font-semibold text-sky-200 hover:bg-sky-900"
                        >
                          Ajustar (Fit)
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 font-mono-wiki">
                        <label className="space-y-0.5">
                          <span className="text-[9px] text-slate-400">Escala U</span>
                          <input
                            type="number"
                            step="0.05"
                            value={selectedSide.uaxis.scale}
                            onChange={(e) => handleUpdateFaceUv({ uScale: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px]"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <span className="text-[9px] text-slate-400">Escala V</span>
                          <input
                            type="number"
                            step="0.05"
                            value={selectedSide.vaxis.scale}
                            onChange={(e) => handleUpdateFaceUv({ vScale: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px]"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <span className="text-[9px] text-slate-400">Shift U</span>
                          <input
                            type="number"
                            step="8"
                            value={selectedSide.uaxis.offset}
                            onChange={(e) => handleUpdateFaceUv({ uOffset: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px]"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <span className="text-[9px] text-slate-400">Shift V</span>
                          <input
                            type="number"
                            step="8"
                            value={selectedSide.vaxis.offset}
                            onChange={(e) => handleUpdateFaceUv({ vOffset: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px]"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <span className="text-[9px] text-slate-400">Rotação (°)</span>
                          <input
                            type="number"
                            step="15"
                            value={selectedSide.rotation}
                            onChange={(e) => handleUpdateFaceUv({ rotation: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px]"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <span className="text-[9px] text-slate-400">Lightmap</span>
                          <input
                            type="number"
                            min={1}
                            max={128}
                            value={selectedSide.lightmapscale}
                            onChange={(e) => handleUpdateFaceUv({ lightmapscale: Number(e.target.value) })}
                            className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px]"
                          />
                        </label>
                      </div>
                      <div className="space-y-1 border-t border-slate-800 pt-1.5">
                        <div className="text-[9px] text-slate-400">Alinhar (Justify UV):</div>
                        <div className="grid grid-cols-5 gap-1 font-mono-wiki text-[9px]">
                          {(
                            [
                              ['left', 'L', 'Esquerda'],
                              ['right', 'R', 'Direita'],
                              ['top', 'T', 'Topo'],
                              ['bottom', 'B', 'Base'],
                              ['center', 'C', 'Centro'],
                            ] as Array<[UvJustifyMode, string, string]>
                          ).map(([mode, abbr, label]) => (
                            <button
                              key={mode}
                              type="button"
                              title={`Justificar: ${label}`}
                              onClick={() => handleJustifyFace(mode)}
                              className="rounded border border-slate-700 bg-slate-900 py-0.5 text-slate-200 hover:border-sky-500 hover:text-sky-200"
                            >
                              {abbr}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {inspectedVmt && (
                    <div className="space-y-1 rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="font-semibold text-amber-300">VMT: {inspectedVmt.shader}</span>
                        {inspectedVmt.bumpMap && (
                          <span className="rounded bg-cyan-950 px-1 text-[8px] text-cyan-300">NormalMap</span>
                        )}
                      </div>
                      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono-wiki text-[9px] text-slate-300">
                        {inspectedVmt.rawSource}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {inspectorTab === 'models' && (
                <div className="space-y-2.5">
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-500" />
                      <input
                        type="text"
                        value={modelQuery}
                        onChange={(e) => setModelQuery(e.target.value)}
                        placeholder="Filtrar .mdl..."
                        className="w-full rounded border border-slate-700 bg-slate-950 py-1.5 pl-7 pr-2 text-[11px] text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void handlePickModelsFolder()}
                      className="rounded border border-cyan-700 bg-cyan-950/60 px-2 text-[10px] font-medium text-cyan-200 hover:bg-cyan-900/70"
                    >
                      Abrir
                    </button>
                  </div>

                  {filteredModels.length === 0 ? (
                    <div className="rounded border border-dashed border-slate-700 bg-slate-950/60 p-4 text-center text-[11px] text-slate-400">
                      Nenhum modelo <code className="text-cyan-300">.mdl</code> montado. Clique em{' '}
                      <strong>Modelos</strong> ou <strong>VPK</strong>.
                    </div>
                  ) : (
                    <div className="max-h-52 space-y-1 overflow-y-auto">
                      {filteredModels.map((entry) => (
                        <button
                          key={entry.normalizedPath}
                          type="button"
                          onClick={() => {
                            void projectFs.loadParsedMdl(entry.normalizedPath).then((info) => {
                              setInspectedMdl(info);
                              if (!info) {
                                showNotice('warn', `Cabeçalho MDL ilegível: "${entry.displayPath}".`);
                              }
                            });
                          }}
                          className="flex w-full items-center justify-between rounded border border-slate-800 bg-slate-950 px-2 py-1 text-left text-[10px] hover:border-cyan-500/60"
                        >
                          <span className="truncate font-mono-wiki text-slate-200">{entry.displayPath}</span>
                          <span className="ml-1 shrink-0 rounded bg-slate-800 px-1 text-[8px] uppercase text-cyan-300">
                            {entry.source}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {inspectedMdl && (
                    <div className="space-y-2 rounded border border-cyan-800/60 bg-slate-950 p-2.5 text-[10px]">
                      <div className="font-mono-wiki font-semibold text-cyan-300">{inspectedMdl.name}</div>
                      <div className="grid grid-cols-2 gap-1 text-slate-300">
                        <span>Versão MDL: {inspectedMdl.version}</span>
                        <span>Ossos: {inspectedMdl.boneCount}</span>
                        <span>Bodyparts: {inspectedMdl.bodyPartCount}</span>
                        <span>Sequências: {inspectedMdl.localSeqCount}</span>
                      </div>
                      <div className="font-mono-wiki text-[9px] text-slate-400">
                        Hull: [{inspectedMdl.hullMin.map((n) => n.toFixed(0)).join(', ')}] → [
                        {inspectedMdl.hullMax.map((n) => n.toFixed(0)).join(', ')}]
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          handlePlaceEntity([0, 0, 16], 'prop_static', {
                            model: inspectedMdl.modelPath,
                            solid: '6',
                          })
                        }
                        className="inline-flex w-full items-center justify-center gap-1 rounded bg-cyan-600 px-2 py-1.5 font-semibold text-white hover:bg-cyan-500"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Inserir prop_static
                      </button>
                    </div>
                  )}
                </div>
              )}

              {inspectorTab === 'scene' && (
                <div className="space-y-3">
                  <div className="space-y-1.5 rounded border border-slate-800 bg-slate-950 p-2">
                    <div className="flex items-center justify-between text-[10px] font-semibold text-amber-300">
                      <span>VisGroups (Camadas)</span>
                      <button
                        type="button"
                        onClick={() => setVisGroups(DEFAULT_VISGROUPS)}
                        className="text-[9px] font-normal text-slate-400 hover:text-slate-200"
                      >
                        Mostrar tudo
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1 text-[10px]">
                      {(
                        [
                          ['world', 'Mundo'],
                          ['brushEntities', 'Brush Ents'],
                          ['props', 'Props'],
                          ['lights', 'Luzes'],
                          ['spawns', 'Spawns'],
                          ['nodraw', 'NoDraw'],
                          ['clip', 'Clip'],
                          ['trigger', 'Trigger'],
                          ['skybox', 'Skybox'],
                        ] as Array<[keyof VisGroupFlags, string]>
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setVisGroups((v) => ({ ...v, [key]: !v[key] }))}
                          className={`flex items-center justify-between rounded border px-2 py-1 text-left transition-colors ${
                            visGroups[key]
                              ? 'border-emerald-700/70 bg-emerald-950/40 text-emerald-200'
                              : 'border-slate-800 bg-slate-900 text-slate-500'
                          }`}
                        >
                          <span>{label}</span>
                          {visGroups[key] ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setShowGrid3D((v) => !v)}
                        className={`flex items-center justify-between rounded border px-2 py-1 text-left transition-colors ${
                          showGrid3D
                            ? 'border-sky-700/70 bg-sky-950/40 text-sky-200'
                            : 'border-slate-800 bg-slate-900 text-slate-500'
                        }`}
                      >
                        <span>Grade 3D</span>
                        {showGrid3D ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                      </button>
                    </div>
                  </div>

                  {/* Cordon Bounds & Entity I/O summary */}
                  <div className="space-y-1.5 rounded border border-amber-900/50 bg-slate-950 p-2 text-[10px]">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-amber-300">Cordon Bounds</span>
                      <span className="rounded bg-violet-950/70 px-1.5 py-0.5 font-mono-wiki text-[9px] text-violet-300">
                        {entityConnections.length} link(s) I/O
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        onClick={() => setCordon((c) => ({ ...c, enabled: !c.enabled }))}
                        className={`rounded border px-2 py-1 text-[10px] font-medium ${
                          cordon.enabled
                            ? 'border-amber-400 bg-amber-950/60 text-amber-200'
                            : 'border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800'
                        }`}
                      >
                        {cordon.enabled ? 'Ativo' : 'Ativar'}
                      </button>
                      <button
                        type="button"
                        onClick={handleFitCordonToMap}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-800"
                      >
                        Ajustar ao Mapa
                      </button>
                    </div>
                  </div>

                  {/* Scene Outliner */}
                  <div className="space-y-1.5">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2 top-1.5 h-3 w-3 text-slate-500" />
                      <input
                        type="text"
                        value={sceneQuery}
                        onChange={(e) => setSceneQuery(e.target.value)}
                        placeholder="Filtrar objetos da cena..."
                        className="w-full rounded border border-slate-700 bg-slate-950 py-1 pl-6 pr-2 text-[10px]"
                      />
                    </div>
                    <div className="max-h-72 space-y-1 overflow-y-auto font-mono-wiki text-[10px]">
                      {doc.solids
                        .filter((s) => !sceneQuery || `#${s.id} ${s.sides[0]?.material || ''}`.toLowerCase().includes(sceneQuery.toLowerCase()))
                        .map((s) => (
                          <button
                            key={`s-${s.id}`}
                            type="button"
                            onClick={() => {
                              setSelectedSolidId(s.id);
                              setSelectedSideId(null);
                              setSelectedEntityId(null);
                              setFrameSelSignal((n) => n + 1);
                            }}
                            className={`flex w-full items-center justify-between rounded border px-2 py-1 text-left ${
                              selectedSolidId === s.id
                                ? 'border-amber-400 bg-amber-950/40 text-amber-200'
                                : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-600'
                            }`}
                          >
                            <span className="truncate">
                              Solid #{s.id} · {s.sides[0]?.material.split('/').pop()}
                            </span>
                            <span className="ml-1 shrink-0 text-[8px] text-slate-500">{s.sides.length}f</span>
                          </button>
                        ))}
                      {doc.entities
                        .filter((e) => !sceneQuery || `#${e.id} ${e.classname}`.toLowerCase().includes(sceneQuery.toLowerCase()))
                        .map((e) => (
                          <button
                            key={`e-${e.id}`}
                            type="button"
                            onClick={() => {
                              setSelectedEntityId(e.id);
                              setSelectedSolidId(null);
                              setSelectedSideId(null);
                              setFrameSelSignal((n) => n + 1);
                            }}
                            className={`flex w-full items-center justify-between rounded border px-2 py-1 text-left ${
                              selectedEntityId === e.id
                                ? 'border-emerald-400 bg-emerald-950/40 text-emerald-200'
                                : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-600'
                            }`}
                          >
                            <span className="truncate">{e.classname} #{e.id}</span>
                            <span className="ml-1 shrink-0 text-[8px] text-cyan-400">
                              {e.solids ? 'brush' : 'pt'}
                            </span>
                          </button>
                        ))}
                    </div>
                  </div>
                </div>
              )}

              {inspectorTab === 'properties' && (
                <div className="space-y-3">
                  {selectedSolid && (
                    <div className="space-y-2 rounded border border-slate-800 bg-slate-950 p-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-amber-300">Sólido #{selectedSolid.id}</span>
                        <span className="font-mono-wiki text-[10px] text-slate-400">
                          {selectedSolid.sides.length} faces
                        </span>
                      </div>
                      {(() => {
                        const b = getSolidBounds(selectedSolid);
                        const updateSize = (axis: 0 | 1 | 2, val: number) => {
                          if (!Number.isFinite(val) || val < 2) return;
                          const nextMax: Vec3 = [...b.max] as Vec3;
                          nextMax[axis] = b.min[axis] + val;
                          commitDoc((prev) => ({
                            ...prev,
                            solids: prev.solids.map((s) =>
                              s.id === selectedSolid.id ? setSolidBounds(s, b.min, nextMax) : s
                            ),
                          }));
                        };
                        return (
                          <div className="space-y-1.5 font-mono-wiki text-[10px]">
                            <div className="text-[9px] text-slate-400">Dimensões (X × Y × Z)</div>
                            <div className="grid grid-cols-3 gap-1">
                              {(['X', 'Y', 'Z'] as const).map((lbl, idx) => (
                                <label key={lbl} className="space-y-0.5">
                                  <span className="text-[9px] text-slate-500">{lbl}</span>
                                  <input
                                    type="number"
                                    step={gridSize}
                                    value={Math.round(b.size[idx])}
                                    onChange={(e) => updateSize(idx as 0 | 1 | 2, Number(e.target.value))}
                                    className="w-full rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-[10px]"
                                  />
                                </label>
                              ))}
                            </div>
                            <div className="text-[9px] text-slate-400">
                              Centro: {b.center.map((n) => Math.round(n)).join(', ')}
                            </div>
                          </div>
                        );
                      })()}

                      <div className="grid grid-cols-2 gap-1 text-[10px]">
                        <button
                          type="button"
                          onClick={handleMakeHollow}
                          className="rounded border border-amber-700/70 bg-amber-950/40 py-1 text-amber-200 hover:bg-amber-900/50"
                        >
                          Make Hollow
                        </button>
                        <button
                          type="button"
                          onClick={handleDuplicateSelected}
                          className="rounded border border-slate-700 bg-slate-900 py-1 text-slate-200 hover:bg-slate-800"
                        >
                          Duplicar
                        </button>
                      </div>

                      <div className="space-y-1 border-t border-slate-800 pt-2 text-[10px]">
                        <div className="text-slate-400">Girar 90° / Espelhar:</div>
                        <div className="grid grid-cols-6 gap-1 font-mono-wiki text-[9px]">
                          {(['z', 'x', 'y'] as TransformAxis[]).map((ax) => (
                            <button
                              key={`rot-${ax}`}
                              type="button"
                              onClick={() => handleRotateSelected(ax)}
                              title={`Girar 90° no eixo ${ax.toUpperCase()}`}
                              className="inline-flex items-center justify-center gap-0.5 rounded border border-slate-700 bg-slate-900 py-1 text-sky-300 hover:border-sky-500"
                            >
                              <RotateCw className="h-2.5 w-2.5" />
                              {ax.toUpperCase()}
                            </button>
                          ))}
                          {(['x', 'y', 'z'] as TransformAxis[]).map((ax) => (
                            <button
                              key={`flip-${ax}`}
                              type="button"
                              onClick={() => handleFlipSelected(ax)}
                              title={`Espelhar no eixo ${ax.toUpperCase()}`}
                              className="inline-flex items-center justify-center gap-0.5 rounded border border-slate-700 bg-slate-900 py-1 text-emerald-300 hover:border-emerald-500"
                            >
                              <FlipHorizontal2 className="h-2.5 w-2.5" />
                              {ax.toUpperCase()}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1 border-t border-slate-800 pt-2 text-[10px]">
                        <div className="text-slate-400">Converter para entidade (Tie to Entity):</div>
                        <div className="grid grid-cols-3 gap-1 font-mono-wiki text-[9px]">
                          {(['func_detail', 'trigger_multiple', 'func_illusionary'] as const).map((cls) => (
                            <button
                              key={cls}
                              type="button"
                              onClick={() => handleTieSolidToEntity(cls)}
                              className="rounded border border-slate-700 bg-slate-900 py-1 text-cyan-300 hover:border-cyan-500"
                            >
                              {cls.replace('func_', '').replace('trigger_', 'trig_')}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {selectedEntity && (
                    <div className="space-y-2 rounded border border-slate-800 bg-slate-950 p-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-emerald-300">Entidade #{selectedEntity.id}</span>
                        {selectedEntity.solids && (
                          <button
                            type="button"
                            onClick={() => handleMoveEntityToWorld(selectedEntity.id)}
                            className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[9px] text-amber-300 hover:bg-slate-800"
                          >
                            p/ Mundo
                          </button>
                        )}
                      </div>
                      <label className="block space-y-0.5 text-[10px]">
                        <span className="text-slate-400">classname</span>
                        <input
                          type="text"
                          value={selectedEntity.classname}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDoc((prev) => ({
                              ...prev,
                              entities: prev.entities.map((ent) =>
                                ent.id === selectedEntity.id ? { ...ent, classname: val } : ent
                              ),
                            }));
                            markDirty();
                          }}
                          className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                        />
                      </label>

                      <div className="space-y-1.5">
                        {Object.entries(selectedEntity.properties).map(([k, v]) => (
                          <label key={k} className="block space-y-0.5 text-[10px]">
                            <span className="text-slate-400">{k}</span>
                            <input
                              type="text"
                              value={v}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDoc((prev) => ({
                                  ...prev,
                                  entities: prev.entities.map((ent) =>
                                    ent.id === selectedEntity.id
                                      ? { ...ent, properties: { ...ent.properties, [k]: val } }
                                      : ent
                                  ),
                                }));
                                markDirty();
                              }}
                              className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                            />
                          </label>
                        ))}
                      </div>

                      <div className="flex gap-1 pt-1">
                        <input
                          type="text"
                          value={newPropKey}
                          onChange={(e) => setNewPropKey(e.target.value)}
                          placeholder="chave"
                          className="w-20 rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                        />
                        <input
                          type="text"
                          value={newPropValue}
                          onChange={(e) => setNewPropValue(e.target.value)}
                          placeholder="valor"
                          className="flex-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const k = newPropKey.trim();
                            if (!k) return;
                            commitDoc((prev) => ({
                              ...prev,
                              entities: prev.entities.map((ent) =>
                                ent.id === selectedEntity.id
                                  ? { ...ent, properties: { ...ent.properties, [k]: newPropValue } }
                                  : ent
                              ),
                            }));
                            setNewPropKey('');
                            setNewPropValue('');
                          }}
                          className="rounded border border-slate-600 bg-slate-800 px-2 text-[10px] hover:bg-slate-700"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  )}

                  {!selectedSolid && !selectedEntity && (
                    <div className="rounded border border-dashed border-slate-700 bg-slate-950/60 p-4 text-center text-[11px] text-slate-400">
                      Clique em um sólido ou entidade para editar dimensões, converter em <code className="text-cyan-300">func_detail</code> ou ajustar propriedades.
                    </div>
                  )}

                  <div className="space-y-1.5 rounded border border-slate-800 bg-slate-950 p-2.5 text-[10px]">
                    <div className="font-semibold text-slate-300">Adicionar Entidade Rápida</div>
                    <div className="flex flex-wrap gap-1">
                      {ENTITY_TEMPLATES.map((tpl) => (
                        <button
                          key={tpl}
                          type="button"
                          onClick={() => handlePlaceEntity([0, 0, 32], tpl)}
                          className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono-wiki text-[9px] text-slate-200 hover:border-amber-400/60"
                        >
                          + {tpl.replace('info_player_', 'spawn_')}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {inspectorTab === 'project' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-1.5 text-center font-mono-wiki text-[10px]">
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-amber-300">{fsSummary.vmtCount}</div>
                      <div className="text-slate-400">VMT</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-sky-300">{fsSummary.vtfCount}</div>
                      <div className="text-slate-400">VTF</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-cyan-300">{fsSummary.mdlCount}</div>
                      <div className="text-slate-400">MDL</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-emerald-300">{fsSummary.vmfCount}</div>
                      <div className="text-slate-400">VMF</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-violet-300">{fsSummary.bspCount}</div>
                      <div className="text-slate-400">BSP</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-slate-950 p-2">
                      <div className="text-sm font-bold text-slate-200">{fsSummary.imageCount}</div>
                      <div className="text-slate-400">IMG</div>
                    </div>
                  </div>

                  <div className="space-y-1.5 rounded border border-slate-800 bg-slate-950 p-2.5 text-[10px]">
                    <div className="font-semibold text-slate-200">Fontes Montadas</div>
                    <div className="text-slate-400">
                      Raiz: <span className="text-emerald-300">{fsSummary.projectRootName || 'Não conectada'}</span>
                      {fsSummary.liveWriteSupported && ' (ao vivo)'}
                    </div>
                    <div className="text-slate-400">
                      Modelos: <span className="text-cyan-300">{fsSummary.modelsFolderName || 'Não montada'}</span>
                    </div>
                    <div className="text-slate-400">
                      VPKs: <span className="text-amber-300">{fsSummary.vpkNames.length > 0 ? fsSummary.vpkNames.join(', ') : 'Nenhum'}</span>
                    </div>
                    {lastSyncMsg && (
                      <div className="font-mono-wiki text-[9px] text-slate-500">Última varredura: {lastSyncMsg}</div>
                    )}
                  </div>

                  {fsSummary.missingVpkArchives.length > 0 && (
                    <div className="space-y-1 rounded border border-amber-700/70 bg-amber-950/50 p-2 text-[10px] text-amber-200">
                      <div className="flex items-center gap-1 font-semibold">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        VPKs complementares ausentes
                      </div>
                      <div className="font-mono-wiki text-[9px]">
                        {fsSummary.missingVpkArchives.slice(0, 6).join(', ')}
                      </div>
                    </div>
                  )}

                  {fsSummary.liveWriteSupported && (
                    <div className="flex items-center justify-between gap-2 rounded border border-emerald-800/60 bg-emerald-950/30 p-2 text-[10px]">
                      <label className="flex items-center gap-1.5 text-emerald-200">
                        <input
                          type="checkbox"
                          checked={autoWatch}
                          onChange={(e) => setAutoWatch(e.target.checked)}
                        />
                        Auto-atualizar (4s)
                      </label>
                      <button
                        type="button"
                        onClick={() => void rescanLiveProject(false)}
                        className="inline-flex items-center gap-1 rounded border border-emerald-700 bg-emerald-900/60 px-2 py-0.5 text-emerald-100 hover:bg-emerald-800"
                      >
                        <RefreshCw className="h-3 w-3" />
                        Reescanear
                      </button>
                    </div>
                  )}

                  {projectMaps.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        Mapas na Pasta ({projectMaps.length})
                      </div>
                      <div className="max-h-36 space-y-1 overflow-y-auto">
                        {projectMaps.map((m) => (
                          <button
                            key={m.normalizedPath}
                            type="button"
                            onClick={() => {
                              void m.readBytes().then((bytes) => loadMapFromBytes(bytes, m.displayPath));
                            }}
                            className="flex w-full items-center justify-between rounded border border-slate-800 bg-slate-950 px-2 py-1 text-left font-mono-wiki text-[10px] text-slate-200 hover:border-amber-400/60"
                          >
                            <span className="truncate">{m.displayPath}</span>
                            <span className="ml-1 shrink-0 uppercase text-amber-300">{m.ext}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        projectFs.clearSource('vpk');
                        bumpFs();
                        showNotice('info', 'VPKs desconectados.');
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
                    >
                      Limpar VPK
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        projectFs.clearSource('project');
                        bumpFs();
                        showNotice('info', 'Pasta raiz desconectada.');
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
                    >
                      Limpar Raiz
                    </button>
                  </div>
                </div>
              )}

              {inspectorTab === 'compile' && (
                <div className="space-y-3">
                  {/* Map Statistics */}
                  <div className="grid grid-cols-2 gap-1.5 rounded border border-slate-800 bg-slate-950 p-2 font-mono-wiki text-[10px]">
                    <div className="text-slate-400">Faces: <span className="text-slate-100">{mapStats.totalFaces}</span></div>
                    <div className="text-slate-400">Materiais: <span className="text-amber-300">{mapStats.uniqueMaterials}</span></div>
                    <div className="text-slate-400">Brush Ents: <span className="text-cyan-300">{mapStats.brushEntities}</span></div>
                    <div className="text-slate-400">Lightmap: <span className="text-emerald-300">~{mapStats.estimatedLightmapMB} MB</span></div>
                    <div className="col-span-2 text-[9px] text-slate-500">
                      Tamanho total: {mapStats.boundsSize.map((n) => Math.round(n)).join(' × ')} u
                    </div>
                  </div>

                  {/* Diagnostics */}
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Diagnóstico & Leaks ({diagnostics.length})
                    </div>
                    {diagnostics.map((d, i) => (
                      <div
                        key={i}
                        className={`flex items-start gap-2 rounded border p-2 text-[10px] ${
                          d.severity === 'error'
                            ? 'border-rose-800 bg-rose-950/50 text-rose-200'
                            : d.severity === 'warn'
                              ? 'border-amber-800 bg-amber-950/40 text-amber-200'
                              : 'border-emerald-800 bg-emerald-950/40 text-emerald-200'
                        }`}
                      >
                        {d.severity === 'ok' ? (
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        )}
                        <div>
                          <div className="font-semibold">{d.title}</div>
                          <div className="opacity-85">{d.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Check for Problems (Alt+P) */}
                  <div className="space-y-1.5 rounded border border-slate-800 bg-slate-950 p-2 text-[10px]">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sky-300">Verificar Problemas (Alt+P)</span>
                      <button
                        type="button"
                        onClick={handleCheckProblems}
                        className="inline-flex items-center gap-1 rounded border border-sky-700 bg-sky-950 px-1.5 py-0.5 text-[9px] font-semibold text-sky-200 hover:bg-sky-900"
                      >
                        <ShieldCheck className="h-3 w-3" />
                        Analisar
                      </button>
                    </div>
                    {mapProblems && (
                      mapProblems.length === 0 ? (
                        <div className="rounded border border-emerald-800 bg-emerald-950/40 px-2 py-1 text-emerald-200">
                          Mapa validado: nenhum erro estrutural encontrado.
                        </div>
                      ) : (
                        <div className="max-h-36 space-y-1 overflow-y-auto">
                          {mapProblems.map((p, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                if (p.solidId !== undefined) {
                                  setSelectedSolidId(p.solidId);
                                  setSelectedEntityId(null);
                                  setFrameSelSignal((n) => n + 1);
                                } else if (p.entityId !== undefined) {
                                  setSelectedEntityId(p.entityId);
                                  setSelectedSolidId(null);
                                  setFrameSelSignal((n) => n + 1);
                                }
                              }}
                              className={`block w-full rounded border px-2 py-1 text-left ${
                                p.severity === 'error'
                                  ? 'border-rose-800 bg-rose-950/50 text-rose-200'
                                  : 'border-amber-800 bg-amber-950/40 text-amber-200'
                              }`}
                            >
                              <div className="font-semibold">{p.title}</div>
                              <div className="text-[9px] opacity-85">{p.detail}</div>
                            </button>
                          ))}
                        </div>
                      )
                    )}
                  </div>

                  {/* VBSP/VVIS/VRAD Settings */}
                  <div className="space-y-2 rounded border border-slate-800 bg-slate-950 p-2.5 text-[10px]">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-200">VBSP / VVIS / VRAD</span>
                      <button
                        type="button"
                        onClick={() => setShowScriptPreview((v) => !v)}
                        className="text-[9px] text-sky-400 hover:underline"
                      >
                        {showScriptPreview ? 'Ocultar script' : 'Ver script'}
                      </button>
                    </div>
                    <label className="block space-y-0.5">
                      <span className="text-slate-400">Preset</span>
                      <select
                        value={compileOpts.preset}
                        onChange={(e) =>
                          setCompileOpts((prev) => ({
                            ...prev,
                            preset: e.target.value as CompilePreset,
                          }))
                        }
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[10px]"
                      >
                        <option value="fast">Rápido (-fast)</option>
                        <option value="normal">Normal (equilibrado)</option>
                        <option value="entities">Apenas entidades (-onlyents)</option>
                        <option value="final-hdr">Final HDR (alta qualidade)</option>
                      </select>
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-slate-400">Pasta SDK bin</span>
                      <input
                        type="text"
                        value={compileOpts.sdkBinDir}
                        onChange={(e) =>
                          setCompileOpts((prev) => ({ ...prev, sdkBinDir: e.target.value }))
                        }
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                      />
                    </label>
                    <label className="block space-y-0.5">
                      <span className="text-slate-400">Pasta do Jogo (-game)</span>
                      <input
                        type="text"
                        value={compileOpts.gameDir}
                        onChange={(e) =>
                          setCompileOpts((prev) => ({ ...prev, gameDir: e.target.value }))
                        }
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono-wiki text-[10px]"
                      />
                    </label>
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5 text-slate-300">
                        <input
                          type="checkbox"
                          checked={compileOpts.copyToMaps}
                          onChange={(e) =>
                            setCompileOpts((prev) => ({ ...prev, copyToMaps: e.target.checked }))
                          }
                        />
                        Copiar BSP p/ maps/
                      </label>
                      <label className="flex items-center gap-1 text-slate-400">
                        Threads
                        <input
                          type="number"
                          min={1}
                          max={32}
                          value={compileOpts.threads}
                          onChange={(e) =>
                            setCompileOpts((prev) => ({
                              ...prev,
                              threads: Number(e.target.value) || 4,
                            }))
                          }
                          className="w-12 rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-center font-mono-wiki text-[10px] text-slate-200"
                        />
                      </label>
                    </div>

                    {showScriptPreview && (
                      <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded border border-slate-800 bg-slate-900 p-1.5 font-mono-wiki text-[9px] text-emerald-300">
                        {compilePreviewScripts.bat}
                      </pre>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    {fsSummary.liveWriteSupported && (
                      <button
                        type="button"
                        onClick={() => void handleWriteCompileToProject()}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-emerald-600 px-3 py-2 text-[11px] font-semibold text-white hover:bg-emerald-500"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        Gravar VMF + Scripts na Pasta Raiz
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleDownloadCompileZip}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-amber-600 px-3 py-2 text-[11px] font-semibold text-white hover:bg-amber-500"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Baixar Pacote de Compilação (.zip)
                    </button>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const safeName = sanitizeSafeFileName(doc.mapName);
                          triggerDownload(compilePreviewScripts.bat, `compile_${safeName}.bat`, 'text/plain;charset=utf-8');
                        }}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-800"
                      >
                        Baixar .bat
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const safeName = sanitizeSafeFileName(doc.mapName);
                          triggerDownload(compilePreviewScripts.sh, `compile_${safeName}.sh`, 'text/plain;charset=utf-8');
                        }}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-800"
                      >
                        Baixar .sh
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={handleExportObj}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded border border-cyan-700/70 bg-cyan-950/50 px-3 py-1.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-900/60"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Exportar .obj (Blender)
                    </button>
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Bottom Status Bar */}
      <div className="flex shrink-0 items-center justify-between border-t border-slate-800 bg-[#141a24] px-3 py-1 font-mono-wiki text-[10px] text-slate-400">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <Layers className="h-3 w-3 text-amber-400" />
            {doc.solids.length} sólido(s) · {mapStats.totalFaces} faces
          </span>
          <span>{doc.entities.length} ent.</span>
          <span>Grade: {gridSize}u</span>
          <span className="hidden text-slate-500 sm:inline">
            Ctrl+Z/Y · Ctrl+D · [ ] Grade · F Focar
          </span>
        </div>
        <div className="flex items-center gap-3">
          {fsSummary.vpkNames.length > 0 && (
            <span className="text-amber-300">{fsSummary.vpkNames.length} VPK</span>
          )}
          {fsSummary.modelsFolderName && (
            <span className="text-cyan-300">Modelos: {fsSummary.modelsFolderName}</span>
          )}
          {fsSummary.projectRootName && (
            <span className="text-emerald-300">
              Raiz: {fsSummary.projectRootName}
              {fsSummary.liveWriteSupported ? ' (ao vivo)' : ''}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
