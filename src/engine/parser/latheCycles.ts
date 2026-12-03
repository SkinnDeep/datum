import { DEFAULT_HAAS_CYCLE_DELTA_MM, getDialect, HAAS_AXIAL_LATHE_CYCLES } from "../dialects";
import type { ModalState, MotionType, Vec3 } from "../types";
import { computeArcGeometry } from "./arcs";
import type { CycleContext } from "./interpreter";
import type { GCodeWord, TokenizedBlock } from "./tokenizer";

const RAPID_RATE_MM_PER_MIN = 15000;
const MM_PER_INCH = 25.4;
const DEFAULT_RETRACT_MM = 1.0;
const DEFAULT_DOC_MM = 1.0;
const EPS = 1e-6;

const SYSTEM_A_BOX_CODES = new Set([90, 92, 94]);
const PROFILE_CYCLE_CODES = new Set([70, 71, 72]);
const GROOVE_THREAD_CODES = new Set([74, 75, 76]);
const MOTION_CANCEL_CODES = new Set([0, 1, 2, 3, 80]);
const NON_CYCLE_OVERRIDE_CODES = new Set([28, 30, 53]);

interface Pt2 {
  x: number;
  z: number;
}

interface ProfileStep {
  lineNumber: number;
  type: MotionType;
  start: Pt2;
  end: Pt2;
  arcCenter?: Vec3;
  arcRadius?: number;
  arcLength?: number;
  feedMmPerMin?: number;
  sampled: Pt2[];
}

interface LatheModalBoxState {
  code: "G90" | "G92" | "G94";
  targetX: number;
  targetZ: number;
  rTaper: number;
  pitchMm: number;
}

const latheBoxStateMap = new WeakMap<ModalState, LatheModalBoxState>();

interface HaasAxialCycle {
  code: number;
  rPlane: number;
  depth: number;
  dwell: number;
  peck?: { first: number; reduction: number; minimum: number };
}

const haasAxialState = new WeakMap<ModalState, HaasAxialCycle>();

function getWordEntry(
  block: TokenizedBlock,
  letter: string
): GCodeWord | undefined {
  return block.words.find((w) => w.letter === letter);
}

function getWord(block: TokenizedBlock, letter: string): number | undefined {
  return block.words.find((w) => w.letter === letter)?.value;
}

function getGCodes(block: TokenizedBlock): number[] {
  const codes: number[] = [];
  for (const w of block.words) {
    if (w.letter === "G") codes.push(Math.round(w.value * 10) / 10);
  }
  return codes;
}

function findNextNonEmptyBlock(
  blocks: TokenizedBlock[],
  afterIndex: number
): { block: TokenizedBlock; extraOffset: number } | null {
  for (let j = afterIndex + 1; j < blocks.length; j++) {
    const b = blocks[j];
    if (b.isEmpty || b.isPercent) continue;
    return { block: b, extraOffset: j - afterIndex };
  }
  return null;
}

function getUnitScale(modal: ModalState): number {
  return modal.units === "in" ? MM_PER_INCH : 1;
}

function getXScale(modal: ModalState): number {
  return modal.latheDiameterMode ? 0.5 : 1;
}

function getWorkOffset(ctx: CycleContext): Vec3 {
  return ctx.opts.workOffsets[ctx.modal.workOffset] ?? { x: 0, y: 0, z: 0 };
}

function getEffectiveFeedMmPerMin(
  modal: ModalState,
  overrideFeedWordMm?: number
): number {
  const feedWord =
    overrideFeedWordMm !== undefined ? overrideFeedWordMm : modal.feedRate;
  if (feedWord <= 0) return 0;
  return modal.feedMode === "per_rev" ? feedWord * modal.spindleRpm : feedWord;
}

function applyBlockFeedUpdate(ctx: CycleContext, block: TokenizedBlock): void {
  const fWord = getWord(block, "F");
  if (fWord !== undefined) {
    ctx.modal.rawFeedWord = fWord;
    ctx.modal.feedRate = fWord * getUnitScale(ctx.modal);
  }
}

function checkFeedAndSpindle(
  ctx: CycleContext,
  lineNumber: number,
  tag: string,
  feedMmPerMin: number
): void {
  if (feedMmPerMin <= 0) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "PROCESS_MISSING_FEED",
      lineNumber,
      `Lathe cycle ${tag} commanded with zero feedrate (missing F word or spindle RPM).`,
      { position: { ...ctx.currentPos } }
    );
  }
  if (ctx.modal.spindleRpm <= 0 || ctx.modal.spindleState === "off") {
    ctx.addDiagnostic(
      "warning",
      "syntax",
      "PROCESS_MISSING_SPINDLE",
      lineNumber,
      `Lathe cycle ${tag} commanded before spindle speed (S#) and spindle start (M3/M4).`,
      { position: { ...ctx.currentPos } }
    );
  }
}

/**
 * Parses Fanuc integer micron words (0.001 mm / 0.0001 in) vs explicit decimal words.
 */
function parseFanucMicronOrUnit(
  word: GCodeWord | undefined,
  modal: ModalState,
  allowSmallUnitFallback: boolean
): number {
  if (!word) return 0;
  const val = Math.abs(word.value);
  if (val <= 0) return 0;
  const unitScale = getUnitScale(modal);
  if (word.rawValue.includes(".")) {
    return val * unitScale;
  }
  if (allowSmallUnitFallback && val < 25) {
    return val * unitScale;
  }
  return modal.units === "in" ? val * 0.0001 * MM_PER_INCH : val * 0.001;
}

function emitLatheMove(
  ctx: CycleContext,
  lineNumber: number,
  type: "rapid" | "linear" | "dwell",
  toX: number,
  toZ: number,
  cycleTag: string,
  extra?: {
    feedMmPerMin?: number;
    threadPitchMm?: number;
    spindleRpm?: number;
    spindleState?: ModalState["spindleState"];
    dwellSec?: number;
  }
): void {
  const from = { ...ctx.currentPos };
  const to: Vec3 = { x: toX, y: from.y, z: toZ };
  const dist = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  if (dist <= 1e-7 && !extra?.dwellSec) return;

  const modal = ctx.modal;
  const feed = extra?.feedMmPerMin ?? getEffectiveFeedMmPerMin(modal);
  const rate = type === "rapid" ? RAPID_RATE_MM_PER_MIN : feed;
  const durationSec = (rate > 0 ? (dist / rate) * 60 : 0) + (extra?.dwellSec ?? 0);

  ctx.emitSegment({
    lineNumber,
    type,
    start: from,
    end: to,
    plane: "G18",
    toolNumber: modal.toolNumber,
    hOffset: modal.hOffset,
    dOffset: modal.dOffset,
    cutterComp: "off",
    sourceCutterComp: "off",
    feedMmPerMin: type === "rapid" ? modal.feedRate : feed,
    spindleRpm: extra?.spindleRpm ?? modal.spindleRpm,
    spindleState: extra?.spindleState ?? modal.spindleState,
    coolant: modal.coolant,
    workOffset: modal.workOffset,
    durationSec,
    cycleTag,
    ...(extra?.threadPitchMm !== undefined
      ? { threadPitchMm: extra.threadPitchMm }
      : {}),
  });

  ctx.currentPos.x = to.x;
  ctx.currentPos.z = to.z;
}

function emitLatheArc(
  ctx: CycleContext,
  lineNumber: number,
  type: "cw_arc" | "ccw_arc",
  to: Pt2,
  center: Vec3,
  radius: number,
  arcLength: number,
  cycleTag: string,
  feedMmPerMin: number,
  spindleRpm = ctx.modal.spindleRpm
): void {
  const from = { ...ctx.currentPos };
  const dest: Vec3 = { x: to.x, y: from.y, z: to.z };
  const modal = ctx.modal;
  const durationSec = feedMmPerMin > 0 ? (arcLength / feedMmPerMin) * 60 : 0;

  ctx.emitSegment({
    lineNumber,
    type,
    start: from,
    end: dest,
    arcCenter: { ...center },
    arcRadius: radius,
    plane: "G18",
    toolNumber: modal.toolNumber,
    hOffset: modal.hOffset,
    dOffset: modal.dOffset,
    cutterComp: "off",
    sourceCutterComp: "off",
    feedMmPerMin,
    spindleRpm,
    spindleState: modal.spindleState,
    coolant: modal.coolant,
    workOffset: modal.workOffset,
    durationSec,
    cycleTag,
  });

  ctx.currentPos.x = dest.x;
  ctx.currentPos.z = dest.z;
}

/* ============================================================================
 * System A Single-Pass Box Cycles (G90 / G92 / G94)
 * ========================================================================== */

function resolveThreadPitchMm(
  block: TokenizedBlock,
  modal: ModalState,
  prevPitch?: number
): number {
  const unitScale = getUnitScale(modal);
  const fWord = getWord(block, "F");
  if (fWord !== undefined && fWord > 0) return fWord * unitScale;
  const eWord = getWord(block, "E");
  if (eWord !== undefined && eWord > 0) return eWord * unitScale;
  return prevPitch ?? 0;
}

