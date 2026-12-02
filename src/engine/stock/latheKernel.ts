import type {
  Diagnostic,
  MaterialId,
  MotionSegment,
  StockConfig,
  StockMeshBuffers,
  ToolDef,
  WorkholdingConfig,
} from "../types";
import { getMaterialLabel } from "./materials";

export type { StockMeshBuffers } from "../types";

export interface LatheSnapshot {
  outerR: Float32Array;
  innerR: Float32Array;
  outerMachined: Uint8Array;
  innerMachined: Uint8Array;
  outerCrash: Uint8Array;
  innerCrash: Uint8Array;
  threadPitch: Float32Array;
  outerToolId: Uint8Array;
  innerToolId: Uint8Array;
}

export interface LatheMeshBuildOptions {
  cutaway?: "none" | "quarter" | "half";
  colorByTool?: boolean;
  toolColors?: Record<number, [number, number, number]>;
}

const RAPID_TOLERANCE_MM = 0.05;
const SOLID_EPS = 1e-4;
const MERGE_EPS = 1e-4;
const RADIAL_SEGMENTS = 72;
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
 * Analytical drill radius at axial distance zDelta >= 0 behind the drill tip.
 */
export function toolDrillRadius(tool: ToolDef, zDelta: number): number {
  const drillR = Math.max(0, tool.diameter * 0.5);
  if (drillR <= 0 || zDelta <= 0) return 0;
  const taperDeg =
    tool.taperAngleDeg ?? (tool.type === "spot_drill" ? 90 : 118);
  const halfRad = (taperDeg * Math.PI) / 360;
  const tanHalf = Math.tan(halfRad);
  if (tanHalf <= 1e-6) return drillR;
  return Math.min(drillR, zDelta * tanHalf);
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

class RevolveMeshBuilder {
  private positions: Float32Array;
  private normals: Float32Array;
  private colors: Float32Array;
  private machinedAttr: Float32Array;
  private threadAttr: Float32Array;
  private indices: Uint32Array;
  private vertCount = 0;
  private idxCount = 0;
  private vertCap: number;
  private idxCap: number;

  constructor(initialVerts = 16384, initialIndices = 24576) {
    this.vertCap = initialVerts;
    this.idxCap = initialIndices;
    this.positions = new Float32Array(initialVerts * 3);
    this.normals = new Float32Array(initialVerts * 3);
    this.colors = new Float32Array(initialVerts * 3);
    this.machinedAttr = new Float32Array(initialVerts);
    this.threadAttr = new Float32Array(initialVerts);
    this.indices = new Uint32Array(initialIndices);
  }

  private ensureVertCapacity(extra: number): void {
    if (this.vertCount + extra <= this.vertCap) return;
    let nextCap = this.vertCap * 2;
    while (nextCap < this.vertCount + extra) nextCap *= 2;

    const nextPos = new Float32Array(nextCap * 3);
    nextPos.set(this.positions);
    this.positions = nextPos;

    const nextNorm = new Float32Array(nextCap * 3);
    nextNorm.set(this.normals);
    this.normals = nextNorm;

    const nextCol = new Float32Array(nextCap * 3);
    nextCol.set(this.colors);
    this.colors = nextCol;

    const nextMach = new Float32Array(nextCap);
    nextMach.set(this.machinedAttr);
    this.machinedAttr = nextMach;

    const nextThread = new Float32Array(nextCap);
    nextThread.set(this.threadAttr);
    this.threadAttr = nextThread;

    this.vertCap = nextCap;
  }

  private ensureIdxCapacity(extra: number): void {
    if (this.idxCount + extra <= this.idxCap) return;
    let nextCap = this.idxCap * 2;
    while (nextCap < this.idxCount + extra) nextCap *= 2;
    const nextIdx = new Uint32Array(nextCap);
    nextIdx.set(this.indices);
    this.indices = nextIdx;
    this.idxCap = nextCap;
  }

  private pushVert(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    machinedVal: number,
    threadVal: number
  ): number {
    const v = this.vertCount++;
    const o = v * 3;
    this.positions[o] = x;
    this.positions[o + 1] = y;
    this.positions[o + 2] = z;
    this.normals[o] = nx;
    this.normals[o + 1] = ny;
    this.normals[o + 2] = nz;
    this.colors[o] = r;
    this.colors[o + 1] = g;
    this.colors[o + 2] = b;
    this.machinedAttr[v] = machinedVal;
    this.threadAttr[v] = threadVal;
    return v;
  }

  pushFlatTri(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    machinedVal: number,
    threadVal: number
  ): void {
    this.ensureVertCapacity(3);
    this.ensureIdxCapacity(3);
    const v0 = this.pushVert(x0, y0, z0, nx, ny, nz, r, g, b, machinedVal, threadVal);
    const v1 = this.pushVert(x1, y1, z1, nx, ny, nz, r, g, b, machinedVal, threadVal);
    const v2 = this.pushVert(x2, y2, z2, nx, ny, nz, r, g, b, machinedVal, threadVal);
    this.indices[this.idxCount++] = v0;
    this.indices[this.idxCount++] = v1;
    this.indices[this.idxCount++] = v2;
  }

  pushFlatQuad(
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
    threadVal: number,
    flipWinding = false
  ): void {
    this.ensureVertCapacity(4);
    this.ensureIdxCapacity(6);
    const v0 = this.pushVert(x0, y0, z0, nx, ny, nz, r, g, b, machinedVal, threadVal);
    const v1 = this.pushVert(x1, y1, z1, nx, ny, nz, r, g, b, machinedVal, threadVal);
    const v2 = this.pushVert(x2, y2, z2, nx, ny, nz, r, g, b, machinedVal, threadVal);
    const v3 = this.pushVert(x3, y3, z3, nx, ny, nz, r, g, b, machinedVal, threadVal);
    if (!flipWinding) {
      this.indices[this.idxCount++] = v0;
      this.indices[this.idxCount++] = v1;
      this.indices[this.idxCount++] = v2;
      this.indices[this.idxCount++] = v0;
      this.indices[this.idxCount++] = v2;
      this.indices[this.idxCount++] = v3;
    } else {
      this.indices[this.idxCount++] = v0;
      this.indices[this.idxCount++] = v2;
      this.indices[this.idxCount++] = v1;
      this.indices[this.idxCount++] = v0;
      this.indices[this.idxCount++] = v3;
      this.indices[this.idxCount++] = v2;
    }
  }

  pushSmoothTri(
    x0: number,
    y0: number,
    z0: number,
    nx0: number,
    ny0: number,
    nz0: number,
    x1: number,
    y1: number,
    z1: number,
    nx1: number,
    ny1: number,
    nz1: number,
    x2: number,
    y2: number,
    z2: number,
    nx2: number,
    ny2: number,
    nz2: number,
    r: number,
    g: number,
    b: number,
    machinedVal: number,
    threadVal: number
  ): void {
    this.ensureVertCapacity(3);
    this.ensureIdxCapacity(3);
    const v0 = this.pushVert(x0, y0, z0, nx0, ny0, nz0, r, g, b, machinedVal, threadVal);
    const v1 = this.pushVert(x1, y1, z1, nx1, ny1, nz1, r, g, b, machinedVal, threadVal);
    const v2 = this.pushVert(x2, y2, z2, nx2, ny2, nz2, r, g, b, machinedVal, threadVal);
    this.indices[this.idxCount++] = v0;
    this.indices[this.idxCount++] = v1;
    this.indices[this.idxCount++] = v2;
  }

  pushSmoothQuad(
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
    nx0: number,
    ny0: number,
    nz0: number,
    nx1: number,
    ny1: number,
    nz1: number,
    r: number,
    g: number,
    b: number,
    machinedVal: number,
    threadVal: number,
    flipWinding = false
  ): void {
    this.ensureVertCapacity(4);
    this.ensureIdxCapacity(6);
    const v0 = this.pushVert(x0, y0, z0, nx0, ny0, nz0, r, g, b, machinedVal, threadVal);
    const v1 = this.pushVert(x1, y1, z1, nx1, ny1, nz1, r, g, b, machinedVal, threadVal);
    const v2 = this.pushVert(x2, y2, z2, nx1, ny1, nz1, r, g, b, machinedVal, threadVal);
    const v3 = this.pushVert(x3, y3, z3, nx0, ny0, nz0, r, g, b, machinedVal, threadVal);
    if (!flipWinding) {
      this.indices[this.idxCount++] = v0;
      this.indices[this.idxCount++] = v1;
      this.indices[this.idxCount++] = v2;
      this.indices[this.idxCount++] = v0;
      this.indices[this.idxCount++] = v2;
      this.indices[this.idxCount++] = v3;
    } else {
      this.indices[this.idxCount++] = v0;
      this.indices[this.idxCount++] = v2;
      this.indices[this.idxCount++] = v1;
      this.indices[this.idxCount++] = v0;
      this.indices[this.idxCount++] = v3;
      this.indices[this.idxCount++] = v2;
    }
  }

  finish(removedVolumeRatio: number): StockMeshBuffers {
    return {
      positions: this.positions.slice(0, this.vertCount * 3),
      normals: this.normals.slice(0, this.vertCount * 3),
      colors: this.colors.slice(0, this.vertCount * 3),
      machinedAttr: this.machinedAttr.slice(0, this.vertCount),
      threadAttr: this.threadAttr.slice(0, this.vertCount),
      indices: this.indices.slice(0, this.idxCount),
      removedVolumeRatio,
    };
  }
}

export class LatheStockKernel {
  readonly stock: StockConfig;
  readonly workholding: WorkholdingConfig;
  readonly slices: number;
  readonly zMin: number;
  readonly zMax: number;
  readonly dz: number;

  readonly outerR: Float32Array;
  readonly innerR: Float32Array;
  readonly outerMachined: Uint8Array;
  readonly innerMachined: Uint8Array;
  readonly outerCrash: Uint8Array;
  readonly innerCrash: Uint8Array;
  readonly threadPitch: Float32Array;
  readonly outerToolId: Uint8Array;
  readonly innerToolId: Uint8Array;

  private readonly initOuterR: number;
  private readonly initInnerR: number;
  private diagSeq = 0;

  constructor(
    stock: StockConfig,
    workholding: WorkholdingConfig,
    slices = 512
  ) {
    this.stock = stock;
    this.workholding = workholding;
    this.slices = Math.max(8, Math.floor(slices));

    const stockLength = Math.max(1e-3, stock.length);
    this.zMin = -stockLength;
    this.zMax = 0;
    this.dz = stockLength / this.slices;

    this.initOuterR = Math.max(0, stock.diameter * 0.5);
    this.initInnerR = Math.min(
      this.initOuterR,
      Math.max(0, (stock.innerDiameter ?? 0) * 0.5)
    );

    this.outerR = new Float32Array(this.slices);
    this.innerR = new Float32Array(this.slices);
    this.outerMachined = new Uint8Array(this.slices);
    this.innerMachined = new Uint8Array(this.slices);
    this.outerCrash = new Uint8Array(this.slices);
    this.innerCrash = new Uint8Array(this.slices);
    this.threadPitch = new Float32Array(this.slices);
    this.outerToolId = new Uint8Array(this.slices);
    this.innerToolId = new Uint8Array(this.slices);

    this.outerR.fill(this.initOuterR);
    this.innerR.fill(this.initInnerR);
  }

  cloneSnapshot(): LatheSnapshot {
    return {
      outerR: new Float32Array(this.outerR),
      innerR: new Float32Array(this.innerR),
      outerMachined: new Uint8Array(this.outerMachined),
      innerMachined: new Uint8Array(this.innerMachined),
      outerCrash: new Uint8Array(this.outerCrash),
      innerCrash: new Uint8Array(this.innerCrash),
      threadPitch: new Float32Array(this.threadPitch),
      outerToolId: new Uint8Array(this.outerToolId),
      innerToolId: new Uint8Array(this.innerToolId),
    };
  }

  restoreSnapshot(snap: LatheSnapshot): void {
    this.outerR.set(snap.outerR);
    this.innerR.set(snap.innerR);
    this.outerMachined.set(snap.outerMachined);
    this.innerMachined.set(snap.innerMachined);
    this.outerCrash.set(snap.outerCrash);
    this.innerCrash.set(snap.innerCrash);
    this.threadPitch.set(snap.threadPitch);
    this.outerToolId.set(snap.outerToolId);
    this.innerToolId.set(snap.innerToolId);
  }

  private sliceIndexForZ(z: number): number {
    if (z < this.zMin || z > this.zMax) return -1;
    const idx = Math.floor((z - this.zMin) / this.dz);
    if (idx < 0) return -1;
    return idx >= this.slices ? this.slices - 1 : idx;
  }

  private isSkimmingAxialBoundary(
    idx: number,
    tz: number,
    rTarget: number,
    isID: boolean
  ): boolean {
    if (tz >= this.zMax - RAPID_TOLERANCE_MM) return true;
    const z0 = this.zMin + idx * this.dz;
    const z1 = z0 + this.dz;

    if (idx + 1 < this.slices && Math.abs(z1 - tz) <= RAPID_TOLERANCE_MM) {
      const nextAir = isID
        ? rTarget <= this.innerR[idx + 1] + RAPID_TOLERANCE_MM ||
          this.outerR[idx + 1] <= this.innerR[idx + 1] + SOLID_EPS
        : rTarget >= this.outerR[idx + 1] - RAPID_TOLERANCE_MM ||
          this.outerR[idx + 1] <= this.innerR[idx + 1] + SOLID_EPS;
      if (nextAir) return true;
    }

    if (idx - 1 >= 0 && Math.abs(tz - z0) <= RAPID_TOLERANCE_MM) {
      const prevAir = isID
        ? rTarget <= this.innerR[idx - 1] + RAPID_TOLERANCE_MM ||
          this.outerR[idx - 1] <= this.innerR[idx - 1] + SOLID_EPS
        : rTarget >= this.outerR[idx - 1] - RAPID_TOLERANCE_MM ||
          this.outerR[idx - 1] <= this.innerR[idx - 1] + SOLID_EPS;
      if (prevAir) return true;
    }

    return false;
  }

  stepSegment(
    seg: MotionSegment,
    tool: ToolDef,
    dryCutAllowed = false
  ): Diagnostic[] {
    if (seg.isMachineCoord === true) return [];

    const diagnostics: Diagnostic[] = [];
    const maxStepMm = Math.max(1e-3, Math.min(this.dz * 0.5, 0.2));
    const toolByte = tool.id & 0xff;
    const isRapid = seg.type === "rapid";
    const isCuttingMove = !isRapid;
    const pitchMm =
      seg.threadPitchMm !== undefined && seg.threadPitchMm > 0
        ? seg.threadPitchMm
        : 0;

    let rapidCrashDiag: Diagnostic | null = null;
    let spindleOffEmitted = false;
    let workholdingEmitted = false;
    let dryCutEmitted = false;

    const emitRapidCrash = (tx: number, tz: number): void => {
      if (rapidCrashDiag) return;
      rapidCrashDiag = {
        id: `lathe_CRASH_RAPID_IN_STOCK_${seg.index}_${++this.diagSeq}`,
        severity: "error",
        category: "crash",
        code: "CRASH_RAPID_IN_STOCK",
        lineNumber: seg.lineNumber,
        segmentIndex: seg.index,
        position: { x: tx, y: 0, z: tz },
        message: `G0 rapid move collided with stock at (X=${tx.toFixed(2)}, Z=${tz.toFixed(2)}).`,
      };
      diagnostics.push(rapidCrashDiag);
    };

    const recordCutDiagnostics = (tx: number, tz: number, isID: boolean, idx: number): void => {
      if (seg.spindleState === "off") {
        if (isID) this.innerCrash[idx] = 1;
        else this.outerCrash[idx] = 1;
        if (!spindleOffEmitted) {
          spindleOffEmitted = true;
          diagnostics.push({
            id: `lathe_CRASH_SPINDLE_OFF_CUT_${seg.index}_${++this.diagSeq}`,
            severity: "error",
            category: "crash",
            code: "CRASH_SPINDLE_OFF_CUT",
            lineNumber: seg.lineNumber,
            segmentIndex: seg.index,
            position: { x: tx, y: 0, z: tz },
            message: `Cutting move removed stock while spindle was OFF (M05).`,
          });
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
          id: `lathe_COOLANT_DRY_CUT_${seg.index}_${++this.diagSeq}`,
          severity: "warning",
          category: "coolant",
          code: "COOLANT_DRY_CUT",
          lineNumber: seg.lineNumber,
          segmentIndex: seg.index,
          position: { x: tx, y: 0, z: tz },
          message: `Cutting ${getMaterialLabel(this.stock.material)} with coolant OFF.`,
        });
      }
    };

    const isDrill =
      tool.type === "lathe_drill" ||
      tool.type === "drill" ||
      tool.type === "spot_drill";
    const isIDBore = tool.type === "lathe_id_bore";
    const isGroove = tool.type === "lathe_groove";

    const applyODSlice = (
      i: number,
      rProfile: number,
      tx: number,
      tz: number,
      allowRapidCheck: boolean
    ): void => {
      const curOuter = this.outerR[i];
      const curInner = this.innerR[i];
      if (curOuter <= curInner + SOLID_EPS) return;

      const clampedTarget = Math.max(curInner, rProfile);
      if (clampedTarget >= curOuter - 1e-6) return;

      if (isRapid) {
        if (!allowRapidCheck) return;
        const inRadialStock =
          curInner <= SOLID_EPS
            ? clampedTarget < curOuter - RAPID_TOLERANCE_MM
            : clampedTarget < curOuter - RAPID_TOLERANCE_MM &&
              clampedTarget > curInner + RAPID_TOLERANCE_MM;
        if (
          inRadialStock &&
          !this.isSkimmingAxialBoundary(i, tz, clampedTarget, false)
        ) {
          this.outerCrash[i] = 1;
          this.outerR[i] = clampedTarget;
          this.outerMachined[i] = 1;
          this.outerToolId[i] = toolByte;
          if (this.outerR[i] <= this.innerR[i] + SOLID_EPS) {
            this.outerR[i] = this.innerR[i];
            this.threadPitch[i] = 0;
          }
          emitRapidCrash(tx, tz);
        }
        return;
      }

      const removed = curOuter - clampedTarget;
      this.outerR[i] = clampedTarget;
      this.outerMachined[i] = 1;
      this.outerToolId[i] = toolByte;
      if (this.outerR[i] <= this.innerR[i] + SOLID_EPS) {
        this.outerR[i] = this.innerR[i];
        this.threadPitch[i] = 0;
      } else if (pitchMm > 0) {
        this.threadPitch[i] = pitchMm;
      } else {
        this.threadPitch[i] = 0;
      }

      if (removed > 1e-3) {
        recordCutDiagnostics(tx, tz, false, i);
      }
    };

    const applyIDSlice = (
      i: number,
      rProfile: number,
      tx: number,
      tz: number,
      allowRapidCheck: boolean
    ): void => {
      const curOuter = this.outerR[i];
      const curInner = this.innerR[i];
      if (curOuter <= curInner + SOLID_EPS) return;

      const clampedTarget = Math.min(curOuter, rProfile);
      if (clampedTarget <= curInner + 1e-6) return;

      if (isRapid) {
        if (!allowRapidCheck) return;
        const inRadialStock =
          clampedTarget > curInner + RAPID_TOLERANCE_MM &&
          clampedTarget < curOuter - RAPID_TOLERANCE_MM;
        if (
          inRadialStock &&
          !this.isSkimmingAxialBoundary(i, tz, clampedTarget, true)
        ) {
          this.innerCrash[i] = 1;
          this.innerR[i] = clampedTarget;
          this.innerMachined[i] = 1;
          this.innerToolId[i] = toolByte;
          if (this.innerR[i] >= this.outerR[i] - SOLID_EPS) {
            this.innerR[i] = this.outerR[i];
            this.threadPitch[i] = 0;
          }
          emitRapidCrash(tx, tz);
        }
        return;
      }

      const removed = clampedTarget - curInner;
      this.innerR[i] = clampedTarget;
      this.innerMachined[i] = 1;
      this.innerToolId[i] = toolByte;
      if (this.innerR[i] >= this.outerR[i] - SOLID_EPS) {
        this.innerR[i] = this.outerR[i];
        this.threadPitch[i] = 0;
      } else if (pitchMm > 0) {
        this.threadPitch[i] = pitchMm;
      }

      if (removed > 1e-3) {
        recordCutDiagnostics(tx, tz, true, i);
      }
    };

    const samplePoint = (tx: number, tz: number): void => {
      // Chuck jaw keep-out check
      if (
        this.workholding.latheChuckEnabled &&
        !workholdingEmitted &&
        tz < this.workholding.latheChuckZ &&
        tx <= this.initOuterR + 30
      ) {
        workholdingEmitted = true;
        diagnostics.push({
          id: `lathe_CRASH_WORKHOLDING_${seg.index}_${++this.diagSeq}`,
          severity: "error",
          category: "crash",
          code: "CRASH_WORKHOLDING",
          lineNumber: seg.lineNumber,
          segmentIndex: seg.index,
          position: { x: tx, y: 0, z: tz },
          message: `Tool ${tool.name} entered chuck jaw keep-out zone (Z < ${this.workholding.latheChuckZ.toFixed(2)} mm).`,
        });
      }

      if (isDrill) {
        if (Math.abs(tx) <= 0.1) {
          if (tz > this.zMax) return;
          const taperDeg =
            tool.taperAngleDeg ?? (tool.type === "spot_drill" ? 90 : 118);
          const tanHalf = Math.tan((taperDeg * Math.PI) / 360);
          const iStart = Math.max(0, Math.floor((tz - this.zMin) / this.dz));
          for (let i = iStart; i < this.slices; i++) {
            const z1 = this.zMin + (i + 1) * this.dz;
            const zc = z1 - 0.5 * this.dz;
            if (zc < tz - 1e-6) continue;
            if (this.outerR[i] <= this.innerR[i] + SOLID_EPS) continue;

            const zDelta = Math.max(0, zc - tz);
            const cutInnerR = Math.min(
              this.outerR[i],
              toolDrillRadius(tool, zDelta)
            );
            const curInner = this.innerR[i];
            if (cutInnerR <= curInner + 1e-4) continue;

            if (isRapid) {
              const axialDepthFromFace = z1 - tz;
              const conePenetration =
                tanHalf > 1e-6
                  ? (cutInnerR - curInner) / tanHalf
                  : axialDepthFromFace;
              const effPen = Math.min(axialDepthFromFace, conePenetration);
              if (effPen > RAPID_TOLERANCE_MM) {
                this.innerCrash[i] = 1;
                this.innerR[i] = cutInnerR;
                this.innerMachined[i] = 1;
                this.innerToolId[i] = toolByte;
                if (this.innerR[i] >= this.outerR[i] - SOLID_EPS) {
                  this.innerR[i] = this.outerR[i];
                  this.threadPitch[i] = 0;
                }
                emitRapidCrash(tx, tz);
              }
            } else {
              const removed = cutInnerR - curInner;
              this.innerR[i] = cutInnerR;
              this.innerMachined[i] = 1;
              this.innerToolId[i] = toolByte;
              if (this.innerR[i] >= this.outerR[i] - SOLID_EPS) {
                this.innerR[i] = this.outerR[i];
                this.threadPitch[i] = 0;
              }
              if (removed > 1e-3) {
                recordCutDiagnostics(tx, tz, true, i);
              }
            }
          }
        } else {
          const i = this.sliceIndexForZ(tz);
          if (i < 0) return;
          const rAbs = Math.abs(tx);
          if (isRapid) {
            const curOuter = this.outerR[i];
            const curInner = this.innerR[i];
            if (curOuter <= curInner + SOLID_EPS) return;
            const inRadial =
              curInner <= SOLID_EPS
                ? rAbs < curOuter - RAPID_TOLERANCE_MM
                : rAbs < curOuter - RAPID_TOLERANCE_MM &&
                  rAbs > curInner + RAPID_TOLERANCE_MM;
            if (
              inRadial &&
              !this.isSkimmingAxialBoundary(i, tz, rAbs, false)
            ) {
              this.outerCrash[i] = 1;
              emitRapidCrash(tx, tz);
            }
          }
        }
        return;
      }

      const rTarget = Math.max(0, tx);

      if (isIDBore) {
        const cr = Math.max(0, tool.cornerRadius);
        if (isRapid) {
          const i = this.sliceIndexForZ(tz);
          if (i >= 0) applyIDSlice(i, rTarget, tx, tz, true);
          return;
        }
        if (cr <= this.dz * 0.5) {
          const i = this.sliceIndexForZ(tz);
          if (i >= 0) applyIDSlice(i, rTarget, tx, tz, false);
        } else {
          const i0 = Math.max(0, Math.floor((tz - this.zMin) / this.dz));
          const i1 = Math.min(
            this.slices - 1,
            Math.floor((tz + cr - this.zMin) / this.dz)
          );
          const contactIdx = this.sliceIndexForZ(tz + cr);
          for (let i = i0; i <= i1; i++) {
            const zc = this.zMin + (i + 0.5) * this.dz;
            if (zc < tz - this.dz * 0.5 || zc > tz + cr + this.dz * 0.5) {
              continue;
            }
            if (i === contactIdx) {
              applyIDSlice(i, rTarget, tx, tz, false);
            } else {
              const dzNose = Math.max(-cr, Math.min(0, zc - (tz + cr)));
              const rProfile = Math.max(
                0,
                rTarget - cr + Math.sqrt(Math.max(0, cr * cr - dzNose * dzNose))
              );
              applyIDSlice(i, rProfile, tx, tz, false);
            }
          }
        }
        return;
      }

      if (isGroove) {
        const w =
          tool.grooveWidth !== undefined && tool.grooveWidth > 0
            ? tool.grooveWidth
            : Math.max(this.dz * 1.5, 2 * Math.max(0, tool.cornerRadius));
        if (isRapid) {
          const i = this.sliceIndexForZ(tz);
          if (i >= 0) applyODSlice(i, rTarget, tx, tz, true);
          return;
        }
        const i0 = Math.max(0, Math.floor((tz - this.zMin) / this.dz));
        const i1 = Math.min(
          this.slices - 1,
          Math.floor((tz + w - this.zMin) / this.dz)
        );
        for (let i = i0; i <= i1; i++) {
          const z0 = this.zMin + i * this.dz;
          const z1 = z0 + this.dz;
          if (z1 < tz - 1e-6 || z0 > tz + w + 1e-6) continue;
          applyODSlice(i, rTarget, tx, tz, false);
        }
        return;
      }

      // Default: lathe_od_turn, lathe_thread, or any other turning tool
      const cr = Math.max(0, tool.cornerRadius);
      if (isRapid) {
        const i = this.sliceIndexForZ(tz);
        if (i >= 0) applyODSlice(i, rTarget, tx, tz, true);
        return;
      }

      if (cr <= this.dz * 0.5) {
        const i = this.sliceIndexForZ(tz);
        if (i >= 0) applyODSlice(i, rTarget, tx, tz, false);
      } else {
        const i0 = Math.max(0, Math.floor((tz - this.zMin) / this.dz));
        const i1 = Math.min(
          this.slices - 1,
          Math.floor((tz + cr - this.zMin) / this.dz)
        );
        const contactIdx = this.sliceIndexForZ(tz + cr);
        for (let i = i0; i <= i1; i++) {
          const zc = this.zMin + (i + 0.5) * this.dz;
          if (zc < tz - this.dz * 0.5 || zc > tz + cr + this.dz * 0.5) {
            continue;
          }
          if (i === contactIdx) {
            applyODSlice(i, rTarget, tx, tz, false);
          } else {
            const dzNose = Math.max(-cr, Math.min(0, zc - (tz + cr)));
            const rProfile =
              rTarget + cr - Math.sqrt(Math.max(0, cr * cr - dzNose * dzNose));
            applyODSlice(i, rProfile, tx, tz, false);
          }
        }
      }
    };

    if (
      (seg.type === "cw_arc" || seg.type === "ccw_arc") &&
      seg.arcCenter !== undefined
    ) {
      // G18 plane: u = z, v = x
      const cz = seg.arcCenter.z;
      const cx = seg.arcCenter.x;
      const sz = seg.start.z;
      const sx = seg.start.x;
      const ez = seg.end.z;
      const ex = seg.end.x;

      const r1 = Math.hypot(sz - cz, sx - cx);
      const r2 = Math.hypot(ez - cz, ex - cx);
      const avgR = seg.arcRadius ?? (r1 + r2) * 0.5;
      const startAngle = Math.atan2(sx - cx, sz - cz);
      const endAngle = Math.atan2(ex - cx, ez - cz);
      const chord = Math.hypot(ez - sz, ex - sx);
      const flipHandedness = this.workholding.latheTurret === "front";
      const effectiveCCW = flipHandedness
        ? seg.type === "cw_arc"
        : seg.type === "ccw_arc";
      const sweep = resolveSweepAngle(startAngle, endAngle, chord, effectiveCCW);

      const arcLen = Math.abs(sweep) * avgR;
      const steps = Math.max(
        1,
        Math.ceil(arcLen / maxStepMm),
        Math.ceil(Math.abs(sweep) / MAX_ARC_STEP_RAD)
      );

      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const angle = startAngle + sweep * t;
        const r = r1 + (r2 - r1) * t;
        const pz = cz + r * Math.cos(angle);
        const px = cx + r * Math.sin(angle);
        samplePoint(px, pz);
      }
    } else {
      const dx = seg.end.x - seg.start.x;
      const dz = seg.end.z - seg.start.z;
      const dist = Math.hypot(dx, dz);
      const steps = Math.max(1, Math.ceil(dist / maxStepMm));

      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        samplePoint(seg.start.x + dx * t, seg.start.z + dz * t);
      }
    }

    return diagnostics;
  }

  private resolveAppearance(
    machined: number,
    crash: number,
    toolId: number,
    opts?: LatheMeshBuildOptions
  ): { r: number; g: number; b: number; machinedVal: number } {
    if (crash === 1) {
      return {
        r: CRASH_COLOR[0],
        g: CRASH_COLOR[1],
        b: CRASH_COLOR[2],
        machinedVal: -1,
      };
    }
    if (machined === 1) {
      if (opts?.colorByTool) {
        const custom = opts.toolColors?.[toolId];
        const col =
          custom ?? DEFAULT_TOOL_PALETTE[toolId % DEFAULT_TOOL_PALETTE.length];
        return { r: col[0], g: col[1], b: col[2], machinedVal: 1 };
      }
      const col = MATERIAL_MACHINED_COLORS[this.stock.material];
      return { r: col[0], g: col[1], b: col[2], machinedVal: 1 };
    }
    const col = MATERIAL_RAW_COLORS[this.stock.material];
    return { r: col[0], g: col[1], b: col[2], machinedVal: 0 };
  }

  buildMeshData(opts?: LatheMeshBuildOptions): StockMeshBuffers {
    const cutaway = opts?.cutaway ?? "none";
    const colorByTool = Boolean(opts?.colorByTool);
    const rawCol = MATERIAL_RAW_COLORS[this.stock.material];

    // Volume calculation
    const initArea =
      this.initOuterR * this.initOuterR - this.initInnerR * this.initInnerR;
    let remAreaSum = 0;
    for (let i = 0; i < this.slices; i++) {
      const oR = this.outerR[i];
      const iR = this.innerR[i];
      if (oR > iR + SOLID_EPS) {
        remAreaSum += oR * oR - iR * iR;
      }
    }
    const totalInitArea = this.slices * initArea;
    const removedVolumeRatio =
      totalInitArea > 0
        ? Math.max(0, Math.min(1, 1 - remAreaSum / totalInitArea))
        : 0;

    // Angular range for cutaway mode
    let thetaStart = 0;
    let segCount = RADIAL_SEGMENTS; // 72
    if (cutaway === "quarter") {
      thetaStart = Math.PI * 0.5;
      segCount = (RADIAL_SEGMENTS * 3) / 4; // 54 (270 deg solid, 90 deg cut)
    } else if (cutaway === "half") {
      thetaStart = Math.PI;
      segCount = RADIAL_SEGMENTS / 2; // 36 (180 deg solid, 180 deg cut)
    }
    const dTheta = (2 * Math.PI) / RADIAL_SEGMENTS;
    const cosT = new Float64Array(segCount + 1);
    const sinT = new Float64Array(segCount + 1);
    for (let s = 0; s <= segCount; s++) {
      const theta = thetaStart + s * dTheta;
      cosT[s] = Math.cos(theta);
      sinT[s] = Math.sin(theta);
    }

    const builder = new RevolveMeshBuilder();
    const slopeStepThresh = Math.max(0.5, 2.5 * this.dz);

    const emitAnnularWall = (
      z: number,
      rIn: number,
      rOut: number,
      facePlusZ: boolean,
      r: number,
      g: number,
      b: number,
      machinedVal: number
    ): void => {
      if (rOut <= rIn + SOLID_EPS) return;
      const nz = facePlusZ ? 1 : -1;
      const isSolidCenter = rIn <= SOLID_EPS;
      for (let s = 0; s < segCount; s++) {
        const c0 = cosT[s];
        const s0 = sinT[s];
        const c1 = cosT[s + 1];
        const s1 = sinT[s + 1];

        const ox0 = rOut * c0;
        const oy0 = rOut * s0;
        const ox1 = rOut * c1;
        const oy1 = rOut * s1;

        if (isSolidCenter) {
          if (facePlusZ) {
            builder.pushFlatTri(
              0, 0, z,
              ox0, oy0, z,
              ox1, oy1, z,
              0, 0, nz,
              r, g, b,
              machinedVal,
              0
            );
          } else {
            builder.pushFlatTri(
              0, 0, z,
              ox1, oy1, z,
              ox0, oy0, z,
              0, 0, nz,
              r, g, b,
              machinedVal,
              0
            );
          }
        } else {
          builder.pushFlatQuad(
            rIn * c0, rIn * s0, z,
            ox0, oy0, z,
            ox1, oy1, z,
            rIn * c1, rIn * s1, z,
            0, 0, nz,
            r, g, b,
            machinedVal,
            0,
            !facePlusZ
          );
        }
      }
    };

    const emitRevolvedBand = (
      z0: number,
      z1: number,
      r0: number,
      r1: number,
      isInner: boolean,
      r: number,
      g: number,
      b: number,
      machinedVal: number,
      threadVal: number
    ): void => {
      const dzBand = z1 - z0;
      if (dzBand <= 0) return;
      if (r0 <= SOLID_EPS && r1 <= SOLID_EPS) return;

      const dr = r1 - r0;
      const nLen = Math.hypot(dzBand, dr);
      if (nLen <= 1e-12) return;
      const radialSign = isInner ? -1 : 1;
      const nrScale = (radialSign * dzBand) / nLen;
      const nz = (radialSign * -dr) / nLen;

      for (let s = 0; s < segCount; s++) {
        const c0 = cosT[s];
        const s0 = sinT[s];
        const c1 = cosT[s + 1];
        const s1 = sinT[s + 1];

        const nx0 = nrScale * c0;
        const ny0 = nrScale * s0;
        const nx1 = nrScale * c1;
        const ny1 = nrScale * s1;

        if (r0 <= SOLID_EPS) {
          // Taper starts from center apex at z0 -> single non-degenerate tri
          if (isInner) {
            builder.pushSmoothTri(
              0, 0, z0, nx0, ny0, nz,
              r1 * c0, r1 * s0, z1, nx0, ny0, nz,
              r1 * c1, r1 * s1, z1, nx1, ny1, nz,
              r, g, b, machinedVal, threadVal
            );
          } else {
            builder.pushSmoothTri(
              0, 0, z0, nx0, ny0, nz,
              r1 * c1, r1 * s1, z1, nx1, ny1, nz,
              r1 * c0, r1 * s0, z1, nx0, ny0, nz,
              r, g, b, machinedVal, threadVal
            );
          }
        } else if (r1 <= SOLID_EPS) {
          // Taper ends at center apex at z1 -> single non-degenerate tri
          if (isInner) {
            builder.pushSmoothTri(
              r0 * c0, r0 * s0, z0, nx0, ny0, nz,
              0, 0, z1, nx0, ny0, nz,
              r0 * c1, r0 * s1, z0, nx1, ny1, nz,
              r, g, b, machinedVal, threadVal
            );
          } else {
            builder.pushSmoothTri(
              r0 * c0, r0 * s0, z0, nx0, ny0, nz,
              r0 * c1, r0 * s1, z0, nx1, ny1, nz,
              0, 0, z1, nx0, ny0, nz,
              r, g, b, machinedVal, threadVal
            );
          }
        } else {
          builder.pushSmoothQuad(
            r0 * c0, r0 * s0, z0,
            r0 * c1, r0 * s1, z0,
            r1 * c1, r1 * s1, z1,
            r1 * c0, r1 * s0, z1,
            nx0, ny0, nz,
            nx1, ny1, nz,
            r, g, b,
            machinedVal,
            threadVal,
            isInner
          );
        }
      }
    };

    const emitCutawayPlanes = (
      z0: number,
      z1: number,
      rIn0: number,
      rOut0: number,
      rIn1: number,
      rOut1: number
    ): void => {
      if (cutaway === "none") return;

      // Plane at thetaStart: outward normal (+sin, -cos, 0)
      const cStart = cosT[0];
      const sStart = sinT[0];
      builder.pushFlatQuad(
        rIn0 * cStart, rIn0 * sStart, z0,
        rOut0 * cStart, rOut0 * sStart, z0,
        rOut1 * cStart, rOut1 * sStart, z1,
        rIn1 * cStart, rIn1 * sStart, z1,
        sStart, -cStart, 0,
        rawCol[0], rawCol[1], rawCol[2],
        0,
        0,
        false
      );

      // Plane at thetaEnd: outward normal (-sin, +cos, 0)
      const cEnd = cosT[segCount];
      const sEnd = sinT[segCount];
      builder.pushFlatQuad(
        rIn0 * cEnd, rIn0 * sEnd, z0,
        rIn1 * cEnd, rIn1 * sEnd, z1,
        rOut1 * cEnd, rOut1 * sEnd, z1,
        rOut0 * cEnd, rOut0 * sEnd, z0,
        -sEnd, cEnd, 0,
        rawCol[0], rawCol[1], rawCol[2],
        0,
        0,
        false
      );
    };

    // Group contiguous solid slices into spans [iStart, iEnd]
    let cursor = 0;
    while (cursor < this.slices) {
      if (this.outerR[cursor] <= this.innerR[cursor] + SOLID_EPS) {
        cursor++;
        continue;
      }
      const iStart = cursor;
      while (
        cursor < this.slices &&
        this.outerR[cursor] > this.innerR[cursor] + SOLID_EPS
      ) {
        cursor++;
      }
      const iEnd = cursor - 1;

      // Rear cap of this solid span (at z0 = zMin + iStart * dz, facing -Z)
      const rearApp = this.resolveAppearance(
        this.outerMachined[iStart],
        this.outerCrash[iStart],
        this.outerToolId[iStart],
        opts
      );
      emitAnnularWall(
        this.zMin + iStart * this.dz,
        this.innerR[iStart],
        this.outerR[iStart],
        false,
        rearApp.r,
        rearApp.g,
        rearApp.b,
        rearApp.machinedVal
      );

      // Walk merged constant runs + smooth transition frusta across [iStart, iEnd]
      let a = iStart;
      while (a <= iEnd) {
        let b = a;
        while (
          b < iEnd &&
          Math.abs(this.outerR[b + 1] - this.outerR[a]) <= MERGE_EPS &&
          Math.abs(this.innerR[b + 1] - this.innerR[a]) <= MERGE_EPS &&
          this.outerMachined[b + 1] === this.outerMachined[a] &&
          this.innerMachined[b + 1] === this.innerMachined[a] &&
          this.outerCrash[b + 1] === this.outerCrash[a] &&
          this.innerCrash[b + 1] === this.innerCrash[a] &&
          Math.abs(this.threadPitch[b + 1] - this.threadPitch[a]) <= MERGE_EPS &&
          (!colorByTool ||
            (this.outerToolId[b + 1] === this.outerToolId[a] &&
              this.innerToolId[b + 1] === this.innerToolId[a]))
        ) {
          b++;
        }

        const z0 = this.zMin + a * this.dz;
        const z1 = this.zMin + (b + 1) * this.dz;
        const rOut0 = this.outerR[a];
        const rIn0 = this.innerR[a];
        let rOut1 = this.outerR[b];
        let rIn1 = this.innerR[b];

        if (a === b && b < iEnd) {
          const candOut =
            Math.abs(this.outerR[b + 1] - rOut0) <= slopeStepThresh
              ? this.outerR[b + 1]
              : rOut0;
          const candIn =
            Math.abs(this.innerR[b + 1] - rIn0) <= slopeStepThresh
              ? this.innerR[b + 1]
              : rIn0;
          if (candOut > candIn + SOLID_EPS) {
            rOut1 = candOut;
            rIn1 = candIn;
          }
        }

        const outApp = this.resolveAppearance(
          this.outerMachined[a],
          this.outerCrash[a],
          this.outerToolId[a],
          opts
        );
        emitRevolvedBand(
          z0,
          z1,
          rOut0,
          rOut1,
          false,
          outApp.r,
          outApp.g,
          outApp.b,
          outApp.machinedVal,
          this.threadPitch[a]
        );

        if (rIn0 > SOLID_EPS || rIn1 > SOLID_EPS) {
          const inApp = this.resolveAppearance(
            this.innerMachined[a],
            this.innerCrash[a],
            this.innerToolId[a],
            opts
          );
          emitRevolvedBand(
            z0,
            z1,
            rIn0,
            rIn1,
            true,
            inApp.r,
            inApp.g,
            inApp.b,
            inApp.machinedVal,
            this.threadPitch[a]
          );
        }

        emitCutawayPlanes(z0, z1, rIn0, rOut0, rIn1, rOut1);

        // Emit crisp step walls if next slice inside this span has a radial discontinuity
        if (b < iEnd) {
          const nextOut = this.outerR[b + 1];
          const nextIn = this.innerR[b + 1];

          if (Math.abs(rOut1 - nextOut) > MERGE_EPS) {
            const stepPlusZ = rOut1 > nextOut;
            const appIdx = stepPlusZ ? b + 1 : b;
            const stepApp = this.resolveAppearance(
              this.outerMachined[appIdx],
              this.outerCrash[appIdx],
              this.outerToolId[appIdx],
              opts
            );
            emitAnnularWall(
              z1,
              Math.min(rOut1, nextOut),
              Math.max(rOut1, nextOut),
              stepPlusZ,
              stepApp.r,
              stepApp.g,
              stepApp.b,
              stepApp.machinedVal
            );
          }

          if (Math.abs(rIn1 - nextIn) > MERGE_EPS) {
            const stepPlusZ = nextIn > rIn1;
            const appIdx = stepPlusZ ? b + 1 : b;
            const stepApp = this.resolveAppearance(
              this.innerMachined[appIdx],
              this.innerCrash[appIdx],
              this.innerToolId[appIdx],
              opts
            );
            emitAnnularWall(
              z1,
              Math.min(rIn1, nextIn),
              Math.max(rIn1, nextIn),
              stepPlusZ,
              stepApp.r,
              stepApp.g,
              stepApp.b,
              stepApp.machinedVal
            );
          }
        }

        a = b + 1;
      }

      // Front cap of this solid span (at z1 = zMin + (iEnd + 1) * dz, facing +Z)
      const frontApp = this.resolveAppearance(
        this.outerMachined[iEnd],
        this.outerCrash[iEnd],
        this.outerToolId[iEnd],
        opts
      );
      emitAnnularWall(
        this.zMin + (iEnd + 1) * this.dz,
        this.innerR[iEnd],
        this.outerR[iEnd],
        true,
        frontApp.r,
        frontApp.g,
        frontApp.b,
        frontApp.machinedVal
      );
    }

    return builder.finish(removedVolumeRatio);
  }
}
