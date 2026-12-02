import { getDialect } from "../dialects";
import type {
  DialectId,
  ModalState,
  MotionType,
  ToolDef,
  Vec3,
} from "../types";
import { computeArcGeometry } from "./arcs";
import type { CycleContext } from "./interpreter";
import type { GCodeWord, TokenizedBlock } from "./tokenizer";

const RAPID_RATE_MM_PER_MIN = 15000;
const MM_PER_INCH = 25.4;
const CHIP_BREAK_RETRACT_MM = 0.75;
const PECK_APPROACH_CLEARANCE_MM = 0.5;

const DRILL_CYCLE_CODES = new Set([73, 81, 82, 83, 84, 85]);
const POCKET_CYCLE_CODES = new Set([12, 13, 150]);
const MOTION_CANCEL_CODES = new Set([0, 1, 2, 3, 80]);
const NON_CYCLE_OVERRIDE_CODES = new Set([28, 30, 53]);

interface Pt2 {
  x: number;
  y: number;
}

interface Seg2 {
  a: Pt2;
  b: Pt2;
}

interface MillDrillState {
  code: "G81" | "G82" | "G83" | "G73" | "G84" | "G85" | "CYCLE81" | "CYCLE83";
  initialZ: number;
  rPlane: number;
  zDepth: number;
  qPeck: number;
  pDwellSec: number;
  siemensRetractZ?: number;
  siemensVari?: number;
  siemensDam?: number;
}

// Per-parse modal canned cycle parameter memory keyed by the live ModalState object.
const cycleStateMap = new WeakMap<ModalState, MillDrillState>();

function getWordEntry(
  block: TokenizedBlock,
  letter: string
): GCodeWord | undefined {
  return block.words.find((w) => w.letter === letter);
}

function getWord(block: TokenizedBlock, letter: string): number | undefined {
  return block.words.find((w) => w.letter === letter)?.value;
}

function getUnitScale(modal: ModalState): number {
  return modal.units === "in" ? MM_PER_INCH : 1;
}

function getWorkOffset(ctx: CycleContext): Vec3 {
  return ctx.opts.workOffsets[ctx.modal.workOffset] ?? { x: 0, y: 0, z: 0 };
}

function getEffectiveFeedMmPerMin(modal: ModalState): number {
  if (modal.feedRate <= 0) return 0;
  return modal.feedMode === "per_rev"
    ? modal.feedRate * modal.spindleRpm
    : modal.feedRate;
}

function resolveTool(
  ctx: CycleContext,
  dOverride?: number
): ToolDef | undefined {
  const { opts, modal } = ctx;
  if (dOverride !== undefined) {
    if (dOverride <= 0) return undefined;
    if (opts.tools[dOverride]) return opts.tools[dOverride];
  }
  if (modal.dOffset > 0 && opts.tools[modal.dOffset]) {
    return opts.tools[modal.dOffset];
  }
  return opts.tools[modal.toolNumber];
}

function resolvePocketToolRadius(
  ctx: CycleContext,
  dWord?: number
): number {
  if (dWord !== undefined && Math.trunc(dWord) === 0) {
    return 0;
  }
  const tool = resolveTool(
    ctx,
    dWord !== undefined ? Math.trunc(dWord) : undefined
  );
  if (!tool) return 0;
  const wear = tool.wearRadius ?? 0;
  return ctx.opts.cutterCompMode === "control"
    ? tool.diameter / 2 + wear
    : wear;
}

function parseDwellSeconds(
  word: GCodeWord | undefined,
  dialectId: DialectId
): number {
  if (!word) return 0;
  const val = Math.max(0, word.value);
  if (val <= 0) return 0;
  if (dialectId === "linuxcnc" || word.rawValue.includes(".")) {
    return val;
  }
  // In Fanuc/Haas/Mazak/Siemens integer P values >= 10 are milliseconds (e.g. P500 = 0.5s)
  return val >= 10 ? val / 1000 : val;
}

function emitLinearMove(
  ctx: CycleContext,
  lineNumber: number,
  type: "rapid" | "linear",
  to: Vec3,
  cycleTag: string,
  extra?: {
    dwellSec?: number;
    feedMmPerMin?: number;
    spindleState?: ModalState["spindleState"];
    threadPitchMm?: number;
    cutterComp?: "off" | "left" | "right";
  }
): void {
  const from = { ...ctx.currentPos };
  const dist = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  const dwellSec = extra?.dwellSec ?? 0;
  if (dist <= 1e-7 && dwellSec <= 0) return;

  const modal = ctx.modal;
  const feed = extra?.feedMmPerMin ?? getEffectiveFeedMmPerMin(modal);
  const rate = type === "rapid" ? RAPID_RATE_MM_PER_MIN : feed;
  const moveSec = rate > 0 ? (dist / rate) * 60 : 0;

  ctx.emitSegment({
    lineNumber,
    type,
    start: from,
    end: { ...to },
    plane: modal.plane,
    toolNumber: modal.toolNumber,
    hOffset: modal.hOffset,
    dOffset: modal.dOffset,
    cutterComp: extra?.cutterComp ?? "off",
    sourceCutterComp: extra?.cutterComp ?? "off",
    feedMmPerMin: type === "rapid" ? modal.feedRate : feed,
    spindleRpm: modal.spindleRpm,
    spindleState: extra?.spindleState ?? modal.spindleState,
    coolant: modal.coolant,
    workOffset: modal.workOffset,
    durationSec: moveSec + dwellSec,
    cycleTag,
    ...(extra?.threadPitchMm !== undefined
      ? { threadPitchMm: extra.threadPitchMm }
      : {}),
  });

  ctx.currentPos.x = to.x;
  ctx.currentPos.y = to.y;
  ctx.currentPos.z = to.z;
}

function emitArcMove(
  ctx: CycleContext,
  lineNumber: number,
  type: "cw_arc" | "ccw_arc",
  to: Vec3,
  center: Vec3,
  radius: number,
  arcLength: number,
  cycleTag: string,
  feedMmPerMin: number
): void {
  const from = { ...ctx.currentPos };
  const modal = ctx.modal;
  const durationSec = feedMmPerMin > 0 ? (arcLength / feedMmPerMin) * 60 : 0;

  ctx.emitSegment({
    lineNumber,
    type,
    start: from,
    end: { ...to },
    arcCenter: { ...center },
    arcRadius: radius,
    plane: "G17",
    toolNumber: modal.toolNumber,
    hOffset: modal.hOffset,
    dOffset: modal.dOffset,
    cutterComp: "off",
    sourceCutterComp: "off",
    feedMmPerMin,
    spindleRpm: modal.spindleRpm,
    spindleState: modal.spindleState,
    coolant: modal.coolant,
    workOffset: modal.workOffset,
    durationSec,
    cycleTag,
  });

  ctx.currentPos.x = to.x;
  ctx.currentPos.y = to.y;
  ctx.currentPos.z = to.z;
}

/* ============================================================================
 * Drilling / Tapping / Boring Cycles (G81–G85, G73, Siemens CYCLE81 / CYCLE83)
 * ========================================================================== */