function executeSystemABoxPass(
  ctx: CycleContext,
  block: TokenizedBlock,
  freshCode: "G90" | "G92" | "G94" | null
): void {
  const { modal } = ctx;
  const unitScale = getUnitScale(modal);
  const xScale = getXScale(modal);
  const offset = getWorkOffset(ctx);
  const prev = latheBoxStateMap.get(modal);
  const code = freshCode ?? prev!.code;

  const startX = ctx.currentPos.x;
  const startZ = ctx.currentPos.z;

  const xWord = getWord(block, "X");
  const uWord = getWord(block, "U");
  const zWord = getWord(block, "Z");
  const wWord = getWord(block, "W");
  const rWord = getWord(block, "R");

  let targetX = prev ? prev.targetX : startX;
  if (xWord !== undefined) targetX = offset.x + xWord * unitScale * xScale;
  else if (uWord !== undefined) targetX = startX + uWord * unitScale * xScale;

  let targetZ = prev ? prev.targetZ : startZ;
  if (zWord !== undefined) targetZ = offset.z + zWord * unitScale;
  else if (wWord !== undefined) targetZ = startZ + wWord * unitScale;

  const rTaper =
    rWord !== undefined
      ? rWord * unitScale
      : freshCode !== null
        ? 0
        : (prev?.rTaper ?? 0);

  const pitchMm =
    code === "G92"
      ? resolveThreadPitchMm(block, modal, freshCode ? undefined : prev?.pitchMm)
      : 0;

  const state: LatheModalBoxState = {
    code,
    targetX,
    targetZ,
    rTaper,
    pitchMm,
  };
  latheBoxStateMap.set(modal, state);
  modal.cannedCycle = code;

  if (code === "G90") {
    const feed = getEffectiveFeedMmPerMin(modal);
    checkFeedAndSpindle(ctx, block.lineNumber, "G90", feed);
    emitLatheMove(ctx, block.lineNumber, "rapid", targetX + rTaper, startZ, "G90");
    emitLatheMove(ctx, block.lineNumber, "linear", targetX, targetZ, "G90", {
      feedMmPerMin: feed,
    });
    emitLatheMove(ctx, block.lineNumber, "linear", startX, targetZ, "G90", {
      feedMmPerMin: feed,
    });
    emitLatheMove(ctx, block.lineNumber, "rapid", startX, startZ, "G90");
    return;
  }

  if (code === "G94") {
    const feed = getEffectiveFeedMmPerMin(modal);
    checkFeedAndSpindle(ctx, block.lineNumber, "G94", feed);
    emitLatheMove(ctx, block.lineNumber, "rapid", startX, targetZ + rTaper, "G94");
    emitLatheMove(ctx, block.lineNumber, "linear", targetX, targetZ, "G94", {
      feedMmPerMin: feed,
    });
    emitLatheMove(ctx, block.lineNumber, "linear", targetX, startZ, "G94", {
      feedMmPerMin: feed,
    });
    emitLatheMove(ctx, block.lineNumber, "rapid", startX, startZ, "G94");
    return;
  }

  // G92 single-pass threading
  const effRpm = modal.spindleRpm > 0 ? modal.spindleRpm : 1000;
  const threadFeed = pitchMm * effRpm;
  checkFeedAndSpindle(ctx, block.lineNumber, "G92", threadFeed);
  emitLatheMove(ctx, block.lineNumber, "rapid", targetX + rTaper, startZ, "G92");
  emitLatheMove(ctx, block.lineNumber, "linear", targetX, targetZ, "G92", {
    feedMmPerMin: threadFeed,
    ...(pitchMm > 0 ? { threadPitchMm: pitchMm } : {}),
  });
  emitLatheMove(ctx, block.lineNumber, "rapid", startX, targetZ, "G92");
  emitLatheMove(ctx, block.lineNumber, "rapid", startX, startZ, "G92");
}

/* ============================================================================
 * Profile Extraction & Parsing (G70 / G71 / G72)
 * ========================================================================== */

interface ProfileLookupResult {
  profileBlocks: TokenizedBlock[];
  pIdxInBlocks: number;
  qIdxInBlocks: number;
  isMainInline: boolean;
}

function lookupProfileBlocks(
  ctx: CycleContext,
  block: TokenizedBlock,
  tag: string
): ProfileLookupResult | null {
  const pWord = getWord(block, "P");
  const qWord = getWord(block, "Q");

  if (pWord !== undefined && qWord !== undefined) {
    const pNum = Math.trunc(pWord);
    const qNum = Math.trunc(qWord);
    const pIdx = ctx.blocks.findIndex((b) => b.blockNumber === pNum);
    let qIdx = -1;
    if (pIdx >= 0) {
      for (let j = pIdx; j < ctx.blocks.length; j++) {
        if (ctx.blocks[j].blockNumber === qNum) {
          qIdx = j;
          break;
        }
      }
    }
    if (pIdx < 0 || qIdx < pIdx) {
      ctx.addDiagnostic(
        "error",
        "syntax",
        "SYNTAX_INVALID_CYCLE",
        block.lineNumber,
        `${tag} profile block range N${pNum}..N${qNum} not found.`
      );
      return null;
    }
    return {
      profileBlocks: ctx.blocks.slice(pIdx, qIdx + 1),
      pIdxInBlocks: pIdx,
      qIdxInBlocks: qIdx,
      isMainInline: true,
    };
  }

  // LinuxCNC G71 Q# / G70 Q# referencing O### sub
  if (pWord === undefined && qWord !== undefined) {
    const oNum = Math.trunc(qWord);
    const sub = ctx.subprogramTable.linuxCncSubs.get(oNum);
    if (sub) {
      return {
        profileBlocks: ctx.rawBlocks.slice(sub.startIndex, sub.endIndex + 1),
        pIdxInBlocks: -1,
        qIdxInBlocks: -1,
        isMainInline: false,
      };
    }
  }

  ctx.addDiagnostic(
    "error",
    "syntax",
    "SYNTAX_INVALID_CYCLE",
    block.lineNumber,
    `${tag} requires valid P/Q sequence block numbers (or LinuxCNC Q# O-subroutine).`
  );
  return null;
}

function blocksBetweenAreTrivial(
  blocks: TokenizedBlock[],
  fromIdx: number,
  toIdx: number
): boolean {
  for (let i = fromIdx; i < toIdx; i++) {
    const b = blocks[i];
    if (!b.isEmpty && !b.isPercent && b.words.length > 0) {
      return false;
    }
  }
  return true;
}

function parseProfileGeometry(
  ctx: CycleContext,
  profileBlocks: TokenizedBlock[],
  startPos: Pt2,
  fallbackFeedMmPerMin: number
): { steps: ProfileStep[]; contour: Pt2[] } {
  const { modal, opts } = ctx;
  const dialect = getDialect(opts.dialect);
  const unitScale = getUnitScale(modal);
  const xScale = getXScale(modal);
  const offset = getWorkOffset(ctx);

  let motion: MotionType = "rapid";
  let curX = startPos.x;
  let curZ = startPos.z;
  let activeFeedWord = modal.feedRate;

  const steps: ProfileStep[] = [];
  const contour: Pt2[] = [];

  for (const blk of profileBlocks) {
    if (blk.isEmpty || blk.isPercent) continue;

    for (const g of getGCodes(blk)) {
      if (g === 0) motion = "rapid";
      else if (g === 1) motion = "linear";
      else if (g === 2) motion = "cw_arc";
      else if (g === 3) motion = "ccw_arc";
    }

    const fWord = getWord(blk, "F");
    if (fWord !== undefined && fWord > 0) {
      activeFeedWord = fWord * unitScale;
    }
    const stepFeed =
      activeFeedWord > 0
        ? getEffectiveFeedMmPerMin(modal, activeFeedWord)
        : fallbackFeedMmPerMin;

    const xWord = getWord(blk, "X");
    const uWord = getWord(blk, "U");
    const zWord = getWord(blk, "Z");
    const wWord = getWord(blk, "W");
    const iWord = getWord(blk, "I");
    const kWord = getWord(blk, "K");
    const rWord = getWord(blk, "R") ?? blk.crRadius;

    const hasAxes =
      xWord !== undefined ||
      uWord !== undefined ||
      zWord !== undefined ||
      wWord !== undefined;
    const isArc = motion === "cw_arc" || motion === "ccw_arc";
    if (
      !hasAxes &&
      !(isArc && (iWord !== undefined || kWord !== undefined || rWord !== undefined))
    ) {
      continue;
    }

    const isAbs = dialect.latheSystemA || modal.distanceMode === "abs";
    let nextX = curX;
    if (xWord !== undefined) {
      nextX = isAbs
        ? offset.x + xWord * unitScale * xScale
        : curX + xWord * unitScale * xScale;
    }
    if (uWord !== undefined) nextX += uWord * unitScale * xScale;

    let nextZ = curZ;
    if (zWord !== undefined) {
      nextZ = isAbs ? offset.z + zWord * unitScale : curZ + zWord * unitScale;
    }
    if (wWord !== undefined) nextZ += wWord * unitScale;

    if (isArc) {
      const arc = computeArcGeometry({
        plane: "G18",
        isClockwise: motion === "cw_arc",
        flipHandedness: opts.latheTurret === "front",
        start: { x: curX, y: 0, z: curZ },
        end: { x: nextX, y: 0, z: nextZ },
        i: iWord !== undefined ? iWord * unitScale : undefined,
        k: kWord !== undefined ? kWord * unitScale : undefined,
        radius: rWord !== undefined ? rWord * unitScale : undefined,
        arcDistanceMode: modal.arcDistanceMode,
        lineNumber: blk.lineNumber,
      });

      for (const ad of arc.diagnostics) {
        ctx.addDiagnostic(
          ad.severity,
          ad.category,
          ad.code,
          ad.lineNumber,
          ad.message,
          { position: ad.position }
        );
      }

      const sampled: Pt2[] = [{ x: curX, z: curZ }];
      const numSamples = Math.max(
        8,
        Math.ceil(Math.abs(arc.sweepAngle) / 0.05)
      );
      if (arc.radius > 1e-6 && Math.abs(arc.sweepAngle) > 1e-6) {
        for (let s = 1; s < numSamples; s++) {
          const theta = arc.startAngle + (arc.sweepAngle * s) / numSamples;
          sampled.push({
            z: arc.center.z + arc.radius * Math.cos(theta),
            x: arc.center.x + arc.radius * Math.sin(theta),
          });
        }
      }
      sampled.push({ x: nextX, z: nextZ });

      steps.push({
        lineNumber: blk.lineNumber,
        type: motion,
        start: { x: curX, z: curZ },
        end: { x: nextX, z: nextZ },
        arcCenter: arc.center,
        arcRadius: arc.radius,
        arcLength: arc.arcLength,
        feedMmPerMin: stepFeed,
        sampled,
      });

      // Build roughing contour starting from N(P) endpoint (steps[0].end), not startPos
      if (contour.length === 0) {
        if (steps.length === 1) contour.push({ x: nextX, z: nextZ });
        else contour.push(...sampled);
      } else {
        for (let s = 1; s < sampled.length; s++) contour.push(sampled[s]);
      }
    } else {
      steps.push({
        lineNumber: blk.lineNumber,
        type: motion,
        start: { x: curX, z: curZ },
        end: { x: nextX, z: nextZ },
        feedMmPerMin: stepFeed,
        sampled: [
          { x: curX, z: curZ },
          { x: nextX, z: nextZ },
        ],
      });
      contour.push({ x: nextX, z: nextZ });
    }

    curX = nextX;
    curZ = nextZ;
  }

  return { steps, contour };
}

