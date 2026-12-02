import type {
  Diagnostic,
  MaterialId,
  MotionSegment,
  StockConfig,
  StockMeshBuffers,
  ToolDef,
  Vec3,
  WorkholdingConfig,
} from "../types";
import { getMaterialLabel } from "./materials";

export type { StockMeshBuffers } from "../types";

export interface MillSnapshot {
  heights: Float32Array;
  machinedMask: Uint8Array;
  crashMask: Uint8Array;
  toolIdMask: Uint8Array;
}

export interface MillMeshBuildOptions {
  colorByTool?: boolean;
  toolColors?: Record<number, [number, number, number]>;
}

const RAPID_TOLERANCE_MM = 0.05;
const CREASE_THRESHOLD_MM = 0.02;
const FLAT_MERGE_EPS_MM = 1e-4;
const MAX_ARC_STEP_RAD = (5 * Math.PI) / 180;
const EPS = 1e-9;

const MATERIAL_RAW_COLORS: Record<MaterialId, [number, number, number]> = {
  al6061: [0.58, 0.62, 0.68],
  steel4140: [0.42, 0.45, 0.5],
  ss304: [0.64, 0.67, 0.71],
  brass360: [0.76, 0.63, 0.3],
  delrin: [0.85, 0.86, 0.88],
};

const MATERIAL_MACHINED_COLORS: Record<MaterialId, [number, number, number]> = {
  al6061: [0.78, 0.82, 0.87],
  steel4140: [0.62, 0.66, 0.71],
  ss304: [0.82, 0.85, 0.89],
  brass360: [0.92, 0.79, 0.42],
  delrin: [0.94, 0.95, 0.96],
};

const CRASH_COLOR: [number, number, number] = [0.94, 0.27, 0.27];

const DEFAULT_TOOL_PALETTE: [number, number, number][] = [
  [0.35, 0.72, 0.95],
  [0.45, 0.84, 0.58],
  [0.95, 0.7, 0.32],
  [0.78, 0.52, 0.94],
  [0.95, 0.48, 0.68],
  [0.36, 0.86, 0.82],
];

/**
 * Analytical tool bottom Z-offset relative to tool tip (Z >= 0) at radial distance r.
 */
export function toolBottomOffset(r: number, tool: ToolDef): number {
  const radius = Math.max(0, tool.diameter * 0.5);
  if (radius <= 0 || r <= 0) return 0;
  const clampedR = Math.min(r, radius);

  switch (tool.type) {
    case "ball_endmill":
      return radius - Math.sqrt(Math.max(0, radius * radius - clampedR * clampedR));
    case "bull_endmill": {
      const cr = Math.min(Math.max(0, tool.cornerRadius), radius);
      const flatR = radius - cr;
      if (clampedR <= flatR) return 0;
      const dr = clampedR - flatR;
      return cr - Math.sqrt(Math.max(0, cr * cr - dr * dr));
    }
    case "drill":
    case "lathe_drill": {
      const halfAngleRad = ((tool.taperAngleDeg ?? 118) * Math.PI) / 360;
      const tanHalf = Math.tan(halfAngleRad);
      return tanHalf > 1e-6 ? clampedR / tanHalf : 0;
    }
    case "spot_drill":
    case "chamfer": {
      const halfAngleRad = ((tool.taperAngleDeg ?? 90) * Math.PI) / 360;
      const tanHalf = Math.tan(halfAngleRad);
      return tanHalf > 1e-6 ? clampedR / tanHalf : 0;
    }
    case "flat_endmill":
    case "face_mill":
    default:
      return 0;
  }
}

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
  isCCW: boolean
): number {
  if (chord < 1e-5) {
    return isCCW ? 2 * Math.PI : -2 * Math.PI;
  }
  const rawDiff = endAngle - startAngle;
  if (isCCW) {
    let sweep = rawDiff <= EPS ? rawDiff + 2 * Math.PI : rawDiff;
    if (sweep > 2 * Math.PI + EPS) sweep -= 2 * Math.PI;
    return sweep;
  }
  let sweep = rawDiff >= -EPS ? rawDiff - 2 * Math.PI : rawDiff;
  if (sweep < -2 * Math.PI - EPS) sweep += 2 * Math.PI;
  return sweep;
}

function circleIntersectsRect(
  cx: number,
  cy: number,
  radius: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number
): boolean {
  if (radius <= 0) {
    return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1;
  }
  const qx = Math.max(x0, Math.min(cx, x1));
  const qy = Math.max(y0, Math.min(cy, y1));
  const dx = cx - qx;
  const dy = cy - qy;
  return dx * dx + dy * dy < radius * radius - 1e-6;
}

function segmentIntersectsAABB(
  sx: number,
  sy: number,
  dx: number,
  dy: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number
): number | null {
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) <= 1e-12) {
      return q >= 0;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (
    !clip(-dx, sx - x0) ||
    !clip(dx, x1 - sx) ||
    !clip(-dy, sy - y0) ||
    !clip(dy, y1 - sy)
  ) {
    return null;
  }
  return t0 <= t1 ? t0 : null;
}

/**
 * Exact 2D capsule-vs-AABB intersection returning earliest entry t in [0, 1], or null.
 */
function segmentHitsRectCapsule(
  sx: number,
  sy: number,
  dx: number,
  dy: number,
  radius: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number
): number | null {
  if (circleIntersectsRect(sx, sy, radius, x0, x1, y0, y1)) {
    return 0;
  }
  if (radius <= 0) {
    return segmentIntersectsAABB(sx, sy, dx, dy, x0, x1, y0, y1);
  }
  const rSqLimit = radius * radius - 1e-6;
  if (rSqLimit <= 0) return null;
  const rEff = Math.sqrt(rSqLimit);

  let bestT = Infinity;
  const tX = segmentIntersectsAABB(
    sx,
    sy,
    dx,
    dy,
    x0 - rEff,
    x1 + rEff,
    y0,
    y1
  );
  if (tX !== null && tX < bestT) bestT = tX;
  const tY = segmentIntersectsAABB(
    sx,
    sy,
    dx,
    dy,
    x0,
    x1,
    y0 - rEff,
    y1 + rEff
  );
  if (tY !== null && tY < bestT) bestT = tY;

  const a = dx * dx + dy * dy;
  if (a > 0) {
    const inv2A = 0.5 / a;
    const corners: [number, number][] = [
      [x0, y0],
      [x1, y0],
      [x0, y1],
      [x1, y1],
    ];
    for (let i = 0; i < 4; i++) {
      const fx = sx - corners[i][0];
      const fy = sy - corners[i][1];
      const b = 2 * (fx * dx + fy * dy);
      const c = fx * fx + fy * fy - rSqLimit;
      const disc = b * b - 4 * a * c;
      if (disc > 0) {
        const sqrtDisc = Math.sqrt(disc);
        const t0 = (-b - sqrtDisc) * inv2A;
        const t1 = (-b + sqrtDisc) * inv2A;
        if (t1 >= 0 && t0 <= 1) {
          const hit = t0 > 0 ? t0 : 0;
          if (hit < bestT) bestT = hit;
        }
      }
    }
  }

  return bestT <= 1 ? bestT : null;
}

