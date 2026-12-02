import * as THREE from "three";
import type { MotionSegment, Vec3 } from "../engine/types";

export interface ToolpathRenderOptions {
  showToolpath: boolean;
  showRapids: boolean;
  colorByTool: boolean;
  crashSegmentIndices?: Set<number>;
  flipLatheArcHandedness?: boolean;
}

const RAPID_COLOR: [number, number, number] = [0.898, 0.663, 0.235]; // #e5a93c
const LINEAR_COLOR: [number, number, number] = [0.22, 0.788, 0.878]; // #38c9e0
const ARC_COLOR: [number, number, number] = [0.29, 0.89, 0.71]; // #4ae3b5
const CRASH_COLOR: [number, number, number] = [0.937, 0.267, 0.267]; // #ef4444

const DEFAULT_TOOL_PALETTE: [number, number, number][] = [
  [0.35, 0.72, 0.95],
  [0.45, 0.84, 0.58],
  [0.95, 0.7, 0.32],
  [0.78, 0.52, 0.94],
  [0.95, 0.48, 0.68],
  [0.36, 0.86, 0.82],
];

const MAX_ARC_STEP_RAD = (5 * Math.PI) / 180;
const EPS = 1e-9;

function getPlaneAxes(plane: "G17" | "G18" | "G19"): {
  u: keyof Vec3;
  v: keyof Vec3;
  w: keyof Vec3;
} {
  if (plane === "G17") return { u: "x", v: "y", w: "z" };
  if (plane === "G18") return { u: "z", v: "x", w: "y" };
  return { u: "y", v: "z", w: "x" };
}

function resolveSweepAngle(
  startAngle: number,
  endAngle: number,
  chord: number,
  effectiveCCW: boolean
): number {
  if (chord < 1e-5) {
    return effectiveCCW ? 2 * Math.PI : -2 * Math.PI;
  }
  const rawDiff = endAngle - startAngle;
  if (effectiveCCW) {
    let sweep = rawDiff <= EPS ? rawDiff + 2 * Math.PI : rawDiff;
    if (sweep > 2 * Math.PI + EPS) sweep -= 2 * Math.PI;
    return sweep;
  }
  let sweep = rawDiff >= -EPS ? rawDiff - 2 * Math.PI : rawDiff;
  if (sweep < -2 * Math.PI - EPS) sweep += 2 * Math.PI;
  return sweep;
}

class DynamicLineBuffer {
  private positions: Float32Array;
  private colors: Float32Array;
  private vertCount = 0;
  private capacity: number;

  constructor(initialVerts = 2048) {
    this.capacity = initialVerts;
    this.positions = new Float32Array(initialVerts * 3);
    this.colors = new Float32Array(initialVerts * 3);
  }

  private ensure(extraVerts: number): void {
    if (this.vertCount + extraVerts <= this.capacity) return;
    let nextCap = this.capacity * 2;
    while (nextCap < this.vertCount + extraVerts) nextCap *= 2;
    const nextPos = new Float32Array(nextCap * 3);
    nextPos.set(this.positions);
    this.positions = nextPos;
    const nextCol = new Float32Array(nextCap * 3);
    nextCol.set(this.colors);
    this.colors = nextCol;
    this.capacity = nextCap;
  }

  pushSegment(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    col: [number, number, number]
  ): void {
    this.ensure(2);
    const o = this.vertCount * 3;
    this.positions[o] = ax;
    this.positions[o + 1] = ay;
    this.positions[o + 2] = az;
    this.positions[o + 3] = bx;
    this.positions[o + 4] = by;
    this.positions[o + 5] = bz;

    this.colors[o] = col[0];
    this.colors[o + 1] = col[1];
    this.colors[o + 2] = col[2];
    this.colors[o + 3] = col[0];
    this.colors[o + 4] = col[1];
    this.colors[o + 5] = col[2];
    this.vertCount += 2;
  }

  get vertexCount(): number {
    return this.vertCount;
  }

  toAttributes(): {
    posAttr: THREE.BufferAttribute;
    colAttr: THREE.BufferAttribute;
    vertCount: number;
  } {
    const posSlice = this.positions.slice(0, this.vertCount * 3);
    const colSlice = this.colors.slice(0, this.vertCount * 3);
    return {
      posAttr: new THREE.BufferAttribute(posSlice, 3),
      colAttr: new THREE.BufferAttribute(colSlice, 3),
      vertCount: this.vertCount,
    };
  }
}

export class ToolpathLinesController {
  readonly group = new THREE.Group();

  private readonly cutCompletedMat: THREE.LineBasicMaterial;
  private readonly cutUpcomingMat: THREE.LineBasicMaterial;
  private readonly rapidCompletedMat: THREE.LineDashedMaterial;
  private readonly rapidUpcomingMat: THREE.LineDashedMaterial;

  private cutCompletedLine: THREE.LineSegments | null = null;
  private cutUpcomingLine: THREE.LineSegments | null = null;
  private rapidCompletedLine: THREE.LineSegments | null = null;
  private rapidUpcomingLine: THREE.LineSegments | null = null;