/* ============================================================================
 * 1D Scanline Interval Slicer (Shared by G71 Roughing & G72 Face Roughing)
 *
 * Works in generalized (axisAlongCut, axisStep) coordinates:
 *  - For G71: axisAlongCut = z, axisStep = x
 *  - For G72: axisAlongCut = x, axisStep = z
 * ========================================================================== */

interface Poly2 {
  along: number;
  step: number;
}

interface CutInterval {
  enter: number;
  stop: number;
}

function evalBoundaryStepAtAlong(
  poly: Poly2[],
  alongVal: number,
  cutDirStep: number
): number | null {
  // cutDirStep < 0 (OD / front-to-back): material is below boundary => take MAX step
  // cutDirStep > 0 (ID): material is above boundary => take MIN step
  let extreme: number | null = null;
  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const da = b.along - a.along;
    if (Math.abs(da) < 1e-8) {
      if (Math.abs(alongVal - a.along) < 1e-6) {
        const cand = cutDirStep < 0 ? Math.max(a.step, b.step) : Math.min(a.step, b.step);
        if (
          extreme === null ||
          (cutDirStep < 0 ? cand > extreme : cand < extreme)
        ) {
          extreme = cand;
        }
      }
      continue;
    }
    const minA = Math.min(a.along, b.along);
    const maxA = Math.max(a.along, b.along);
    if (alongVal >= minA - 1e-7 && alongVal <= maxA + 1e-7) {
      const t = Math.max(0, Math.min(1, (alongVal - a.along) / da));
      const s = a.step + t * (b.step - a.step);
      if (extreme === null || (cutDirStep < 0 ? s > extreme : s < extreme)) {
        extreme = s;
      }
    }
  }
  return extreme;
}

function sliceIntervalsAtLevel(
  poly: Poly2[],
  levelStep: number,
  startAlong: number,
  cutDirAlong: number,
  cutDirStep: number,
  alongFinishClearance: number
): CutInterval[] {
  const breakpoints: number[] = [startAlong];
  for (const p of poly) breakpoints.push(p.along);

  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const ds = b.step - a.step;
    if (Math.abs(ds) < 1e-8) continue;
    const da = a.step - levelStep;
    const db = b.step - levelStep;
    if ((da <= 1e-7 && db >= -1e-7) || (da >= -1e-7 && db <= 1e-7)) {
      const t = (levelStep - a.step) / ds;
      if (t >= -1e-6 && t <= 1 + 1e-6) {
        const clampedT = Math.max(0, Math.min(1, t));
        breakpoints.push(a.along + clampedT * (b.along - a.along));
      }
    }
  }

  // Sort along cutting direction (descending when cutDirAlong < 0, ascending when > 0)
  breakpoints.sort((a, b) => (cutDirAlong < 0 ? b - a : a - b));

  const unique: number[] = [];
  for (const bp of breakpoints) {
    if (unique.length === 0 || Math.abs(bp - unique[unique.length - 1]) > 1e-5) {
      unique.push(bp);
    }
  }

  const rawValid: CutInterval[] = [];
  for (let i = 0; i < unique.length - 1; i++) {
    const e = unique[i];
    const s = unique[i + 1];
    const mid = (e + s) / 2;
    const boundary = evalBoundaryStepAtAlong(poly, mid, cutDirStep);
    if (boundary === null) continue;
    const isClear =
      cutDirStep < 0 ? boundary <= levelStep + 1e-4 : boundary >= levelStep - 1e-4;
    if (isClear) {
      if (
        rawValid.length > 0 &&
        Math.abs(rawValid[rawValid.length - 1].stop - e) < 1e-4
      ) {
        rawValid[rawValid.length - 1].stop = s;
      } else {
        rawValid.push({ enter: e, stop: s });
      }
    }
  }

  // Apply axial/radial finish allowance on pocket walls (without encroaching on boundary)
  const out: CutInterval[] = [];
  for (const iv of rawValid) {
    let enter = iv.enter;
    let stop = iv.stop;
    const isAtStart = Math.abs(enter - startAlong) < 1e-4;
    if (!isAtStart && alongFinishClearance > 0) {
      enter = enter + cutDirAlong * alongFinishClearance;
    }
    if (alongFinishClearance > 0) {
      stop = stop - cutDirAlong * alongFinishClearance;
    }
    if ((stop - enter) * cutDirAlong > 1e-4) {
      out.push({ enter, stop });
    }
  }

  return out;
}

/* ============================================================================
 * G71 Roughing (Type I & Type II) & G72 Facing Roughing
 * ========================================================================== */

function resolveG71OrG72Params(
  ctx: CycleContext,
  block: TokenizedBlock,
  cycleNum: 71 | 72
): {
  headerExtra: number;
  depthOfCut: number;
  retract: number;
  uFinish: number;
  wFinish: number;
  feedMmPerMin: number;
  paramBlock: TokenizedBlock;
} | null {
  const { modal } = ctx;
  const unitScale = getUnitScale(modal);
  const xScale = getXScale(modal);
  const tag = `G${cycleNum}`;

  const pWord = getWord(block, "P");
  const qWord = getWord(block, "Q");
  const hasPQ = pWord !== undefined && qWord !== undefined;
  const hasLinuxQ = pWord === undefined && qWord !== undefined;

  if (!hasPQ && !hasLinuxQ) {
    // Expect Fanuc 2-block format
    const foundNext = findNextNonEmptyBlock(ctx.blocks, ctx.index);
    if (!foundNext) {
      ctx.addDiagnostic(
        "error",
        "syntax",
        "SYNTAX_INVALID_CYCLE",
        block.lineNumber,
        `${tag} 2-block cycle missing second P/Q parameter block.`
      );
      return null;
    }

    const nextBlock = foundNext.block;
    applyBlockFeedUpdate(ctx, nextBlock);
    const docWord = cycleNum === 71 ? getWord(block, "U") : getWord(block, "W");
    const rWord = getWord(block, "R");
    const uFinWord = getWord(nextBlock, "U");
    const wFinWord = getWord(nextBlock, "W");

    return {
      headerExtra: foundNext.extraOffset,
      depthOfCut:
        docWord !== undefined && Math.abs(docWord) > EPS
          ? Math.abs(docWord) * unitScale
          : DEFAULT_DOC_MM,
      retract:
        rWord !== undefined && Math.abs(rWord) > EPS
          ? Math.abs(rWord) * unitScale
          : DEFAULT_RETRACT_MM,
      uFinish: uFinWord !== undefined ? uFinWord * unitScale * xScale : 0,
      wFinish: wFinWord !== undefined ? wFinWord * unitScale : 0,
      feedMmPerMin: getEffectiveFeedMmPerMin(modal),
      paramBlock: nextBlock,
    };
  }

  // 1-block Haas or LinuxCNC Q#
  const dWord = getWord(block, "D");
  const uWord = getWord(block, "U");
  const wWord = getWord(block, "W");
  const iWord = getWord(block, "I");
  const kWord = getWord(block, "K");
  const rWord = getWord(block, "R");

  return {
    headerExtra: 0,
    depthOfCut:
      dWord !== undefined && Math.abs(dWord) > EPS
        ? Math.abs(dWord) * unitScale
        : DEFAULT_DOC_MM,
    retract:
      rWord !== undefined && Math.abs(rWord) > EPS
        ? Math.abs(rWord) * unitScale
        : DEFAULT_RETRACT_MM,
    uFinish:
      uWord !== undefined
        ? uWord * unitScale * xScale
        : iWord !== undefined
          ? iWord * unitScale * xScale
          : 0,
    wFinish:
      wWord !== undefined
        ? wWord * unitScale
        : kWord !== undefined
          ? kWord * unitScale
          : 0,
    feedMmPerMin: getEffectiveFeedMmPerMin(modal),
    paramBlock: block,
  };
}