class QuadMeshBuilder {
  private positions: Float32Array;
  private normals: Float32Array;
  private colors: Float32Array;
  private machinedAttr: Float32Array;
  private indices: Uint32Array;
  private quadCount = 0;
  private capacity: number;

  constructor(initialQuads = 4096) {
    this.capacity = initialQuads;
    this.positions = new Float32Array(initialQuads * 12);
    this.normals = new Float32Array(initialQuads * 12);
    this.colors = new Float32Array(initialQuads * 12);
    this.machinedAttr = new Float32Array(initialQuads * 4);
    this.indices = new Uint32Array(initialQuads * 6);
  }

  private ensureCapacity(): void {
    if (this.quadCount < this.capacity) return;
    const nextCap = this.capacity * 2;
    const nextPos = new Float32Array(nextCap * 12);
    nextPos.set(this.positions);
    this.positions = nextPos;

    const nextNorm = new Float32Array(nextCap * 12);
    nextNorm.set(this.normals);
    this.normals = nextNorm;

    const nextCol = new Float32Array(nextCap * 12);
    nextCol.set(this.colors);
    this.colors = nextCol;

    const nextMach = new Float32Array(nextCap * 4);
    nextMach.set(this.machinedAttr);
    this.machinedAttr = nextMach;

    const nextIdx = new Uint32Array(nextCap * 6);
    nextIdx.set(this.indices);
    this.indices = nextIdx;

    this.capacity = nextCap;
  }

  pushQuad(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    x3: number,
    y3: number,
    z3: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    machinedVal: number,
    flipWinding = false
  ): void {
    this.ensureCapacity();
    const vBase = this.quadCount * 4;
    const pBase = vBase * 3;
    const iBase = this.quadCount * 6;

    this.positions[pBase] = x0;
    this.positions[pBase + 1] = y0;
    this.positions[pBase + 2] = z0;
    this.positions[pBase + 3] = x1;
    this.positions[pBase + 4] = y1;
    this.positions[pBase + 5] = z1;
    this.positions[pBase + 6] = x2;
    this.positions[pBase + 7] = y2;
    this.positions[pBase + 8] = z2;
    this.positions[pBase + 9] = x3;
    this.positions[pBase + 10] = y3;
    this.positions[pBase + 11] = z3;

    for (let i = 0; i < 4; i++) {
      const o = pBase + i * 3;
      this.normals[o] = nx;
      this.normals[o + 1] = ny;
      this.normals[o + 2] = nz;
      this.colors[o] = r;
      this.colors[o + 1] = g;
      this.colors[o + 2] = b;
      this.machinedAttr[vBase + i] = machinedVal;
    }

    if (!flipWinding) {
      this.indices[iBase] = vBase;
      this.indices[iBase + 1] = vBase + 1;
      this.indices[iBase + 2] = vBase + 2;
      this.indices[iBase + 3] = vBase;
      this.indices[iBase + 4] = vBase + 2;
      this.indices[iBase + 5] = vBase + 3;
    } else {
      this.indices[iBase] = vBase;
      this.indices[iBase + 1] = vBase + 2;
      this.indices[iBase + 2] = vBase + 1;
      this.indices[iBase + 3] = vBase;
      this.indices[iBase + 4] = vBase + 3;
      this.indices[iBase + 5] = vBase + 2;
    }

    this.quadCount++;
  }

  finish(removedVolumeRatio: number): StockMeshBuffers {
    const vCount = this.quadCount * 4;
    const iCount = this.quadCount * 6;
    return {
      positions: this.positions.slice(0, vCount * 3),
      normals: this.normals.slice(0, vCount * 3),
      colors: this.colors.slice(0, vCount * 3),
      machinedAttr: this.machinedAttr.slice(0, vCount),
      indices: this.indices.slice(0, iCount),
      removedVolumeRatio,
    };
  }
}

export class MillStockKernel {
  readonly stock: StockConfig;
  readonly workholding: WorkholdingConfig;
  readonly resolution: 256 | 384;
  readonly xMin: number;
  readonly xMax: number;
  readonly yMin: number;
  readonly yMax: number;
  readonly zTop = 0;
  readonly zBottom: number;
  readonly dx: number;
  readonly dy: number;

  readonly heights: Float32Array;
  readonly machinedMask: Uint8Array;
  readonly crashMask: Uint8Array;
  readonly toolIdMask: Uint8Array;
  readonly activeMask: Uint8Array;

  private readonly activeCellCount: number;
  private readonly stockHeight: number;
  private readonly preSegHeights: Float32Array;
  private readonly touchedStep: Uint32Array;
  private stepCounter = 0;
  private diagSeq = 0;

  constructor(
    stock: StockConfig,
    workholding: WorkholdingConfig,
    resolution: 256 | 384 = 256
  ) {
    this.stock = stock;
    this.workholding = workholding;
    this.resolution = resolution;
    this.stockHeight = Math.max(1e-3, stock.height);
    this.zBottom = -this.stockHeight;

    const spanX = Math.max(
      1e-3,
      stock.shape === "cylinder" ? stock.diameter : stock.width
    );
    const spanY = Math.max(
      1e-3,
      stock.shape === "cylinder" ? stock.diameter : stock.depth
    );

    if (stock.datumPreset === "top_front_left") {
      this.xMin = 0;
      this.xMax = spanX;
      this.yMin = 0;
      this.yMax = spanY;
    } else {
      this.xMin = -spanX * 0.5;
      this.xMax = spanX * 0.5;
      this.yMin = -spanY * 0.5;
      this.yMax = spanY * 0.5;
    }

    this.dx = spanX / resolution;
    this.dy = spanY / resolution;

    const cellCount = resolution * resolution;
    this.heights = new Float32Array(cellCount);
    this.machinedMask = new Uint8Array(cellCount);
    this.crashMask = new Uint8Array(cellCount);
    this.toolIdMask = new Uint8Array(cellCount);
    this.activeMask = new Uint8Array(cellCount);
    this.preSegHeights = new Float32Array(cellCount);
    this.touchedStep = new Uint32Array(cellCount);

    if (stock.shape === "cylinder") {
      const cx = (this.xMin + this.xMax) * 0.5;
      const cy = (this.yMin + this.yMax) * 0.5;
      const rSq = (stock.diameter * 0.5) * (stock.diameter * 0.5);
      let count = 0;
      for (let iy = 0; iy < resolution; iy++) {
        const y = this.yMin + (iy + 0.5) * this.dy;
        const dyc = y - cy;
        const dySq = dyc * dyc;
        for (let ix = 0; ix < resolution; ix++) {
          const x = this.xMin + (ix + 0.5) * this.dx;
          const dxc = x - cx;
          const idx = iy * resolution + ix;
          if (dxc * dxc + dySq <= rSq) {
            this.activeMask[idx] = 1;
            count++;
          } else {
            this.heights[idx] = this.zBottom;
          }
        }
      }
      this.activeCellCount = count;
    } else {
      this.activeMask.fill(1);
      this.activeCellCount = cellCount;
    }
  }

