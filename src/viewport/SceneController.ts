import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type {
  Diagnostic,
  MachineType,
  MaterialId,
  MotionSegment,
  StockConfig,
  StockMeshBuffers,
  ToolDef,
  Vec3,
  WorkholdingConfig,
} from "../engine/types";
import { StockMaterialManager } from "./materials";
import { ToolMeshController } from "./toolMesh";
import { ToolpathLinesController } from "./toolpathLines";
import { WorkholdingMeshController } from "./workholdingMesh";

export type CameraPreset = "iso" | "top" | "front" | "right" | "fit";

export interface ToolpathOptions {
  showToolpath: boolean;
  showRapids: boolean;
  colorByTool: boolean;
  crashSegmentIndices?: Set<number>;
  machine?: MachineType;
  latheTurret?: "rear" | "front";
}

/**
 * Centralized CNC-to-Three.js coordinate transform.
 * - Mill: CNC (x, y, z) Z-up -> Three.js (x, z, -y) Y-up
 * - Lathe: CNC (x_radial, y, z_spindle) -> Three.js (z_spindle, x_radial, y)
 */
export function cncToThree(pos: Vec3, machine: MachineType): THREE.Vector3 {
  if (machine === "lathe") {
    return new THREE.Vector3(pos.z, pos.x, pos.y);
  }
  return new THREE.Vector3(pos.x, pos.z, -pos.y);
}

/**
 * Applies the matching rigid rotation to the CNC root group so all CNC-frame
 * meshes (stock, toolpath, tool, workholding, crash markers) align identically
 * with `cncToThree`.
 */
export function applyMachineRootTransform(
  group: THREE.Group,
  machine: MachineType
): void {
  if (machine === "lathe") {
    group.rotation.set(0, Math.PI / 2, Math.PI / 2);
  } else {
    group.rotation.set(-Math.PI / 2, 0, 0);
  }
}

function computeTriplanarUVs(
  positions: Float32Array,
  normals: Float32Array
): Float32Array {
  const vertCount = Math.floor(positions.length / 3);
  const uvs = new Float32Array(vertCount * 2);
  const scale = 1 / 36;

  for (let i = 0; i < vertCount; i++) {
    const o = i * 3;
    const px = positions[o];
    const py = positions[o + 1];
    const pz = positions[o + 2];

    const nx = Math.abs(normals[o]);
    const ny = Math.abs(normals[o + 1]);
    const nz = Math.abs(normals[o + 2]);

    const uvBase = i * 2;
    if (nz >= nx && nz >= ny) {
      uvs[uvBase] = px * scale;
      uvs[uvBase + 1] = py * scale;
    } else if (nx >= ny) {
      uvs[uvBase] = py * scale;
      uvs[uvBase + 1] = pz * scale;
    } else {
      uvs[uvBase] = px * scale;
      uvs[uvBase + 1] = pz * scale;
    }
  }

  return uvs;
}

interface CrashMarkerEntry {
  ringOuter: THREE.Mesh;
  ringInner: THREE.Mesh;
  core: THREE.Mesh;
  baseScale: number;
}

interface CameraAnim {
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  elapsed: number;
  duration: number;
}

export class SceneController {
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly cncGroup = new THREE.Group();

  private readonly stockMaterialManager = new StockMaterialManager("al6061");
  private readonly stockMesh: THREE.Mesh;
  private stockGeometry: THREE.BufferGeometry | null = null;

  private readonly rawWireframeGroup = new THREE.Group();
  private rawWireframeGeos: THREE.BufferGeometry[] = [];
  private rawWireframeMat: THREE.LineBasicMaterial | null = null;
  private rawWireframeKey = "";

  private readonly toolController = new ToolMeshController();
  private readonly workholdingController = new WorkholdingMeshController();
  private readonly toolpathController = new ToolpathLinesController();

  private readonly crashMarkerGroup = new THREE.Group();
  private crashMarkerGeos: THREE.BufferGeometry[] = [];
  private crashMarkerMats: THREE.Material[] = [];
  private crashMarkers: CrashMarkerEntry[] = [];

  private renderer: THREE.WebGLRenderer | null = null;
  private controls: OrbitControls | null = null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private container: HTMLElement | null = null;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private elapsedSec = 0;