function executeG71Cycle(ctx: CycleContext, block: TokenizedBlock): number {
  const params = resolveG71OrG72Params(ctx, block, 71);
  if (!params) return 0;

  const lookup = lookupProfileBlocks(ctx, params.paramBlock, "G71");
  if (!lookup) return params.headerExtra;

  const headerEndIdx = ctx.index + params.headerExtra;
  const skipInlineProfile =
    lookup.isMainInline &&
    lookup.pIdxInBlocks > headerEndIdx &&
    blocksBetweenAreTrivial(ctx.blocks, headerEndIdx + 1, lookup.pIdxInBlocks);
  const consumedExtra = skipInlineProfile
    ? lookup.qIdxInBlocks - ctx.index
    : params.headerExtra;

  const startX = ctx.currentPos.x;
  const startZ = ctx.currentPos.z;
  checkFeedAndSpindle(ctx, block.lineNumber, "G71", params.feedMmPerMin);

  const { contour } = parseProfileGeometry(
    ctx,
    lookup.profileBlocks,
    { x: startX, z: startZ },
    params.feedMmPerMin
  );
  if (contour.length < 2) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "SYNTAX_INVALID_CYCLE",
      block.lineNumber,
      "G71 profile contains no valid motion geometry."
    );
    return consumedExtra;
  }

  // Detect Type II: first profile block commands both X/U and Z/W
  const firstMotionBlock =
    lookup.profileBlocks.find((b) =>
      b.words.some((w) => ["X", "U", "Z", "W"].includes(w.letter))
    ) ?? lookup.profileBlocks[0];
  const hasFirstX =
    getWord(firstMotionBlock, "X") !== undefined ||
    getWord(firstMotionBlock, "U") !== undefined;
  const hasFirstZ =
    getWord(firstMotionBlock, "Z") !== undefined ||
    getWord(firstMotionBlock, "W") !== undefined;
  const isTypeII = hasFirstX && hasFirstZ;

  // Determine OD vs ID and axial cut direction
  const contourXs = contour.map((p) => p.x);
  const contourZs = contour.map((p) => p.z);
  const minCX = Math.min(...contourXs);
  const maxCX = Math.max(...contourXs);
  const minCZ = Math.min(...contourZs);
  const maxCZ = Math.max(...contourZs);

  const isId = startX <= minCX + 1e-4 || params.uFinish < -1e-6;
  const dirX = isId ? 1 : -1;
  const targetX = isId
    ? maxCX - Math.abs(params.uFinish)
    : minCX + Math.abs(params.uFinish);
  const signedUFinish = isId ? -Math.abs(params.uFinish) : Math.abs(params.uFinish);

  const dirZ = startZ >= minCZ - 1e-4 ? -1 : 1;
  const wClear = Math.abs(params.wFinish);

  // Build closed boundary polygon in (along=Z, step=X)
  const poly: Poly2[] = [];
  const p0 = contour[0];
  const pn = contour[contour.length - 1];
  if (Math.abs(p0.z - startZ) > 1e-5) {
    poly.push({ along: startZ, step: p0.x + signedUFinish });
  }
  for (const pt of contour) {
    poly.push({ along: pt.z, step: pt.x + signedUFinish });
  }
  if (Math.abs(pn.x + signedUFinish - startX) > 1e-5) {
    poly.push({ along: pn.z, step: startX });
  }

  // Generate radial pass levels stepping from startX toward targetX
  const levels: number[] = [];
  let r = startX;
  const maxPasses = 5000;
  let guard = 0;
  while ((isId ? r < targetX - 1e-5 : r > targetX + 1e-5) && guard < maxPasses) {
    r = isId
      ? Math.min(targetX, r + params.depthOfCut)
      : Math.max(targetX, r - params.depthOfCut);
    levels.push(r);
    guard += 1;
  }

  let prevPassX = startX;
  const safeClearX = isId
    ? Math.min(startX, ...contourXs) - params.retract
    : Math.max(startX, ...contourXs) + params.retract;

  for (const levelX of levels) {
    const intervals = sliceIntervalsAtLevel(
      poly,
      levelX,
      startZ,
      dirZ,
      dirX,
      wClear
    );

    for (const iv of intervals) {
      const startsAtFront = Math.abs(iv.enter - startZ) < 1e-4;
      if (startsAtFront || !isTypeII) {
        emitLatheMove(
          ctx,
          block.lineNumber,
          "rapid",
          ctx.currentPos.x,
          iv.enter,
          "G71"
        );
        emitLatheMove(ctx, block.lineNumber, "rapid", levelX, iv.enter, "G71");
      } else {
        // Interior pocket entry in Type II: rapid over at safe clearance, plunge in X
        emitLatheMove(
          ctx,
          block.lineNumber,
          "rapid",
          safeClearX,
          ctx.currentPos.z,
          "G71"
        );
        emitLatheMove(ctx, block.lineNumber, "rapid", safeClearX, iv.enter, "G71");
        const approachX = isId
          ? Math.max(safeClearX, prevPassX - 0.5)
          : Math.min(safeClearX, prevPassX + 0.5);
        if ((isId && approachX < levelX) || (!isId && approachX > levelX)) {
          emitLatheMove(
            ctx,
            block.lineNumber,
            "rapid",
            approachX,
            iv.enter,
            "G71"
          );
        }
        emitLatheMove(ctx, block.lineNumber, "linear", levelX, iv.enter, "G71", {
          feedMmPerMin: params.feedMmPerMin,
        });
      }

      // Horizontal cut along Z at constant radius levelX
      emitLatheMove(ctx, block.lineNumber, "linear", levelX, iv.stop, "G71", {
        feedMmPerMin: params.feedMmPerMin,
      });

      // 45-degree retract (clamped inside pocket span for narrow valleys)
      const retZ = Math.abs(iv.stop - iv.enter) > params.retract
        ? iv.stop - dirZ * params.retract
        : (iv.enter + iv.stop) / 2;
      const retX = levelX - dirX * params.retract;
      emitLatheMove(ctx, block.lineNumber, "linear", retX, retZ, "G71", {
        feedMmPerMin: params.feedMmPerMin,
      });

      if (intervals.length > 1 || !startsAtFront) {
        emitLatheMove(ctx, block.lineNumber, "rapid", safeClearX, retZ, "G71");
      } else {
        emitLatheMove(ctx, block.lineNumber, "rapid", retX, startZ, "G71");
      }
    }

    prevPassX = levelX;
  }

  // Semi-finish pass along offset contour when finish allowance is non-zero or Type II
  if (isTypeII || Math.abs(params.uFinish) > 1e-5 || wClear > 1e-5) {
    emitLatheMove(ctx, block.lineNumber, "rapid", safeClearX, startZ, "G71");
    const first = contour[0];
    emitLatheMove(
      ctx,
      block.lineNumber,
      "rapid",
      first.x + signedUFinish,
      first.z,
      "G71"
    );
    for (let k = 1; k < contour.length; k++) {
      const pt = contour[k];
      const prevPt = contour[k - 1];
      const nextPt = k + 1 < contour.length ? contour[k + 1] : null;
      const isVerticalFall =
        Math.abs(pt.z - prevPt.z) < 1e-4 &&
        (!isId ? pt.x < prevPt.x - 1e-5 : pt.x > prevPt.x + 1e-5);
      const isRisingWall = !isId
        ? pt.x > prevPt.x + 1e-5
        : pt.x < prevPt.x - 1e-5;
      const nextIsVerticalRise =
        nextPt !== null &&
        Math.abs(nextPt.z - pt.z) < 1e-4 &&
        (!isId ? nextPt.x > pt.x + 1e-5 : nextPt.x < pt.x - 1e-5);
      let zShift = 0;
      if (isVerticalFall) zShift = dirZ * wClear;
      else if (isRisingWall || nextIsVerticalRise) zShift = -dirZ * wClear;
      const targetPtZ =
        dirZ < 0 ? Math.max(minCZ, pt.z + zShift) : Math.min(maxCZ, pt.z + zShift);
      emitLatheMove(
        ctx,
        block.lineNumber,
        "linear",
        pt.x + signedUFinish,
        targetPtZ,
        "G71",
        { feedMmPerMin: params.feedMmPerMin }
      );
    }
  }

  // Return to cycle start point
  emitLatheMove(ctx, block.lineNumber, "rapid", startX, ctx.currentPos.z, "G71");
  emitLatheMove(ctx, block.lineNumber, "rapid", startX, startZ, "G71");

  return consumedExtra;
}