function drillSingleHole(
  ctx: CycleContext,
  lineNumber: number,
  state: MillDrillState,
  holeX: number,
  holeY: number
): void {
  const { modal } = ctx;
  const effectiveFeed = getEffectiveFeedMmPerMin(modal);
  const retractZ =
    state.siemensRetractZ !== undefined
      ? state.siemensRetractZ
      : modal.retractMode === "initial"
        ? state.initialZ
        : state.rPlane;
  const tag = state.code;

  // Tapping diagnostics (G84)
  let tapPitchMm: number | undefined;
  if (state.code === "G84") {
    if (modal.spindleState === "off") {
      ctx.addDiagnostic(
        "error",
        "crash",
        "PROCESS_TAP_SPINDLE_OFF",
        lineNumber,
        "G84 rigid tapping commanded while spindle is off (M03 CW expected).",
        { position: { x: holeX, y: holeY, z: state.rPlane } }
      );
    }
    if (effectiveFeed <= 0) {
      ctx.addDiagnostic(
        "error",
        "syntax",
        "PROCESS_MISSING_FEED",
        lineNumber,
        "G84 tapping cycle requires a positive feedrate (F word).",
        { position: { x: holeX, y: holeY, z: state.rPlane } }
      );
    } else if (modal.spindleRpm > 0) {
      tapPitchMm = effectiveFeed / modal.spindleRpm;
      if (tapPitchMm > 10 || tapPitchMm < 0.1) {
        ctx.addDiagnostic(
          "warning",
          "syntax",
          "PROCESS_TAP_FEED_MISMATCH",
          lineNumber,
          `G84 tapping pitch ${tapPitchMm.toFixed(3)} mm/rev (F=${effectiveFeed.toFixed(1)} mm/min, S=${modal.spindleRpm} RPM) is outside normal 0.1–10 mm/rev range.`,
          { position: { x: holeX, y: holeY, z: state.rPlane } }
        );
      }
    }
  } else if (effectiveFeed <= 0) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "PROCESS_MISSING_FEED",
      lineNumber,
      `Canned cycle ${tag} commanded with zero feedrate (missing F word).`,
      { position: { x: holeX, y: holeY, z: state.rPlane } }
    );
  }

  // 1. Rapid XY to hole position at current Z
  emitLinearMove(
    ctx,
    lineNumber,
    "rapid",
    { x: holeX, y: holeY, z: ctx.currentPos.z },
    tag
  );

  // 2. Rapid Z to R-plane
  emitLinearMove(
    ctx,
    lineNumber,
    "rapid",
    { x: holeX, y: holeY, z: state.rPlane },
    tag
  );

  // 3. Cycle-specific Z operation
  if (state.code === "G81" || state.code === "CYCLE81") {
    emitLinearMove(
      ctx,
      lineNumber,
      "linear",
      { x: holeX, y: holeY, z: state.zDepth },
      tag
    );
    emitLinearMove(
      ctx,
      lineNumber,
      "rapid",
      { x: holeX, y: holeY, z: retractZ },
      tag
    );
    return;
  }

  if (state.code === "G82") {
    emitLinearMove(
      ctx,
      lineNumber,
      "linear",
      { x: holeX, y: holeY, z: state.zDepth },
      tag,
      { dwellSec: state.pDwellSec }
    );
    emitLinearMove(
      ctx,
      lineNumber,
      "rapid",
      { x: holeX, y: holeY, z: retractZ },
      tag
    );
    return;
  }

  if (state.code === "G83" || state.code === "G73" || state.code === "CYCLE83") {
    const isChipBreak =
      state.code === "G73" ||
      (state.code === "CYCLE83" && state.siemensVari === 0);
    const totalDepth = state.rPlane - state.zDepth;
    let curPeck = state.qPeck;
    const dam = state.siemensDam ?? 0;
    const minPeck = Math.min(curPeck, Math.max(0.5, curPeck * 0.25));

    if (curPeck <= 1e-6 || totalDepth <= 1e-6) {
      emitLinearMove(
        ctx,
        lineNumber,
        "linear",
        { x: holeX, y: holeY, z: state.zDepth },
        tag,
        { dwellSec: state.pDwellSec }
      );
      emitLinearMove(
        ctx,
        lineNumber,
        "rapid",
        { x: holeX, y: holeY, z: retractZ },
        tag
      );
      return;
    }

    let currentBottom = state.rPlane;
    let peckIndex = 0;
    const maxPecks = 5000;

    while (currentBottom > state.zDepth + 1e-6 && peckIndex < maxPecks) {
      const nextZ = Math.max(state.zDepth, currentBottom - curPeck);
      const isFinalPeck = nextZ <= state.zDepth + 1e-6;

      if (peckIndex > 0 && !isChipBreak) {
        // Rapid back down from R-plane to standoff just above previous peck bottom
        const approachZ = Math.min(
          state.rPlane,
          currentBottom + PECK_APPROACH_CLEARANCE_MM
        );
        if (approachZ < state.rPlane - 1e-6) {
          emitLinearMove(
            ctx,
            lineNumber,
            "rapid",
            { x: holeX, y: holeY, z: approachZ },
            tag
          );
        }
      }

      emitLinearMove(
        ctx,
        lineNumber,
        "linear",
        { x: holeX, y: holeY, z: nextZ },
        tag,
        isFinalPeck && state.pDwellSec > 0
          ? { dwellSec: state.pDwellSec }
          : undefined
      );

      currentBottom = nextZ;
      peckIndex += 1;

      if (!isFinalPeck) {
        if (isChipBreak) {
          const breakZ = Math.min(
            state.rPlane,
            currentBottom + CHIP_BREAK_RETRACT_MM
          );
          emitLinearMove(
            ctx,
            lineNumber,
            "rapid",
            { x: holeX, y: holeY, z: breakZ },
            tag
          );
        } else {
          emitLinearMove(
            ctx,
            lineNumber,
            "rapid",
            { x: holeX, y: holeY, z: state.rPlane },
            tag
          );
        }
      }

      if (dam > 0) {
        curPeck = Math.max(minPeck, curPeck - dam);
      }
    }

    // Final retract to G98 initial Z / G99 R-plane / Siemens RTP
    emitLinearMove(
      ctx,
      lineNumber,
      "rapid",
      { x: holeX, y: holeY, z: retractZ },
      tag
    );
    return;
  }

  if (state.code === "G84") {
    const reverseSpindle: ModalState["spindleState"] =
      modal.spindleState === "cw"
        ? "ccw"
        : modal.spindleState === "ccw"
          ? "cw"
          : "off";

    // Synchronized tap down
    emitLinearMove(
      ctx,
      lineNumber,
      "linear",
      { x: holeX, y: holeY, z: state.zDepth },
      tag,
      {
        spindleState: modal.spindleState,
        threadPitchMm: tapPitchMm,
      }
    );

    // Synchronized reversed spindle feed out to R-plane
    emitLinearMove(
      ctx,
      lineNumber,
      "linear",
      { x: holeX, y: holeY, z: state.rPlane },
      tag,
      {
        spindleState: reverseSpindle,
        threadPitchMm: tapPitchMm,
      }
    );

    // Rapid retract to G98 initial Z if above R-plane
    if (Math.abs(retractZ - state.rPlane) > 1e-6) {
      emitLinearMove(
        ctx,
        lineNumber,
        "rapid",
        { x: holeX, y: holeY, z: retractZ },
        tag,
        { spindleState: modal.spindleState }
      );
    }
    return;
  }

  if (state.code === "G85") {
    // Feed down to Z
    emitLinearMove(
      ctx,
      lineNumber,
      "linear",
      { x: holeX, y: holeY, z: state.zDepth },
      tag
    );
    // Feed back out to R-plane
    emitLinearMove(
      ctx,
      lineNumber,
      "linear",
      { x: holeX, y: holeY, z: state.rPlane },
      tag
    );
    // Rapid to G98 initial Z if different from R-plane
    if (Math.abs(retractZ - state.rPlane) > 1e-6) {
      emitLinearMove(
        ctx,
        lineNumber,
        "rapid",
        { x: holeX, y: holeY, z: retractZ },
        tag
      );
    }
  }
}

