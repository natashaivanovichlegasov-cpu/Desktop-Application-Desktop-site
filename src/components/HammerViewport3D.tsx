import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  DEFAULT_VISGROUPS,
  buildSolidFaces,
  extractEntityConnections,
  getSolidBounds,
  isEntityVisible,
  isMaterialVisible,
  parseSourceLightColor,
  parseVec3String,
  sourceToThree,
  type CordonBounds,
  type HammerMapDocument,
  type VisGroupFlags,
  type VmfSolid,
} from '../lib/hammer/vmfEngine';
import type { HammerTextureCache } from '../lib/hammer/textureCache';
import type { HammerProjectFS } from '../lib/hammer/vpkReader';

export type ViewportDisplayMode = 'textured' | 'shaded' | 'wireframe';
export type SkyPreset = 'studio' | 'day' | 'sunset' | 'night';

const SKY_PRESETS: Record<
  SkyPreset,
  { bg: string; fog: string; hemiTop: string; hemiBot: string; hemiInt: number; sunColor: string; sunInt: number }
> = {
  studio: { bg: '#131b26', fog: '#131b26', hemiTop: '#c7dcf5', hemiBot: '#3d372e', hemiInt: 0.85, sunColor: '#fff1d6', sunInt: 2.0 },
  day: { bg: '#8bbce8', fog: '#b5d3f0', hemiTop: '#e0f2fe', hemiBot: '#736b5e', hemiInt: 1.05, sunColor: '#fff8e1', sunInt: 2.4 },
  sunset: { bg: '#c97c5d', fog: '#d99573', hemiTop: '#fed7aa', hemiBot: '#3b2f35', hemiInt: 0.78, sunColor: '#ff9e66', sunInt: 2.1 },
  night: { bg: '#090e1a', fog: '#090e1a', hemiTop: '#334e7d', hemiBot: '#111827', hemiInt: 0.55, sunColor: '#93c5fd', sunInt: 0.85 },
};

export interface HammerViewport3DProps {
  doc: HammerMapDocument;
  projectFs: HammerProjectFS;
  textureCache: HammerTextureCache;
  fsRevision: number;
  displayMode: ViewportDisplayMode;
  skyPreset?: SkyPreset;
  wireOverlay?: boolean;
  cordon?: CordonBounds;
  visGroups?: VisGroupFlags;
  previewLights?: boolean;
  showGrid?: boolean;
  selectedSolidId: number | null;
  selectedSideId: number | null;
  selectedEntityId: number | null;
  onSelectSolid: (solidId: number | null, sideId: number | null) => void;
  onSelectEntity: (entityId: number | null) => void;
  onPaintFace?: (solidId: number, sideId: number) => void;
  activeTool: 'select' | 'block' | 'texture' | 'entity' | 'clip';
  resetCameraSignal?: number;
  frameSelectionSignal?: number;
}

interface CachedSolidEntry {
  sig: string;
  group: THREE.Group;
  materialMeshes: Array<{ mesh: THREE.Mesh; solid: VmfSolid; sideId: number; material: string }>;
}

function detectSoftwareGl(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return false;
    const param = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
    return /swiftshader|llvmpipe|software|mesa offscreen/i.test(param);
  } catch {
    return false;
  }
}

function buildSolidSignature(solid: VmfSolid, displayMode: ViewportDisplayMode, visKey: string): string {
  const parts = [displayMode, visKey, String(solid.id)];
  for (const s of solid.sides) {
    parts.push(
      `${s.id}:${s.material}:${s.uaxis.x},${s.uaxis.y},${s.uaxis.z},${s.uaxis.offset},${s.uaxis.scale}:${s.vaxis.x},${s.vaxis.y},${s.vaxis.z},${s.vaxis.offset},${s.vaxis.scale}:${s.plane[0][0]},${s.plane[0][1]},${s.plane[0][2]},${s.plane[1][0]},${s.plane[1][1]},${s.plane[1][2]},${s.plane[2][0]},${s.plane[2][1]},${s.plane[2][2]}`
    );
  }
  return parts.join('|');
}