function executeG72Cycle(ctx: CycleContext, block: TokenizedBlock): number {
  const params = resolveG71OrG72Params(ctx, block, 72);
  if (!params) return 0;

  const lookup = lookupProfileBlocks(ctx, params.paramBlock, "G72");
  if (!lookup) return params.headerExtra;

  const headerEndIdx = ctx.index + params.headerExtra;
  const skipInlineProfile =
    lookup.isMainInline &&
    lookup.pIdxInBlocks > headerEndIdx &&
    blocksBetweenAreTrivial(ctx.blocks, headerEndIdx + 1, lookup.pIdxInBlocks);
  const consumedExtra = skipInlineProfile
    ? lookup.qIdxInBlocks - ctx.index
    : params.headerExtra;

  const startX = ctx.currentPos.x;
  const startZ = ctx.currentPos.z;
  checkFeedAndSpindle(ctx, block.lineNumber, "G72", params.feedMmPerMin);

  const { contour } = parseProfileGeometry(
    ctx,
    lookup.profileBlocks,
    { x: startX, z: startZ },
    params.feedMmPerMin
  );
  if (contour.length < 2) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "SYNTAX_INVALID_CYCLE",
      block.lineNumber,
      "G72 profile contains no valid motion geometry."
    );
    return consumedExtra;
  }

  const contourXs = contour.map((p) => p.x);
  const contourZs = contour.map((p) => p.z);
  const minCX = Math.min(...contourXs);
  const minCZ = Math.min(...contourZs);
  const maxCZ = Math.max(...contourZs);

  const isId = startX <= minCX + 1e-4;
  const dirX = isId ? 1 : -1;
  const dirZ = startZ >= minCZ - 1e-4 ? -1 : 1;
  const uClear = Math.abs(params.uFinish);
  const signedWFinish = dirZ < 0 ? Math.abs(params.wFinish) : -Math.abs(params.wFinish);
  const targetZ =
    dirZ < 0 ? minCZ + Math.abs(params.wFinish) : maxCZ - Math.abs(params.wFinish);

  // Build closed boundary polygon in (along=X, step=Z)
  const poly: Poly2[] = [];
  const p0 = contour[0];
  const pn = contour[contour.length - 1];
  if (Math.abs(p0.x - startX) > 1e-5) {
    poly.push({ along: startX, step: p0.z + signedWFinish });
  }
  for (const pt of contour) {
    poly.push({ along: pt.x, step: pt.z + signedWFinish });
  }
  if (Math.abs(pn.z + signedWFinish - startZ) > 1e-5) {
    poly.push({ along: pn.x, step: startZ });
  }

  const levels: number[] = [];
  let z = startZ;
  let guard = 0;
  while ((dirZ < 0 ? z > targetZ + 1e-5 : z < targetZ - 1e-5) && guard < 5000) {
    z =
      dirZ < 0
        ? Math.max(targetZ, z - params.depthOfCut)
        : Math.min(targetZ, z + params.depthOfCut);
    levels.push(z);
    guard += 1;
  }

  const safeClearZ =
    dirZ < 0
      ? Math.max(startZ, maxCZ) + params.retract
      : Math.min(startZ, minCZ) - params.retract;

  for (const levelZ of levels) {
    const intervals = sliceIntervalsAtLevel(
      poly,
      levelZ,
      startX,
      dirX,
      dirZ,
      uClear
    );

    for (const iv of intervals) {
      const startsAtOuter = Math.abs(iv.enter - startX) < 1e-4;
      if (startsAtOuter) {
        emitLatheMove(
          ctx,
          block.lineNumber,
          "rapid",
          ctx.currentPos.x,
          levelZ,
          "G72"
        );
        emitLatheMove(ctx, block.lineNumber, "rapid", iv.enter, levelZ, "G72");
      } else {
        emitLatheMove(
          ctx,
          block.lineNumber,
          "rapid",
          ctx.currentPos.x,
          safeClearZ,
          "G72"
        );
        emitLatheMove(ctx, block.lineNumber, "rapid", iv.enter, safeClearZ, "G72");
        emitLatheMove(ctx, block.lineNumber, "linear", iv.enter, levelZ, "G72", {
          feedMmPerMin: params.feedMmPerMin,
        });
      }

      emitLatheMove(ctx, block.lineNumber, "linear", iv.stop, levelZ, "G72", {
        feedMmPerMin: params.feedMmPerMin,
      });

      const retX = Math.abs(iv.stop - iv.enter) > params.retract
        ? iv.stop - dirX * params.retract
        : (iv.enter + iv.stop) / 2;
      const retZ = levelZ - dirZ * params.retract;
      emitLatheMove(ctx, block.lineNumber, "linear", retX, retZ, "G72", {
        feedMmPerMin: params.feedMmPerMin,
      });
      if (intervals.length > 1 || !startsAtOuter) {
        emitLatheMove(ctx, block.lineNumber, "rapid", retX, safeClearZ, "G72");
      } else {
        emitLatheMove(ctx, block.lineNumber, "rapid", startX, retZ, "G72");
      }
    }
  }

  emitLatheMove(ctx, block.lineNumber, "rapid", startX, startZ, "G72");
  return consumedExtra;
}

function executeHaasG73(ctx: CycleContext, block: TokenizedBlock): number {
  const { modal } = ctx;
  const start = { x: ctx.currentPos.x, z: ctx.currentPos.z };
  const incomplete = (message: string) => {
    ctx.addDiagnostic("error", "syntax", "VERIFICATION_INCOMPLETE", block.lineNumber, message);
    return 0;
  };
  const countWord = getWordEntry(block, "D");
  const count = countWord?.value;
  const roughX = getWord(block, "I");
  const roughZ = getWord(block, "K");
  const p = getWord(block, "P");
  const q = getWord(block, "Q");
  if (modal.plane !== "G18" || count === undefined || !/^\+?\d+$/.test(countWord?.rawValue ?? "") ||
    count < 1 || !Number.isSafeInteger(count) ||
    roughX === undefined || roughZ === undefined ||
    !Number.isSafeInteger(p) || !Number.isSafeInteger(q)) {
    return incomplete("Haas G73 requires G18, integer P and Q block numbers, I and K, and a positive integer D without a decimal point.");
  }
  if (modal.feedRate <= 0 || (modal.feedMode === "per_rev" && modal.spindleRpm <= 0)) {
    return incomplete("Haas G73 needs a positive cutting feed and spindle speed for feed per revolution.");
  }
  if (modal.cutterComp !== "off" ||
    getGCodes(block).some((g) => MOTION_CANCEL_CODES.has(g) || NON_CYCLE_OVERRIDE_CODES.has(g) || g === 41 || g === 42)) {
    return incomplete("Haas G73 with tool nose compensation or conflicting motion is outside the modeled cycle.");
  }

  const lookup = lookupProfileBlocks(ctx, block, "G73");
  if (!lookup || lookup.pIdxInBlocks <= ctx.index ||
    !blocksBetweenAreTrivial(ctx.blocks, ctx.index + 1, lookup.pIdxInBlocks)) {
    return incomplete("Haas G73 needs an inline P–Q contour immediately after the cycle.");
  }
  const first = lookup.profileBlocks[0];
  if (!getGCodes(first).some((g) => g === 0 || g === 1) ||
    !first.words.some(({ letter }) => ["X", "Z", "U", "W"].includes(letter)) ||
    lookup.profileBlocks.some((line) => line.macroSkipped ||
      line.words.some(({ letter }) => ["A", "B", "C", "Y", "M"].includes(letter)) ||
      getGCodes(line).some((g) => ![0, 1, 2, 3].includes(g)))) {
    return incomplete("Haas G73 needs a G00 or G01 approach at P and an X/Z contour made of supported rapid, line, and arc blocks.");
  }
  if (lookup.profileBlocks.length * count > 100_000) {
    return incomplete("Haas G73 exceeded the simulation's per-cycle motion limit.");
  }
  let profileError = false;
  const profileContext: CycleContext = {
    ...ctx,
    addDiagnostic: (...args) => {
      if (args[0] === "error") profileError = true;
      ctx.addDiagnostic(...args);
    },
  };
  const { steps } = parseProfileGeometry(profileContext, lookup.profileBlocks, start, modal.feedRate);
  if (profileError || !steps.some((step) => step.type !== "rapid")) {
    return incomplete("Haas G73 needs a valid P–Q cutting contour.");
  }

  const scale = getUnitScale(modal);
  const finishX = (getWord(block, "U") ?? 0) * scale * 0.5;
  const finishZ = (getWord(block, "W") ?? 0) * scale;
  const feed = (targetX: number) => {
    const spindleRpm = ctx.getSpindleRpmForMove?.(ctx.currentPos.x, targetX) ?? modal.spindleRpm;
    const feedMmPerMin = modal.feedMode === "per_rev" ? modal.feedRate * spindleRpm : modal.feedRate;
    return { spindleRpm, feedMmPerMin };
  };
  checkFeedAndSpindle(ctx, block.lineNumber, "G73", feed(start.x).feedMmPerMin);

  for (let pass = 0; pass < count; pass += 1) {
    const remaining = count === 1 ? 0 : (count - 1 - pass) / (count - 1);
    const xShift = finishX + roughX * scale * remaining;
    const zShift = finishZ + roughZ * scale * remaining;
    if (pass > 0) emitLatheMove(ctx, block.lineNumber, "rapid", start.x + xShift, start.z + zShift, "G73");
    for (const step of steps) {
      const endpoint = { x: step.end.x + xShift, z: step.end.z + zShift };
      const speed = feed(endpoint.x);
      if (step.type === "cw_arc" || step.type === "ccw_arc") {
        const center = step.arcCenter!;
        emitLatheArc(ctx, step.lineNumber, step.type, endpoint,
          { x: center.x + xShift, y: center.y, z: center.z + zShift },
          step.arcRadius!, step.arcLength!, "G73", speed.feedMmPerMin, speed.spindleRpm);
      } else {
        emitLatheMove(ctx, step.lineNumber, step.type, endpoint.x, endpoint.z, "G73", speed);
      }
    }
  }
  emitLatheMove(ctx, block.lineNumber, "rapid", start.x, start.z, "G73");
  return lookup.qIdxInBlocks - ctx.index;
}

