import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  buildSolidFaces,
  parseVec3String,
  sourceToThree,
  type HammerMapDocument,
  type VmfSolid,
} from '../lib/hammer/vmfEngine';
import type { HammerTextureCache } from '../lib/hammer/textureCache';
import type { HammerProjectFS } from '../lib/hammer/vpkReader';

export type ViewportDisplayMode = 'textured' | 'shaded' | 'wireframe';

export interface HammerViewport3DProps {
  doc: HammerMapDocument;
  projectFs: HammerProjectFS;
  textureCache: HammerTextureCache;
  fsRevision: number;
  displayMode: ViewportDisplayMode;
  selectedSolidId: number | null;
  selectedSideId: number | null;
  selectedEntityId: number | null;
  onSelectSolid: (solidId: number | null, sideId: number | null) => void;
  onSelectEntity: (entityId: number | null) => void;
  onPaintFace?: (solidId: number, sideId: number) => void;
  activeTool: 'select' | 'block' | 'texture' | 'entity';
  resetCameraSignal?: number;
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

  // Fan triangulation for convex polygon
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
  selectedSolidId,
  selectedSideId,
  selectedEntityId,
  onSelectSolid,
  onSelectEntity,
  onPaintFace,
  activeTool,
  resetCameraSignal = 0,
}: HammerViewport3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const brushGroupRef = useRef<THREE.Group | null>(null);
  const entityGroupRef = useRef<THREE.Group | null>(null);
  const highlightGroupRef = useRef<THREE.Group | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});
  const sharedMaterialsRef = useRef<Set<THREE.Material>>(new Set());

  // Latest callbacks ref to avoid re-creating WebGL context on selection/tool changes
  const stateRef = useRef({
    onSelectSolid,
    onSelectEntity,
    onPaintFace,
    activeTool,
  });
  stateRef.current = { onSelectSolid, onSelectEntity, onPaintFace, activeTool };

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
    scene.fog = new THREE.Fog('#131b26', 1800, 6200);

    // PMREM studio environment for metallic props & cubemaps
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(60, width / height, 2, 16000);
    camera.position.set(560, 420, 620);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 64, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxDistance = 8000;
    controls.minDistance = 24;
    controls.update();

    // Lighting: warm sun key + cool sky hemisphere fill
    const hemi = new THREE.HemisphereLight('#c7dcf5', '#3d372e', 0.85);
    scene.add(hemi);

    const sun = new THREE.DirectionalLight('#fff1d6', 2.0);
    sun.position.set(700, 1100, 640);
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

    // Subtle ground reference grid matching Source units
    const grid = new THREE.GridHelper(2048, 32, '#2e4765', '#1d2838');
    grid.position.y = -32.5;
    scene.add(grid);

    const axes = new THREE.AxesHelper(128);
    axes.position.set(0, 0.5, 0);
    scene.add(axes);

    const brushGroup = new THREE.Group();
    const entityGroup = new THREE.Group();
    const highlightGroup = new THREE.Group();
    scene.add(brushGroup, entityGroup, highlightGroup);

    // Shared display-mode materials (disposed on unmount)
    const shadedMat = new THREE.MeshStandardMaterial({
      color: '#9aa7b8',
      roughness: 0.78,
      metalness: 0.08,
    });
    const wireMat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      wireframe: true,
    });
    sharedMaterialsRef.current = new Set([shadedMat, wireMat]);

    sceneRef.current = scene;
    rendererRef.current = renderer;
    cameraRef.current = camera;
    controlsRef.current = controls;
    brushGroupRef.current = brushGroup;
    entityGroupRef.current = entityGroup;
    highlightGroupRef.current = highlightGroup;

    // Coalesced on-demand rendering loop (only runs frames while damping/dirty)
    let rafId: number | null = null;
    let disposed = false;

    const renderFrame = () => {
      rafId = null;
      if (disposed) return;
      const moved = controls.update();
      renderer.render(scene, camera);
      if (moved) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const requestRender = () => {
      if (disposed || rafId !== null) return;
      rafId = window.requestAnimationFrame(renderFrame);
    };
    requestRenderRef.current = requestRender;

    controls.addEventListener('change', requestRender);

    // Raycast click detection (ignore drags)
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const handlePointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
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

    return () => {
      disposed = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      controls.removeEventListener('change', requestRender);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      controls.dispose();
      disposeGroup(brushGroup, sharedMaterialsRef.current);
      disposeGroup(entityGroup, sharedMaterialsRef.current);
      disposeGroup(highlightGroup, sharedMaterialsRef.current);
      shadedMat.dispose();
      wireMat.dispose();
      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [textureCache]);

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

  // Rebuild world + brush entity solids whenever map doc, display mode, or mounted assets change
  useEffect(() => {
    const brushGroup = brushGroupRef.current;
    if (!brushGroup) return;

    let cancelled = false;
    disposeGroup(brushGroup, sharedMaterialsRef.current);

    const [shadedMat, wireMat] = Array.from(sharedMaterialsRef.current);
    const allSolids: VmfSolid[] = [...doc.solids];
    for (const ent of doc.entities) {
      if (ent.solids) {
        allSolids.push(...ent.solids);
      }
    }

    const materialMeshes = new Map<string, Array<{ mesh: THREE.Mesh; solid: VmfSolid; sideId: number }>>();

    for (const solid of allSolids) {
      const faces = buildSolidFaces(solid, 512);
      for (const face of faces) {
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
        brushGroup.add(mesh);

        const list = materialMeshes.get(face.material) ?? [];
        list.push({ mesh, solid, sideId: face.sideId });
        materialMeshes.set(face.material, list);
      }
    }

    requestRenderRef.current();

    if (displayMode === 'textured') {
      // Asynchronously decode VMT/VTF/PNG textures from VPK or mounted folders
      const tasks = Array.from(materialMeshes.entries()).map(async ([matName, items]) => {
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
  }, [doc, projectFs, textureCache, fsRevision, displayMode]);

  // Rebuild point entity markers (player start, lights, cubemaps, static props sized from real MDL header)
  useEffect(() => {
    const entityGroup = entityGroupRef.current;
    if (!entityGroup) return;

    let cancelled = false;
    disposeGroup(entityGroup, sharedMaterialsRef.current);

    for (const ent of doc.entities) {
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
        const bulb = new THREE.Mesh(
          new THREE.SphereGeometry(isEnv ? 16 : 11, 14, 12),
          new THREE.MeshStandardMaterial({
            color: isEnv ? '#fde047' : '#fdba74',
            emissive: isEnv ? '#f59e0b' : '#fb923c',
            emissiveIntensity: 0.85,
            roughness: 0.2,
          })
        );
        tagChild(bulb);
        markerGroup.add(bulb);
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
  }, [doc.entities, projectFs, fsRevision]);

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

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#131b26]">
      <div className="pointer-events-none absolute left-2 top-2 rounded bg-slate-950/80 px-2 py-0.5 font-mono-wiki text-[10px] font-semibold uppercase tracking-wide text-amber-300">
        3D · {displayMode === 'textured' ? 'Texturizado' : displayMode === 'shaded' ? 'Sombreado' : 'Aramado'}
      </div>
      <div className="pointer-events-none absolute bottom-2 right-2 rounded bg-slate-950/75 px-2 py-0.5 font-mono-wiki text-[10px] text-slate-300">
        Arraste: girar · Scroll: zoom · Botão direito: mover
      </div>
    </div>
  );
}