function createSolidFaceGeometry(
  solid: VmfSolid,
  sideId: number,
  textureWidth: number
): THREE.BufferGeometry | null {
  const faces = buildSolidFaces(solid, textureWidth);
  const face = faces.find((f) => f.sideId === sideId);
  if (!face || face.vertices.length < 3) return null;

  const positions: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];
  const threeNorm = sourceToThree(face.normal);

  const v0 = sourceToThree(face.vertices[0]);
  const uv0 = face.uvs[0];
  for (let i = 1; i < face.vertices.length - 1; i++) {
    const v1 = sourceToThree(face.vertices[i]);
    const v2 = sourceToThree(face.vertices[i + 1]);
    const uv1 = face.uvs[i];
    const uv2 = face.uvs[i + 1];

    positions.push(v0[0], v0[1], v0[2], v1[0], v1[1], v1[2], v2[0], v2[1], v2[2]);
    uvs.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1]);
    normals.push(
      threeNorm[0],
      threeNorm[1],
      threeNorm[2],
      threeNorm[0],
      threeNorm[1],
      threeNorm[2],
      threeNorm[0],
      threeNorm[1],
      threeNorm[2]
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

function disposeGroup(group: THREE.Group, sharedMaterials: Set<THREE.Material>) {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!sharedMaterials.has(m)) {
          m.dispose();
        }
      }
    }
  });
  group.clear();
}