function executeG70Finish(ctx: CycleContext, block: TokenizedBlock): number {
  const lookup = lookupProfileBlocks(ctx, block, "G70");
  if (!lookup) return 0;

  const startX = ctx.currentPos.x;
  const startZ = ctx.currentPos.z;
  const fallbackFeed = getEffectiveFeedMmPerMin(ctx.modal);

  const { steps } = parseProfileGeometry(
    ctx,
    lookup.profileBlocks,
    { x: startX, z: startZ },
    fallbackFeed
  );
  if (steps.length === 0) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "SYNTAX_INVALID_CYCLE",
      block.lineNumber,
      "G70 finish profile contains no valid motion geometry."
    );
    return 0;
  }

  for (const step of steps) {
    const feed = step.feedMmPerMin ?? fallbackFeed;
    if (step.type === "cw_arc" || step.type === "ccw_arc") {
      checkFeedAndSpindle(ctx, step.lineNumber, "G70", feed);
      emitLatheArc(
        ctx,
        step.lineNumber,
        step.type,
        step.end,
        step.arcCenter ?? { x: step.end.x, y: 0, z: step.end.z },
        step.arcRadius ?? 0,
        step.arcLength ?? 0,
        "G70",
        feed
      );
    } else if (step.type === "rapid") {
      emitLatheMove(
        ctx,
        step.lineNumber,
        "rapid",
        step.end.x,
        step.end.z,
        "G70"
      );
    } else {
      checkFeedAndSpindle(ctx, step.lineNumber, "G70", feed);
      emitLatheMove(
        ctx,
        step.lineNumber,
        "linear",
        step.end.x,
        step.end.z,
        "G70",
        { feedMmPerMin: feed }
      );
    }
  }

  // Return cleanly to G70 start position
  emitLatheMove(ctx, block.lineNumber, "rapid", startX, ctx.currentPos.z, "G70");
  emitLatheMove(ctx, block.lineNumber, "rapid", startX, startZ, "G70");
  return 0;
}

/* ============================================================================
 * G74 (Face Groove / Peck Drill) & G75 (OD/ID Grooving)
 * ========================================================================== */

function resolveG74OrG75Params(
  ctx: CycleContext,
  block: TokenizedBlock,
  cycleNum: 74 | 75
): {
  extraConsumed: number;
  targetX: number;
  targetZ: number;
  stepAlongX: number;
  stepAlongZ: number;
  retract: number;
  feedMmPerMin: number;
} | null {
  const { modal } = ctx;
  const unitScale = getUnitScale(modal);
  const xScale = getXScale(modal);
  const offset = getWorkOffset(ctx);
  const tag = `G${cycleNum}`;

  const hasCoordsOrSteps =
    getWord(block, "X") !== undefined ||
    getWord(block, "U") !== undefined ||
    getWord(block, "Z") !== undefined ||
    getWord(block, "W") !== undefined ||
    getWord(block, "P") !== undefined ||
    getWord(block, "Q") !== undefined ||
    getWord(block, "I") !== undefined ||
    getWord(block, "K") !== undefined;

  let paramBlock = block;
  let extraConsumed = 0;
  let retract = DEFAULT_RETRACT_MM;

  if (!hasCoordsOrSteps) {
    const rBlock1 = getWord(block, "R");
    if (rBlock1 !== undefined) retract = Math.abs(rBlock1) * unitScale;
    const foundNext = findNextNonEmptyBlock(ctx.blocks, ctx.index);
    if (!foundNext) {
      ctx.addDiagnostic(
        "error",
        "syntax",
        "SYNTAX_INVALID_CYCLE",
        block.lineNumber,
        `${tag} 2-block cycle missing second parameter block.`
      );
      return null;
    }
    paramBlock = foundNext.block;
    extraConsumed = foundNext.extraOffset;
    applyBlockFeedUpdate(ctx, paramBlock);
  } else {
    const dWord = getWord(block, "D");
    const rWord = getWord(block, "R");
    if (dWord !== undefined) retract = Math.abs(dWord) * unitScale;
    else if (rWord !== undefined) retract = Math.abs(rWord) * unitScale;
  }

  const startX = ctx.currentPos.x;
  const startZ = ctx.currentPos.z;
  const xWord = getWord(paramBlock, "X");
  const uWord = getWord(paramBlock, "U");
  const zWord = getWord(paramBlock, "Z");
  const wWord = getWord(paramBlock, "W");

  let targetX = startX;
  if (xWord !== undefined) targetX = offset.x + xWord * unitScale * xScale;
  else if (uWord !== undefined) targetX = startX + uWord * unitScale * xScale;

  let targetZ = startZ;
  if (zWord !== undefined) targetZ = offset.z + zWord * unitScale;
  else if (wWord !== undefined) targetZ = startZ + wWord * unitScale;

  const iWord = getWord(paramBlock, "I");
  const kWord = getWord(paramBlock, "K");
  const pEntry = getWordEntry(paramBlock, "P");
  const qEntry = getWordEntry(paramBlock, "Q");

  const stepAlongX =
    iWord !== undefined
      ? Math.abs(iWord) * unitScale
      : parseFanucMicronOrUnit(pEntry, modal, true);
  const stepAlongZ =
    kWord !== undefined
      ? Math.abs(kWord) * unitScale
      : parseFanucMicronOrUnit(qEntry, modal, true);

  return {
    extraConsumed,
    targetX,
    targetZ,
    stepAlongX,
    stepAlongZ,
    retract,
    feedMmPerMin: getEffectiveFeedMmPerMin(modal),
  };
}

function buildStations(start: number, end: number, step: number): number[] {
  const dist = Math.abs(end - start);
  if (dist <= 1e-4) return [end];
  if (step <= 1e-6) return [end];
  const dir = end > start ? 1 : -1;
  const out: number[] = [start];
  let cur = start;
  let guard = 0;
  while (Math.abs(end - cur) > 1e-4 && guard < 5000) {
    const next =
      dir > 0 ? Math.min(end, cur + step) : Math.max(end, cur - step);
    if (Math.abs(next - cur) > 1e-5) out.push(next);
    cur = next;
    guard += 1;
  }
  return out;
}

function executeG74Cycle(ctx: CycleContext, block: TokenizedBlock): number {
  const params = resolveG74OrG75Params(ctx, block, 74);
  if (!params) return 0;

  const startX = ctx.currentPos.x;
  const startZ = ctx.currentPos.z;
  checkFeedAndSpindle(ctx, block.lineNumber, "G74", params.feedMmPerMin);

  const radialStations = buildStations(startX, params.targetX, params.stepAlongX);
  const dirZ = params.targetZ >= startZ ? 1 : -1;
  const peckZ = params.stepAlongZ;

  for (const rx of radialStations) {
    emitLatheMove(ctx, block.lineNumber, "rapid", rx, startZ, "G74");

    if (peckZ <= 1e-6 || Math.abs(params.targetZ - startZ) <= 1e-4) {
      emitLatheMove(ctx, block.lineNumber, "linear", rx, params.targetZ, "G74", {
        feedMmPerMin: params.feedMmPerMin,
      });
    } else {
      let curZ = startZ;
      let guard = 0;
      while (Math.abs(params.targetZ - curZ) > 1e-4 && guard < 5000) {
        const nextZ =
          dirZ > 0
            ? Math.min(params.targetZ, curZ + peckZ)
            : Math.max(params.targetZ, curZ - peckZ);
        if (guard > 0) {
          const approachZ =
            dirZ > 0
              ? Math.max(startZ, curZ - 0.5)
              : Math.min(startZ, curZ + 0.5);
          emitLatheMove(ctx, block.lineNumber, "rapid", rx, approachZ, "G74");
        }
        emitLatheMove(ctx, block.lineNumber, "linear", rx, nextZ, "G74", {
          feedMmPerMin: params.feedMmPerMin,
        });
        curZ = nextZ;
        guard += 1;
        if (Math.abs(params.targetZ - curZ) > 1e-4) {
          const retractTargetZ =
            dirZ > 0
              ? Math.max(startZ, curZ - params.retract)
              : Math.min(startZ, curZ + params.retract);
          emitLatheMove(ctx, block.lineNumber, "rapid", rx, retractTargetZ, "G74");
        }
      }
    }

    emitLatheMove(ctx, block.lineNumber, "rapid", rx, startZ, "G74");
  }

  emitLatheMove(ctx, block.lineNumber, "rapid", startX, startZ, "G74");
  return params.extraConsumed;
}