function executeDrillBlock(
  ctx: CycleContext,
  block: TokenizedBlock,
  newCycleG: number | null
): void {
  const { modal, opts } = ctx;
  const unitScale = getUnitScale(modal);
  const workOffset = getWorkOffset(ctx);
  const prevState = cycleStateMap.get(modal);

  const cycleCode: MillDrillState["code"] =
    newCycleG !== null
      ? (`G${newCycleG}` as MillDrillState["code"])
      : prevState!.code;

  const initialZ = prevState ? prevState.initialZ : ctx.currentPos.z;

  const rWord = getWord(block, "R");
  const zWord = getWord(block, "Z");
  const qWord = getWord(block, "Q");
  const pEntry = getWordEntry(block, "P");
  const xWord = getWord(block, "X");
  const yWord = getWord(block, "Y");
  const lWord = getWord(block, "L");

  let rPlane = prevState ? prevState.rPlane : ctx.currentPos.z;
  if (rWord !== undefined) {
    rPlane =
      modal.distanceMode === "abs"
        ? workOffset.z + rWord * unitScale
        : initialZ + rWord * unitScale;
  }

  let zDepth = prevState ? prevState.zDepth : rPlane;
  if (zWord !== undefined) {
    zDepth =
      modal.distanceMode === "abs"
        ? workOffset.z + zWord * unitScale
        : rPlane + zWord * unitScale;
  }

  const qPeck =
    qWord !== undefined
      ? Math.abs(qWord * unitScale)
      : (prevState?.qPeck ?? 0);

  const pDwellSec =
    pEntry !== undefined
      ? parseDwellSeconds(pEntry, opts.dialect)
      : (prevState?.pDwellSec ?? 0);

  const nextState: MillDrillState = {
    code: cycleCode,
    initialZ,
    rPlane,
    zDepth,
    qPeck,
    pDwellSec,
    ...(newCycleG === null && prevState
      ? {
          siemensRetractZ: prevState.siemensRetractZ,
          siemensVari: prevState.siemensVari,
          siemensDam: prevState.siemensDam,
        }
      : {}),
  };

  cycleStateMap.set(modal, nextState);
  modal.cannedCycle = cycleCode;

  // Respect L0 (store modal cycle without drilling on this block)
  if (lWord !== undefined && Math.trunc(lWord) <= 0) {
    if (xWord !== undefined || yWord !== undefined) {
      const targetX =
        xWord !== undefined
          ? modal.distanceMode === "abs"
            ? workOffset.x + xWord * unitScale
            : ctx.currentPos.x + xWord * unitScale
          : ctx.currentPos.x;
      const targetY =
        yWord !== undefined
          ? modal.distanceMode === "abs"
            ? workOffset.y + yWord * unitScale
            : ctx.currentPos.y + yWord * unitScale
          : ctx.currentPos.y;
      emitLinearMove(
        ctx,
        block.lineNumber,
        "rapid",
        { x: targetX, y: targetY, z: ctx.currentPos.z },
        cycleCode
      );
    }
    return;
  }

  const repeats = lWord !== undefined ? Math.max(1, Math.trunc(lWord)) : 1;
  for (let rep = 0; rep < repeats; rep++) {
    const holeX =
      xWord !== undefined
        ? modal.distanceMode === "abs"
          ? workOffset.x + xWord * unitScale
          : ctx.currentPos.x + xWord * unitScale
        : ctx.currentPos.x;
    const holeY =
      yWord !== undefined
        ? modal.distanceMode === "abs"
          ? workOffset.y + yWord * unitScale
          : ctx.currentPos.y + yWord * unitScale
        : ctx.currentPos.y;

    drillSingleHole(ctx, block.lineNumber, nextState, holeX, holeY);
  }
}

function executeSiemensCycle(ctx: CycleContext, block: TokenizedBlock): boolean {
  const cycle = block.siemensCycle;
  if (!cycle) return false;
  const name = cycle.name.toUpperCase();
  if (name !== "CYCLE81" && name !== "CYCLE83") return false;

  const { modal } = ctx;
  const unitScale = getUnitScale(modal);
  const workOffset = getWorkOffset(ctx);
  const args = cycle.args;

  const rtpArg = args[0] ?? null;
  const rfpArg = args[1] ?? 0;
  const sdisArg = args[2] ?? 0;
  const dpArg = args[3] ?? null;
  const dprArg = args[4] ?? null;

  const rfp = workOffset.z + rfpArg * unitScale;
  const sdis = Math.abs(sdisArg * unitScale);
  const rPlane = rfp + sdis;
  const retractZ =
    rtpArg !== null
      ? workOffset.z + rtpArg * unitScale
      : Math.max(ctx.currentPos.z, rPlane);

  let zDepth = rfp;
  if (dpArg !== null) {
    zDepth = workOffset.z + dpArg * unitScale;
  } else if (dprArg !== null) {
    zDepth = rfp - Math.abs(dprArg) * unitScale;
  }

  let qPeck = 0;
  let pDwellSec = 0;
  let siemensVari = 1;
  let siemensDam = 0;

  if (name === "CYCLE83") {
    const fdepArg = args[5] ?? null;
    const fdprArg = args[6] ?? null;
    const damArg = args[7] ?? null;
    const dtbArg = args[8] ?? null;
    const variArg = args[11] ?? null;

    if (fdepArg !== null) {
      const fdepZ = workOffset.z + fdepArg * unitScale;
      if (fdepZ < rfp && zDepth < rfp) {
        qPeck = Math.abs(rfp - fdepZ);
      } else {
        // Positive first-peck depth convention (e.g. CYCLE83(10, 0, 2, -25, , 5))
        qPeck = Math.abs(fdepArg * unitScale);
      }
    } else if (fdprArg !== null) {
      qPeck = Math.abs(fdprArg * unitScale);
    } else {
      qPeck = Math.max(1, Math.abs(rfp - zDepth) / 3);
    }

    if (damArg !== null) siemensDam = Math.abs(damArg * unitScale);
    if (dtbArg !== null && dtbArg > 0) pDwellSec = dtbArg;
    if (variArg !== null) siemensVari = Math.trunc(variArg);
  }

  const state: MillDrillState = {
    code: name,
    initialZ: retractZ,
    rPlane,
    zDepth,
    qPeck,
    pDwellSec,
    siemensRetractZ: retractZ,
    siemensVari,
    siemensDam,
  };

  const isModalCall = /\bMCALL\b/i.test(block.rawLine);
  if (isModalCall) {
    cycleStateMap.set(modal, state);
    modal.cannedCycle = name;
  }

  const xWord = getWord(block, "X");
  const yWord = getWord(block, "Y");
  const holeX =
    xWord !== undefined
      ? modal.distanceMode === "abs"
        ? workOffset.x + xWord * unitScale
        : ctx.currentPos.x + xWord * unitScale
      : ctx.currentPos.x;
  const holeY =
    yWord !== undefined
      ? modal.distanceMode === "abs"
        ? workOffset.y + yWord * unitScale
        : ctx.currentPos.y + yWord * unitScale
      : ctx.currentPos.y;

  // MCALL without XY on the call line stores modal cycle for subsequent XY lines
  if (isModalCall && xWord === undefined && yWord === undefined) {
    return true;
  }

  drillSingleHole(ctx, block.lineNumber, state, holeX, holeY);
  return true;
}

/* ============================================================================
 * Haas G12 (CW) / G13 (CCW) Circular Pocket Milling
 * ========================================================================== */