  private currentMachine: MachineType = "mill";
  private currentStock: StockConfig | null = null;
  private currentLatheTurret: "rear" | "front" = "rear";
  private stockCenterWorld = new THREE.Vector3(0, -10, 0);
  private stockRadiusWorld = 70;

  private cameraAnim: CameraAnim | null = null;
  private prefersReducedMotion = false;
  private motionMediaQuery: MediaQueryList | null = null;
  private readonly onMotionChange = (e: MediaQueryListEvent): void => {
    this.prefersReducedMotion = e.matches;
    if (this.prefersReducedMotion) {
      this.resetCrashMarkerPulse();
    }
  };

  private disposed = false;

  constructor() {
    this.scene.background = new THREE.Color(0x11151c);

    this.camera = new THREE.PerspectiveCamera(42, 16 / 10, 0.5, 4000);
    this.camera.position.set(110, 88, 124);

    // Subtle studio lighting complementing RoomEnvironment IBL
    const hemi = new THREE.HemisphereLight(0xdce7f7, 0x1a202c, 0.42);
    const keyLight = new THREE.DirectionalLight(0xfff8ee, 1.3);
    keyLight.position.set(120, 180, 140);
    const rimLight = new THREE.DirectionalLight(0x7ab4ff, 0.52);
    rimLight.position.set(-140, 90, -130);
    this.scene.add(hemi, keyLight, rimLight);

    this.cncGroup.name = "datum-cnc-root";
    applyMachineRootTransform(this.cncGroup, this.currentMachine);
    this.scene.add(this.cncGroup);

    this.stockMesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      this.stockMaterialManager.material
    );
    this.stockMesh.name = "datum-stock-mesh";
    this.stockMesh.visible = false;
    this.stockGeometry = this.stockMesh.geometry;

    this.rawWireframeGroup.name = "datum-raw-wireframe";
    this.crashMarkerGroup.name = "datum-crash-markers";