  getHeightAt(x: number, y: number): number | null {
    const ix = Math.floor((x - this.xMin) / this.dx);
    const iy = Math.floor((y - this.yMin) / this.dy);
    if (ix < 0 || ix >= this.resolution || iy < 0 || iy >= this.resolution) {
      return null;
    }
    const idx = iy * this.resolution + ix;
    if (this.activeMask[idx] === 0) return null;
    return this.heights[idx];
  }

  cloneSnapshot(): MillSnapshot {
    return {
      heights: new Float32Array(this.heights),
      machinedMask: new Uint8Array(this.machinedMask),
      crashMask: new Uint8Array(this.crashMask),
      toolIdMask: new Uint8Array(this.toolIdMask),
    };
  }

  restoreSnapshot(snap: MillSnapshot): void {
    this.heights.set(snap.heights);
    this.machinedMask.set(snap.machinedMask);
    this.crashMask.set(snap.crashMask);
    this.toolIdMask.set(snap.toolIdMask);
  }

  stepSegment(
    seg: MotionSegment,
    tool: ToolDef,
    dryCutAllowed = false
  ): Diagnostic[] {
    if (seg.isMachineCoord === true) return [];

    const jawEnabled =
      this.workholding.millViseEnabled && this.workholding.millViseJawHeight > 0;
    const jawTopZ = this.zBottom + this.workholding.millViseJawHeight;
    const jawDepth = Math.max(0, this.workholding.millViseJawDepth);

    const isArc =
      (seg.type === "cw_arc" || seg.type === "ccw_arc") &&
      seg.arcCenter !== undefined;

    let minZ = Math.min(seg.start.z, seg.end.z);
    if (isArc && seg.plane !== "G17" && seg.arcCenter !== undefined) {
      const { u, v } = getPlaneAxes(seg.plane);
      const cu = seg.arcCenter[u];
      const cv = seg.arcCenter[v];
      const r1 = Math.hypot(seg.start[u] - cu, seg.start[v] - cv);
      const r2 = Math.hypot(seg.end[u] - cu, seg.end[v] - cv);
      minZ = Math.min(minZ, seg.arcCenter.z - Math.max(r1, r2));
    }

    // Optimization 1: O(1) above-stock & above-workholding early exit
    const highestObstacleZ = jawEnabled
      ? Math.max(this.zTop, jawTopZ)
      : this.zTop;
    if (minZ > highestObstacleZ + RAPID_TOLERANCE_MM) {
      return [];
    }

    const diagnostics: Diagnostic[] = [];
    const toolR = Math.max(0, tool.diameter * 0.5);
    const holderR = Math.max(0, tool.holderDiameter * 0.5);
    // Optimization 2: Dynamic holder check pruning
    const checkHolder = minZ + tool.stickout < this.zTop - RAPID_TOLERANCE_MM;
    const maxR = checkHolder ? Math.max(toolR, holderR) : toolR;
    const toolRSq = toolR * toolR;
    const holderRSq = holderR * holderR;
    const maxRSq = maxR * maxR;
    const toolByte = tool.id & 0xff;
    const isRapid = seg.type === "rapid";
    const isCuttingMove = !isRapid;
    const isFlatTool =
      tool.type === "flat_endmill" || tool.type === "face_mill";

    // Optimization 4: Exact 1-pass 2D capsule sweep for horizontal linear/rapid flat-bottomed moves
    if (!isArc && isFlatTool && (seg.type === "rapid" || seg.type === "linear")) {
      const segDx = seg.end.x - seg.start.x;
      const segDy = seg.end.y - seg.start.y;
      const segDz = seg.end.z - seg.start.z;
      const lenSq = segDx * segDx + segDy * segDy;
      const horizLen = Math.sqrt(lenSq);
      if (Math.abs(segDz) < 1e-6 && horizLen > 1e-6) {
        return this.stepHorizontalFlatCapsule(
          seg,
          tool,
          dryCutAllowed,
          segDx,
          segDy,
          lenSq,
          horizLen,
          toolR,
          holderR,
          maxR,
          toolRSq,
          holderRSq,
          maxRSq,
          checkHolder,
          jawEnabled,
          jawTopZ,
          jawDepth,
          toolByte,
          isRapid,
          isCuttingMove,
          diagnostics
        );
      }
    }

    const maxStepMm = Math.max(Math.min(this.dx, this.dy) * 0.6, 0.25);
    const stepId = ++this.stepCounter;

    let rapidCrashDiag: Diagnostic | null = null;
    let rapidCrashSubStep = -1;
    let rapidCrashRSq = Infinity;
    let spindleOffDiag: Diagnostic | null = null;
    let spindleOffSubStep = -1;
    let spindleOffRSq = Infinity;
    let fluteDiag: Diagnostic | null = null;
    let holderCrashDiag: Diagnostic | null = null;
    let holderCrashSubStep = -1;
    let holderCrashRSq = Infinity;
    let workholdingEmitted = false;
    let dryCutEmitted = false;
    let subStepIdx = 0;

    const samplePoint = (tx: number, ty: number, tz: number): void => {
      const curSubStep = subStepIdx++;
      // Workholding vise jaw keep-out check (Y jaws flanking stock front/back)
      if (jawEnabled && !workholdingEmitted) {
        const cutterHitsJaw =
          tz <= jawTopZ &&
          (circleIntersectsRect(
            tx,
            ty,
            toolR,
            this.xMin,
            this.xMax,
            this.yMin - jawDepth,
            this.yMin
          ) ||
            circleIntersectsRect(
              tx,
              ty,
              toolR,
              this.xMin,
              this.xMax,
              this.yMax,
              this.yMax + jawDepth
            ));

        const holderHitsJaw =
          !cutterHitsJaw &&
          tz + tool.stickout <= jawTopZ &&
          (circleIntersectsRect(
            tx,
            ty,
            holderR,
            this.xMin,
            this.xMax,
            this.yMin - jawDepth,
            this.yMin
          ) ||
            circleIntersectsRect(
              tx,
              ty,
              holderR,
              this.xMin,
              this.xMax,
              this.yMax,
              this.yMax + jawDepth
            ));

        if (cutterHitsJaw || holderHitsJaw) {
          workholdingEmitted = true;
          diagnostics.push({
            id: `mill_CRASH_WORKHOLDING_${seg.index}_${++this.diagSeq}`,
            severity: "error",
            category: "crash",
            code: "CRASH_WORKHOLDING",
            lineNumber: seg.lineNumber,
            segmentIndex: seg.index,
            position: { x: tx, y: ty, z: tz },
            message: `Tool ${tool.name} enters vise jaw keep-out zone (Z <= ${jawTopZ.toFixed(2)} mm).`,
          });
        }
      }

      const ix0 = Math.max(0, Math.floor((tx - maxR - this.xMin) / this.dx));
      const ix1 = Math.min(
        this.resolution - 1,
        Math.floor((tx + maxR - this.xMin) / this.dx)
      );
      const iy0 = Math.max(0, Math.floor((ty - maxR - this.yMin) / this.dy));
      const iy1 = Math.min(
        this.resolution - 1,
        Math.floor((ty + maxR - this.yMin) / this.dy)
      );

      if (ix0 > ix1 || iy0 > iy1) return;

      const holderBottomZ = tz + tool.stickout;
      const holderCutoffZ = holderBottomZ + RAPID_TOLERANCE_MM;
      const skipCutoffZ = isRapid ? tz + RAPID_TOLERANCE_MM : tz;
      const earlySkipZ = checkHolder
        ? Math.min(skipCutoffZ, holderCutoffZ)
        : skipCutoffZ;

      for (let iy = iy0; iy <= iy1; iy++) {
        const y = this.yMin + (iy + 0.5) * this.dy;
        const dy = y - ty;
        const dySq = dy * dy;
        const rowOffset = iy * this.resolution;

        for (let ix = ix0; ix <= ix1; ix++) {
          const idx = rowOffset + ix;
          if (this.activeMask[idx] === 0) continue;

          // Optimization 3: Skip already-cut cells before distance & sqrt math
          const curH = this.heights[idx];
          if (curH <= earlySkipZ) continue;

          const x = this.xMin + (ix + 0.5) * this.dx;
          const dx = x - tx;
          const rSq = dx * dx + dySq;
          if (rSq > maxRSq) continue;

          if (checkHolder && rSq <= holderRSq) {
            if (curH > holderCutoffZ) {
              this.crashMask[idx] = 1;
              if (!holderCrashDiag) {
                holderCrashSubStep = curSubStep;
                holderCrashRSq = rSq;
                holderCrashDiag = {
                  id: `mill_CRASH_HOLDER_COLLISION_${seg.index}_${++this.diagSeq}`,
                  severity: "error",
                  category: "crash",
                  code: "CRASH_HOLDER_COLLISION",
                  lineNumber: seg.lineNumber,
                  segmentIndex: seg.index,
                  position: { x, y, z: holderBottomZ },
                  message: `Tool holder (D${tool.holderDiameter.toFixed(1)} mm) collided with uncut stock above stickout (${tool.stickout.toFixed(1)} mm).`,
                };
                diagnostics.push(holderCrashDiag);
              } else if (
                curSubStep === holderCrashSubStep &&
                rSq < holderCrashRSq
              ) {
                holderCrashRSq = rSq;
                holderCrashDiag.position = { x, y, z: holderBottomZ };
              }
            }
          }

          if (rSq > toolRSq || curH <= skipCutoffZ) continue;

          // Optimization 3: Skip Math.sqrt(rSq) for flat-bottomed tools
          const cutZ = isFlatTool
            ? tz
            : tz + toolBottomOffset(Math.sqrt(rSq), tool);

          if (curH > cutZ + RAPID_TOLERANCE_MM) {
            if (this.touchedStep[idx] !== stepId) {
              this.touchedStep[idx] = stepId;
              this.preSegHeights[idx] = curH;
            }
            const preSegH = this.preSegHeights[idx];

            if (isRapid) {
              this.crashMask[idx] = 1;
              this.heights[idx] = Math.max(this.zBottom, cutZ);
              this.machinedMask[idx] = 1;
              this.toolIdMask[idx] = toolByte;
              if (!rapidCrashDiag) {
                rapidCrashSubStep = curSubStep;
                rapidCrashRSq = rSq;
                rapidCrashDiag = {
                  id: `mill_CRASH_RAPID_IN_STOCK_${seg.index}_${++this.diagSeq}`,
                  severity: "error",
                  category: "crash",
                  code: "CRASH_RAPID_IN_STOCK",
                  lineNumber: seg.lineNumber,
                  segmentIndex: seg.index,
                  position: { x, y, z: cutZ },
                  message: `G0 rapid move collided with stock at (${x.toFixed(2)}, ${y.toFixed(2)}, ${cutZ.toFixed(2)}).`,
                };
                diagnostics.push(rapidCrashDiag);
              } else if (
                curSubStep === rapidCrashSubStep &&
                rSq < rapidCrashRSq
              ) {
                rapidCrashRSq = rSq;
                rapidCrashDiag.position = { x, y, z: cutZ };
                rapidCrashDiag.message = `G0 rapid move collided with stock at (${x.toFixed(2)}, ${y.toFixed(2)}, ${cutZ.toFixed(2)}).`;
              }
              continue;
            }

            // Cutting move removes material
            this.heights[idx] = Math.max(this.zBottom, cutZ);
            this.machinedMask[idx] = 1;
            this.toolIdMask[idx] = toolByte;

            if (seg.spindleState === "off") {
              this.crashMask[idx] = 1;
              if (!spindleOffDiag) {
                spindleOffSubStep = curSubStep;
                spindleOffRSq = rSq;
                spindleOffDiag = {
                  id: `mill_CRASH_SPINDLE_OFF_CUT_${seg.index}_${++this.diagSeq}`,
                  severity: "error",
                  category: "crash",
                  code: "CRASH_SPINDLE_OFF_CUT",
                  lineNumber: seg.lineNumber,
                  segmentIndex: seg.index,
                  position: { x, y, z: cutZ },
                  message: `Cutting move removed stock while spindle was OFF (M05).`,
                };
                diagnostics.push(spindleOffDiag);
              } else if (
                curSubStep === spindleOffSubStep &&
                rSq < spindleOffRSq
              ) {
                spindleOffRSq = rSq;
                spindleOffDiag.position = { x, y, z: cutZ };
              }
            }

            const engagement = preSegH - tz;
            if (engagement > tool.stickout + RAPID_TOLERANCE_MM) {
              this.crashMask[idx] = 1;
              if (!fluteDiag) {
                fluteDiag = {
                  id: `mill_CRASH_FLUTE_DEPTH_EXCEEDED_${seg.index}_${++this.diagSeq}`,
                  severity: "error",
                  category: "crash",
                  code: "CRASH_FLUTE_DEPTH_EXCEEDED",
                  lineNumber: seg.lineNumber,
                  segmentIndex: seg.index,
                  position: { x, y, z: tz },
                  message: `Axial engagement (${engagement.toFixed(2)} mm) exceeds tool stickout (${tool.stickout.toFixed(2)} mm).`,
                };
                diagnostics.push(fluteDiag);
              } else if (fluteDiag.severity !== "error") {
                fluteDiag.severity = "error";
                fluteDiag.position = { x, y, z: tz };
                fluteDiag.message = `Axial engagement (${engagement.toFixed(2)} mm) exceeds tool stickout (${tool.stickout.toFixed(2)} mm).`;
              }
              if (!holderCrashDiag) {
                holderCrashSubStep = curSubStep;
                holderCrashRSq = rSq;
                holderCrashDiag = {
                  id: `mill_CRASH_HOLDER_COLLISION_${seg.index}_${++this.diagSeq}`,
                  severity: "error",
                  category: "crash",
                  code: "CRASH_HOLDER_COLLISION",
                  lineNumber: seg.lineNumber,
                  segmentIndex: seg.index,
                  position: { x, y, z: tz },
                  message: `Cut depth (${engagement.toFixed(2)} mm) exceeded tool stickout (${tool.stickout.toFixed(2)} mm).`,
                };
                diagnostics.push(holderCrashDiag);
              }
            } else if (engagement > tool.fluteLength + RAPID_TOLERANCE_MM) {
              if (!fluteDiag) {
                fluteDiag = {
                  id: `mill_CRASH_FLUTE_DEPTH_EXCEEDED_${seg.index}_${++this.diagSeq}`,
                  severity: "warning",
                  category: "crash",
                  code: "CRASH_FLUTE_DEPTH_EXCEEDED",
                  lineNumber: seg.lineNumber,
                  segmentIndex: seg.index,
                  position: { x, y, z: tz },
                  message: `Axial engagement (${engagement.toFixed(2)} mm) exceeds flute length (${tool.fluteLength.toFixed(2)} mm).`,
                };
                diagnostics.push(fluteDiag);
              }
            }

            if (
              isCuttingMove &&
              seg.coolant === "off" &&
              this.stock.material !== "delrin" &&
              !this.workholding.dryCutAllowed &&
              !dryCutAllowed &&
              !dryCutEmitted
            ) {
              dryCutEmitted = true;
              diagnostics.push({
                id: `mill_COOLANT_DRY_CUT_${seg.index}_${++this.diagSeq}`,
                severity: "warning",
                category: "coolant",
                code: "COOLANT_DRY_CUT",
                lineNumber: seg.lineNumber,
                segmentIndex: seg.index,
                position: { x, y, z: cutZ },
                message: `Cutting ${getMaterialLabel(this.stock.material)} with coolant OFF.`,
              });
            }
          } else if (isCuttingMove && curH > cutZ) {
            // Smooth sub-tolerance finish cut: update height/machined without triggering rapid/dry warnings
            this.heights[idx] = Math.max(this.zBottom, cutZ);
            this.machinedMask[idx] = 1;
            this.toolIdMask[idx] = toolByte;
          }
        }
      }
    };

    if (isArc && seg.arcCenter !== undefined) {
      const { u, v, w } = getPlaneAxes(seg.plane);
      const cu = seg.arcCenter[u];
      const cv = seg.arcCenter[v];
      const su = seg.start[u];
      const sv = seg.start[v];
      const eu = seg.end[u];
      const ev = seg.end[v];

      const r1 = Math.hypot(su - cu, sv - cv);
      const r2 = Math.hypot(eu - cu, ev - cv);
      const avgR = seg.arcRadius ?? (r1 + r2) * 0.5;
      const startAngle = Math.atan2(sv - cv, su - cu);
      const endAngle = Math.atan2(ev - cv, eu - cu);
      const chord = Math.hypot(eu - su, ev - sv);
      const isCCW = seg.type === "ccw_arc";
      const sweep = resolveSweepAngle(startAngle, endAngle, chord, isCCW);

      const helixDelta = seg.end[w] - seg.start[w];
      const arcLen = Math.hypot(Math.abs(sweep) * avgR, helixDelta);
      const steps = Math.max(
        1,
        Math.ceil(arcLen / maxStepMm),
        Math.ceil(Math.abs(sweep) / MAX_ARC_STEP_RAD)
      );

      const p: Vec3 = { ...seg.start };
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const angle = startAngle + sweep * t;
        const r = r1 + (r2 - r1) * t;
        p[u] = cu + r * Math.cos(angle);
        p[v] = cv + r * Math.sin(angle);
        p[w] = seg.start[w] + helixDelta * t;
        samplePoint(p.x, p.y, p.z);
      }
    } else {
      const dx = seg.end.x - seg.start.x;
      const dy = seg.end.y - seg.start.y;
      const dz = seg.end.z - seg.start.z;
      const dist = Math.hypot(dx, dy, dz);
      const steps = Math.max(1, Math.ceil(dist / maxStepMm));

      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        samplePoint(
          seg.start.x + dx * t,
          seg.start.y + dy * t,
          seg.start.z + dz * t
        );
      }
    }

    return diagnostics;
  }

  private stepHorizontalFlatCapsule(
    seg: MotionSegment,
    tool: ToolDef,
    dryCutAllowed: boolean,
    segDx: number,
    segDy: number,
    lenSq: number,
    horizLen: number,
    toolR: number,
    holderR: number,
    maxR: number,
    toolRSq: number,
    holderRSq: number,
    maxRSq: number,
    checkHolder: boolean,
    jawEnabled: boolean,
    jawTopZ: number,
    jawDepth: number,
    toolByte: number,
    isRapid: boolean,
    isCuttingMove: boolean,
    diagnostics: Diagnostic[]
  ): Diagnostic[] {
    const sx = seg.start.x;
    const sy = seg.start.y;
    const ex = seg.end.x;
    const ey = seg.end.y;
    const tz = seg.end.z;
    const holderBottomZ = tz + tool.stickout;

    if (jawEnabled) {
      let jawHitT: number | null = null;
      if (tz <= jawTopZ) {
        const t1 = segmentHitsRectCapsule(
          sx,
          sy,
          segDx,
          segDy,
          toolR,
          this.xMin,
          this.xMax,
          this.yMin - jawDepth,
          this.yMin
        );
        const t2 = segmentHitsRectCapsule(
          sx,
          sy,
          segDx,
          segDy,
          toolR,
          this.xMin,
          this.xMax,
          this.yMax,
          this.yMax + jawDepth
        );
        if (t1 !== null) jawHitT = t1;
        if (t2 !== null && (jawHitT === null || t2 < jawHitT)) jawHitT = t2;
      }
      if (holderBottomZ <= jawTopZ) {
        const t1 = segmentHitsRectCapsule(
          sx,
          sy,
          segDx,
          segDy,
          holderR,
          this.xMin,
          this.xMax,
          this.yMin - jawDepth,
          this.yMin
        );
        const t2 = segmentHitsRectCapsule(
          sx,
          sy,
          segDx,
          segDy,
          holderR,
          this.xMin,
          this.xMax,
          this.yMax,
          this.yMax + jawDepth
        );
        if (t1 !== null && (jawHitT === null || t1 < jawHitT)) jawHitT = t1;
        if (t2 !== null && (jawHitT === null || t2 < jawHitT)) jawHitT = t2;
      }
      if (jawHitT !== null) {
        diagnostics.push({
          id: `mill_CRASH_WORKHOLDING_${seg.index}_${++this.diagSeq}`,
          severity: "error",
          category: "crash",
          code: "CRASH_WORKHOLDING",
          lineNumber: seg.lineNumber,
          segmentIndex: seg.index,
          position: {
            x: sx + jawHitT * segDx,
            y: sy + jawHitT * segDy,
            z: tz,
          },
          message: `Tool ${tool.name} enters vise jaw keep-out zone (Z <= ${jawTopZ.toFixed(2)} mm).`,
        });
      }
    }

    const res = this.resolution;
    const gridDx = this.dx;
    const gridDy = this.dy;
    const xMin = this.xMin;
    const yMin = this.yMin;

    const ix0 = Math.max(
      0,
      Math.floor((Math.min(sx, ex) - maxR - xMin) / gridDx)
    );
    const ix1 = Math.min(
      res - 1,
      Math.floor((Math.max(sx, ex) + maxR - xMin) / gridDx)
    );
    const iy0 = Math.max(
      0,
      Math.floor((Math.min(sy, ey) - maxR - yMin) / gridDy)
    );
    const iy1 = Math.min(
      res - 1,
      Math.floor((Math.max(sy, ey) + maxR - yMin) / gridDy)
    );

    if (ix0 > ix1 || iy0 > iy1) return diagnostics;

    const invLenSq = 1 / lenSq;
    const invHorizLen = 1 / horizLen;
    const clampedCutZ = Math.max(this.zBottom, tz);
    const rapidCutoffZ = tz + RAPID_TOLERANCE_MM;
    const holderCutoffZ = holderBottomZ + RAPID_TOLERANCE_MM;
    const skipCutoffZ = isRapid ? rapidCutoffZ : tz;
    const earlySkipZ = checkHolder
      ? Math.min(skipCutoffZ, holderCutoffZ)
      : skipCutoffZ;
    const checkDryCut =
      isCuttingMove &&
      seg.coolant === "off" &&
      this.stock.material !== "delrin" &&
      !this.workholding.dryCutAllowed &&
      !dryCutAllowed;
    const checkSpindleOff = isCuttingMove && seg.spindleState === "off";
    const stickoutLimit = tool.stickout + RAPID_TOLERANCE_MM;
    const fluteLimit = tool.fluteLength + RAPID_TOLERANCE_MM;

    let bestHolderHitT = Infinity;
    let bestHolderTie = Infinity;
    let holderPos: Vec3 | null = null;
    let holderMsg = "";

    let bestRapidHitT = Infinity;
    let bestRapidTie = Infinity;
    let rapidPos: Vec3 | null = null;

    let bestSpindleHitT = Infinity;
    let bestSpindleTie = Infinity;
    let spindlePos: Vec3 | null = null;

    let bestFluteErrHitT = Infinity;
    let bestFluteErrTie = Infinity;
    let fluteErrPos: Vec3 | null = null;
    let fluteErrEng = 0;

    let bestFluteWarnHitT = Infinity;
    let bestFluteWarnTie = Infinity;
    let fluteWarnPos: Vec3 | null = null;
    let fluteWarnEng = 0;

    let bestDryHitT = Infinity;
    let bestDryTie = Infinity;
    let dryPos: Vec3 | null = null;

    const heights = this.heights;
    const activeMask = this.activeMask;
    const machinedMask = this.machinedMask;
    const crashMask = this.crashMask;
    const toolIdMask = this.toolIdMask;

    const computeHitEntry = (
      px: number,
      py: number,
      tRaw: number,
      rSq: number,
      radSq: number
    ): [number, number] => {
      if (tRaw <= 0) {
        return [0, rSq];
      }
      if (tRaw < 1) {
        const rawHit =
          tRaw - Math.sqrt(Math.max(0, radSq - rSq)) * invHorizLen;
        if (rawHit <= 0) {
          return [0, px * px + py * py];
        }
        return [rawHit, rSq];
      }
      const cross = px * segDy - py * segDx;
      const rPerpSq = cross * cross * invLenSq;
      const rawHit =
        tRaw - Math.sqrt(Math.max(0, radSq - rPerpSq)) * invHorizLen;
      if (rawHit <= 0) {
        return [0, px * px + py * py];
      }
      return [rawHit, rPerpSq];
    };

    for (let iy = iy0; iy <= iy1; iy++) {
      const y = yMin + (iy + 0.5) * gridDy;
      const py = y - sy;
      const eyDy = y - ey;
      const rowOffset = iy * res;

      for (let ix = ix0; ix <= ix1; ix++) {
        const idx = rowOffset + ix;
        if (activeMask[idx] === 0) continue;

        const curH = heights[idx];
        if (curH <= earlySkipZ) continue;

        const x = xMin + (ix + 0.5) * gridDx;
        const px = x - sx;
        const tRaw = (px * segDx + py * segDy) * invLenSq;
        let rSq: number;
        if (tRaw <= 0) {
          rSq = px * px + py * py;
        } else if (tRaw >= 1) {
          const exDx = x - ex;
          rSq = exDx * exDx + eyDy * eyDy;
        } else {
          const dcx = px - tRaw * segDx;
          const dcy = py - tRaw * segDy;
          rSq = dcx * dcx + dcy * dcy;
        }

        if (rSq > maxRSq) continue;

        if (checkHolder && rSq <= holderRSq && curH > holderCutoffZ) {
          crashMask[idx] = 1;
          const [hHitT, hTie] = computeHitEntry(px, py, tRaw, rSq, holderRSq);
          if (
            hHitT < bestHolderHitT ||
            (hHitT === bestHolderHitT && hTie < bestHolderTie)
          ) {
            bestHolderHitT = hHitT;
            bestHolderTie = hTie;
            holderPos = { x, y, z: holderBottomZ };
            holderMsg = `Tool holder (D${tool.holderDiameter.toFixed(1)} mm) collided with uncut stock above stickout (${tool.stickout.toFixed(1)} mm).`;
          }
        }

        if (rSq > toolRSq || curH <= skipCutoffZ) continue;

        if (curH > rapidCutoffZ) {
          heights[idx] = clampedCutZ;
          machinedMask[idx] = 1;
          toolIdMask[idx] = toolByte;

          if (isRapid) {
            crashMask[idx] = 1;
            const [cHitT, cTie] = computeHitEntry(px, py, tRaw, rSq, toolRSq);
            if (
              cHitT < bestRapidHitT ||
              (cHitT === bestRapidHitT && cTie < bestRapidTie)
            ) {
              bestRapidHitT = cHitT;
              bestRapidTie = cTie;
              rapidPos = { x, y, z: tz };
            }
            continue;
          }

          let cHitT = -1;
          let cTie = 0;
          const ensureCutterHit = () => {
            if (cHitT < 0) {
              [cHitT, cTie] = computeHitEntry(px, py, tRaw, rSq, toolRSq);
            }
          };

          if (checkSpindleOff) {
            crashMask[idx] = 1;
            ensureCutterHit();
            if (
              cHitT < bestSpindleHitT ||
              (cHitT === bestSpindleHitT && cTie < bestSpindleTie)
            ) {
              bestSpindleHitT = cHitT;
              bestSpindleTie = cTie;
              spindlePos = { x, y, z: tz };
            }
          }

          const engagement = curH - tz;
          if (engagement > stickoutLimit) {
            crashMask[idx] = 1;
            ensureCutterHit();
            if (
              cHitT < bestFluteErrHitT ||
              (cHitT === bestFluteErrHitT && cTie < bestFluteErrTie)
            ) {
              bestFluteErrHitT = cHitT;
              bestFluteErrTie = cTie;
              fluteErrPos = { x, y, z: tz };
              fluteErrEng = engagement;
            }
            if (
              cHitT < bestHolderHitT ||
              (cHitT === bestHolderHitT && cTie < bestHolderTie)
            ) {
              bestHolderHitT = cHitT;
              bestHolderTie = cTie;
              holderPos = { x, y, z: tz };
              holderMsg = `Cut depth (${engagement.toFixed(2)} mm) exceeded tool stickout (${tool.stickout.toFixed(2)} mm).`;
            }
          } else if (engagement > fluteLimit) {
            ensureCutterHit();
            if (
              cHitT < bestFluteWarnHitT ||
              (cHitT === bestFluteWarnHitT && cTie < bestFluteWarnTie)
            ) {
              bestFluteWarnHitT = cHitT;
              bestFluteWarnTie = cTie;
              fluteWarnPos = { x, y, z: tz };
              fluteWarnEng = engagement;
            }
          }

          if (checkDryCut) {
            ensureCutterHit();
            if (
              cHitT < bestDryHitT ||
              (cHitT === bestDryHitT && cTie < bestDryTie)
            ) {
              bestDryHitT = cHitT;
              bestDryTie = cTie;
              dryPos = { x, y, z: tz };
            }
          }
        } else if (isCuttingMove && curH > tz) {
          heights[idx] = clampedCutZ;
          machinedMask[idx] = 1;
          toolIdMask[idx] = toolByte;
        }
      }
    }

    if (holderPos) {
      diagnostics.push({
        id: `mill_CRASH_HOLDER_COLLISION_${seg.index}_${++this.diagSeq}`,
        severity: "error",
        category: "crash",
        code: "CRASH_HOLDER_COLLISION",
        lineNumber: seg.lineNumber,
        segmentIndex: seg.index,
        position: holderPos,
        message: holderMsg,
      });
    }
    if (rapidPos) {
      diagnostics.push({
        id: `mill_CRASH_RAPID_IN_STOCK_${seg.index}_${++this.diagSeq}`,
        severity: "error",
        category: "crash",
        code: "CRASH_RAPID_IN_STOCK",
        lineNumber: seg.lineNumber,
        segmentIndex: seg.index,
        position: rapidPos,
        message: `G0 rapid move collided with stock at (${rapidPos.x.toFixed(2)}, ${rapidPos.y.toFixed(2)}, ${rapidPos.z.toFixed(2)}).`,
      });
    }
    if (spindlePos) {
      diagnostics.push({
        id: `mill_CRASH_SPINDLE_OFF_CUT_${seg.index}_${++this.diagSeq}`,
        severity: "error",
        category: "crash",
        code: "CRASH_SPINDLE_OFF_CUT",
        lineNumber: seg.lineNumber,
        segmentIndex: seg.index,
        position: spindlePos,
        message: `Cutting move removed stock while spindle was OFF (M05).`,
      });
    }
    if (fluteErrPos) {
      diagnostics.push({
        id: `mill_CRASH_FLUTE_DEPTH_EXCEEDED_${seg.index}_${++this.diagSeq}`,
        severity: "error",
        category: "crash",
        code: "CRASH_FLUTE_DEPTH_EXCEEDED",
        lineNumber: seg.lineNumber,
        segmentIndex: seg.index,
        position: fluteErrPos,
        message: `Axial engagement (${fluteErrEng.toFixed(2)} mm) exceeds tool stickout (${tool.stickout.toFixed(2)} mm).`,
      });
    } else if (fluteWarnPos) {
      diagnostics.push({
        id: `mill_CRASH_FLUTE_DEPTH_EXCEEDED_${seg.index}_${++this.diagSeq}`,
        severity: "warning",
        category: "crash",
        code: "CRASH_FLUTE_DEPTH_EXCEEDED",
        lineNumber: seg.lineNumber,
        segmentIndex: seg.index,
        position: fluteWarnPos,
        message: `Axial engagement (${fluteWarnEng.toFixed(2)} mm) exceeds flute length (${tool.fluteLength.toFixed(2)} mm).`,
      });
    }
    if (dryPos) {
      diagnostics.push({
        id: `mill_COOLANT_DRY_CUT_${seg.index}_${++this.diagSeq}`,
        severity: "warning",
        category: "coolant",
        code: "COOLANT_DRY_CUT",
        lineNumber: seg.lineNumber,
        segmentIndex: seg.index,
        position: dryPos,
        message: `Cutting ${getMaterialLabel(this.stock.material)} with coolant OFF.`,
      });
    }

    return diagnostics;
  }

  private resolveCellAppearance(
    idx: number,
    opts?: MillMeshBuildOptions
  ): { r: number; g: number; b: number; machinedVal: number } {
    if (this.crashMask[idx] === 1) {
      return {
        r: CRASH_COLOR[0],
        g: CRASH_COLOR[1],
        b: CRASH_COLOR[2],
        machinedVal: -1,
      };
    }
    if (this.machinedMask[idx] === 1) {
      if (opts?.colorByTool) {
        const tid = this.toolIdMask[idx];
        const custom = opts.toolColors?.[tid];
        const col =
          custom ??
          DEFAULT_TOOL_PALETTE[tid % DEFAULT_TOOL_PALETTE.length];
        return { r: col[0], g: col[1], b: col[2], machinedVal: 1 };
      }
      const col = MATERIAL_MACHINED_COLORS[this.stock.material];
      return { r: col[0], g: col[1], b: col[2], machinedVal: 1 };
    }
    const col = MATERIAL_RAW_COLORS[this.stock.material];
    return { r: col[0], g: col[1], b: col[2], machinedVal: 0 };
  }

  buildMeshData(opts?: MillMeshBuildOptions): StockMeshBuffers {
    const res = this.resolution;
    const dx = this.dx;
    const dy = this.dy;
    const xMin = this.xMin;
    const yMin = this.yMin;
    const zBottom = this.zBottom;
    const colorByTool = Boolean(opts?.colorByTool);
    const rawCol = MATERIAL_RAW_COLORS[this.stock.material];

    const builder = new QuadMeshBuilder(4096);
    const visited = new Uint8Array(res * res);

    // 1. Removed volume ratio & 2D greedy-merged top surface
    let removedDepthSum = 0;

    for (let iy = 0; iy < res; iy++) {
      const rowOff = iy * res;
      for (let ix = 0; ix < res; ix++) {
        const idx = rowOff + ix;
        if (this.activeMask[idx] === 0) continue;

        const h = this.heights[idx];
        const removed = Math.max(0, Math.min(this.stockHeight, -h));
        removedDepthSum += removed;

        if (visited[idx] === 1) continue;

        const mach = this.machinedMask[idx];
        const crash = this.crashMask[idx];
        const tid = this.toolIdMask[idx];

        let w = 1;
        while (ix + w < res) {
          const nIdx = rowOff + ix + w;
          if (
            this.activeMask[nIdx] === 0 ||
            visited[nIdx] === 1 ||
            Math.abs(this.heights[nIdx] - h) > FLAT_MERGE_EPS_MM ||
            this.machinedMask[nIdx] !== mach ||
            this.crashMask[nIdx] !== crash ||
            (colorByTool && this.toolIdMask[nIdx] !== tid)
          ) {
            break;
          }
          w++;
        }

        let rectH = 1;
        outerH: while (iy + rectH < res) {
          const rOff = (iy + rectH) * res;
          for (let kx = 0; kx < w; kx++) {
            const nIdx = rOff + ix + kx;
            if (
              this.activeMask[nIdx] === 0 ||
              visited[nIdx] === 1 ||
              Math.abs(this.heights[nIdx] - h) > FLAT_MERGE_EPS_MM ||
              this.machinedMask[nIdx] !== mach ||
              this.crashMask[nIdx] !== crash ||
              (colorByTool && this.toolIdMask[nIdx] !== tid)
            ) {
              break outerH;
            }
          }
          rectH++;
        }

        for (let ky = 0; ky < rectH; ky++) {
          const rOff = (iy + ky) * res;
          for (let kx = 0; kx < w; kx++) {
            visited[rOff + ix + kx] = 1;
          }
        }

        const x0 = xMin + ix * dx;
        const x1 = xMin + (ix + w) * dx;
        const y0 = yMin + iy * dy;
        const y1 = yMin + (iy + rectH) * dy;
        const app = this.resolveCellAppearance(idx, opts);

        builder.pushQuad(
          x0, y0, h,
          x1, y0, h,
          x1, y1, h,
          x0, y1, h,
          0, 0, 1,
          app.r, app.g, app.b,
          app.machinedVal,
          false
        );
      }
    }

    // 2. Interior crisp vertical step walls (> CREASE_THRESHOLD_MM) + outer boundary walls
    for (let iy = 0; iy < res; iy++) {
      const y0 = yMin + iy * dy;
      const y1 = y0 + dy;
      const rowOff = iy * res;

      for (let ix = 0; ix < res; ix++) {
        const idx = rowOff + ix;
        if (this.activeMask[idx] === 0) continue;

        const h = this.heights[idx];
        const x0 = xMin + ix * dx;
        const x1 = x0 + dx;

        // Outer -X boundary
        if (ix === 0 || this.activeMask[idx - 1] === 0) {
          if (h > zBottom + FLAT_MERGE_EPS_MM) {
            builder.pushQuad(
              x0, y0, zBottom,
              x0, y1, zBottom,
              x0, y1, h,
              x0, y0, h,
              -1, 0, 0,
              rawCol[0], rawCol[1], rawCol[2],
              0,
              true
            );
          }
        }

        // +X neighbor (outer boundary or interior step)
        if (ix === res - 1 || this.activeMask[idx + 1] === 0) {
          if (h > zBottom + FLAT_MERGE_EPS_MM) {
            builder.pushQuad(
              x1, y0, zBottom,
              x1, y1, zBottom,
              x1, y1, h,
              x1, y0, h,
              1, 0, 0,
              rawCol[0], rawCol[1], rawCol[2],
              0,
              false
            );
          }
        } else {
          const hRight = this.heights[idx + 1];
          const delta = h - hRight;
          if (Math.abs(delta) > CREASE_THRESHOLD_MM) {
            const lowerIdx = delta > 0 ? idx + 1 : idx;
            const zLow = delta > 0 ? hRight : h;
            const zHigh = delta > 0 ? h : hRight;
            const app = this.resolveCellAppearance(lowerIdx, opts);
            builder.pushQuad(
              x1, y0, zLow,
              x1, y1, zLow,
              x1, y1, zHigh,
              x1, y0, zHigh,
              delta > 0 ? 1 : -1,
              0,
              0,
              app.r, app.g, app.b,
              app.machinedVal,
              delta < 0
            );
          }
        }

        // Outer -Y boundary
        if (iy === 0 || this.activeMask[idx - res] === 0) {
          if (h > zBottom + FLAT_MERGE_EPS_MM) {
            builder.pushQuad(
              x0, y0, zBottom,
              x0, y0, h,
              x1, y0, h,
              x1, y0, zBottom,
              0, -1, 0,
              rawCol[0], rawCol[1], rawCol[2],
              0,
              true
            );
          }
        }

        // +Y neighbor (outer boundary or interior step)
        if (iy === res - 1 || this.activeMask[idx + res] === 0) {
          if (h > zBottom + FLAT_MERGE_EPS_MM) {
            builder.pushQuad(
              x0, y1, zBottom,
              x0, y1, h,
              x1, y1, h,
              x1, y1, zBottom,
              0, 1, 0,
              rawCol[0], rawCol[1], rawCol[2],
              0,
              false
            );
          }
        } else {
          const hUp = this.heights[idx + res];
          const delta = h - hUp;
          if (Math.abs(delta) > CREASE_THRESHOLD_MM) {
            const lowerIdx = delta > 0 ? idx + res : idx;
            const zLow = delta > 0 ? hUp : h;
            const zHigh = delta > 0 ? h : hUp;
            const app = this.resolveCellAppearance(lowerIdx, opts);
            builder.pushQuad(
              x0, y1, zLow,
              x0, y1, zHigh,
              x1, y1, zHigh,
              x1, y1, zLow,
              0,
              delta > 0 ? 1 : -1,
              0,
              app.r, app.g, app.b,
              app.machinedVal,
              delta < 0
            );
          }
        }
      }
    }

    // 3. Bottom base
    if (this.stock.shape === "block") {
      builder.pushQuad(
        this.xMin, this.yMin, zBottom,
        this.xMax, this.yMin, zBottom,
        this.xMax, this.yMax, zBottom,
        this.xMin, this.yMax, zBottom,
        0, 0, -1,
        rawCol[0], rawCol[1], rawCol[2],
        0,
        true
      );
    } else {
      for (let iy = 0; iy < res; iy++) {
        const rowOff = iy * res;
        let ix = 0;
        while (ix < res) {
          if (this.activeMask[rowOff + ix] === 0) {
            ix++;
            continue;
          }
          const ixStart = ix;
          while (ix < res && this.activeMask[rowOff + ix] === 1) ix++;
          const x0 = xMin + ixStart * dx;
          const x1 = xMin + ix * dx;
          const y0 = yMin + iy * dy;
          const y1 = y0 + dy;
          builder.pushQuad(
            x0, y0, zBottom,
            x1, y0, zBottom,
            x1, y1, zBottom,
            x0, y1, zBottom,
            0, 0, -1,
            rawCol[0], rawCol[1], rawCol[2],
            0,
            true
          );
        }
      }
    }

    const totalStockVol = this.activeCellCount * this.stockHeight;
    const removedVolumeRatio =
      totalStockVol > 0
        ? Math.max(0, Math.min(1, removedDepthSum / totalStockVol))
        : 0;

    return builder.finish(removedVolumeRatio);
  }
}