function executeCircularPocket(
  ctx: CycleContext,
  block: TokenizedBlock,
  isClockwise: boolean
): void {
  const { modal } = ctx;
  const unitScale = getUnitScale(modal);
  const workOffset = getWorkOffset(ctx);
  const tag = isClockwise ? "G12" : "G13";
  const arcType: "cw_arc" | "ccw_arc" = isClockwise ? "cw_arc" : "ccw_arc";

  const xWord = getWord(block, "X");
  const yWord = getWord(block, "Y");
  const zWord = getWord(block, "Z");
  const iWord = getWord(block, "I");
  const kWord = getWord(block, "K");
  const qWord = getWord(block, "Q");
  const dWord = getWord(block, "D");
  const lWord = getWord(block, "L");

  if (iWord === undefined && kWord === undefined) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "SYNTAX_INVALID_POCKET",
      block.lineNumber,
      `${tag} circular pocket requires I (radius) or I/K/Q parameters.`
    );
    return;
  }

  const effectiveFeed = getEffectiveFeedMmPerMin(modal);
  if (effectiveFeed <= 0) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "PROCESS_MISSING_FEED",
      block.lineNumber,
      `${tag} circular pocket commanded with zero feedrate (missing F word).`
    );
  }

  const toolRadius = resolvePocketToolRadius(ctx, dWord);

  let passRadii: number[] = [];
  if (kWord !== undefined) {
    const outerRadius = Math.abs(kWord) * unitScale;
    const rFinal = outerRadius - toolRadius;
    if (rFinal <= 1e-4) {
      ctx.addDiagnostic(
        "error",
        "syntax",
        "SYNTAX_INVALID_POCKET",
        block.lineNumber,
        `${tag} final pocket radius (${outerRadius.toFixed(2)} mm) is too small for tool radius (${toolRadius.toFixed(2)} mm).`
      );
      return;
    }

    const step =
      qWord !== undefined && Math.abs(qWord) > 1e-6
        ? Math.abs(qWord) * unitScale
        : iWord !== undefined && Math.abs(iWord) > 1e-6
          ? Math.abs(iWord) * unitScale
          : Math.max(0.5, rFinal / 3);

    const firstCandidate =
      iWord !== undefined ? Math.abs(iWord) * unitScale - toolRadius : step;
    let r =
      firstCandidate > 0.1
        ? Math.min(rFinal, firstCandidate)
        : Math.min(rFinal, step);

    while (r < rFinal - 1e-4) {
      passRadii.push(r);
      r += step;
    }
    passRadii.push(rFinal);
  } else {
    const outerRadius = Math.abs(iWord!) * unitScale;
    const rFinal = outerRadius - toolRadius;
    if (rFinal <= 1e-4) {
      ctx.addDiagnostic(
        "error",
        "syntax",
        "SYNTAX_INVALID_POCKET",
        block.lineNumber,
        `${tag} pocket radius (${outerRadius.toFixed(2)} mm) is too small for tool radius (${toolRadius.toFixed(2)} mm).`
      );
      return;
    }
    passRadii = [rFinal];
  }

  // Optional XY positioning before plunging
  const cx =
    xWord !== undefined
      ? modal.distanceMode === "abs"
        ? workOffset.x + xWord * unitScale
        : ctx.currentPos.x + xWord * unitScale
      : ctx.currentPos.x;
  const cy =
    yWord !== undefined
      ? modal.distanceMode === "abs"
        ? workOffset.y + yWord * unitScale
        : ctx.currentPos.y + yWord * unitScale
      : ctx.currentPos.y;

  if (Math.hypot(cx - ctx.currentPos.x, cy - ctx.currentPos.y) > 1e-6) {
    emitLinearMove(
      ctx,
      block.lineNumber,
      "rapid",
      { x: cx, y: cy, z: ctx.currentPos.z },
      tag
    );
  }

  // Compute Z depth passes
  const numZPasses =
    lWord !== undefined && Math.trunc(lWord) >= 1 ? Math.trunc(lWord) : 1;
  const startZ = ctx.currentPos.z;
  const zTargets: number[] = [];

  if (zWord === undefined) {
    zTargets.push(startZ);
  } else if (modal.distanceMode === "inc") {
    const dz = zWord * unitScale;
    for (let p = 1; p <= numZPasses; p++) {
      zTargets.push(startZ + p * dz);
    }
  } else {
    const finalZ = workOffset.z + zWord * unitScale;
    if (numZPasses === 1) {
      zTargets.push(finalZ);
    } else {
      const zTop =
        finalZ < workOffset.z && startZ > workOffset.z ? workOffset.z : startZ;
      for (let p = 1; p <= numZPasses; p++) {
        zTargets.push(zTop + ((finalZ - zTop) * p) / numZPasses);
      }
    }
  }

  for (const passZ of zTargets) {
    // Plunge to passZ at pocket center
    emitLinearMove(
      ctx,
      block.lineNumber,
      "linear",
      { x: cx, y: cy, z: passZ },
      tag
    );

    let curR = 0;
    for (const r of passRadii) {
      // Semicircular tangent transition from (cx + curR, cy) -> (cx + r, cy)
      const deltaR = r - curR;
      if (deltaR > 1e-5) {
        const transRadius = deltaR / 2;
        const transCenter: Vec3 = {
          x: cx + curR + transRadius,
          y: cy,
          z: passZ,
        };
        emitArcMove(
          ctx,
          block.lineNumber,
          arcType,
          { x: cx + r, y: cy, z: passZ },
          transCenter,
          transRadius,
          Math.PI * transRadius,
          tag,
          effectiveFeed
        );
      }

      // Full 360-degree circular pass at radius r centered at (cx, cy)
      emitArcMove(
        ctx,
        block.lineNumber,
        arcType,
        { x: cx + r, y: cy, z: passZ },
        { x: cx, y: cy, z: passZ },
        r,
        2 * Math.PI * r,
        tag,
        effectiveFeed
      );
      curR = r;
    }

    // Semicircular tangent lead-out back to center (cx, cy)
    if (curR > 1e-5) {
      const outRadius = curR / 2;
      emitArcMove(
        ctx,
        block.lineNumber,
        arcType,
        { x: cx, y: cy, z: passZ },
        { x: cx + outRadius, y: cy, z: passZ },
        outRadius,
        Math.PI * outRadius,
        tag,
        effectiveFeed
      );
    }
  }
}

/* ============================================================================
 * 2D Computational Geometry Primitives for Haas G150 Concave Pocket Milling
 * ========================================================================== */

function dist2(a: Pt2, b: Pt2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function cross2(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function signedArea2(poly: Pt2[]): number {
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return area2;
}

function pointInPolygon(pt: Pt2, poly: Pt2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersects =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function distPointToSegment(p: Pt2, a: Pt2, b: Pt2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return dist2(p, a);
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq)
  );
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function segmentsIntersectProperOrTouch(
  a: Pt2,
  b: Pt2,
  c: Pt2,
  d: Pt2
): boolean {
  const rX = b.x - a.x;
  const rY = b.y - a.y;
  const sX = d.x - c.x;
  const sY = d.y - c.y;
  const denom = cross2(rX, rY, sX, sY);
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;

  if (Math.abs(denom) < 1e-12) {
    // Collinear overlap check
    if (Math.abs(cross2(qpx, qpy, rX, rY)) > 1e-9) return false;
    const rLenSq = rX * rX + rY * rY;
    if (rLenSq < 1e-12) return false;
    const t0 = (qpx * rX + qpy * rY) / rLenSq;
    const t1 = ((d.x - a.x) * rX + (d.y - a.y) * rY) / rLenSq;
    return Math.max(0, Math.min(t0, t1)) <= Math.min(1, Math.max(t0, t1)) + 1e-9;
  }

  const t = cross2(qpx, qpy, sX, sY) / denom;
  const u = cross2(qpx, qpy, rX, rY) / denom;
  return t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9;
}

function distSegmentToSegment(a: Pt2, b: Pt2, c: Pt2, d: Pt2): number {
  if (segmentsIntersectProperOrTouch(a, b, c, d)) return 0;
  return Math.min(
    distPointToSegment(a, c, d),
    distPointToSegment(b, c, d),
    distPointToSegment(c, a, b),
    distPointToSegment(d, a, b)
  );
}

function distSegmentToPolygonBoundary(a: Pt2, b: Pt2, poly: Pt2[]): number {
  let minD = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const p1 = poly[i];
    const p2 = poly[(i + 1) % poly.length];
    const d = distSegmentToSegment(a, b, p1, p2);
    if (d < minD) minD = d;
    if (minD <= 0) return 0;
  }
  return minD;
}

function isSegmentStrictlySafe(
  a: Pt2,
  b: Pt2,
  poly: Pt2[],
  minClearance: number
): boolean {
  const mid: Pt2 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (
    !pointInPolygon(a, poly) ||
    !pointInPolygon(b, poly) ||
    !pointInPolygon(mid, poly)
  ) {
    return false;
  }
  return distSegmentToPolygonBoundary(a, b, poly) >= minClearance;
}

function intersectInfiniteLines(
  p1: Pt2,
  d1: Pt2,
  p2: Pt2,
  d2: Pt2
): Pt2 | null {
  const denom = cross2(d1.x, d1.y, d2.x, d2.y);
  if (Math.abs(denom) < 1e-9) return null;
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const t = cross2(dx, dy, d2.x, d2.y) / denom;
  return { x: p1.x + t * d1.x, y: p1.y + t * d1.y };
}

function intersectSegmentsStrict(
  a: Pt2,
  b: Pt2,
  c: Pt2,
  d: Pt2
): { t: number; u: number; pt: Pt2 } | null {
  const rX = b.x - a.x;
  const rY = b.y - a.y;
  const sX = d.x - c.x;
  const sY = d.y - c.y;
  const denom = cross2(rX, rY, sX, sY);
  if (Math.abs(denom) < 1e-10) return null;
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;
  const t = cross2(qpx, qpy, sX, sY) / denom;
  const u = cross2(qpx, qpy, rX, rY) / denom;
  if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) {
    return { t, u, pt: { x: a.x + t * rX, y: a.y + t * rY } };
  }
  return null;
}