    this.cncGroup.add(
      this.stockMesh,
      this.rawWireframeGroup,
      this.workholdingController.group,
      this.toolpathController.group,
      this.toolController.group,
      this.crashMarkerGroup
    );
  }

  private syncMachine(machine: MachineType): void {
    if (this.currentMachine !== machine) {
      this.currentMachine = machine;
      applyMachineRootTransform(this.cncGroup, machine);
    }
  }

  private updateWorldBoundsFromStock(
    stock: StockConfig,
    machine: MachineType
  ): void {
    let cncCenter: Vec3;
    let radius: number;

    if (machine === "lathe") {
      const len = Math.max(1, stock.length);
      const r = Math.max(1, stock.diameter * 0.5);
      cncCenter = { x: 0, y: 0, z: -len * 0.5 };
      radius = Math.hypot(len * 0.5, r);
    } else {
      const spanX = Math.max(
        1,
        stock.shape === "cylinder" ? stock.diameter : stock.width
      );
      const spanY = Math.max(
        1,
        stock.shape === "cylinder" ? stock.diameter : stock.depth
      );
      const h = Math.max(1, stock.height);
      const cx = stock.datumPreset === "top_front_left" ? spanX * 0.5 : 0;
      const cy = stock.datumPreset === "top_front_left" ? spanY * 0.5 : 0;
      cncCenter = { x: cx, y: cy, z: -h * 0.5 };
      radius = Math.hypot(spanX * 0.5, spanY * 0.5, h * 0.5);
    }

    this.stockCenterWorld.copy(cncToThree(cncCenter, machine));
    this.stockRadiusWorld = Math.max(18, radius);
  }

  private unmountRenderer(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    if (this.motionMediaQuery) {
      this.motionMediaQuery.removeEventListener("change", this.onMotionChange);
      this.motionMediaQuery = null;
    }

    this.controls?.dispose();
    this.controls = null;

    this.scene.environment = null;
    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;

    if (this.renderer) {
      const canvas = this.renderer.domElement;
      this.renderer.dispose();
      if (canvas.parentElement) {
        canvas.parentElement.removeChild(canvas);
      }
      this.renderer = null;
    }

    this.container = null;
  }

  mount(container: HTMLElement): void {
    if (this.disposed) return;
    if (this.container === container && this.renderer) return;
    if (this.renderer) {
      this.unmountRenderer();
    }

    this.container = container;

    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      this.motionMediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      this.prefersReducedMotion = this.motionMediaQuery.matches;
      this.motionMediaQuery.addEventListener("change", this.onMotionChange);
    }

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setPixelRatio(
      Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 2)
    );
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    // Built-in studio environment reflections (zero external HDRI requests)
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    this.envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.85;
    roomEnv.dispose();
    pmrem.dispose();

    const controls = new OrbitControls(this.camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 8;
    controls.maxDistance = 2200;
    controls.target.copy(this.stockCenterWorld);
    controls.update();
    controls.addEventListener("start", () => {
      // Yield camera control back to the user immediately
      this.cameraAnim = null;
    });
    this.controls = controls;

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver((entries) => {
        if (!this.renderer || this.disposed) return;
        for (const entry of entries) {
          const w = Math.max(1, Math.floor(entry.contentRect.width));
          const h = Math.max(1, Math.floor(entry.contentRect.height));
          this.camera.aspect = w / h;
          this.camera.updateProjectionMatrix();
          this.renderer.setSize(w, h, false);
        }
      });
      this.resizeObserver.observe(container);
    }

    this.lastFrameMs = performance.now();
    this.startLoop();
  }

  private startLoop(): void {
    const step = (nowMs: number): void => {
      if (this.disposed || !this.renderer) return;
      this.rafId = requestAnimationFrame(step);

      const dtSec = Math.min(0.1, Math.max(0, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;
      this.elapsedSec += dtSec;

      if (this.cameraAnim && this.controls) {
        this.cameraAnim.elapsed += dtSec;
        const rawT = Math.min(1, this.cameraAnim.elapsed / this.cameraAnim.duration);
        const eased = 1 - Math.pow(1 - rawT, 3);
        this.camera.position.lerpVectors(
          this.cameraAnim.startPos,
          this.cameraAnim.endPos,
          eased
        );
        this.controls.target.lerpVectors(
          this.cameraAnim.startTarget,
          this.cameraAnim.endTarget,
          eased
        );
        if (rawT >= 1) {
          this.cameraAnim = null;
        }
      }

      this.toolController.tick(dtSec);
      this.updateCrashMarkerPulse(this.elapsedSec);
      this.controls?.update();
      this.renderer.render(this.scene, this.camera);
    };

    this.rafId = requestAnimationFrame(step);
  }

  private resetCrashMarkerPulse(): void {
    for (const marker of this.crashMarkers) {
      marker.ringOuter.scale.setScalar(marker.baseScale);
      marker.ringInner.scale.setScalar(marker.baseScale);
      const outerMat = marker.ringOuter.material as THREE.MeshBasicMaterial;
      outerMat.opacity = 0.88;
    }
  }

  private updateCrashMarkerPulse(tSec: number): void {
    if (this.crashMarkers.length === 0) return;
    if (this.prefersReducedMotion) {
      return;
    }
    const wave = 0.5 + 0.5 * Math.sin(tSec * 4.5);
    const pulseScale = 0.92 + 0.38 * wave;
    const pulseOpacity = 0.42 + 0.52 * (1 - wave * 0.65);

    for (const marker of this.crashMarkers) {
      marker.ringOuter.scale.setScalar(marker.baseScale * pulseScale);
      marker.ringInner.scale.setScalar(marker.baseScale * (1 + 0.1 * wave));
      const outerMat = marker.ringOuter.material as THREE.MeshBasicMaterial;
      outerMat.opacity = pulseOpacity;
    }
  }

  setStockMesh(
    buffers: StockMeshBuffers,
    material: MaterialId,
    colorByTool: boolean
  ): void {
    if (this.disposed) return;

    this.stockMaterialManager.apply(material, colorByTool);

    const vertCount = Math.floor(buffers.positions.length / 3);
    if (vertCount === 0 || buffers.indices.length === 0) {
      this.stockMesh.visible = false;
      return;
    }

    const nextGeo = new THREE.BufferGeometry();
    nextGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(buffers.positions, 3)
    );
    nextGeo.setAttribute(
      "normal",
      new THREE.BufferAttribute(buffers.normals, 3)
    );
    nextGeo.setAttribute("color", new THREE.BufferAttribute(buffers.colors, 3));
    nextGeo.setAttribute(
      "aMachined",
      new THREE.BufferAttribute(buffers.machinedAttr, 1)
    );
    nextGeo.setAttribute(
      "aThread",
      new THREE.BufferAttribute(
        buffers.threadAttr ?? new Float32Array(vertCount),
        1
      )
    );
    nextGeo.setAttribute(
      "uv",
      new THREE.BufferAttribute(
        computeTriplanarUVs(buffers.positions, buffers.normals),
        2
      )
    );
    nextGeo.setIndex(new THREE.BufferAttribute(buffers.indices, 1));
    nextGeo.computeBoundingBox();
    nextGeo.computeBoundingSphere();

    const prevGeo = this.stockGeometry;
    this.stockMesh.geometry = nextGeo;
    this.stockGeometry = nextGeo;
    this.stockMesh.visible = true;
    prevGeo?.dispose();

    if (!this.currentStock && nextGeo.boundingSphere) {
      const localCenter = nextGeo.boundingSphere.center;
      this.stockCenterWorld.copy(
        cncToThree(
          { x: localCenter.x, y: localCenter.y, z: localCenter.z },
          this.currentMachine
        )
      );
      this.stockRadiusWorld = Math.max(18, nextGeo.boundingSphere.radius);
    }
  }

  setRawWireframe(
    stock: StockConfig,
    machine: MachineType,
    visible: boolean
  ): void {
    if (this.disposed) return;

    this.syncMachine(machine);
    this.currentStock = stock;
    this.updateWorldBoundsFromStock(stock, machine);
    this.rawWireframeGroup.visible = visible;

    const key = [
      machine,
      stock.shape,
      stock.width,
      stock.depth,
      stock.height,
      stock.diameter,
      stock.length,
      stock.innerDiameter,
      stock.datumPreset,
    ].join(":");

    if (key === this.rawWireframeKey) return;
    this.rawWireframeKey = key;

    this.rawWireframeGroup.clear();
    for (const g of this.rawWireframeGeos) g.dispose();
    this.rawWireframeGeos = [];
    this.rawWireframeMat?.dispose();

    const mat = new THREE.LineBasicMaterial({
      color: 0x8fa3bf,
      transparent: true,
      opacity: 0.28,
    });
    this.rawWireframeMat = mat;

    if (machine === "lathe") {
      const len = Math.max(1, stock.length);
      const r = Math.max(1, stock.diameter * 0.5);
      const cylGeo = new THREE.CylinderGeometry(r, r, len, 36, 1, false);
      const edgesGeo = new THREE.EdgesGeometry(cylGeo, 18);
      cylGeo.dispose();
      this.rawWireframeGeos.push(edgesGeo);

      const wire = new THREE.LineSegments(edgesGeo, mat);
      wire.rotation.x = Math.PI / 2;
      wire.position.z = -len * 0.5;
      this.rawWireframeGroup.add(wire);

      if (stock.innerDiameter > 0) {
        const ir = Math.min(r, stock.innerDiameter * 0.5);
        const innerGeo = new THREE.CylinderGeometry(ir, ir, len, 28, 1, false);
        const innerEdges = new THREE.EdgesGeometry(innerGeo, 18);
        innerGeo.dispose();
        this.rawWireframeGeos.push(innerEdges);
        const innerWire = new THREE.LineSegments(innerEdges, mat);
        innerWire.rotation.x = Math.PI / 2;
        innerWire.position.z = -len * 0.5;
        this.rawWireframeGroup.add(innerWire);
      }
      return;
    }

    const h = Math.max(1, stock.height);
    if (stock.shape === "cylinder") {
      const r = Math.max(1, stock.diameter * 0.5);
      const cx = stock.datumPreset === "top_front_left" ? r : 0;
      const cy = stock.datumPreset === "top_front_left" ? r : 0;
      const cylGeo = new THREE.CylinderGeometry(r, r, h, 40, 1, false);
      const edgesGeo = new THREE.EdgesGeometry(cylGeo, 18);
      cylGeo.dispose();
      this.rawWireframeGeos.push(edgesGeo);

      const wire = new THREE.LineSegments(edgesGeo, mat);
      wire.rotation.x = Math.PI / 2;
      wire.position.set(cx, cy, -h * 0.5);
      this.rawWireframeGroup.add(wire);
    } else {
      const w = Math.max(1, stock.width);
      const d = Math.max(1, stock.depth);
      const cx = stock.datumPreset === "top_front_left" ? w * 0.5 : 0;
      const cy = stock.datumPreset === "top_front_left" ? d * 0.5 : 0;
      const boxGeo = new THREE.BoxGeometry(w, d, h);
      const edgesGeo = new THREE.EdgesGeometry(boxGeo);
      boxGeo.dispose();
      this.rawWireframeGeos.push(edgesGeo);

      const wire = new THREE.LineSegments(edgesGeo, mat);
      wire.position.set(cx, cy, -h * 0.5);
      this.rawWireframeGroup.add(wire);
    }
  }

  setToolpaths(
    segments: MotionSegment[],
    currentIndex: number,
    opts: ToolpathOptions
  ): void {
    if (this.disposed) return;
    if (opts.machine) {
      this.syncMachine(opts.machine);
    }
    if (opts.latheTurret) {
      this.currentLatheTurret = opts.latheTurret;
    }
    const machine = opts.machine ?? this.currentMachine;
    const turret = opts.latheTurret ?? this.currentLatheTurret;
    this.toolpathController.update(segments, currentIndex, {
      showToolpath: opts.showToolpath,
      showRapids: opts.showRapids,
      colorByTool: opts.colorByTool,
      crashSegmentIndices: opts.crashSegmentIndices,
      flipLatheArcHandedness: machine === "lathe" && turret === "front",
    });
  }

  setActiveTool(
    tool: ToolDef | null,
    machine: MachineType,
    pos: Vec3,
    spinning: boolean,
    visible: boolean
  ): void {
    if (this.disposed) return;
    this.syncMachine(machine);
    this.toolController.update(tool, machine, pos, spinning, visible);
  }

  setWorkholding(
    machine: MachineType,
    stock: StockConfig,
    wh: WorkholdingConfig,
    visible: boolean
  ): void {
    if (this.disposed) return;
    this.syncMachine(machine);
    this.currentStock = stock;
    this.currentLatheTurret = wh.latheTurret;
    this.updateWorldBoundsFromStock(stock, machine);
    this.workholdingController.update(machine, stock, wh, visible);
  }

  setCrashMarkers(diagnostics: Diagnostic[], machine: MachineType): void {
    if (this.disposed) return;
    this.syncMachine(machine);

    this.crashMarkerGroup.clear();
    for (const g of this.crashMarkerGeos) g.dispose();
    for (const m of this.crashMarkerMats) m.dispose();
    this.crashMarkerGeos = [];
    this.crashMarkerMats = [];
    this.crashMarkers = [];

    const crashPoints: Vec3[] = [];
    for (const diag of diagnostics) {
      if (diag.category !== "crash" || !diag.position) continue;
      const p = diag.position;
      const duplicate = crashPoints.some(
        (q) =>
          Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) < 1.0
      );
      if (!duplicate) {
        crashPoints.push(p);
      }
    }

    if (crashPoints.length === 0) return;

    const outerGeo = new THREE.TorusGeometry(4.8, 0.42, 10, 32);
    const innerGeo = new THREE.TorusGeometry(2.6, 0.28, 8, 28);
    const coreGeo = new THREE.SphereGeometry(0.9, 12, 10);
    this.crashMarkerGeos.push(outerGeo, innerGeo, coreGeo);

    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xff6b6b,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    this.crashMarkerMats.push(innerMat, coreMat);

    for (const pt of crashPoints) {
      const outerMat = new THREE.MeshBasicMaterial({
        color: 0xef4444,
        transparent: true,
        opacity: 0.88,
        depthTest: false,
      });
      this.crashMarkerMats.push(outerMat);

      const holder = new THREE.Group();
      holder.position.set(pt.x, pt.y, pt.z);
      if (machine === "lathe") {
        // Align reticle face radially outward toward camera
        holder.rotation.y = Math.PI / 2;
      }

      const ringOuter = new THREE.Mesh(outerGeo, outerMat);
      const ringInner = new THREE.Mesh(innerGeo, innerMat);
      ringInner.rotation.x = Math.PI / 2;
      const core = new THREE.Mesh(coreGeo, coreMat);

      holder.renderOrder = 10;
      ringOuter.renderOrder = 10;
      ringInner.renderOrder = 10;
      core.renderOrder = 11;

      holder.add(ringOuter, ringInner, core);
      this.crashMarkerGroup.add(holder);

      this.crashMarkers.push({
        ringOuter,
        ringInner,
        core,
        baseScale: 1,
      });
    }

    if (this.prefersReducedMotion) {
      this.resetCrashMarkerPulse();
    }
  }

  private moveCameraTo(
    endPos: THREE.Vector3,
    endTarget: THREE.Vector3
  ): void {
    if (this.prefersReducedMotion || !this.controls) {
      this.cameraAnim = null;
      this.camera.position.copy(endPos);
      this.controls?.target.copy(endTarget);
      this.controls?.update();
      return;
    }

    this.cameraAnim = {
      startPos: this.camera.position.clone(),
      endPos,
      startTarget: this.controls.target.clone(),
      endTarget,
      elapsed: 0,
      duration: 0.28,
    };
  }

  setCameraPreset(preset: CameraPreset): void {
    if (this.disposed) return;

    const target = this.stockCenterWorld.clone();
    const fovRad = (this.camera.fov * Math.PI) / 180;
    const fitDist = Math.max(
      28,
      (this.stockRadiusWorld / Math.tan(fovRad * 0.5)) * 1.35
    );

    let dir: THREE.Vector3;
    switch (preset) {
      case "top":
        dir = new THREE.Vector3(0, 1, 0.002).normalize();
        break;
      case "front":
        dir = new THREE.Vector3(0, 0.08, 1).normalize();
        break;
      case "right":
        dir = new THREE.Vector3(1, 0.08, 0).normalize();
        break;
      case "fit": {
        const curTarget = this.controls?.target ?? target;
        const curDir = this.camera.position.clone().sub(curTarget);
        dir =
          curDir.lengthSq() > 1e-4
            ? curDir.normalize()
            : new THREE.Vector3(0.72, 0.58, 0.84).normalize();
        break;
      }
      case "iso":
      default:
        dir =
          this.currentMachine === "lathe"
            ? new THREE.Vector3(0.62, 0.5, 0.88).normalize()
            : new THREE.Vector3(0.72, 0.62, 0.84).normalize();
        break;
    }

    const endPos = target.clone().addScaledVector(dir, fitDist);
    this.moveCameraTo(endPos, target);
  }

  focusPoint(pos: Vec3, machine: MachineType): void {
    if (this.disposed) return;
    this.syncMachine(machine);

    const worldPt = cncToThree(pos, machine);
    const curTarget = this.controls?.target ?? this.stockCenterWorld;
    const offset = this.camera.position.clone().sub(curTarget);
    const maxFocusDist = Math.max(42, this.stockRadiusWorld * 0.85);

    if (offset.lengthSq() < 1e-4) {
      offset.set(0.7, 0.6, 0.8).normalize().multiplyScalar(maxFocusDist);
    } else if (offset.length() > maxFocusDist) {
      offset.setLength(maxFocusDist);
    }

    const endPos = worldPt.clone().add(offset);
    this.moveCameraTo(endPos, worldPt);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.unmountRenderer();

    this.stockGeometry?.dispose();
    this.stockGeometry = null;
    this.stockMaterialManager.dispose();

    this.rawWireframeGroup.clear();
    for (const g of this.rawWireframeGeos) g.dispose();
    this.rawWireframeGeos = [];
    this.rawWireframeMat?.dispose();
    this.rawWireframeMat = null;

    this.toolController.dispose();
    this.workholdingController.dispose();
    this.toolpathController.dispose();

    this.crashMarkerGroup.clear();
    for (const g of this.crashMarkerGeos) g.dispose();
    for (const m of this.crashMarkerMats) m.dispose();
    this.crashMarkerGeos = [];
    this.crashMarkerMats = [];
    this.crashMarkers = [];
  }
}