  private geometries: THREE.BufferGeometry[] = [];
  private cutVertEndBySeg: Int32Array = new Int32Array(0);
  private rapidVertEndBySeg: Int32Array = new Int32Array(0);
  private totalCutVerts = 0;
  private totalRapidVerts = 0;

  private lastSegments: MotionSegment[] | null = null;
  private lastColorByTool = false;
  private lastFlipLatheArc = false;
  private lastCrashKey = "";
  private disposed = false;

  constructor() {
    this.group.name = "datum-toolpaths";
    this.cutCompletedMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
    });
    this.cutUpcomingMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.2,
    });
    this.rapidCompletedMat = new THREE.LineDashedMaterial({
      vertexColors: true,
      dashSize: 2.5,
      gapSize: 1.8,
      transparent: true,
      opacity: 0.52,
    });
    this.rapidUpcomingMat = new THREE.LineDashedMaterial({
      vertexColors: true,
      dashSize: 2.5,
      gapSize: 1.8,
      transparent: true,
      opacity: 0.14,
    });
  }

  private clearGeometry(): void {
    this.group.clear();
    for (const g of this.geometries) g.dispose();
    this.geometries = [];
    this.cutCompletedLine = null;
    this.cutUpcomingLine = null;
    this.rapidCompletedLine = null;
    this.rapidUpcomingLine = null;
    this.totalCutVerts = 0;
    this.totalRapidVerts = 0;
  }

  private crashSetKey(crashSet?: Set<number>): string {
    if (!crashSet || crashSet.size === 0) return "";
    return Array.from(crashSet)
      .sort((a, b) => a - b)
      .join(",");
  }

  private rebuild(
    segments: MotionSegment[],
    colorByTool: boolean,
    crashSet?: Set<number>,
    flipLatheArc = false
  ): void {
    this.clearGeometry();

    const cutBuf = new DynamicLineBuffer(Math.max(256, segments.length * 4));
    const rapidBuf = new DynamicLineBuffer(Math.max(128, segments.length * 2));
    this.cutVertEndBySeg = new Int32Array(segments.length);
    this.rapidVertEndBySeg = new Int32Array(segments.length);

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!seg.isMachineCoord) {
        const isCrash = Boolean(crashSet && crashSet.has(seg.index));
        const isRapid = seg.type === "rapid" && !isCrash;

        let color: [number, number, number];
        if (isCrash) {
          color = CRASH_COLOR;
        } else if (isRapid) {
          color = RAPID_COLOR;
        } else if (colorByTool) {
          color =
            DEFAULT_TOOL_PALETTE[
              Math.abs(seg.toolNumber) % DEFAULT_TOOL_PALETTE.length
            ];
        } else if (seg.type === "cw_arc" || seg.type === "ccw_arc") {
          color = ARC_COLOR;
        } else {
          color = LINEAR_COLOR;
        }

        const targetBuf = isRapid ? rapidBuf : cutBuf;

        if (
          (seg.type === "cw_arc" || seg.type === "ccw_arc") &&
          seg.arcCenter !== undefined
        ) {
          const { u, v, w } = getPlaneAxes(seg.plane);
          const cu = seg.arcCenter[u];
          const cv = seg.arcCenter[v];
          const su = seg.start[u];
          const sv = seg.start[v];
          const eu = seg.end[u];
          const ev = seg.end[v];
          const sw = seg.start[w];
          const ew = seg.end[w];

          const r1 = Math.hypot(su - cu, sv - cv);
          const r2 = Math.hypot(eu - cu, ev - cv);
          const avgR = seg.arcRadius ?? (r1 + r2) * 0.5;
          const startAngle = Math.atan2(sv - cv, su - cu);
          const endAngle = Math.atan2(ev - cv, eu - cu);
          const chord = Math.hypot(eu - su, ev - sv);
          const effectiveCCW =
            seg.plane === "G18" && flipLatheArc
              ? seg.type === "cw_arc"
              : seg.type === "ccw_arc";
          const sweep = resolveSweepAngle(
            startAngle,
            endAngle,
            chord,
            effectiveCCW
          );

          const arcLen = Math.abs(sweep) * avgR;
          const steps = Math.max(
            2,
            Math.ceil(arcLen / 0.5),
            Math.ceil(Math.abs(sweep) / MAX_ARC_STEP_RAD)
          );

          let prevX = seg.start.x;
          let prevY = seg.start.y;
          let prevZ = seg.start.z;

          for (let s = 1; s <= steps; s++) {
            const t = s / steps;
            const ang = startAngle + sweep * t;
            const r = r1 + (r2 - r1) * t;
            const pt: Vec3 = { x: prevX, y: prevY, z: prevZ };
            pt[u] = cu + r * Math.cos(ang);
            pt[v] = cv + r * Math.sin(ang);
            pt[w] = sw + (ew - sw) * t;
            targetBuf.pushSegment(prevX, prevY, prevZ, pt.x, pt.y, pt.z, color);
            prevX = pt.x;
            prevY = pt.y;
            prevZ = pt.z;
          }
        } else {
          targetBuf.pushSegment(
            seg.start.x,
            seg.start.y,
            seg.start.z,
            seg.end.x,
            seg.end.y,
            seg.end.z,
            color
          );
        }
      }

      this.cutVertEndBySeg[i] = cutBuf.vertexCount;
      this.rapidVertEndBySeg[i] = rapidBuf.vertexCount;
    }

    const cutAttrs = cutBuf.toAttributes();
    this.totalCutVerts = cutAttrs.vertCount;
    if (this.totalCutVerts > 0) {
      const completedGeo = new THREE.BufferGeometry();
      completedGeo.setAttribute("position", cutAttrs.posAttr);
      completedGeo.setAttribute("color", cutAttrs.colAttr);

      const upcomingGeo = new THREE.BufferGeometry();
      upcomingGeo.setAttribute("position", cutAttrs.posAttr);
      upcomingGeo.setAttribute("color", cutAttrs.colAttr);

      this.geometries.push(completedGeo, upcomingGeo);

      this.cutCompletedLine = new THREE.LineSegments(
        completedGeo,
        this.cutCompletedMat
      );
      this.cutUpcomingLine = new THREE.LineSegments(
        upcomingGeo,
        this.cutUpcomingMat
      );
      this.group.add(this.cutUpcomingLine, this.cutCompletedLine);
    }

    const rapidAttrs = rapidBuf.toAttributes();
    this.totalRapidVerts = rapidAttrs.vertCount;
    if (this.totalRapidVerts > 0) {
      const rCompletedGeo = new THREE.BufferGeometry();
      rCompletedGeo.setAttribute("position", rapidAttrs.posAttr);
      rCompletedGeo.setAttribute("color", rapidAttrs.colAttr);

      const rUpcomingGeo = new THREE.BufferGeometry();
      rUpcomingGeo.setAttribute("position", rapidAttrs.posAttr);
      rUpcomingGeo.setAttribute("color", rapidAttrs.colAttr);

      this.geometries.push(rCompletedGeo, rUpcomingGeo);

      this.rapidCompletedLine = new THREE.LineSegments(
        rCompletedGeo,
        this.rapidCompletedMat
      );
      this.rapidCompletedLine.computeLineDistances();

      this.rapidUpcomingLine = new THREE.LineSegments(
        rUpcomingGeo,
        this.rapidUpcomingMat
      );
      rUpcomingGeo.setAttribute(
        "lineDistance",
        rCompletedGeo.getAttribute("lineDistance")
      );

      this.group.add(this.rapidUpcomingLine, this.rapidCompletedLine);
    }
  }

  setProgress(currentIndex: number): void {
    const len = this.cutVertEndBySeg.length;
    let cutEnd = 0;
    let rapidEnd = 0;
    if (len > 0 && currentIndex >= 0) {
      const clamped = Math.min(len - 1, Math.floor(currentIndex));
      cutEnd = this.cutVertEndBySeg[clamped];
      rapidEnd = this.rapidVertEndBySeg[clamped];
    }

    if (this.cutCompletedLine && this.cutUpcomingLine) {
      this.cutCompletedLine.geometry.setDrawRange(0, cutEnd);
      this.cutUpcomingLine.geometry.setDrawRange(
        cutEnd,
        Math.max(0, this.totalCutVerts - cutEnd)
      );
    }

    if (this.rapidCompletedLine && this.rapidUpcomingLine) {
      this.rapidCompletedLine.geometry.setDrawRange(0, rapidEnd);
      this.rapidUpcomingLine.geometry.setDrawRange(
        rapidEnd,
        Math.max(0, this.totalRapidVerts - rapidEnd)
      );
    }
  }

  update(
    segments: MotionSegment[],
    currentIndex: number,
    opts: ToolpathRenderOptions
  ): void {
    if (this.disposed) return;

    this.group.visible = opts.showToolpath;
    const crashKey = this.crashSetKey(opts.crashSegmentIndices);
    const flipLathe = Boolean(opts.flipLatheArcHandedness);

    if (
      segments !== this.lastSegments ||
      opts.colorByTool !== this.lastColorByTool ||
      flipLathe !== this.lastFlipLatheArc ||
      crashKey !== this.lastCrashKey
    ) {
      this.lastSegments = segments;
      this.lastColorByTool = opts.colorByTool;
      this.lastFlipLatheArc = flipLathe;
      this.lastCrashKey = crashKey;
      this.rebuild(
        segments,
        opts.colorByTool,
        opts.crashSegmentIndices,
        flipLathe
      );
    }

    if (this.rapidCompletedLine) {
      this.rapidCompletedLine.visible = opts.showRapids;
    }
    if (this.rapidUpcomingLine) {
      this.rapidUpcomingLine.visible = opts.showRapids;
    }

    this.setProgress(currentIndex);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearGeometry();
    this.cutCompletedMat.dispose();
    this.cutUpcomingMat.dispose();
    this.rapidCompletedMat.dispose();
    this.rapidUpcomingMat.dispose();
  }
}