interface ShiftedEdge {
  origStart: Pt2;
  origEnd: Pt2;
  a: Pt2;
  b: Pt2;
  dir: Pt2;
}

/**
 * Computes exact inward offset closed CCW loop(s) for any simple convex or concave
 * CCW polygon `poly` at distance `d`.
 *
 * Uses shifted edges + convex miters + reflex corner circular arcs + iterative
 * collapsed-edge pruning + self-intersection planar splitting & exact boundary-distance
 * filtering so self-intersections / pinched necks / re-entrant corners are handled safely.
 */
function offsetPolygonInward(poly: Pt2[], d: number): Pt2[][] {
  if (poly.length < 3) return [];
  if (d <= 1e-6) return [poly.map((p) => ({ ...p }))];

  let edges: ShiftedEdge[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p0 = poly[i];
    const p1 = poly[(i + 1) % poly.length];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const dir: Pt2 = { x: dx / len, y: dy / len };
    // Left (inward) normal for CCW polygon
    const nx = -dir.y;
    const ny = dir.x;
    edges.push({
      origStart: p0,
      origEnd: p1,
      a: { x: p0.x + nx * d, y: p0.y + ny * d },
      b: { x: p1.x + nx * d, y: p1.y + ny * d },
      dir,
    });
  }

  if (edges.length < 3) return [];

  // Iteratively prune any shifted edge that collapses (reverses) between its two neighbors
  for (let iter = 0; iter < edges.length; iter++) {
    if (edges.length < 3) break;
    const trimmedStarts: Pt2[] = new Array(edges.length);
    const trimmedEnds: Pt2[] = new Array(edges.length);

    for (let i = 0; i < edges.length; i++) {
      const prev = edges[(i - 1 + edges.length) % edges.length];
      const curr = edges[i];
      const c = cross2(prev.dir.x, prev.dir.y, curr.dir.x, curr.dir.y);
      if (c > 1e-6) {
        const inter = intersectInfiniteLines(prev.a, prev.dir, curr.a, curr.dir);
        if (inter && dist2(inter, curr.origStart) <= d * 5) {
          trimmedEnds[(i - 1 + edges.length) % edges.length] = inter;
          trimmedStarts[i] = inter;
        } else {
          trimmedEnds[(i - 1 + edges.length) % edges.length] = prev.b;
          trimmedStarts[i] = curr.a;
        }
      } else {
        trimmedEnds[(i - 1 + edges.length) % edges.length] = prev.b;
        trimmedStarts[i] = curr.a;
      }
    }

    let removedAny = false;
    const surviving: ShiftedEdge[] = [];
    for (let i = 0; i < edges.length; i++) {
      const s = trimmedStarts[i];
      const e = trimmedEnds[i];
      const dot = (e.x - s.x) * edges[i].dir.x + (e.y - s.y) * edges[i].dir.y;
      if (dot < -1e-5) {
        removedAny = true;
      } else {
        surviving.push(edges[i]);
      }
    }
    if (!removedAny) break;
    edges = surviving;
  }

  if (edges.length < 3) return [];

  // Build raw offset segment list (straight edges + CW circular arcs at reflex corners)
  const rawSegs: Seg2[] = [];
  const edgeStarts: Pt2[] = new Array(edges.length);
  const edgeEnds: Pt2[] = new Array(edges.length);
  const cornerArcs: (Pt2[] | null)[] = new Array(edges.length).fill(null);

  for (let i = 0; i < edges.length; i++) {
    const prevIdx = (i - 1 + edges.length) % edges.length;
    const prev = edges[prevIdx];
    const curr = edges[i];
    const c = cross2(prev.dir.x, prev.dir.y, curr.dir.x, curr.dir.y);

    if (c > 1e-6) {
      // Convex interior corner -> miter intersection
      const inter = intersectInfiniteLines(prev.a, prev.dir, curr.a, curr.dir);
      if (inter && dist2(inter, curr.origStart) <= d * 5) {
        edgeEnds[prevIdx] = inter;
        edgeStarts[i] = inter;
      } else {
        edgeEnds[prevIdx] = prev.b;
        edgeStarts[i] = curr.a;
      }
    } else if (c < -1e-6) {
      // Reflex (concave / re-entrant) corner -> roll CW around corner vertex at radius d
      edgeEnds[prevIdx] = prev.b;
      edgeStarts[i] = curr.a;
      const pivot = curr.origStart;
      const a0 = Math.atan2(prev.b.y - pivot.y, prev.b.x - pivot.x);
      const a1 = Math.atan2(curr.a.y - pivot.y, curr.a.x - pivot.x);
      let sweep = a1 - a0;
      while (sweep > 0) sweep -= 2 * Math.PI;
      while (sweep < -2 * Math.PI) sweep += 2 * Math.PI;
      const steps = Math.max(6, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
      const pts: Pt2[] = [];
      for (let s = 0; s <= steps; s++) {
        const ang = a0 + (sweep * s) / steps;
        pts.push({
          x: pivot.x + d * Math.cos(ang),
          y: pivot.y + d * Math.sin(ang),
        });
      }
      cornerArcs[i] = pts;
    } else {
      edgeEnds[prevIdx] = prev.b;
      edgeStarts[i] = curr.a;
    }
  }

  for (let i = 0; i < edges.length; i++) {
    const arcPts = cornerArcs[i];
    if (arcPts && arcPts.length >= 2) {
      for (let k = 0; k < arcPts.length - 1; k++) {
        if (dist2(arcPts[k], arcPts[k + 1]) > 1e-6) {
          rawSegs.push({ a: arcPts[k], b: arcPts[k + 1] });
        }
      }
    } else {
      const prevEnd = edgeEnds[(i - 1 + edges.length) % edges.length];
      if (dist2(prevEnd, edgeStarts[i]) > 1e-5) {
        rawSegs.push({ a: prevEnd, b: edgeStarts[i] });
      }
    }
    if (dist2(edgeStarts[i], edgeEnds[i]) > 1e-6) {
      rawSegs.push({ a: edgeStarts[i], b: edgeEnds[i] });
    }
  }

  if (rawSegs.length < 3) return [];

  // Split raw segments at any pairwise non-adjacent self-intersections
  const splitParams: number[][] = rawSegs.map(() => [0, 1]);
  for (let i = 0; i < rawSegs.length; i++) {
    for (let j = i + 2; j < rawSegs.length; j++) {
      if (i === 0 && j === rawSegs.length - 1) continue;
      const hit = intersectSegmentsStrict(
        rawSegs[i].a,
        rawSegs[i].b,
        rawSegs[j].a,
        rawSegs[j].b
      );
      if (hit) {
        splitParams[i].push(hit.t);
        splitParams[j].push(hit.u);
      }
    }
  }

  // Filter atomic sub-segments: keep only segments strictly inside `poly` at distance >= d - tol
  const validSegs: Seg2[] = [];
  const distTol = Math.max(0.08, d * 0.015);
  for (let i = 0; i < rawSegs.length; i++) {
    const ts = splitParams[i].sort((a, b) => a - b);
    const s = rawSegs[i];
    for (let k = 0; k < ts.length - 1; k++) {
      const t0 = ts[k];
      const t1 = ts[k + 1];
      if (t1 - t0 < 1e-7) continue;
      const p0: Pt2 = {
        x: s.a.x + (s.b.x - s.a.x) * t0,
        y: s.a.y + (s.b.y - s.a.y) * t0,
      };
      const p1: Pt2 = {
        x: s.a.x + (s.b.x - s.a.x) * t1,
        y: s.a.y + (s.b.y - s.a.y) * t1,
      };
      if (dist2(p0, p1) < 1e-5) continue;
      if (isSegmentStrictlySafe(p0, p1, poly, d - distTol)) {
        validSegs.push({ a: p0, b: p1 });
      }
    }
  }

  if (validSegs.length < 3) return [];

  // Chain surviving directed segments head-to-tail into closed CCW loops
  const used = new Array<boolean>(validSegs.length).fill(false);
  const loops: Pt2[][] = [];
  const joinTol = 0.05;

  for (let startIdx = 0; startIdx < validSegs.length; startIdx++) {
    if (used[startIdx]) continue;
    used[startIdx] = true;
    const chain: Pt2[] = [validSegs[startIdx].a, validSegs[startIdx].b];

    while (true) {
      const tail = chain[chain.length - 1];
      if (chain.length >= 3 && dist2(tail, chain[0]) <= joinTol) {
        break;
      }
      let bestIdx = -1;
      let bestDist = joinTol;
      for (let j = 0; j < validSegs.length; j++) {
        if (used[j]) continue;
        const dd = dist2(tail, validSegs[j].a);
        if (dd < bestDist) {
          bestDist = dd;
          bestIdx = j;
        }
      }
      if (bestIdx === -1) break;
      used[bestIdx] = true;
      chain.push(validSegs[bestIdx].b);
    }

    if (chain.length >= 4 && dist2(chain[chain.length - 1], chain[0]) <= joinTol) {
      chain.pop(); // remove closing duplicate
      if (chain.length >= 3 && signedArea2(chain) > 1e-3) {
        loops.push(chain);
      }
    }
  }

  return loops;
}

function generateClippedScanlines(
  loops: Pt2[][],
  poly: Pt2[],
  minClearance: number,
  stepover: number,
  scanAlongX: boolean
): Seg2[] {
  if (loops.length === 0) return [];

  let minU = Infinity;
  let maxU = -Infinity;
  const vertexUs: number[] = [];

  for (const loop of loops) {
    for (const p of loop) {
      const u = scanAlongX ? p.y : p.x;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      vertexUs.push(u);
    }
  }

  const spanU = maxU - minU;
  if (spanU < 1e-4) return [];

  const step = Math.max(0.25, stepover);
  const margin = Math.min(0.25, step * 0.2, spanU * 0.25);
  const scanCoords: number[] = [];

  if (spanU <= 2 * margin + 1e-4) {
    scanCoords.push((minU + maxU) / 2);
  } else {
    for (let u = minU + margin; u <= maxU - margin + 1e-6; u += step) {
      scanCoords.push(u);
    }
    const last = scanCoords[scanCoords.length - 1];
    if (maxU - margin - last > step * 0.25) {
      scanCoords.push(maxU - margin);
    }
  }

  const spans: Seg2[] = [];
  const safeClearance = Math.max(0, minClearance - 0.12);

  for (let rawU of scanCoords) {
    // Nudge slightly if aligned with any vertex coordinate to guarantee even crossings
    if (vertexUs.some((vu) => Math.abs(vu - rawU) < 1e-4)) {
      rawU = rawU + 2e-4 < maxU ? rawU + 2e-4 : rawU - 2e-4;
    }

    const crossings: number[] = [];
    for (const loop of loops) {
      for (let i = 0; i < loop.length; i++) {
        const p0 = loop[i];
        const p1 = loop[(i + 1) % loop.length];
        const u0 = scanAlongX ? p0.y : p0.x;
        const u1 = scanAlongX ? p1.y : p1.x;
        const v0 = scanAlongX ? p0.x : p0.y;
        const v1 = scanAlongX ? p1.x : p1.y;

        if ((u0 <= rawU && rawU < u1) || (u1 <= rawU && rawU < u0)) {
          const t = (rawU - u0) / (u1 - u0);
          crossings.push(v0 + t * (v1 - v0));
        }
      }
    }

    crossings.sort((a, b) => a - b);
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const vStart = crossings[k];
      const vEnd = crossings[k + 1];
      if (vEnd - vStart < 0.05) continue;
      const a: Pt2 = scanAlongX
        ? { x: vStart, y: rawU }
        : { x: rawU, y: vStart };
      const b: Pt2 = scanAlongX ? { x: vEnd, y: rawU } : { x: rawU, y: vEnd };
      if (isSegmentStrictlySafe(a, b, poly, safeClearance)) {
        spans.push({ a, b });
      }
    }
  }

  return spans;
}