function executeG75Cycle(ctx: CycleContext, block: TokenizedBlock): number {
  const params = resolveG74OrG75Params(ctx, block, 75);
  if (!params) return 0;

  const startX = ctx.currentPos.x;
  const startZ = ctx.currentPos.z;
  checkFeedAndSpindle(ctx, block.lineNumber, "G75", params.feedMmPerMin);

  const axialStations = buildStations(startZ, params.targetZ, params.stepAlongZ);
  const dirX = params.targetX >= startX ? 1 : -1;
  const peckX = params.stepAlongX;

  for (const az of axialStations) {
    emitLatheMove(ctx, block.lineNumber, "rapid", startX, az, "G75");

    if (peckX <= 1e-6 || Math.abs(params.targetX - startX) <= 1e-4) {
      emitLatheMove(ctx, block.lineNumber, "linear", params.targetX, az, "G75", {
        feedMmPerMin: params.feedMmPerMin,
      });
    } else {
      let curX = startX;
      let guard = 0;
      while (Math.abs(params.targetX - curX) > 1e-4 && guard < 5000) {
        const nextX =
          dirX > 0
            ? Math.min(params.targetX, curX + peckX)
            : Math.max(params.targetX, curX - peckX);
        if (guard > 0) {
          const approachX =
            dirX > 0
              ? Math.max(startX, curX - 0.5)
              : Math.min(startX, curX + 0.5);
          emitLatheMove(ctx, block.lineNumber, "rapid", approachX, az, "G75");
        }
        emitLatheMove(ctx, block.lineNumber, "linear", nextX, az, "G75", {
          feedMmPerMin: params.feedMmPerMin,
        });
        curX = nextX;
        guard += 1;
        if (Math.abs(params.targetX - curX) > 1e-4) {
          const retractTargetX =
            dirX > 0
              ? Math.max(startX, curX - params.retract)
              : Math.min(startX, curX + params.retract);
          emitLatheMove(ctx, block.lineNumber, "rapid", retractTargetX, az, "G75");
        }
      }
    }

    emitLatheMove(ctx, block.lineNumber, "rapid", startX, az, "G75");
  }

  emitLatheMove(ctx, block.lineNumber, "rapid", startX, startZ, "G75");
  return params.extraConsumed;
}

/* ============================================================================
 * G76 Multi-Pass Threading (Fanuc 2-Block & Haas 1-Block)
 * ========================================================================== */

function executeG76Cycle(ctx: CycleContext, block: TokenizedBlock): number {
  const { modal } = ctx;
  const unitScale = getUnitScale(modal);
  const xScale = getXScale(modal);
  const offset = getWorkOffset(ctx);

  const startX = ctx.currentPos.x;
  const startZ = ctx.currentPos.z;

  const hasCoords =
    getWord(block, "X") !== undefined ||
    getWord(block, "U") !== undefined ||
    getWord(block, "Z") !== undefined ||
    getWord(block, "W") !== undefined ||
    getWord(block, "K") !== undefined ||
    getWord(block, "D") !== undefined;

  let extraConsumed = 0;
  let paramBlock = block;
  let springPasses = 1;
  let minCut = 0.05 * unitScale;
  let finishAllow = 0.05 * unitScale;
  let threadDepth = 0;
  let firstCut = 0;

  if (!hasCoords) {
    // 2-block Fanuc G76
    const p1Entry = getWordEntry(block, "P");
    if (p1Entry) {
      const pDigits = p1Entry.rawValue.replace(/\D/g, "").padStart(6, "0");
      springPasses = parseInt(pDigits.slice(0, 2), 10) || 0;
    }
    const q1Entry = getWordEntry(block, "Q");
    if (q1Entry) {
      minCut = Math.max(0.01, parseFanucMicronOrUnit(q1Entry, modal, false));
    }
    const r1Word = getWord(block, "R");
    if (r1Word !== undefined) finishAllow = Math.abs(r1Word) * unitScale;

    const foundNext = findNextNonEmptyBlock(ctx.blocks, ctx.index);
    if (!foundNext) {
      ctx.addDiagnostic(
        "error",
        "syntax",
        "SYNTAX_INVALID_CYCLE",
        block.lineNumber,
        "G76 2-block threading cycle missing second parameter block."
      );
      return 0;
    }
    paramBlock = foundNext.block;
    extraConsumed = foundNext.extraOffset;
    applyBlockFeedUpdate(ctx, paramBlock);

    threadDepth = parseFanucMicronOrUnit(
      getWordEntry(paramBlock, "P"),
      modal,
      false
    );
    firstCut = parseFanucMicronOrUnit(
      getWordEntry(paramBlock, "Q"),
      modal,
      false
    );
  } else {
    // 1-block Haas G76
    const kWord = getWord(paramBlock, "K");
    const dWord = getWord(paramBlock, "D");
    threadDepth = kWord !== undefined ? Math.abs(kWord) * unitScale : 0;
    firstCut = dWord !== undefined ? Math.abs(dWord) * unitScale : 0;
    finishAllow = 0;
  }

  const xWord = getWord(paramBlock, "X");
  const uWord = getWord(paramBlock, "U");
  const zWord = getWord(paramBlock, "Z");
  const wWord = getWord(paramBlock, "W");
  const rTaperWord = getWord(paramBlock, "R") ?? getWord(paramBlock, "I");

  let targetX = startX;
  if (xWord !== undefined) targetX = offset.x + xWord * unitScale * xScale;
  else if (uWord !== undefined) targetX = startX + uWord * unitScale * xScale;

  let targetZ = startZ;
  if (zWord !== undefined) targetZ = offset.z + zWord * unitScale;
  else if (wWord !== undefined) targetZ = startZ + wWord * unitScale;

  const rTaper = rTaperWord !== undefined ? rTaperWord * unitScale : 0;
  const pitchMm = resolveThreadPitchMm(paramBlock, modal);

  if (threadDepth <= 1e-6) {
    threadDepth = Math.max(0.2, Math.abs(startX - targetX));
  }
  if (firstCut <= 1e-6) {
    firstCut = Math.max(0.1, threadDepth / 4);
  }

  const effRpm = modal.spindleRpm > 0 ? modal.spindleRpm : 1000;
  const threadFeed = pitchMm * effRpm;
  checkFeedAndSpindle(ctx, block.lineNumber, "G76", threadFeed);

  // OD thread cuts inward (dir = -1, crest = targetX + threadDepth)
  // ID thread cuts outward (dir = +1, crest = targetX - threadDepth)
  const dir = startX >= targetX ? -1 : 1;
  const crestX = targetX - dir * threadDepth;
  const roughDepth = Math.max(0, threadDepth - finishAllow);

  const passDepths: number[] = [];
  let curDepth = 0;
  let n = 1;
  while (curDepth < roughDepth - 1e-5 && n < 200) {
    const areaDepth = firstCut * Math.sqrt(n);
    const nextDepth = Math.min(
      roughDepth,
      Math.max(areaDepth, curDepth + minCut)
    );
    passDepths.push(nextDepth);
    curDepth = nextDepth;
    n += 1;
  }

  if (passDepths.length === 0 || passDepths[passDepths.length - 1] < threadDepth - 1e-5) {
    passDepths.push(threadDepth);
  }

  for (let s = 0; s < springPasses; s++) {
    passDepths.push(threadDepth);
  }

  for (const depth of passDepths) {
    const passX = crestX + dir * depth;
    emitLatheMove(ctx, block.lineNumber, "rapid", passX + rTaper, startZ, "G76");
    emitLatheMove(ctx, block.lineNumber, "linear", passX, targetZ, "G76", {
      feedMmPerMin: threadFeed,
      ...(pitchMm > 0 ? { threadPitchMm: pitchMm } : {}),
    });
    emitLatheMove(ctx, block.lineNumber, "rapid", startX, targetZ, "G76");
    emitLatheMove(ctx, block.lineNumber, "rapid", startX, startZ, "G76");
  }

  return extraConsumed;
}

/* ============================================================================
 * Public Entry Point: handleLatheCycle
 * ========================================================================== */