export function HammerViewport3D({
  doc,
  projectFs,
  textureCache,
  fsRevision,
  displayMode,
  skyPreset = 'studio',
  wireOverlay = false,
  cordon,
  visGroups = DEFAULT_VISGROUPS,
  previewLights = false,
  showGrid = true,
  selectedSolidId,
  selectedSideId,
  selectedEntityId,
  onSelectSolid,
  onSelectEntity,
  onPaintFace,
  activeTool,
  resetCameraSignal = 0,
  frameSelectionSignal = 0,
}: HammerViewport3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight | null>(null);
  const sunLightRef = useRef<THREE.DirectionalLight | null>(null);
  const brushGroupRef = useRef<THREE.Group | null>(null);
  const entityGroupRef = useRef<THREE.Group | null>(null);
  const lightPreviewGroupRef = useRef<THREE.Group | null>(null);
  const highlightGroupRef = useRef<THREE.Group | null>(null);
  const hoverGroupRef = useRef<THREE.Group | null>(null);
  const extraGroupRef = useRef<THREE.Group | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const axesRef = useRef<THREE.AxesHelper | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});
  const sharedMaterialsRef = useRef<Set<THREE.Material>>(new Set());
  const solidCacheRef = useRef<Map<number, CachedSolidEntry>>(new Map());
  const lastFsRevRef = useRef<number>(fsRevision);
  const hoveredFaceRef = useRef<string | null>(null);
  const isPointerInsideRef = useRef(false);

  const stateRef = useRef({
    onSelectSolid,
    onSelectEntity,
    onPaintFace,
    activeTool,
    doc,
  });
  stateRef.current = { onSelectSolid, onSelectEntity, onPaintFace, activeTool, doc };

  // One-time Three.js scene initialization
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    const isSoftware = detectSoftwareGl(renderer);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSoftware ? 1 : 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = !isSoftware;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    textureCache.setMaxAnisotropy(Math.min(renderer.capabilities.getMaxAnisotropy(), isSoftware ? 2 : 8));

    const width = Math.max(container.clientWidth, 100);
    const height = Math.max(container.clientHeight, 100);
    renderer.setSize(width, height);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#131b26');
    scene.fog = new THREE.Fog('#131b26', 2000, 7000);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(60, width / height, 2, 20000);
    camera.position.set(560, 420, 620);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 64, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxDistance = 12000;
    controls.minDistance = 16;
    controls.update();

    const hemi = new THREE.HemisphereLight('#c7dcf5', '#3d372e', 0.85);
    scene.add(hemi);
    hemiLightRef.current = hemi;

    const sun = new THREE.DirectionalLight('#fff1d6', 2.0);
    sun.position.set(700, 1100, 640);
    sunLightRef.current = sun;
    if (!isSoftware) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(1024, 1024);
      sun.shadow.camera.near = 100;
      sun.shadow.camera.far = 3500;
      const d = 1024;
      sun.shadow.camera.left = -d;
      sun.shadow.camera.right = d;
      sun.shadow.camera.top = d;
      sun.shadow.camera.bottom = -d;
      sun.shadow.bias = -0.0005;
    }
    scene.add(sun);

    const rim = new THREE.DirectionalLight('#8ab4f8', 0.45);
    rim.position.set(-600, 320, -700);
    scene.add(rim);

    const grid = new THREE.GridHelper(2048, 32, '#2e4765', '#1d2838');
    grid.position.y = -32.5;
    scene.add(grid);

    const axes = new THREE.AxesHelper(128);
    axes.position.set(0, 0.5, 0);
    scene.add(axes);

    const brushGroup = new THREE.Group();
    const entityGroup = new THREE.Group();
    const lightPreviewGroup = new THREE.Group();
    const highlightGroup = new THREE.Group();
    const hoverGroup = new THREE.Group();
    scene.add(brushGroup, entityGroup, lightPreviewGroup, highlightGroup, hoverGroup);

    const shadedMat = new THREE.MeshStandardMaterial({
      color: '#9aa7b8',
      roughness: 0.78,
      metalness: 0.08,
    });
    const wireMat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      wireframe: true,
    });
    const hoverMat = new THREE.MeshBasicMaterial({
      color: '#22d3ee',
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    sharedMaterialsRef.current = new Set([shadedMat, wireMat, hoverMat]);

    sceneRef.current = scene;
    rendererRef.current = renderer;
    cameraRef.current = camera;
    controlsRef.current = controls;
    brushGroupRef.current = brushGroup;
    entityGroupRef.current = entityGroup;
    lightPreviewGroupRef.current = lightPreviewGroup;
    highlightGroupRef.current = highlightGroup;
    hoverGroupRef.current = hoverGroup;
    gridRef.current = grid;
    axesRef.current = axes;

    // On-demand coalesced rendering + WASD fly navigation when keys are held
    let rafId: number | null = null;
    let disposed = false;
    let lastTime = performance.now();
    const pressedKeys = new Set<string>();
    const forwardVec = new THREE.Vector3();
    const rightVec = new THREE.Vector3();
    const moveVec = new THREE.Vector3();
    const upVec = new THREE.Vector3(0, 1, 0);

    const applyFlyMovement = (dt: number): boolean => {
      if (pressedKeys.size === 0) return false;
      const speed = (pressedKeys.has('shift') ? 1050 : 420) * Math.min(dt, 0.05);
      camera.getWorldDirection(forwardVec).normalize();
      rightVec.crossVectors(forwardVec, upVec).normalize();
      moveVec.set(0, 0, 0);
      if (pressedKeys.has('w')) moveVec.add(forwardVec);
      if (pressedKeys.has('s')) moveVec.sub(forwardVec);
      if (pressedKeys.has('d')) moveVec.add(rightVec);
      if (pressedKeys.has('a')) moveVec.sub(rightVec);
      if (pressedKeys.has('e')) moveVec.y += 1;
      if (pressedKeys.has('q')) moveVec.y -= 1;
      if (moveVec.lengthSq() === 0) return false;
      moveVec.normalize().multiplyScalar(speed);
      camera.position.add(moveVec);
      controls.target.add(moveVec);
      return true;
    };

    const renderFrame = (now?: number) => {
      rafId = null;
      if (disposed) return;
      const ts = now ?? performance.now();
      const dt = (ts - lastTime) / 1000;
      lastTime = ts;

      const flyMoved = applyFlyMovement(dt);
      const orbitMoved = controls.update();
      renderer.render(scene, camera);

      if (flyMoved || orbitMoved || pressedKeys.size > 0) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const requestRender = () => {
      if (disposed || rafId !== null) return;
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(renderFrame);
    };
    requestRenderRef.current = requestRender;

    controls.addEventListener('change', requestRender);

    const isEditableFocused = () => {
      const el = document.activeElement;
      if (!el) return false;
      const tag = el.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || (el as HTMLElement).isContentEditable;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableFocused() || !isPointerInsideRef.current) return;
      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'q', 'e', 'shift'].includes(k)) {
        pressedKeys.add(k);
        requestRender();
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      pressedKeys.delete(e.key.toLowerCase());
    };
    const handleBlur = () => pressedKeys.clear();
    const handleEnter = () => {
      isPointerInsideRef.current = true;
    };
    const handleLeave = () => {
      isPointerInsideRef.current = false;
      pressedKeys.clear();
      if (hoveredFaceRef.current) {
        hoveredFaceRef.current = null;
        disposeGroup(hoverGroup, sharedMaterialsRef.current);
        requestRender();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    container.addEventListener('pointerenter', handleEnter);
    container.addEventListener('pointerleave', handleLeave);

    // Raycast click & texture-tool hover highlight
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const handlePointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (stateRef.current.activeTool !== 'texture') {
        if (hoveredFaceRef.current) {
          hoveredFaceRef.current = null;
          disposeGroup(hoverGroup, sharedMaterialsRef.current);
          requestRender();
        }
        return;
      }
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(brushGroup.children, true);
      if (hits.length === 0) {
        if (hoveredFaceRef.current) {
          hoveredFaceRef.current = null;
          disposeGroup(hoverGroup, sharedMaterialsRef.current);
          requestRender();
        }
        return;
      }
      const meta = hits[0].object.userData as { kind?: string; solidId?: number; sideId?: number };
      const faceKey = `${meta.solidId}:${meta.sideId}`;
      if (meta.kind === 'solid' && meta.solidId !== undefined && meta.sideId !== undefined && hoveredFaceRef.current !== faceKey) {
        hoveredFaceRef.current = faceKey;
        disposeGroup(hoverGroup, sharedMaterialsRef.current);
        const solid =
          stateRef.current.doc.solids.find((s) => s.id === meta.solidId) ||
          stateRef.current.doc.entities.flatMap((en) => en.solids || []).find((s) => s.id === meta.solidId);
        if (solid) {
          const geo = createSolidFaceGeometry(solid, meta.sideId, 512);
          if (geo) {
            const mesh = new THREE.Mesh(geo, hoverMat);
            mesh.renderOrder = 9;
            hoverGroup.add(mesh);
            requestRender();
          }
        }
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;

      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(pointer, camera);
      const targets = [...entityGroup.children, ...brushGroup.children];
      const hits = raycaster.intersectObjects(targets, true);
      if (hits.length === 0) {
        stateRef.current.onSelectSolid(null, null);
        stateRef.current.onSelectEntity(null);
        return;
      }

      const hitObj = hits[0].object;
      const meta = hitObj.userData as {
        kind?: 'solid' | 'entity';
        solidId?: number;
        sideId?: number;
        entityId?: number;
      };
      if (meta.kind === 'entity' && typeof meta.entityId === 'number') {
        stateRef.current.onSelectEntity(meta.entityId);
      } else if (meta.kind === 'solid' && typeof meta.solidId === 'number') {
        if (stateRef.current.activeTool === 'texture' && typeof meta.sideId === 'number' && stateRef.current.onPaintFace) {
          stateRef.current.onPaintFace(meta.solidId, meta.sideId);
        } else {
          stateRef.current.onSelectSolid(meta.solidId, meta.sideId ?? null);
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(Math.floor(entry.contentRect.width), 64);
      const h = Math.max(Math.floor(entry.contentRect.height), 64);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    resizeObserver.observe(container);

    requestRender();

    const cacheMap = solidCacheRef.current;
    return () => {
      disposed = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
      container.removeEventListener('pointerenter', handleEnter);
      container.removeEventListener('pointerleave', handleLeave);
      controls.removeEventListener('change', requestRender);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      controls.dispose();
      cacheMap.clear();
      disposeGroup(brushGroup, sharedMaterialsRef.current);
      disposeGroup(entityGroup, sharedMaterialsRef.current);
      disposeGroup(lightPreviewGroup, sharedMaterialsRef.current);
      disposeGroup(highlightGroup, sharedMaterialsRef.current);
      disposeGroup(hoverGroup, sharedMaterialsRef.current);
      if (extraGroupRef.current) {
        disposeGroup(extraGroupRef.current, sharedMaterialsRef.current);
        extraGroupRef.current = null;
      }
      shadedMat.dispose();
      wireMat.dispose();
      hoverMat.dispose();
      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [textureCache]);

  // Toggle grid & axes visibility
  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = showGrid;
    if (axesRef.current) axesRef.current.visible = showGrid;
    requestRenderRef.current();
  }, [showGrid]);

  // Camera reset trigger
  useEffect(() => {
    if (resetCameraSignal === 0) return;
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    camera.position.set(560, 420, 620);
    controls.target.set(0, 64, 0);
    controls.update();
    requestRenderRef.current();
  }, [resetCameraSignal]);

  // Frame selection trigger ("F" key or toolbar button)
  useEffect(() => {
    if (frameSelectionSignal === 0) return;
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;

    let target: THREE.Vector3 | null = null;
    let radius = 260;

    if (selectedSolidId !== null) {
      const solid =
        doc.solids.find((s) => s.id === selectedSolidId) ||
        doc.entities.flatMap((e) => e.solids || []).find((s) => s.id === selectedSolidId);
      if (solid) {
        const b = getSolidBounds(solid);
        const c = sourceToThree(b.center);
        target = new THREE.Vector3(c[0], c[1], c[2]);
        radius = Math.max(120, Math.hypot(b.size[0], b.size[1], b.size[2]) * 1.15);
      }
    } else if (selectedEntityId !== null) {
      const ent = doc.entities.find((e) => e.id === selectedEntityId);
      if (ent) {
        const c = sourceToThree(parseVec3String(ent.properties.origin, [0, 0, 0]));
        target = new THREE.Vector3(c[0], c[1] + 24, c[2]);
        radius = 180;
      }
    } else if (doc.solids.length > 0) {
      target = new THREE.Vector3(0, 64, 0);
      radius = 760;
    }

    if (target) {
      const dir = camera.position.clone().sub(controls.target).normalize();
      if (dir.lengthSq() < 0.1) dir.set(0.7, 0.5, 0.7).normalize();
      controls.target.copy(target);
      camera.position.copy(target).addScaledVector(dir, radius);
      controls.update();
      requestRenderRef.current();
    }
  }, [frameSelectionSignal, selectedSolidId, selectedEntityId, doc]);

  // Incremental brush mesh builder with per-solid caching for fast editing
  useEffect(() => {
    const brushGroup = brushGroupRef.current;
    if (!brushGroup) return;

    let cancelled = false;
    const [shadedMat, wireMat] = Array.from(sharedMaterialsRef.current);
    const cache = solidCacheRef.current;

    // Flush cache when fsRevision changes (new VPK/live folder textures)
    if (lastFsRevRef.current !== fsRevision) {
      lastFsRevRef.current = fsRevision;
      for (const entry of cache.values()) {
        brushGroup.remove(entry.group);
        disposeGroup(entry.group, sharedMaterialsRef.current);
      }
      cache.clear();
    }

    const visKey = `${visGroups.nodraw ? 1 : 0}${visGroups.clip ? 1 : 0}${visGroups.trigger ? 1 : 0}${visGroups.skybox ? 1 : 0}${wireOverlay ? 'W' : ''}`;
    const visibleSolids: VmfSolid[] = [];
    if (visGroups.world) visibleSolids.push(...doc.solids);
    if (visGroups.brushEntities) {
      for (const ent of doc.entities) {
        if (ent.solids) visibleSolids.push(...ent.solids);
      }
    }

    const activeIds = new Set<number>();
    const toResolve = new Map<string, Array<{ mesh: THREE.Mesh; solid: VmfSolid; sideId: number }>>();

    for (const solid of visibleSolids) {
      activeIds.add(solid.id);
      const sig = buildSolidSignature(solid, displayMode, visKey);
      const existing = cache.get(solid.id);
      if (existing && existing.sig === sig) {
        continue;
      }

      if (existing) {
        brushGroup.remove(existing.group);
        disposeGroup(existing.group, sharedMaterialsRef.current);
        cache.delete(solid.id);
      }

      const solidGroup = new THREE.Group();
      const materialMeshes: CachedSolidEntry['materialMeshes'] = [];
      const faces = buildSolidFaces(solid, 512);

      for (const face of faces) {
        if (!isMaterialVisible(face.material, visGroups)) continue;
        const placeholder = textureCache.getSyncPlaceholder(face.material);
        const geo = createSolidFaceGeometry(solid, face.sideId, placeholder.width);
        if (!geo) continue;

        const mat =
          displayMode === 'wireframe'
            ? wireMat
            : displayMode === 'shaded'
              ? shadedMat
              : placeholder.material;

        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = displayMode !== 'wireframe' && !face.material.toLowerCase().includes('nodraw');
        mesh.receiveShadow = displayMode !== 'wireframe';
        mesh.userData = {
          kind: 'solid',
          solidId: solid.id,
          sideId: face.sideId,
          material: face.material,
        };
        solidGroup.add(mesh);

        if (wireOverlay && displayMode !== 'wireframe') {
          const edgeLines = new THREE.LineSegments(
            new THREE.EdgesGeometry(geo),
            new THREE.LineBasicMaterial({ color: '#0f172a', transparent: true, opacity: 0.45 })
          );
          solidGroup.add(edgeLines);
        }

        if (displayMode === 'textured') {
          materialMeshes.push({ mesh, solid, sideId: face.sideId, material: face.material });
          const list = toResolve.get(face.material) ?? [];
          list.push({ mesh, solid, sideId: face.sideId });
          toResolve.set(face.material, list);
        }
      }

      brushGroup.add(solidGroup);
      cache.set(solid.id, { sig, group: solidGroup, materialMeshes });
    }

    // Remove solids that were deleted or hidden by VisGroups
    for (const [id, entry] of cache) {
      if (!activeIds.has(id)) {
        brushGroup.remove(entry.group);
        disposeGroup(entry.group, sharedMaterialsRef.current);
        cache.delete(id);
      }
    }

    requestRenderRef.current();

    if (displayMode === 'textured' && toResolve.size > 0) {
      const tasks = Array.from(toResolve.entries()).map(async ([matName, items]) => {
        const resolved = await textureCache.resolveMaterial(matName, projectFs);
        if (cancelled) return;
        for (const item of items) {
          item.mesh.material = resolved.material;
          if (resolved.width !== 256 && resolved.width !== 512) {
            const newGeo = createSolidFaceGeometry(item.solid, item.sideId, resolved.width);
            if (newGeo) {
              item.mesh.geometry.dispose();
              item.mesh.geometry = newGeo;
            }
          }
        }
        requestRenderRef.current();
      });
      void Promise.allSettled(tasks);
    }

    return () => {
      cancelled = true;
    };
  }, [doc, projectFs, textureCache, fsRevision, displayMode, visGroups, wireOverlay]);

  // Rebuild point entity markers + optional dynamic light previews
  useEffect(() => {
    const entityGroup = entityGroupRef.current;
    const lightGroup = lightPreviewGroupRef.current;
    if (!entityGroup || !lightGroup) return;

    let cancelled = false;
    disposeGroup(entityGroup, sharedMaterialsRef.current);
    lightGroup.clear();

    let addedLights = 0;

    for (const ent of doc.entities) {
      if (ent.solids && ent.solids.length > 0) continue;
      if (!isEntityVisible(ent, visGroups)) continue;

      const originSrc = parseVec3String(ent.properties.origin, [0, 0, 0]);
      const pos = sourceToThree(originSrc);
      const angles = parseVec3String(ent.properties.angles, [0, 0, 0]);
      const yawRad = THREE.MathUtils.degToRad(angles[1]);
      const cls = ent.classname.toLowerCase();

      const markerGroup = new THREE.Group();
      markerGroup.position.set(pos[0], pos[1], pos[2]);
      markerGroup.rotation.y = yawRad;

      const tagChild = (mesh: THREE.Object3D) => {
        mesh.userData = { kind: 'entity', entityId: ent.id };
      };

      if (cls.startsWith('info_player_')) {
        const body = new THREE.Mesh(
          new THREE.BoxGeometry(28, 68, 28),
          new THREE.MeshStandardMaterial({ color: '#10b981', roughness: 0.45, metalness: 0.1 })
        );
        body.position.y = 34;
        tagChild(body);
        const head = new THREE.Mesh(
          new THREE.SphereGeometry(11, 14, 10),
          new THREE.MeshStandardMaterial({ color: '#34d399', roughness: 0.35 })
        );
        head.position.y = 78;
        tagChild(head);
        const facing = new THREE.Mesh(
          new THREE.ConeGeometry(7, 18, 8),
          new THREE.MeshBasicMaterial({ color: '#facc15' })
        );
        facing.rotation.z = -Math.PI / 2;
        facing.position.set(22, 52, 0);
        tagChild(facing);
        markerGroup.add(body, head, facing);
      } else if (cls.startsWith('light')) {
        const isEnv = cls === 'light_environment';
        const lInfo = parseSourceLightColor(ent.properties._light);
        const bulb = new THREE.Mesh(
          new THREE.SphereGeometry(isEnv ? 16 : 11, 14, 12),
          new THREE.MeshStandardMaterial({
            color: lInfo.colorHex,
            emissive: lInfo.colorHex,
            emissiveIntensity: 0.9,
            roughness: 0.2,
          })
        );
        tagChild(bulb);
        markerGroup.add(bulb);

        if (previewLights && !isEnv && addedLights < 8) {
          const ptLight = new THREE.PointLight(lInfo.colorHex, lInfo.intensity * 18000, 900, 2);
          ptLight.position.set(pos[0], pos[1], pos[2]);
          lightGroup.add(ptLight);
          addedLights++;
        }
      } else if (cls === 'env_cubemap') {
        const sphere = new THREE.Mesh(
          new THREE.SphereGeometry(14, 18, 14),
          new THREE.MeshStandardMaterial({
            color: '#e2e8f0',
            metalness: 0.96,
            roughness: 0.08,
          })
        );
        tagChild(sphere);
        markerGroup.add(sphere);
      } else if (cls.startsWith('prop_')) {
        const box = new THREE.Mesh(
          new THREE.BoxGeometry(32, 48, 32),
          new THREE.MeshStandardMaterial({
            color: '#38bdf8',
            roughness: 0.55,
            metalness: 0.15,
            transparent: true,
            opacity: 0.78,
          })
        );
        box.position.y = 24;
        tagChild(box);
        const edges = new THREE.LineSegments(
          new THREE.EdgesGeometry(box.geometry),
          new THREE.LineBasicMaterial({ color: '#e0f2fe' })
        );
        edges.position.y = 24;
        markerGroup.add(box, edges);

        const modelPath = ent.properties.model;
        if (modelPath) {
          void projectFs.loadParsedMdl(modelPath).then((info) => {
            if (cancelled || !info) return;
            const sx = Math.max(8, Math.abs(info.hullMax[0] - info.hullMin[0]));
            const sy = Math.max(8, Math.abs(info.hullMax[1] - info.hullMin[1]));
            const sz = Math.max(8, Math.abs(info.hullMax[2] - info.hullMin[2]));
            const nextGeo = new THREE.BoxGeometry(sx, sz, sy);
            box.geometry.dispose();
            edges.geometry.dispose();
            box.geometry = nextGeo;
            edges.geometry = new THREE.EdgesGeometry(nextGeo);
            const cy = (info.hullMin[2] + info.hullMax[2]) / 2;
            box.position.y = cy;
            edges.position.y = cy;
            (box.material as THREE.MeshStandardMaterial).color.set('#22d3ee');
            requestRenderRef.current();
          });
        }
      } else {
        const diamond = new THREE.Mesh(
          new THREE.OctahedronGeometry(12),
          new THREE.MeshStandardMaterial({ color: '#a78bfa', roughness: 0.4 })
        );
        tagChild(diamond);
        markerGroup.add(diamond);
      }

      entityGroup.add(markerGroup);
    }

    requestRenderRef.current();

    return () => {
      cancelled = true;
    };
  }, [doc.entities, projectFs, fsRevision, visGroups, previewLights]);

  // Selection highlight wireframe overlay
  useEffect(() => {
    const highlightGroup = highlightGroupRef.current;
    if (!highlightGroup) return;
    disposeGroup(highlightGroup, sharedMaterialsRef.current);

    if (selectedSolidId !== null) {
      const target =
        doc.solids.find((s) => s.id === selectedSolidId) ||
        doc.entities.flatMap((e) => e.solids || []).find((s) => s.id === selectedSolidId);
      if (target) {
        const faces = buildSolidFaces(target, 512);
        const linePositions: number[] = [];
        for (const face of faces) {
          for (let i = 0; i < face.vertices.length; i++) {
            const a = sourceToThree(face.vertices[i]);
            const b = sourceToThree(face.vertices[(i + 1) % face.vertices.length]);
            linePositions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
          }
          if (selectedSideId !== null && face.sideId === selectedSideId) {
            const faceGeo = createSolidFaceGeometry(target, face.sideId, 512);
            if (faceGeo) {
              const faceOverlay = new THREE.Mesh(
                faceGeo,
                new THREE.MeshBasicMaterial({
                  color: '#38bdf8',
                  transparent: true,
                  opacity: 0.28,
                  depthWrite: false,
                  polygonOffset: true,
                  polygonOffsetFactor: -2,
                })
              );
              highlightGroup.add(faceOverlay);
            }
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
        const wire = new THREE.LineSegments(
          geo,
          new THREE.LineBasicMaterial({ color: '#f59e0b', depthTest: false })
        );
        wire.renderOrder = 10;
        highlightGroup.add(wire);
      }
    }

    if (selectedEntityId !== null) {
      const ent = doc.entities.find((e) => e.id === selectedEntityId);
      if (ent) {
        const pos = sourceToThree(parseVec3String(ent.properties.origin, [0, 0, 0]));
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(24, 30, 24),
          new THREE.MeshBasicMaterial({
            color: '#f59e0b',
            side: THREE.DoubleSide,
            depthTest: false,
          })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(pos[0], pos[1] + 2, pos[2]);
        ring.renderOrder = 11;
        highlightGroup.add(ring);
      }
    }

    requestRenderRef.current();
  }, [doc, selectedSolidId, selectedSideId, selectedEntityId]);

  // Apply sky preset lighting & fog
  useEffect(() => {
    const scene = sceneRef.current;
    const hemi = hemiLightRef.current;
    const sun = sunLightRef.current;
    if (!scene || !hemi || !sun) return;
    const cfg = SKY_PRESETS[skyPreset];
    scene.background = new THREE.Color(cfg.bg);
    scene.fog = new THREE.Fog(cfg.fog, 2000, 7000);
    hemi.color.set(cfg.hemiTop);
    hemi.groundColor.set(cfg.hemiBot);
    hemi.intensity = cfg.hemiInt;
    sun.color.set(cfg.sunColor);
    sun.intensity = cfg.sunInt;
    requestRenderRef.current();
  }, [skyPreset]);

  // Render Cordon Bounds cage & Entity I/O connection links
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (!extraGroupRef.current) {
      const g = new THREE.Group();
      scene.add(g);
      extraGroupRef.current = g;
    }
    const extraGroup = extraGroupRef.current;
    disposeGroup(extraGroup, sharedMaterialsRef.current);

    if (cordon?.enabled) {
      const sx = Math.max(8, Math.abs(cordon.max[0] - cordon.min[0]));
      const sy = Math.max(8, Math.abs(cordon.max[1] - cordon.min[1]));
      const sz = Math.max(8, Math.abs(cordon.max[2] - cordon.min[2]));
      const centerSrc: [number, number, number] = [
        (cordon.min[0] + cordon.max[0]) / 2,
        (cordon.min[1] + cordon.max[1]) / 2,
        (cordon.min[2] + cordon.max[2]) / 2,
      ];
      const c = sourceToThree(centerSrc);
      const boxGeo = new THREE.BoxGeometry(sx, sz, sy);
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(boxGeo),
        new THREE.LineBasicMaterial({ color: '#facc15' })
      );
      boxGeo.dispose();
      edges.position.set(c[0], c[1], c[2]);
      extraGroup.add(edges);
    }

    const links = extractEntityConnections(doc);
    if (links.length > 0) {
      const pts: number[] = [];
      for (const link of links) {
        const a = sourceToThree(link.fromOrigin);
        const b = sourceToThree(link.toOrigin);
        pts.push(a[0], a[1], a[2], b[0], b[1], b[2]);
      }
      const lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      extraGroup.add(new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color: '#c084fc' })));
    }

    requestRenderRef.current();
  }, [doc, cordon]);

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#131b26]">
      <div className="pointer-events-none absolute left-2 top-2 rounded bg-slate-950/80 px-2 py-0.5 font-mono-wiki text-[10px] font-semibold uppercase tracking-wide text-amber-300">
        3D · {displayMode === 'textured' ? 'Texturizado' : displayMode === 'shaded' ? 'Sombreado' : 'Aramado'}
        {wireOverlay && displayMode !== 'wireframe' ? ' + Grade' : ''}
        {previewLights ? ' · Luzes' : ''}
      </div>
      <div className="pointer-events-none absolute bottom-2 right-2 rounded bg-slate-950/75 px-2 py-0.5 font-mono-wiki text-[10px] text-slate-300">
        WASD/QE: voar · Shift: rápido · Arraste: orbitar · F: focar
      </div>
    </div>
  );
}