/* ============================================================================
 * Haas G150 General Purpose Pocket Milling
 * ========================================================================== */

function extractG150ContourPolygon(
  ctx: CycleContext,
  pNumber: number,
  fallbackStart: Pt2,
  lineNumber: number
): Pt2[] | null {
  const { rawBlocks, subprogramTable, modal } = ctx;
  const unitScale = getUnitScale(modal);
  const workOffset = getWorkOffset(ctx);

  let startIndex: number | undefined = subprogramTable.nLabels.get(pNumber);
  let endIndex = rawBlocks.length - 1;

  if (startIndex === undefined) {
    const oSub = subprogramTable.oSubprograms.get(pNumber);
    if (oSub) {
      startIndex = oSub.startIndex;
      endIndex = oSub.endIndex;
    }
  }

  if (startIndex === undefined) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "SYNTAX_INVALID_POCKET",
      lineNumber,
      `G150 pocket contour subprogram P${pNumber} (N${pNumber}/O${pNumber}) not found.`
    );
    return null;
  }

  let localMotion: MotionType = "linear";
  let localDistMode = modal.distanceMode;
  let localArcDistMode = modal.arcDistanceMode;
  let curX = fallbackStart.x;
  let curY = fallbackStart.y;
  let hasStarted = false;
  const pts: Pt2[] = [];

  for (let idx = startIndex; idx <= endIndex; idx++) {
    const b = rawBlocks[idx];
    if (idx > startIndex && b.programNumber !== null) break;

    const mCodes = b.words
      .filter((w) => w.letter === "M")
      .map((w) => Math.trunc(w.value));
    const isM99 = mCodes.includes(99);
    const isProgEnd = mCodes.includes(30) || mCodes.includes(2);
    if (isProgEnd) break;

    for (const w of b.words) {
      if (w.letter === "G") {
        const g = Math.round(w.value * 10) / 10;
        if (g === 0) localMotion = "rapid";
        else if (g === 1) localMotion = "linear";
        else if (g === 2) localMotion = "cw_arc";
        else if (g === 3) localMotion = "ccw_arc";
        else if (g === 90) localDistMode = "abs";
        else if (g === 91) localDistMode = "inc";
        else if (g === 90.1) localArcDistMode = "abs";
        else if (g === 91.1) localArcDistMode = "inc";
      }
    }

    const xWord = getWord(b, "X");
    const yWord = getWord(b, "Y");
    const iWord = getWord(b, "I");
    const jWord = getWord(b, "J");
    const rWord = getWord(b, "R") ?? b.crRadius;

    const hasXY = xWord !== undefined || yWord !== undefined;
    const isArc = localMotion === "cw_arc" || localMotion === "ccw_arc";
    const hasArc = iWord !== undefined || jWord !== undefined || rWord !== undefined;

    if (hasXY || (isArc && hasArc)) {
      const nextX =
        xWord !== undefined
          ? localDistMode === "abs"
            ? workOffset.x + xWord * unitScale
            : curX + xWord * unitScale
          : curX;
      const nextY =
        yWord !== undefined
          ? localDistMode === "abs"
            ? workOffset.y + yWord * unitScale
            : curY + yWord * unitScale
          : curY;

      if (!hasStarted) {
        hasStarted = true;
        if (xWord !== undefined && yWord !== undefined && !isArc) {
          pts.push({ x: nextX, y: nextY });
          curX = nextX;
          curY = nextY;
          if (isM99) break;
          continue;
        } else {
          pts.push({ x: curX, y: curY });
        }
      }

      if (isArc && hasArc) {
        const arc = computeArcGeometry({
          plane: "G17",
          isClockwise: localMotion === "cw_arc",
          start: { x: curX, y: curY, z: 0 },
          end: { x: nextX, y: nextY, z: 0 },
          i: iWord !== undefined ? iWord * unitScale : undefined,
          j: jWord !== undefined ? jWord * unitScale : undefined,
          radius: rWord !== undefined ? rWord * unitScale : undefined,
          arcDistanceMode: localArcDistMode,
          lineNumber: b.lineNumber,
        });
        const steps = Math.max(
          4,
          Math.min(72, Math.ceil(Math.abs(arc.sweepAngle) / (Math.PI / 18)))
        );
        for (let s = 1; s <= steps; s++) {
          const ang = arc.startAngle + (arc.sweepAngle * s) / steps;
          const p: Pt2 = {
            x: arc.center.x + arc.radius * Math.cos(ang),
            y: arc.center.y + arc.radius * Math.sin(ang),
          };
          if (pts.length === 0 || dist2(pts[pts.length - 1], p) > 1e-5) {
            pts.push(p);
          }
        }
      } else {
        const p: Pt2 = { x: nextX, y: nextY };
        if (pts.length === 0 || dist2(pts[pts.length - 1], p) > 1e-5) {
          pts.push(p);
        }
      }

      curX = nextX;
      curY = nextY;
    }

    if (isM99) break;
  }

  if (pts.length < 4) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "SYNTAX_INVALID_POCKET",
      lineNumber,
      `G150 pocket contour P${pNumber} is empty or has fewer than 3 edges.`
    );
    return null;
  }

  // Verify contour closes back onto its start vertex
  if (dist2(pts[0], pts[pts.length - 1]) > 0.15) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "SYNTAX_INVALID_POCKET",
      lineNumber,
      `G150 pocket contour P${pNumber} is not closed (gap ${dist2(pts[0], pts[pts.length - 1]).toFixed(2)} mm).`
    );
    return null;
  }

  // Drop closing duplicate vertex
  const ring = pts.slice(0, -1);
  if (ring.length < 3 || Math.abs(signedArea2(ring)) < 1e-3) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "SYNTAX_INVALID_POCKET",
      lineNumber,
      `G150 pocket contour P${pNumber} has zero/degenerate area.`
    );
    return null;
  }

  // Normalize contour orientation to CCW
  if (signedArea2(ring) < 0) {
    ring.reverse();
  }

  return ring;
}