function executeHaasAxialCycle(ctx: CycleContext, block: TokenizedBlock, code: number): number {
  const { modal, opts } = ctx;
  const tag = `G${code}`;
  const stop = (message: string) => {
    ctx.addDiagnostic("error", "syntax", "VERIFICATION_INCOMPLETE", block.lineNumber, `Haas lathe ${tag}. ${message}`);
    return 0;
  };
  const previous = haasAxialState.get(modal);
  const continuing = previous?.code === code ? previous : undefined;
  const scale = getUnitScale(modal);
  const offset = getWorkOffset(ctx);
  const x = getWord(block, "X");
  const targetX = x === undefined ? ctx.currentPos.x : offset.x + x * scale * getXScale(modal);
  const z = getWord(block, "Z");
  const r = getWord(block, "R");
  const rPlane = r === undefined ? continuing?.rPlane ?? ctx.currentPos.z : offset.z + r * scale;
  const depth = z === undefined ? continuing?.depth : offset.z + z * scale;
  const count = getWord(block, "L") ?? 1;
  const tapping = code === 84 || code === 184;
  const q = getWord(block, "Q");
  const p = getWord(block, "P");
  if (modal.plane !== "G18" || Math.abs(targetX) > 1e-6 ||
    modal.spindleSpeedMode !== "rpm" || modal.cutterComp !== "off" ||
    block.words.some(({ letter }) => ["A", "B", "C", "E", "U", "W", "Y"].includes(letter)) ||
    (q !== undefined && code !== 83)) {
    return stop("The model supports fixed-RPM main-spindle centerline cycles in G18. Live tooling, incremental axes and tapping pecks need a separate model.");
  }
  if (depth === undefined || depth >= rPlane || !Number.isInteger(count) || count < 0 || count > 1000 ||
    (p !== undefined && p < 0)) return stop("Supply Z below R, a nonnegative dwell and an integer L from 0 to 1000.");
  const feedMmPerMin = getEffectiveFeedMmPerMin(modal);
  if (modal.spindleRpm <= 0 || feedMmPerMin <= 0) return stop("Supply a positive spindle speed and cutting feed.");

  let peck = continuing?.peck;
  if (code === 83) {
    const i = getWord(block, "I");
    const j = getWord(block, "J");
    const k = getWord(block, "K");
    if ([i, j, k, q].some((value) => value !== undefined) || !peck) {
      if (q !== undefined && q > 0 && i === undefined && j === undefined && k === undefined) {
        peck = { first: q * scale, reduction: 0, minimum: q * scale };
      } else if (q === undefined && i !== undefined && j !== undefined && k !== undefined &&
        i >= k && k > 0 && j > 0) {
        peck = { first: i * scale, reduction: j * scale, minimum: k * scale };
      } else {
        return stop("Use positive Q or I/J/K for peck depth.");
      }
    }
    if (Math.ceil((rPlane - depth) / peck.minimum) * count > 30_000) {
      return stop("The peck count exceeds the per-cycle simulation limit.");
    }
  }
  const dwell = p ?? continuing?.dwell ?? 0;
  haasAxialState.set(modal, { code, rPlane, depth, dwell, peck });
  modal.cannedCycle = tag;
  const inbound = tapping ? (code === 184 ? "ccw" : "cw") : modal.spindleState;
  const machining = { feedMmPerMin, spindleState: inbound };
  const isDwellCycle = code === 82 || code === 83 || code === 89;
  for (let repeat = 0; repeat < count; repeat += 1) {
    if (ctx.currentPos.z < rPlane) emitLatheMove(ctx, block.lineNumber, "rapid", ctx.currentPos.x, rPlane, tag);
    emitLatheMove(ctx, block.lineNumber, "rapid", targetX, ctx.currentPos.z, tag);
    emitLatheMove(ctx, block.lineNumber, "rapid", targetX, rPlane, tag);
    if (peck) {
      let bottom = rPlane;
      let increment = peck.first;
      while (bottom > depth + 1e-7) {
        bottom = Math.max(depth, bottom - increment);
        emitLatheMove(ctx, block.lineNumber, "linear", targetX, bottom, tag, machining);
        if (bottom > depth + 1e-7) {
          const aboveR = opts.haasRetractAboveRMm ?? 0;
          const delta = opts.haasCycleDeltaMm ?? DEFAULT_HAAS_CYCLE_DELTA_MM;
          emitLatheMove(ctx, block.lineNumber, "rapid", targetX, rPlane + aboveR, tag);
          emitLatheMove(ctx, block.lineNumber, "rapid", targetX, Math.min(rPlane, bottom + delta), tag);
        }
        increment = Math.max(peck.minimum, increment - peck.reduction);
      }
    } else {
      emitLatheMove(ctx, block.lineNumber, "linear", targetX, depth, tag, {
        ...machining, threadPitchMm: tapping ? feedMmPerMin / modal.spindleRpm : undefined,
      });
    }
    if (isDwellCycle && dwell > 0) {
      emitLatheMove(ctx, block.lineNumber, "dwell", targetX, depth, tag, { ...machining, dwellSec: dwell });
    }
    emitLatheMove(ctx, block.lineNumber, tapping || code === 85 || code === 89 ? "linear" : "rapid",
      targetX, rPlane, tag, {
        feedMmPerMin,
        spindleState: tapping ? (inbound === "cw" ? "ccw" : "cw") : code === 86 ? "off" : inbound,
        spindleRpm: code === 86 ? 0 : modal.spindleRpm,
        threadPitchMm: tapping ? feedMmPerMin / modal.spindleRpm : undefined,
      });
  }
  return 0;
}

export function handleLatheCycle(ctx: CycleContext): number | null {
  const block = ctx.blocks[ctx.index];
  const dialect = getDialect(ctx.opts.dialect);
  const gCodes = getGCodes(block);

  if (dialect.id === "haas") {
    if (block.words.some(({ letter, value }) => letter === "M" && (value === 133 || value === 134))) {
      ctx.addDiagnostic("error", "syntax", "VERIFICATION_INCOMPLETE", block.lineNumber,
        "Haas lathe live-tool spindle commands require a machine model with live tooling.");
      return 0;
    }
    const explicitAxial = gCodes.find((g) => HAAS_AXIAL_LATHE_CYCLES.has(g));
    const cancelled = gCodes.some((g) =>
      MOTION_CANCEL_CODES.has(g) || NON_CYCLE_OVERRIDE_CODES.has(g) ||
      SYSTEM_A_BOX_CODES.has(g) || PROFILE_CYCLE_CODES.has(g) || GROOVE_THREAD_CODES.has(g) || g === 73);
    if (explicitAxial !== undefined && (cancelled || gCodes.filter((g) => HAAS_AXIAL_LATHE_CYCLES.has(g)).length > 1)) {
      ctx.addDiagnostic("error", "syntax", "VERIFICATION_INCOMPLETE", block.lineNumber,
        "Haas lathe axial canned cycle conflicts with another motion command in the block.");
      return 0;
    }
    if (cancelled || block.words.some(({ letter }) => letter === "T")) haasAxialState.delete(ctx.modal);
    if (explicitAxial !== undefined) {
      latheBoxStateMap.delete(ctx.modal);
      return executeHaasAxialCycle(ctx, block, explicitAxial);
    }
    const axial = haasAxialState.get(ctx.modal);
    if (axial && gCodes.includes(4)) {
      const p = getWord(block, "P");
      if (p !== undefined && p >= 0) axial.dwell = p;
      return null;
    }
    if (axial &&
      block.words.some(({ letter }) => ["X", "Y", "Z", "C", "R", "Q", "W", "U", "L"].includes(letter))) {
      return executeHaasAxialCycle(ctx, block, axial.code);
    }
  }

  if (dialect.id === "haas" && gCodes.includes(73)) {
    ctx.modal.cannedCycle = null;
    latheBoxStateMap.delete(ctx.modal);
    return executeHaasG73(ctx, block);
  }

  if (gCodes.some((g) => NON_CYCLE_OVERRIDE_CODES.has(g))) {
    return null;
  }

  // Determine active cycle or cancellation from G codes on this block
  let activeBoxG: 90 | 92 | 94 | null = null;
  let activeCycleG: number | null = null;
  let cancelledByG = false;

  for (const g of gCodes) {
    if (MOTION_CANCEL_CODES.has(g)) {
      activeBoxG = null;
      activeCycleG = null;
      cancelledByG = true;
    } else if (dialect.latheSystemA && SYSTEM_A_BOX_CODES.has(g)) {
      activeBoxG = g as 90 | 92 | 94;
      activeCycleG = null;
      cancelledByG = false;
    } else if (PROFILE_CYCLE_CODES.has(g) || GROOVE_THREAD_CODES.has(g)) {
      activeCycleG = g;
      activeBoxG = null;
      cancelledByG = false;
    }
  }

  if (cancelledByG) {
    ctx.modal.cannedCycle = null;
    latheBoxStateMap.delete(ctx.modal);
    return null;
  }

  if (activeCycleG !== null) {
    ctx.modal.cannedCycle = null;
    latheBoxStateMap.delete(ctx.modal);

    if (!dialect.supportsCannedCycles || !dialect.supportsLatheCodes) {
      return 0;
    }

    if (activeCycleG === 70) return executeG70Finish(ctx, block);
    if (activeCycleG === 71) return executeG71Cycle(ctx, block);
    if (activeCycleG === 72) return executeG72Cycle(ctx, block);
    if (activeCycleG === 74) return executeG74Cycle(ctx, block);
    if (activeCycleG === 75) return executeG75Cycle(ctx, block);
    if (activeCycleG === 76) return executeG76Cycle(ctx, block);
  }

  if (activeBoxG !== null) {
    executeSystemABoxPass(ctx, block, `G${activeBoxG}` as "G90" | "G92" | "G94");
    return 0;
  }

  // Modal continuation for System A G90 / G92 / G94 on coordinate-only blocks
  if (
    dialect.latheSystemA &&
    ctx.modal.cannedCycle !== null &&
    latheBoxStateMap.has(ctx.modal)
  ) {
    if (gCodes.includes(4)) return null;
    const hasCoords = block.words.some((w) =>
      ["X", "U", "Z", "W", "R"].includes(w.letter)
    );
    if (!hasCoords) return null;
    executeSystemABoxPass(ctx, block, null);
    return 0;
  }

  return null;
}