function emitSafePocketLevel(
  ctx: CycleContext,
  lineNumber: number,
  passZ: number,
  rPlane: number,
  poly: Pt2[],
  loops: Pt2[][],
  clearance: number,
  stepover: number,
  scanAlongX: boolean,
  runScanlines: boolean,
  feedMmPerMin: number
): void {
  const safeClearance = Math.max(0, clearance - 0.12);

  const transitionTo = (target: Pt2) => {
    const curPt: Pt2 = { x: ctx.currentPos.x, y: ctx.currentPos.y };
    const atPassZ = Math.abs(ctx.currentPos.z - passZ) < 1e-4;

    if (atPassZ && dist2(curPt, target) < 1e-5) return;

    if (
      atPassZ &&
      isSegmentStrictlySafe(curPt, target, poly, safeClearance)
    ) {
      emitLinearMove(
        ctx,
        lineNumber,
        "linear",
        { x: target.x, y: target.y, z: passZ },
        "G150",
        { feedMmPerMin, cutterComp: "off" }
      );
      return;
    }

    // Safe retract -> rapid XY -> plunge Z
    if (ctx.currentPos.z < rPlane - 1e-4) {
      emitLinearMove(
        ctx,
        lineNumber,
        "rapid",
        { x: ctx.currentPos.x, y: ctx.currentPos.y, z: rPlane },
        "G150",
        { cutterComp: "off" }
      );
    }
    if (dist2({ x: ctx.currentPos.x, y: ctx.currentPos.y }, target) > 1e-5) {
      emitLinearMove(
        ctx,
        lineNumber,
        "rapid",
        { x: target.x, y: target.y, z: ctx.currentPos.z },
        "G150",
        { cutterComp: "off" }
      );
    }
    if (ctx.currentPos.z > rPlane + 1e-4) {
      emitLinearMove(
        ctx,
        lineNumber,
        "rapid",
        { x: target.x, y: target.y, z: rPlane },
        "G150",
        { cutterComp: "off" }
      );
    }
    emitLinearMove(
      ctx,
      lineNumber,
      "linear",
      { x: target.x, y: target.y, z: passZ },
      "G150",
      { feedMmPerMin, cutterComp: "off" }
    );
  };

  if (runScanlines) {
    const spans = generateClippedScanlines(
      loops,
      poly,
      clearance,
      stepover,
      scanAlongX
    );
    const remaining = spans.map((s) => ({ ...s }));

    while (remaining.length > 0) {
      const curPt: Pt2 = { x: ctx.currentPos.x, y: ctx.currentPos.y };
      const atPassZ = Math.abs(ctx.currentPos.z - passZ) < 1e-4;

      let chosenIdx = 0;
      let chosenReverse = false;

      if (atPassZ) {
        // Prefer a span reachable via a safe direct feed (avoiding unnecessary retracts),
        // picking the shortest safe transition first; otherwise nearest retract target.
        let bestSafeDist = Infinity;
        let bestAnyDist = Infinity;
        let bestAnyIdx = 0;
        let bestAnyRev = false;

        for (let i = 0; i < remaining.length; i++) {
          const sp = remaining[i];
          const dA = dist2(curPt, sp.a);
          const dB = dist2(curPt, sp.b);

          if (dA < bestAnyDist) {
            bestAnyDist = dA;
            bestAnyIdx = i;
            bestAnyRev = false;
          }
          if (dB < bestAnyDist) {
            bestAnyDist = dB;
            bestAnyIdx = i;
            bestAnyRev = true;
          }

          if (
            dA < bestSafeDist &&
            isSegmentStrictlySafe(curPt, sp.a, poly, safeClearance)
          ) {
            bestSafeDist = dA;
            chosenIdx = i;
            chosenReverse = false;
          }
          if (
            dB < bestSafeDist &&
            isSegmentStrictlySafe(curPt, sp.b, poly, safeClearance)
          ) {
            bestSafeDist = dB;
            chosenIdx = i;
            chosenReverse = true;
          }
        }

        if (bestSafeDist === Infinity) {
          chosenIdx = bestAnyIdx;
          chosenReverse = bestAnyRev;
        }
      }

      const [span] = remaining.splice(chosenIdx, 1);
      const startPt = chosenReverse ? span.b : span.a;
      const endPt = chosenReverse ? span.a : span.b;

      transitionTo(startPt);
      emitLinearMove(
        ctx,
        lineNumber,
        "linear",
        { x: endPt.x, y: endPt.y, z: passZ },
        "G150",
        { feedMmPerMin, cutterComp: "off" }
      );
    }
  }

  // Perimeter cleanup pass around each valid offset loop
  for (const loop of loops) {
    if (loop.length < 3) continue;
    const curPt: Pt2 = { x: ctx.currentPos.x, y: ctx.currentPos.y };
    const atPassZ = Math.abs(ctx.currentPos.z - passZ) < 1e-4;

    let startVert = 0;
    let bestSafeDist = Infinity;
    let bestAnyDist = Infinity;
    let bestAnyVert = 0;

    for (let k = 0; k < loop.length; k++) {
      const dd = dist2(curPt, loop[k]);
      if (dd < bestAnyDist) {
        bestAnyDist = dd;
        bestAnyVert = k;
      }
      if (
        atPassZ &&
        dd < bestSafeDist &&
        isSegmentStrictlySafe(curPt, loop[k], poly, safeClearance)
      ) {
        bestSafeDist = dd;
        startVert = k;
      }
    }
    if (bestSafeDist === Infinity) {
      startVert = bestAnyVert;
    }

    transitionTo(loop[startVert]);
    for (let step = 1; step <= loop.length; step++) {
      const pt = loop[(startVert + step) % loop.length];
      emitLinearMove(
        ctx,
        lineNumber,
        "linear",
        { x: pt.x, y: pt.y, z: passZ },
        "G150",
        { feedMmPerMin, cutterComp: "off" }
      );
    }
  }
}

function executeG150Pocket(ctx: CycleContext, block: TokenizedBlock): void {
  const { modal } = ctx;
  const unitScale = getUnitScale(modal);
  const workOffset = getWorkOffset(ctx);

  const pWord = getWord(block, "P");
  if (pWord === undefined) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "SYNTAX_INVALID_POCKET",
      block.lineNumber,
      "G150 pocket cycle requires a P#### contour subprogram reference."
    );
    return;
  }

  const effectiveFeed = getEffectiveFeedMmPerMin(modal);
  if (effectiveFeed <= 0) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "PROCESS_MISSING_FEED",
      block.lineNumber,
      "G150 pocket cycle commanded with zero feedrate (missing F word)."
    );
  }

  const xWord = getWord(block, "X");
  const yWord = getWord(block, "Y");
  const zWord = getWord(block, "Z");
  const qWord = getWord(block, "Q");
  const rWord = getWord(block, "R");
  const iWord = getWord(block, "I");
  const jWord = getWord(block, "J");
  const kWord = getWord(block, "K");
  const dWord = getWord(block, "D");

  const startXY: Pt2 = {
    x:
      xWord !== undefined
        ? modal.distanceMode === "abs"
          ? workOffset.x + xWord * unitScale
          : ctx.currentPos.x + xWord * unitScale
        : ctx.currentPos.x,
    y:
      yWord !== undefined
        ? modal.distanceMode === "abs"
          ? workOffset.y + yWord * unitScale
          : ctx.currentPos.y + yWord * unitScale
        : ctx.currentPos.y,
  };

  const poly = extractG150ContourPolygon(
    ctx,
    Math.trunc(pWord),
    startXY,
    block.lineNumber
  );
  if (!poly) return;

  const toolRadius = resolvePocketToolRadius(ctx, dWord);
  const kAllowance = kWord !== undefined ? Math.abs(kWord * unitScale) : 0;
  const finishLoops = offsetPolygonInward(poly, toolRadius);

  if (finishLoops.length === 0) {
    ctx.addDiagnostic(
      "error",
      "syntax",
      "SYNTAX_INVALID_POCKET",
      block.lineNumber,
      `G150 pocket P${Math.trunc(pWord)} is too small for active tool radius (${toolRadius.toFixed(2)} mm).`
    );
    return;
  }

  const roughOffset = toolRadius + kAllowance;
  const roughLoops =
    kAllowance > 1e-4 ? offsetPolygonInward(poly, roughOffset) : finishLoops;

  const scanAlongX = jWord !== undefined && iWord === undefined;
  const rawStep =
    iWord !== undefined
      ? Math.abs(iWord * unitScale)
      : jWord !== undefined
        ? Math.abs(jWord * unitScale)
        : Math.max(1, toolRadius > 0 ? toolRadius : 3);
  const stepover = Math.max(0.25, rawStep);

  const rPlane =
    rWord !== undefined
      ? modal.distanceMode === "abs"
        ? workOffset.z + rWord * unitScale
        : ctx.currentPos.z + rWord * unitScale
      : ctx.currentPos.z;

  const finalZ =
    zWord !== undefined
      ? modal.distanceMode === "abs"
        ? workOffset.z + zWord * unitScale
        : rPlane + zWord * unitScale
      : ctx.currentPos.z;

  const qStep = qWord !== undefined ? Math.abs(qWord * unitScale) : 0;
  const zPasses: number[] = [];

  if (qStep <= 1e-6 || finalZ >= rPlane - 1e-6) {
    zPasses.push(finalZ);
  } else {
    const zTop =
      finalZ < workOffset.z && rPlane > workOffset.z ? workOffset.z : rPlane;
    let curZ = zTop;
    let safetyCounter = 0;
    while (curZ > finalZ + 1e-6 && safetyCounter < 500) {
      curZ = Math.max(finalZ, curZ - qStep);
      zPasses.push(curZ);
      safetyCounter += 1;
    }
    if (zPasses.length === 0) zPasses.push(finalZ);
  }

  // Roughing passes at each Z depth level
  const useRough = roughLoops.length > 0;
  const activeLoops = useRough ? roughLoops : finishLoops;
  const activeClearance = useRough ? roughOffset : toolRadius;

  for (const passZ of zPasses) {
    emitSafePocketLevel(
      ctx,
      block.lineNumber,
      passZ,
      rPlane,
      poly,
      activeLoops,
      activeClearance,
      stepover,
      scanAlongX,
      true,
      effectiveFeed
    );
  }

  // Finishing perimeter pass at K = 0 (toolRadius offset) when K > 0
  if (kAllowance > 1e-4 && useRough) {
    emitSafePocketLevel(
      ctx,
      block.lineNumber,
      finalZ,
      rPlane,
      poly,
      finishLoops,
      toolRadius,
      stepover,
      scanAlongX,
      false,
      effectiveFeed
    );
  }

  // Final clean retract to R-plane
  if (ctx.currentPos.z < rPlane - 1e-6 || ctx.currentPos.z > rPlane + 1e-6) {
    emitLinearMove(
      ctx,
      block.lineNumber,
      "rapid",
      { x: ctx.currentPos.x, y: ctx.currentPos.y, z: rPlane },
      "G150",
      { cutterComp: "off" }
    );
  }
}

/* ============================================================================
 * Public Entry Point: handleMillCycle
 * ========================================================================== */

export function handleMillCycle(ctx: CycleContext): boolean {
  const block = ctx.blocks[ctx.index];
  const dialect = getDialect(ctx.opts.dialect);

  const gCodes: number[] = [];
  const mCodes: number[] = [];
  for (const w of block.words) {
    if (w.letter === "G") gCodes.push(Math.round(w.value * 10) / 10);
    else if (w.letter === "M") mCodes.push(Math.trunc(w.value));
  }

  // Reference returns / machine-coordinate blocks always pass through to interpreter
  if (gCodes.some((g) => NON_CYCLE_OVERRIDE_CODES.has(g))) {
    return false;
  }

  // Siemens CYCLE81 / CYCLE83
  if (block.siemensCycle) {
    if (!dialect.supportsCannedCycles) return true;
    const name = block.siemensCycle.name.toUpperCase();
    if (name === "CYCLE81" || name === "CYCLE83") {
      return executeSiemensCycle(ctx, block);
    }
  }

  // Bare Siemens MCALL cancels modal cycle
  if (/^\s*(?:N\d+\s+)?MCALL\s*$/i.test(block.rawLine)) {
    ctx.modal.cannedCycle = null;
    cycleStateMap.delete(ctx.modal);
    return true;
  }

  // Determine the final Group 01/09 intent on this block
  let activeCycleG: number | null = null;
  let cancelledByG = false;
  for (const g of gCodes) {
    if (MOTION_CANCEL_CODES.has(g)) {
      activeCycleG = null;
      cancelledByG = true;
    } else if (DRILL_CYCLE_CODES.has(g) || POCKET_CYCLE_CODES.has(g)) {
      activeCycleG = g;
      cancelledByG = false;
    }
  }

  if (cancelledByG) {
    ctx.modal.cannedCycle = null;
    cycleStateMap.delete(ctx.modal);
    return false;
  }

  if (activeCycleG !== null) {
    if (!dialect.supportsCannedCycles) {
      // Unsupported dialect (e.g. GRBL) already emitted SYNTAX_UNSUPPORTED_CODE
      return true;
    }

    if (activeCycleG === 12 || activeCycleG === 13) {
      ctx.modal.cannedCycle = null;
      cycleStateMap.delete(ctx.modal);
      executeCircularPocket(ctx, block, activeCycleG === 12);
      return true;
    }

    if (activeCycleG === 150) {
      ctx.modal.cannedCycle = null;
      cycleStateMap.delete(ctx.modal);
      executeG150Pocket(ctx, block);
      return true;
    }

    if (DRILL_CYCLE_CODES.has(activeCycleG)) {
      executeDrillBlock(ctx, block, activeCycleG);
      return true;
    }
  }

  // Modal canned cycle continuation on coordinate-only blocks
  if (ctx.modal.cannedCycle !== null && cycleStateMap.has(ctx.modal)) {
    if (mCodes.includes(6)) {
      ctx.modal.cannedCycle = null;
      cycleStateMap.delete(ctx.modal);
      return false;
    }
    if (gCodes.includes(4)) {
      return false;
    }

    const hasCycleCoords = block.words.some(
      (w) =>
        w.letter === "X" ||
        w.letter === "Y" ||
        w.letter === "Z" ||
        w.letter === "R" ||
        w.letter === "Q" ||
        w.letter === "P" ||
        w.letter === "L"
    );
    if (!hasCycleCoords) {
      return true;
    }

    executeDrillBlock(ctx, block, null);
    return true;
  }

  return false;
}
