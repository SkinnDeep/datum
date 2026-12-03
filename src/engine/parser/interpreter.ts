import { getDialect, HAAS_CYCLES, type DialectConfig } from "../dialects";
import type {
  Diagnostic,
  DiagnosticCategory,
  DiagnosticSeverity,
  ModalState,
  MotionSegment,
  MotionType,
  ParseOptions,
  ParseResult,
  ToolDef,
  Vec3,
  WorkOffsetKey,
} from "../types";
import { computeArcBoundsFromCenter, computeArcGeometry } from "./arcs";
import { applyCutterCompensation } from "./cutterComp";
import { handleLatheCycle } from "./latheCycles";
import { handleMillCycle } from "./millCycles";
import {
  buildSubprogramTable,
  expandSubprogramCalls,
  type SubprogramTable,
} from "./subprograms";
import { tokenizeProgram, type TokenizedBlock } from "./tokenizer";
import { resolveToolComments } from "./toolComments";

const RAPID_RATE_MM_PER_MIN = 15000;
const UNCLAMPED_MAX_RPM = 6000;
const MM_PER_INCH = 25.4;

const WORK_OFFSET_MAP: Record<number, WorkOffsetKey> = {
  54: "G54",
  55: "G55",
  56: "G56",
  57: "G57",
  58: "G58",
  59: "G59",
};

const MILL_ONLY_CANNED_G = new Set([12, 13, 73, 81, 82, 83, 84, 85, 150]);
const LATHE_ONLY_CYCLES_G = new Set([7, 8, 70, 71, 72, 74, 75, 76, 96]);
const GRBL_UNSUPPORTED_G = new Set([
  7, 8, 12, 13, 41, 42, 43, 44, 70, 71, 72, 73, 74, 75, 76, 81, 82, 83, 84, 85,
  86, 87, 88, 89, 96, 150,
]);
// These commands can alter the position of later blocks even when this block has no motion.
const UNMODELED_COORDINATE_G = new Set([10, 31, 38.2, 38.3, 38.4, 38.5, 51, 52, 65, 68, 101, 154, 167, 234, 254, 268]);

export interface CycleContext {
  blocks: TokenizedBlock[];
  index: number;
  rawBlocks: TokenizedBlock[];
  subprogramTable: SubprogramTable;
  modal: ModalState;
  opts: ParseOptions;
  currentPos: Vec3;
  getSpindleRpmForMove?: (startX: number, endX: number) => number;
  emitSegment: (seg: Omit<MotionSegment, "index">) => void;
  addDiagnostic: (
    severity: DiagnosticSeverity,
    category: DiagnosticCategory,
    code: string,
    lineNumber: number,
    message: string,
    extra?: { segmentIndex?: number; position?: Vec3 }
  ) => void;
}

export interface InterpreterHooks {
  handleMillCycle?: (ctx: CycleContext) => boolean;
  handleLatheCycle?: (ctx: CycleContext) => number | null;
  applyCutterComp?: (
    segments: MotionSegment[],
    opts: ParseOptions
  ) => { segments: MotionSegment[]; diagnostics: Diagnostic[] };
}

interface InterpreterRuntime {
  opts: ParseOptions;
  dialect: DialectConfig;
  modal: ModalState;
  machineHome: Vec3;
  currentPos: Vec3;
  resolvedTools: Record<number, ToolDef>;
  coordinateShift?: Vec3;
  warnedMissingTools: Set<number>;
  segments: MotionSegment[];
  diagnostics: Diagnostic[];
  diagCounter: number;
  stagedTool: number;
  cssSurfaceSpeed: number;
  detectedUnits: "mm" | "in" | null;
  appliedZToolDelta: number;
  lastMismatchUnit: "mm" | "in" | null;
  missingG43Reported: boolean;
  reportedHMismatchKey: string | null;
  reportedG44: boolean;
  reportedCssNoClamp: boolean;
  reportedLatheZeroOffset: boolean;
  reportedMissingFeed: boolean;
  reportedMissingSpindle: boolean;
  uncancelledToolChangeLines: number[];
  programEndLine: number | null;
}

export function getMachineHome(opts: ParseOptions): Vec3 {
  if (opts.machine === "lathe") {
    return { x: opts.stock.diameter / 2 + 120, y: 0, z: 120 };
  }
  const zHome =
    opts.stock.datumPreset === "top_center" ||
    opts.stock.datumPreset === "top_front_left"
      ? 150
      : opts.stock.height + 150;
  return { x: 0, y: 0, z: zHome };
}

function makeFallbackTool(id: number, machine: ParseOptions["machine"]): ToolDef {
  if (machine === "lathe") {
    return {
      id,
      name: `T${id} (Fallback)`,
      type: "lathe_od_turn",
      diameter: 12,
      cornerRadius: 0.4,
      fluteLength: 20,
      stickout: 40,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
      isoQuadrant: 3,
    };
  }
  return {
    id,
    name: `T${id} (Fallback)`,
    type: "flat_endmill",
    diameter: 10,
    cornerRadius: 0,
    fluteLength: 25,
    stickout: 45,
    holderDiameter: 32,
    wearRadius: 0,
    wearLength: 0,
  };
}

function getWord(block: TokenizedBlock, letter: string): number | undefined {
  return block.words.find((w) => w.letter === letter)?.value;
}

function getWordEntry(block: TokenizedBlock, letter: string) {
  return block.words.find((w) => w.letter === letter);
}

function pushDiag(
  rt: InterpreterRuntime,
  severity: DiagnosticSeverity,
  category: DiagnosticCategory,
  code: string,
  lineNumber: number,
  message: string,
  extra?: { segmentIndex?: number; position?: Vec3 }
): void {
  rt.diagCounter += 1;
  rt.diagnostics.push({
    id: `diag_${rt.diagCounter}`,
    severity,
    category,
    code,
    lineNumber,
    segmentIndex: extra?.segmentIndex,
    position: extra?.position,
    message,
  });
}

function pushMotionSegment(
  rt: InterpreterRuntime,
  lineNumber: number,
  type: MotionSegment["type"],
  start: Vec3,
  end: Vec3,
  durationSec: number,
  extra?: {
    arcCenter?: Vec3;
    arcRadius?: number;
    feedMmPerMin?: number;
    spindleRpm?: number;
    isMachineCoord?: boolean;
  }
): void {
  rt.segments.push({
    index: rt.segments.length,
    lineNumber,
    type,
    start: { ...start },
    end: { ...end },
    arcCenter: extra?.arcCenter,
    arcRadius: extra?.arcRadius,
    plane: rt.modal.plane,
    toolNumber: rt.modal.toolNumber,
    hOffset: rt.modal.hOffset,
    dOffset: rt.modal.dOffset,
    cutterComp: rt.modal.cutterComp,
    sourceCutterComp: rt.modal.cutterComp,
    feedMmPerMin: extra?.feedMmPerMin ?? rt.modal.feedRate,
    spindleRpm: extra?.spindleRpm ?? rt.modal.spindleRpm,
    spindleState: rt.modal.spindleState,
    coolant: rt.modal.coolant,
    workOffset: rt.modal.workOffset,
    coordinateShift: rt.coordinateShift,
    durationSec,
    ...(extra?.isMachineCoord ? { isMachineCoord: true } : {}),
  });
}

function ensureTool(rt: InterpreterRuntime, id: number, lineNumber: number): ToolDef {
  if (rt.resolvedTools[id]) return rt.resolvedTools[id];
  const fallback = makeFallbackTool(id, rt.opts.machine);
  rt.resolvedTools[id] = fallback;
  if (!rt.warnedMissingTools.has(id)) {
    rt.warnedMissingTools.add(id);
    pushDiag(
      rt,
      "warning",
      "offset",
      "TOOL_NOT_DEFINED",
      lineNumber,
      `Tool T${id} is not defined in the tool table; using fallback geometry.`
    );
  }
  return fallback;
}

function findToolByName(
  rt: InterpreterRuntime,
  name: string,
  lineNumber: number
): ToolDef {
  const lower = name.toLowerCase();
  const match = Object.values(rt.resolvedTools).find(
    (t) => t.name.toLowerCase() === lower
  );
  if (match) return match;
  if (!rt.warnedMissingTools.has(-1)) {
    rt.warnedMissingTools.add(-1);
    pushDiag(
      rt,
      "warning",
      "offset",
      "TOOL_NOT_DEFINED",
      lineNumber,
      `Tool "${name}" not found in the tool table; using fallback geometry.`
    );
  }
  const syntheticId = 99;
  if (!rt.resolvedTools[syntheticId]) {
    rt.resolvedTools[syntheticId] = {
      ...makeFallbackTool(syntheticId, rt.opts.machine),
      name,
    };
  }
  return rt.resolvedTools[syntheticId];
}

function computeCssRpm(
  surfaceSpeed: number,
  units: "mm" | "in",
  startX: number,
  endX: number,
  maxClamp: number | null
): number {
  if (surfaceSpeed <= 0) return 0;
  const avgRadiusMm = Math.max(0.5, (Math.abs(startX) + Math.abs(endX)) / 2);
  const diameterMm = Math.max(1, 2 * avgRadiusMm);
  const numerator = units === "in" ? 304.8 * surfaceSpeed : 1000 * surfaceSpeed;
  const rawRpm = numerator / (Math.PI * diameterMm);
  return Math.min(rawRpm, maxClamp ?? UNCLAMPED_MAX_RPM);
}

function computeFeedMmPerMin(modal: ModalState, effectiveRpm: number): number {
  if (modal.feedRate <= 0) return 0;
  return modal.feedMode === "per_rev" ? modal.feedRate * effectiveRpm : modal.feedRate;
}

function getDesiredZToolDelta(rt: InterpreterRuntime, isCut: boolean): number {
  const { modal, opts, dialect, resolvedTools } = rt;
  if (opts.machine === "lathe") {
    return isCut && modal.hOffset === 0 ? -25 : 0;
  }
  if (!dialect.requireG43OnMill) return 0;

  const activeTool =
    resolvedTools[modal.toolNumber] ?? makeFallbackTool(modal.toolNumber, opts.machine);

  if (dialect.usesSiemensDLengthOffset) {
    if (modal.toolLengthComp !== "pos") return -activeTool.stickout;
    if (modal.hOffset !== 0 && modal.hOffset !== modal.toolNumber && !modal.dOffset) {
      const hTool = resolvedTools[modal.hOffset];
      return (hTool?.stickout ?? activeTool.stickout) - activeTool.stickout;
    }
    return 0;
  }

  if (modal.toolLengthComp === "pos") {
    if (modal.hOffset === modal.toolNumber) return 0;
    if (modal.hOffset === 0) return -activeTool.stickout;
    const hTool = resolvedTools[modal.hOffset];
    return (hTool?.stickout ?? activeTool.stickout) - activeTool.stickout;
  }
  return -activeTool.stickout;
}

function checkDialectBlockSupport(
  rt: InterpreterRuntime,
  block: TokenizedBlock
): void {
  const { dialect, opts } = rt;
  for (const w of block.words) {
    if (w.letter === "G") {
      const code = Math.round(w.value * 10) / 10;
      if (dialect.id === "haas" && HAAS_CYCLES[opts.machine].modeled.has(code)) continue;
      if (dialect.id === "grbl" && GRBL_UNSUPPORTED_G.has(code)) {
        pushDiag(
          rt,
          "error",
          "syntax",
          "SYNTAX_UNSUPPORTED_CODE",
          block.lineNumber,
          `G${w.rawValue} is not supported by GRBL.`
        );
      } else if (opts.machine === "lathe" && MILL_ONLY_CANNED_G.has(code)) {
        pushDiag(
          rt,
          "error",
          "syntax",
          "SYNTAX_UNSUPPORTED_CODE",
          block.lineNumber,
          `Mill canned cycle G${w.rawValue} is not valid in lathe mode.`
        );
      } else if (opts.machine === "mill" && LATHE_ONLY_CYCLES_G.has(code)) {
        pushDiag(
          rt,
          "error",
          "syntax",
          "SYNTAX_UNSUPPORTED_CODE",
          block.lineNumber,
          `Lathe code G${w.rawValue} is not valid in mill mode.`
        );
      } else if (
        (code === 7 || code === 8) &&
        !dialect.supportsLinuxCncOBlocks &&
        dialect.id !== "grbl"
      ) {
        pushDiag(
          rt,
          "error",
          "syntax",
          "SYNTAX_UNSUPPORTED_CODE",
          block.lineNumber,
          `LinuxCNC G${w.rawValue} diameter/radius toggle is not supported by ${dialect.shortName}.`
        );
      }
    } else if (w.letter === "M") {
      const mCode = Math.trunc(w.value);
      if (dialect.id === "grbl" && (mCode === 6 || mCode === 88 || mCode === 51)) {
        pushDiag(
          rt,
          "error",
          "syntax",
          "SYNTAX_UNSUPPORTED_CODE",
          block.lineNumber,
          `M${w.rawValue} is not supported by GRBL.`
        );
      }
    }
  }
}

function applyModalSetupCodes(
  rt: InterpreterRuntime,
  block: TokenizedBlock,
  gCodes: number[]
): void {
  const { modal, opts, dialect } = rt;
  for (const g of gCodes) {
    if (g === 20 || g === 21) {
      const nextUnit = g === 20 ? "in" : "mm";
      modal.units = nextUnit;
      if (rt.detectedUnits === null) rt.detectedUnits = nextUnit;
      if (modal.rawFeedWord > 0) {
        modal.feedRate =
          modal.rawFeedWord * (modal.units === "in" ? MM_PER_INCH : 1);
      }
      if (nextUnit !== opts.stock.displayUnits && rt.lastMismatchUnit !== nextUnit) {
        rt.lastMismatchUnit = nextUnit;
        pushDiag(
          rt,
          "warning",
          "offset",
          "OFFSET_UNIT_MISMATCH",
          block.lineNumber,
          `Program commands ${g === 20 ? "G20 (inches)" : "G21 (mm)"} while setup display units are ${opts.stock.displayUnits}. Motion scaled into canonical mm.`
        );
      }
    } else if (g === 17 || g === 18 || g === 19) {
      modal.plane = `G${g}` as ModalState["plane"];
    } else if (g === 90.1) {
      modal.arcDistanceMode = "abs";
    } else if (g === 91.1) {
      modal.arcDistanceMode = "inc";
    } else if (g === 90) {
      if (!(opts.machine === "lathe" && dialect.latheSystemA)) {
        modal.distanceMode = "abs";
      }
    } else if (g === 91) {
      modal.distanceMode = "inc";
    } else if (g in WORK_OFFSET_MAP) {
      modal.workOffset = WORK_OFFSET_MAP[g];
    } else if (g === 94) {
      if (!(opts.machine === "lathe" && dialect.latheSystemA)) {
        modal.feedMode = "per_min";
      }
    } else if (g === 95) {
      modal.feedMode = "per_rev";
    } else if (g === 98) {
      if (opts.machine === "lathe" && dialect.latheSystemA) {
        modal.feedMode = "per_min";
      } else {
        modal.retractMode = "initial";
      }
    } else if (g === 99) {
      if (opts.machine === "lathe" && dialect.latheSystemA) {
        modal.feedMode = "per_rev";
      } else {
        modal.retractMode = "r_plane";
      }
    } else if (g === 7 && opts.machine === "lathe") {
      modal.latheDiameterMode = true;
    } else if (g === 8 && opts.machine === "lathe") {
      modal.latheDiameterMode = false;
    } else if (g === 96 && opts.machine === "lathe") {
      modal.spindleSpeedMode = "css";
    } else if (g === 97) {
      modal.spindleSpeedMode = "rpm";
    } else if (g === 80) {
      modal.cannedCycle = null;
    }
  }

  if (block.diamMode === "on") modal.latheDiameterMode = true;
  else if (block.diamMode === "off") modal.latheDiameterMode = false;

  if (block.lims !== undefined) modal.spindleMaxRpm = block.lims;
  if (gCodes.includes(50) && opts.machine === "lathe") {
    const sClamp = getWord(block, "S");
    if (sClamp !== undefined) modal.spindleMaxRpm = sClamp;
  }
}

function maybeReportHMismatch(
  rt: InterpreterRuntime,
  lineNumber: number,
  extra?: { segmentIndex?: number; position?: Vec3 }
): void {
  const { modal, opts, dialect } = rt;
  if (
    opts.machine !== "mill" ||
    !dialect.requireG43OnMill ||
    modal.toolLengthComp !== "pos" ||
    (dialect.usesSiemensDLengthOffset && modal.dOffset > 0) ||
    modal.hOffset === modal.toolNumber
  ) {
    return;
  }
  const mismatchKey = `${modal.toolNumber}:${modal.hOffset}`;
  if (rt.reportedHMismatchKey !== mismatchKey) {
    rt.reportedHMismatchKey = mismatchKey;
    pushDiag(
      rt,
      dialect.hMismatchSeverity,
      "offset",
      "OFFSET_H_MISMATCH",
      lineNumber,
      `Tool length offset H${modal.hOffset} does not match active tool T${modal.toolNumber}.`,
      extra
    );
  }
}

function applyToolAndOffsetCodes(
  rt: InterpreterRuntime,
  block: TokenizedBlock,
  gCodes: number[],
  mCodes: number[]
): void {
  const { modal, opts, dialect } = rt;

  if (mCodes.includes(9) || (dialect.id === "haas" && mCodes.includes(89))) {
    modal.coolant = "off";
  }

  const cancelsCompThisBlock = gCodes.includes(40);
  let toolChangedThisBlock = false;

  const tWord = getWordEntry(block, "T");
  if (block.toolName !== undefined) {
    const prevTool = modal.toolNumber;
    const found = findToolByName(rt, block.toolName, block.lineNumber);
    rt.stagedTool = found.id;
    modal.toolNumber = found.id;
    if (found.id !== prevTool) {
      toolChangedThisBlock = true;
      rt.missingG43Reported = false;
      rt.reportedHMismatchKey = null;
    }
  } else if (tWord !== undefined) {
    if (opts.machine === "lathe" && dialect.latheFourDigitTool) {
      const rawVal = Math.trunc(tWord.value);
      const toolId = rawVal >= 100 ? Math.floor(rawVal / 100) : rawVal;
      const offsetNum = rawVal >= 100 ? rawVal % 100 : 0;
      if (toolId !== modal.toolNumber || offsetNum !== modal.dOffset) {
        toolChangedThisBlock = true;
      }
      if (modal.coolant !== "off" && (toolId !== modal.toolNumber || offsetNum > 0)) {
        pushDiag(
          rt,
          "warning",
          "coolant",
          "COOLANT_LEFT_ON",
          block.lineNumber,
          `Tool index T${tWord.rawValue} executed while coolant (${modal.coolant}) is still on.`
        );
      }
      ensureTool(rt, toolId, block.lineNumber);
      modal.toolNumber = toolId;
      rt.stagedTool = toolId;
      modal.hOffset = offsetNum;
      modal.dOffset = offsetNum;
      rt.reportedLatheZeroOffset = false;
    } else if (opts.machine === "lathe") {
      const toolId = Math.trunc(tWord.value);
      if (toolId !== modal.toolNumber) {
        toolChangedThisBlock = true;
      }
      if (modal.coolant !== "off" && toolId !== modal.toolNumber) {
        pushDiag(
          rt,
          "warning",
          "coolant",
          "COOLANT_LEFT_ON",
          block.lineNumber,
          `Tool change T${toolId} executed while coolant (${modal.coolant}) is still on.`
        );
      }
      ensureTool(rt, toolId, block.lineNumber);
      modal.toolNumber = toolId;
      rt.stagedTool = toolId;
      if (dialect.id === "linuxcnc") {
        modal.hOffset = toolId;
        modal.dOffset = toolId;
      }
    } else {
      rt.stagedTool = Math.trunc(tWord.value);
      if (dialect.usesSiemensDLengthOffset || dialect.id === "grbl") {
        if (rt.stagedTool !== modal.toolNumber) {
          toolChangedThisBlock = true;
        }
        ensureTool(rt, rt.stagedTool, block.lineNumber);
        modal.toolNumber = rt.stagedTool;
        rt.missingG43Reported = false;
        rt.reportedHMismatchKey = null;
      }
    }
  }

  if (mCodes.includes(6) && opts.machine === "mill") {
    toolChangedThisBlock = true;
    if (modal.coolant !== "off") {
      pushDiag(
        rt,
        "warning",
        "coolant",
        "COOLANT_LEFT_ON",
        block.lineNumber,
        `Tool change M6 executed while coolant (${modal.coolant}) is still on.`
      );
    }
    if (dialect.supportsToolChangeM6) {
      ensureTool(rt, rt.stagedTool, block.lineNumber);
      modal.toolNumber = rt.stagedTool;
      rt.missingG43Reported = false;
      rt.reportedHMismatchKey = null;
    }
  }

  if (toolChangedThisBlock && modal.cutterComp !== "off" && !cancelsCompThisBlock) {
    rt.uncancelledToolChangeLines.push(block.lineNumber);
  }

  for (const g of gCodes) {
    if (g === 40) modal.cutterComp = "off";
    else if (g === 41 && dialect.supportsCutterComp) modal.cutterComp = "left";
    else if (g === 42 && dialect.supportsCutterComp) modal.cutterComp = "right";
  }

  const dWord = getWord(block, "D");
  if (dWord !== undefined) {
    modal.dOffset = Math.trunc(dWord);
    if (dialect.usesSiemensDLengthOffset) {
      if (modal.dOffset > 0) {
        modal.toolLengthComp = "pos";
        modal.hOffset = modal.dOffset;
        rt.missingG43Reported = false;
      } else {
        modal.toolLengthComp = "off";
        modal.hOffset = 0;
      }
    }
  }

  const hWord = getWord(block, "H");
  if (hWord !== undefined) {
    modal.hOffset = Math.trunc(hWord);
    rt.reportedHMismatchKey = null;
  }

  for (const g of gCodes) {
    if (g === 43 && dialect.supportsToolLengthComp) {
      modal.toolLengthComp = "pos";
      rt.missingG43Reported = false;
    } else if (g === 44 && dialect.supportsToolLengthComp) {
      modal.toolLengthComp = "neg";
      if (!rt.reportedG44) {
        rt.reportedG44 = true;
        pushDiag(
          rt,
          "warning",
          "offset",
          "OFFSET_G44_NEGATIVE",
          block.lineNumber,
          `G44 negative tool length compensation active on T${modal.toolNumber}.`
        );
      }
    } else if (g === 49) {
      modal.toolLengthComp = "off";
    }
  }

  if (gCodes.includes(43) || hWord !== undefined) {
    maybeReportHMismatch(rt, block.lineNumber);
  }
}

function applyFeedSpindleCoolant(
  rt: InterpreterRuntime,
  block: TokenizedBlock,
  gCodes: number[],
  mCodes: number[],
  unitScale: number
): void {
  const { modal, opts, dialect } = rt;

  const fWord = getWord(block, "F");
  if (fWord !== undefined) {
    modal.rawFeedWord = fWord;
    modal.feedRate = fWord * unitScale;
    if (modal.feedRate > 0) rt.reportedMissingFeed = false;
  }

  const sWord = getWord(block, "S");
  if (sWord !== undefined && !gCodes.includes(50)) {
    if (modal.spindleSpeedMode === "css") {
      rt.cssSurfaceSpeed = sWord;
      modal.spindleRpm = computeCssRpm(
        rt.cssSurfaceSpeed,
        modal.units,
        rt.currentPos.x,
        rt.currentPos.x,
        modal.spindleMaxRpm
      );
    } else {
      modal.spindleRpm = sWord;
    }
    if (modal.spindleRpm > 0) rt.reportedMissingSpindle = false;
  }

  for (const m of mCodes) {
    if (m === 3 || m === 4 || m === 5) modal.spindleDirectionCommanded = true;
    if (m === 3) {
      modal.spindleState = "cw";
      if (modal.spindleRpm > 0) rt.reportedMissingSpindle = false;
    } else if (m === 4) {
      modal.spindleState = "ccw";
      if (modal.spindleRpm > 0) rt.reportedMissingSpindle = false;
    } else if (m === 5) {
      modal.spindleState = "off";
    } else if (m === 8) {
      modal.coolant = "flood";
    } else if (m === 7) {
      modal.coolant = "mist";
    } else if (
      (m === 88 && dialect.tscCoolantCode === 88) ||
      (m === 51 && dialect.tscCoolantCode === 51)
    ) {
      modal.coolant = "tsc";
    }
  }

  if (
    opts.machine === "lathe" &&
    modal.spindleSpeedMode === "css" &&
    modal.spindleMaxRpm === null &&
    !rt.reportedCssNoClamp &&
    (gCodes.includes(96) || modal.spindleState !== "off")
  ) {
    rt.reportedCssNoClamp = true;
    pushDiag(
      rt,
      "warning",
      "offset",
      "OFFSET_LATHE_CSS_NO_CLAMP",
      block.lineNumber,
      "G96 constant surface speed enabled without prior G50 S# or LIMS=# spindle RPM clamp."
    );
  }
}

function getEffectiveWorkOffset(rt: InterpreterRuntime): Vec3 {
  const offset = rt.opts.workOffsets[rt.modal.workOffset] ?? { x: 0, y: 0, z: 0 };
  const shift = rt.coordinateShift;
  return shift
    ? { x: offset.x + shift.x, y: offset.y + shift.y, z: offset.z + shift.z }
    : offset;
}

function applyGrblCoordinateShift(rt: InterpreterRuntime, block: TokenizedBlock, unitScale: number): void {
  const offset = rt.opts.workOffsets[rt.modal.workOffset] ?? { x: 0, y: 0, z: 0 };
  const shift = { ...(rt.coordinateShift ?? { x: 0, y: 0, z: 0 }) };
  for (const axis of ["x", "y", "z"] as const) {
    const value = getWord(block, axis.toUpperCase());
    if (value !== undefined) shift[axis] = rt.currentPos[axis] - offset[axis] - value * unitScale;
  }
  rt.coordinateShift = shift;
}

function executeReferenceReturn(
  rt: InterpreterRuntime,
  block: TokenizedBlock,
  unitScale: number
): void {
  const { modal, opts, currentPos, machineHome } = rt;
  const xWord = getWord(block, "X");
  const yWord = getWord(block, "Y");
  const zWord = getWord(block, "Z");
  const uWord = getWord(block, "U");
  const wWord = getWord(block, "W");
  const hasAxisWords =
    xWord !== undefined ||
    yWord !== undefined ||
    zWord !== undefined ||
    uWord !== undefined ||
    wWord !== undefined;

  const xScale = opts.machine === "lathe" && modal.latheDiameterMode ? 0.5 : 1;
  const offsetVec = getEffectiveWorkOffset(rt);
  const intermediate: Vec3 = { ...currentPos };

  if (xWord !== undefined) {
    intermediate.x =
      modal.distanceMode === "abs"
        ? offsetVec.x + xWord * unitScale * xScale
        : intermediate.x + xWord * unitScale * xScale;
  }
  if (uWord !== undefined) intermediate.x += uWord * unitScale * xScale;
  if (yWord !== undefined) {
    intermediate.y =
      modal.distanceMode === "abs"
        ? offsetVec.y + yWord * unitScale
        : intermediate.y + yWord * unitScale;
  }
  if (zWord !== undefined) {
    intermediate.z =
      modal.distanceMode === "abs"
        ? offsetVec.z + zWord * unitScale
        : intermediate.z + zWord * unitScale;
  }
  if (wWord !== undefined) intermediate.z += wWord * unitScale;

  const interDist = Math.hypot(
    intermediate.x - currentPos.x,
    intermediate.y - currentPos.y,
    intermediate.z - currentPos.z
  );
  if (interDist > 1e-6) {
    pushMotionSegment(
      rt,
      block.lineNumber,
      "rapid",
      currentPos,
      intermediate,
      (interDist / RAPID_RATE_MM_PER_MIN) * 60
    );
    Object.assign(currentPos, intermediate);
  }

  const finalPos: Vec3 = { ...currentPos };
  const returnAll = !hasAxisWords;
  if (returnAll || xWord !== undefined || uWord !== undefined) {
    finalPos.x = machineHome.x;
  }
  if (returnAll || yWord !== undefined) finalPos.y = machineHome.y;
  if (returnAll || zWord !== undefined || wWord !== undefined) {
    finalPos.z = machineHome.z;
    rt.appliedZToolDelta = 0;
  }

  const homeDist = Math.hypot(
    finalPos.x - currentPos.x,
    finalPos.y - currentPos.y,
    finalPos.z - currentPos.z
  );
  if (homeDist > 1e-6) {
    pushMotionSegment(
      rt,
      block.lineNumber,
      "rapid",
      currentPos,
      finalPos,
      (homeDist / RAPID_RATE_MM_PER_MIN) * 60,
      { isMachineCoord: true }
    );
    Object.assign(currentPos, finalPos);
  }
}

function executeG53Move(
  rt: InterpreterRuntime,
  block: TokenizedBlock,
  gCodes: number[],
  unitScale: number
): void {
  const { modal, opts, currentPos, machineHome } = rt;
  const xWord = getWord(block, "X");
  const yWord = getWord(block, "Y");
  const zWord = getWord(block, "Z");
  if (xWord === undefined && yWord === undefined && zWord === undefined) return;

  const moveType: MotionType = gCodes.includes(1) ? "linear" : "rapid";
  const xScale = opts.machine === "lathe" && modal.latheDiameterMode ? 0.5 : 1;
  const nextPos: Vec3 = { ...currentPos };

  if (xWord !== undefined) nextPos.x = machineHome.x + xWord * unitScale * xScale;
  if (yWord !== undefined) nextPos.y = machineHome.y + yWord * unitScale;
  if (zWord !== undefined) {
    nextPos.z = machineHome.z + zWord * unitScale;
    rt.appliedZToolDelta = 0;
  }

  const dist = Math.hypot(
    nextPos.x - currentPos.x,
    nextPos.y - currentPos.y,
    nextPos.z - currentPos.z
  );
  if (dist > 1e-6) {
    const rate =
      moveType === "rapid"
        ? RAPID_RATE_MM_PER_MIN
        : computeFeedMmPerMin(modal, modal.spindleRpm);
    pushMotionSegment(
      rt,
      block.lineNumber,
      moveType,
      currentPos,
      nextPos,
      rate > 0 ? (dist / rate) * 60 : 0,
      { isMachineCoord: true }
    );
    Object.assign(currentPos, nextPos);
  }
}

function executeStandardMotion(
  rt: InterpreterRuntime,
  block: TokenizedBlock,
  unitScale: number
): void {
  const { modal, opts, dialect, currentPos } = rt;
  const xWord = getWord(block, "X");
  const yWord = getWord(block, "Y");
  const zWord = getWord(block, "Z");
  const uWord = getWord(block, "U");
  const wWord = getWord(block, "W");
  const iWord = getWord(block, "I");
  const jWord = getWord(block, "J");
  const kWord = getWord(block, "K");
  const rWord = getWord(block, "R") ?? block.crRadius;

  const hasAxisWords =
    xWord !== undefined ||
    yWord !== undefined ||
    zWord !== undefined ||
    uWord !== undefined ||
    wWord !== undefined;
  const isArc = modal.motion === "cw_arc" || modal.motion === "ccw_arc";
  const hasArcParams =
    iWord !== undefined ||
    jWord !== undefined ||
    kWord !== undefined ||
    rWord !== undefined;

  if (!hasAxisWords && !(isArc && hasArcParams)) return;

  const isCut = modal.motion !== "rapid";
  const xScale = opts.machine === "lathe" && modal.latheDiameterMode ? 0.5 : 1;
  const offsetVec = getEffectiveWorkOffset(rt);
  const desiredZDelta = getDesiredZToolDelta(rt, isCut);
  const nextPos: Vec3 = { ...currentPos };

  if (xWord !== undefined) {
    nextPos.x =
      modal.distanceMode === "abs"
        ? offsetVec.x + xWord * unitScale * xScale
        : nextPos.x + xWord * unitScale * xScale;
  }
  if (uWord !== undefined) nextPos.x += uWord * unitScale * xScale;

  if (yWord !== undefined) {
    nextPos.y =
      modal.distanceMode === "abs"
        ? offsetVec.y + yWord * unitScale
        : nextPos.y + yWord * unitScale;
  }

  if (zWord !== undefined) {
    nextPos.z =
      modal.distanceMode === "abs"
        ? offsetVec.z + zWord * unitScale + desiredZDelta
        : nextPos.z + zWord * unitScale + (desiredZDelta - rt.appliedZToolDelta);
    rt.appliedZToolDelta = desiredZDelta;
  } else if (wWord !== undefined) {
    nextPos.z =
      nextPos.z + wWord * unitScale + (desiredZDelta - rt.appliedZToolDelta);
    rt.appliedZToolDelta = desiredZDelta;
  } else if (isCut && desiredZDelta !== rt.appliedZToolDelta) {
    nextPos.z += desiredZDelta - rt.appliedZToolDelta;
    rt.appliedZToolDelta = desiredZDelta;
  }

  if (isCut || zWord !== undefined) {
    maybeReportHMismatch(rt, block.lineNumber, {
      segmentIndex: rt.segments.length,
      position: { ...nextPos },
    });
  }

  if (
    opts.machine === "mill" &&
    dialect.requireG43OnMill &&
    modal.toolLengthComp === "off"
  ) {
    const unshiftedZ =
      zWord !== undefined && modal.distanceMode === "abs"
        ? offsetVec.z + zWord * unitScale
        : nextPos.z - desiredZDelta;
    const plungedBelowZero =
      (isCut && (unshiftedZ <= 0 || nextPos.z < currentPos.z)) ||
      (zWord !== undefined && unshiftedZ < 0);

    if (plungedBelowZero && !rt.missingG43Reported) {
      rt.missingG43Reported = true;
      pushDiag(
        rt,
        "error",
        "offset",
        "OFFSET_MISSING_G43",
        block.lineNumber,
        dialect.usesSiemensDLengthOffset
          ? `Cutting below Z=0 with tool T${modal.toolNumber} without active D offset (D1) or G43.`
          : `Tool T${modal.toolNumber} feeding/plunging below Z=0 without active G43 tool length compensation.`,
        { segmentIndex: rt.segments.length, position: { ...nextPos } }
      );
    }
  }

  if (
    opts.machine === "lathe" &&
    isCut &&
    modal.hOffset === 0 &&
    !rt.reportedLatheZeroOffset
  ) {
    rt.reportedLatheZeroOffset = true;
    pushDiag(
      rt,
      "error",
      "offset",
      "OFFSET_LATHE_ZERO_OFFSET",
      block.lineNumber,
      `Lathe cutting move with zero geometry offset (T${String(modal.toolNumber).padStart(2, "0")}00); Z shifted by -25 mm.`,
      { segmentIndex: rt.segments.length, position: { ...nextPos } }
    );
  }

  if (isCut) {
    if (modal.feedRate <= 0 && !rt.reportedMissingFeed) {
      rt.reportedMissingFeed = true;
      pushDiag(
        rt,
        "error",
        "syntax",
        "PROCESS_MISSING_FEED",
        block.lineNumber,
        "Cutting move (G1/G2/G3) commanded with zero feedrate (missing F word).",
        { segmentIndex: rt.segments.length, position: { ...nextPos } }
      );
    }
    if (
      (modal.spindleRpm <= 0 || modal.spindleState === "off") &&
      !rt.reportedMissingSpindle
    ) {
      rt.reportedMissingSpindle = true;
      pushDiag(
        rt,
        "warning",
        "syntax",
        "PROCESS_MISSING_SPINDLE",
        block.lineNumber,
        "Cutting move (G1/G2/G3) commanded before spindle speed (S#) and spindle start (M3/M4).",
        { segmentIndex: rt.segments.length, position: { ...nextPos } }
      );
    }
  }

  let effectiveRpm = modal.spindleRpm;
  if (opts.machine === "lathe" && modal.spindleSpeedMode === "css") {
    effectiveRpm = computeCssRpm(
      rt.cssSurfaceSpeed,
      modal.units,
      currentPos.x,
      nextPos.x,
      modal.spindleMaxRpm
    );
    modal.spindleRpm = effectiveRpm;
  }

  const feedMmPerMin = computeFeedMmPerMin(modal, effectiveRpm);

  if (isArc) {
    const arc = computeArcGeometry({
      plane: modal.plane,
      isClockwise: modal.motion === "cw_arc",
      flipHandedness: opts.machine === "lathe" && opts.latheTurret === "front",
      start: { ...currentPos },
      end: { ...nextPos },
      i: iWord !== undefined ? iWord * unitScale : undefined,
      j: jWord !== undefined ? jWord * unitScale : undefined,
      k: kWord !== undefined ? kWord * unitScale : undefined,
      radius: rWord !== undefined ? rWord * unitScale : undefined,
      arcDistanceMode: modal.arcDistanceMode,
      lineNumber: block.lineNumber,
    });
    for (const ad of arc.diagnostics) {
      pushDiag(rt, ad.severity, ad.category, ad.code, ad.lineNumber, ad.message, {
        segmentIndex: rt.segments.length,
        position: ad.position,
      });
    }
    if (arc.arcLength > 1e-6 || hasArcParams) {
      pushMotionSegment(
        rt,
        block.lineNumber,
        modal.motion,
        currentPos,
        nextPos,
        feedMmPerMin > 0 ? (arc.arcLength / feedMmPerMin) * 60 : 0,
        {
          arcCenter: arc.center,
          arcRadius: arc.radius,
          feedMmPerMin,
          spindleRpm: effectiveRpm,
        }
      );
      Object.assign(currentPos, nextPos);
    }
    return;
  }

  const dist = Math.hypot(
    nextPos.x - currentPos.x,
    nextPos.y - currentPos.y,
    nextPos.z - currentPos.z
  );
  if (dist > 1e-7) {
    const rate = modal.motion === "rapid" ? RAPID_RATE_MM_PER_MIN : feedMmPerMin;
    pushMotionSegment(
      rt,
      block.lineNumber,
      modal.motion,
      currentPos,
      nextPos,
      rate > 0 ? (dist / rate) * 60 : 0,
      {
        feedMmPerMin: modal.motion === "rapid" ? modal.feedRate : feedMmPerMin,
        spindleRpm: effectiveRpm,
      }
    );
    Object.assign(currentPos, nextPos);
  }
}

function computeResultBounds(
  segments: MotionSegment[],
  opts: ParseOptions
): { totalDurationSec: number; bounds: { min: Vec3; max: Vec3 } } {
  let totalDurationSec = 0;
  const min: Vec3 =
    segments.length > 0
      ? { x: Infinity, y: Infinity, z: Infinity }
      : { x: 0, y: 0, z: 0 };
  const max: Vec3 =
    segments.length > 0
      ? { x: -Infinity, y: -Infinity, z: -Infinity }
      : { x: 0, y: 0, z: 0 };

  const expandVec = (p: Vec3) => {
    if (p.x < min.x) min.x = p.x;
    if (p.y < min.y) min.y = p.y;
    if (p.z < min.z) min.z = p.z;
    if (p.x > max.x) max.x = p.x;
    if (p.y > max.y) max.y = p.y;
    if (p.z > max.z) max.z = p.z;
  };

  for (const seg of segments) {
    totalDurationSec += Number.isFinite(seg.durationSec) ? seg.durationSec : 0;
    expandVec(seg.start);
    expandVec(seg.end);
    if (
      (seg.type === "cw_arc" || seg.type === "ccw_arc") &&
      seg.arcCenter &&
      seg.arcRadius !== undefined
    ) {
      const arcBounds = computeArcBoundsFromCenter(
        seg.start,
        seg.end,
        seg.arcCenter,
        seg.arcRadius,
        seg.plane,
        seg.type === "cw_arc",
        opts.machine === "lathe" && opts.latheTurret === "front"
      );
      expandVec(arcBounds.min);
      expandVec(arcBounds.max);
    }
  }

  return { totalDurationSec, bounds: { min, max } };
}

export function parseProgram(
  source: string,
  baseOptions: ParseOptions,
  hooks?: InterpreterHooks
): ParseResult {
  const rawBlocks = tokenizeProgram(source);
  const { tools, commentTools, drafts } = resolveToolComments(
    rawBlocks, baseOptions.machine, baseOptions.dialect, baseOptions.tools
  );
  const opts: ParseOptions = { ...baseOptions, tools };
  if (drafts.length) {
    return {
      segments: [],
      diagnostics: drafts.map((draft, index) => ({
        id: `tool_comment_${index}`, lineNumber: draft.lineNumber, code: "VERIFICATION_INCOMPLETE",
        category: "offset", severity: "error", message: `T${draft.id} comment. ${draft.message}`,
      })),
      ...computeResultBounds([], opts),
      detectedUnits: null,
      lineCount: rawBlocks.length,
      commentTools,
      toolCommentDrafts: drafts,
    };
  }
  const dialect = getDialect(opts.dialect);
  const subprogramTable = buildSubprogramTable(rawBlocks);
  const expandedResult = expandSubprogramCalls(rawBlocks, subprogramTable);
  const machineHome = getMachineHome(opts);

  const rt: InterpreterRuntime = {
    opts,
    dialect,
    modal: {
      motion: "rapid",
      plane: opts.machine === "lathe" ? "G18" : "G17",
      distanceMode: "abs",
      arcDistanceMode: "inc",
      units: opts.stock.displayUnits,
      latheDiameterMode:
        opts.machine === "lathe" ? dialect.defaultLatheDiameterMode : false,
      feedMode: "per_min",
      spindleSpeedMode: "rpm",
      spindleMaxRpm: null,
      workOffset: "G54",
      cutterComp: "off",
      toolLengthComp: "off",
      toolNumber: 1,
      hOffset: opts.machine === "lathe" ? 1 : 0,
      dOffset: opts.machine === "lathe" ? 1 : 0,
      feedRate: 0,
      rawFeedWord: 0,
      spindleRpm: 0,
      spindleState: "off",
      coolant: "off",
      cannedCycle: null,
      retractMode: "initial",
    },
    machineHome,
    currentPos: { ...machineHome },
    resolvedTools: { ...opts.tools },
    warnedMissingTools: new Set<number>(),
    segments: [],
    diagnostics: [...expandedResult.diagnostics],
    diagCounter: 0,
    stagedTool: 1,
    cssSurfaceSpeed: 0,
    detectedUnits: null,
    appliedZToolDelta: 0,
    lastMismatchUnit: null,
    missingG43Reported: false,
    reportedHMismatchKey: null,
    reportedG44: false,
    reportedCssNoClamp: false,
    reportedLatheZeroOffset: false,
    reportedMissingFeed: false,
    reportedMissingSpindle: false,
    uncancelledToolChangeLines: [],
    programEndLine: null,
  };

  if (!dialect.supportedMachines.includes(opts.machine)) {
    pushDiag(
      rt,
      "error",
      "syntax",
      "SYNTAX_UNSUPPORTED_CODE",
      1,
      `Dialect "${dialect.shortName}" does not support machine type "${opts.machine}".`
    );
  }

  const blocks = expandedResult.blocks;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.macroSkipped) {
      pushDiag(
        rt,
        "error",
        "syntax",
        "VERIFICATION_INCOMPLETE",
        block.lineNumber,
        `Verification stopped before an unmodeled macro block (${block.macroReason ?? "macro construct"}).`
      );
      break;
    }
    if (block.isEmpty || block.isPercent) continue;

    checkDialectBlockSupport(rt, block);

    const gCodes: number[] = [];
    const mCodes: number[] = [];
    for (const w of block.words) {
      if (w.letter === "G") gCodes.push(Math.round(w.value * 10) / 10);
      else if (w.letter === "M") mCodes.push(Math.trunc(w.value));
    }
    const coordinateCode = gCodes.find((code) => UNMODELED_COORDINATE_G.has(code) ||
      (code === 92 && opts.machine === "mill" && dialect.id !== "grbl"));
    if (coordinateCode !== undefined) {
      pushDiag(rt, "error", "syntax", "VERIFICATION_INCOMPLETE", block.lineNumber,
        `G${coordinateCode} can change machine state or coordinates. Verification stopped before this unmodeled block.`);
      break;
    }

    if (dialect.id === "haas") {
      const unmodeled = gCodes.find((code) => HAAS_CYCLES[opts.machine].unmodeled.has(code));
      if (unmodeled !== undefined) {
        pushDiag(rt, "error", "syntax", "VERIFICATION_INCOMPLETE", block.lineNumber,
          `Haas ${opts.machine} G${unmodeled} is unmodeled. Verification stopped before this block.`);
        break;
      }
    }

    applyModalSetupCodes(rt, block, gCodes);
    applyToolAndOffsetCodes(rt, block, gCodes, mCodes);

    const unitScale = rt.modal.units === "in" ? MM_PER_INCH : 1;
    applyFeedSpindleCoolant(rt, block, gCodes, mCodes, unitScale);

    if (dialect.id === "grbl" && (gCodes.includes(92) || gCodes.includes(92.1))) {
      if (gCodes.includes(92.1)) rt.coordinateShift = undefined;
      else applyGrblCoordinateShift(rt, block, unitScale);
      continue;
    }

    if (mCodes.includes(30) || mCodes.includes(2)) {
      rt.programEndLine = block.lineNumber;
      if (rt.modal.coolant !== "off") {
        pushDiag(
          rt,
          "warning",
          "coolant",
          "COOLANT_LEFT_ON",
          block.lineNumber,
          `Program end M${mCodes.includes(30) ? "30" : "02"} reached while coolant (${rt.modal.coolant}) is still on.`
        );
      }
      break;
    }

    const cycleCtx: CycleContext = {
      blocks,
      index: i,
      rawBlocks,
      subprogramTable,
      modal: rt.modal,
      opts,
      currentPos: { ...rt.currentPos },
      getSpindleRpmForMove: (startX, endX) => rt.modal.spindleSpeedMode === "css"
        ? computeCssRpm(rt.cssSurfaceSpeed, rt.modal.units, startX, endX, rt.modal.spindleMaxRpm)
        : rt.modal.spindleRpm,
      emitSegment: (seg) =>
        rt.segments.push({
          ...seg,
          sourceCutterComp: seg.sourceCutterComp ?? seg.cutterComp,
          index: rt.segments.length,
        }),
      addDiagnostic: (sev, cat, code, line, msg, extra) =>
        pushDiag(rt, sev, cat, code, line, msg, extra),
    };

    const millCycleHandler = hooks?.handleMillCycle ?? handleMillCycle;
    if (opts.machine === "mill" && millCycleHandler(cycleCtx)) {
      Object.assign(rt.currentPos, cycleCtx.currentPos);
      if (rt.diagnostics.at(-1)?.code === "VERIFICATION_INCOMPLETE") break;
      continue;
    }
    const latheCycleHandler = hooks?.handleLatheCycle ?? handleLatheCycle;
    if (opts.machine === "lathe") {
      const extraConsumed = latheCycleHandler(cycleCtx);
      if (extraConsumed !== null) {
        Object.assign(rt.currentPos, cycleCtx.currentPos);
        if (rt.diagnostics.at(-1)?.code === "VERIFICATION_INCOMPLETE") break;
        i += Math.max(0, extraConsumed);
        continue;
      }
    }

    if (gCodes.includes(4)) {
      if (dialect.id === "grbl" || dialect.id === "haas") {
        const dwell = getWordEntry(block, "P");
        if (!dwell || dwell.value < 0) {
          pushDiag(rt, "error", "syntax", "SYNTAX_INVALID_DWELL", block.lineNumber,
            `${dialect.shortName} G4 requires a nonnegative P value.`);
        } else if (dwell.value > 0) {
          const seconds = dialect.id === "haas" && !dwell.rawValue.includes(".")
            ? dwell.value / 1000 : dwell.value;
          pushMotionSegment(rt, block.lineNumber, "dwell", rt.currentPos, rt.currentPos, seconds);
        }
      }
      continue;
    }

    for (const g of gCodes) {
      if (g === 0) rt.modal.motion = "rapid";
      else if (g === 1) rt.modal.motion = "linear";
      else if (g === 2) rt.modal.motion = "cw_arc";
      else if (g === 3) rt.modal.motion = "ccw_arc";
    }

    if (gCodes.includes(28) || gCodes.includes(30)) {
      executeReferenceReturn(rt, block, unitScale);
    } else if (gCodes.includes(53)) {
      executeG53Move(rt, block, gCodes, unitScale);
    } else {
      executeStandardMotion(rt, block, unitScale);
    }
  }

  if (!expandedResult.hasProgramEnd && !expandedResult.haltedByLimit) {
    const lastLine =
      rawBlocks.length > 0 ? rawBlocks[rawBlocks.length - 1].lineNumber : 1;
    if (rt.modal.coolant !== "off") {
      pushDiag(
        rt,
        "warning",
        "coolant",
        "COOLANT_LEFT_ON",
        lastLine,
        `Program ended while coolant (${rt.modal.coolant}) is still on.`
      );
    }
    pushDiag(
      rt,
      "warning",
      "syntax",
      "SYNTAX_MISSING_PROG_END",
      lastLine,
      "Program ended without M30 or M02."
    );
  }

  const defaultProgramEndLine =
    rt.programEndLine ??
    (rawBlocks.length > 0 ? rawBlocks[rawBlocks.length - 1].lineNumber : 1);

  const compResult = hooks?.applyCutterComp
    ? hooks.applyCutterComp(rt.segments, opts)
    : applyCutterCompensation(rt.segments, {
        machine: opts.machine,
        tools: rt.resolvedTools,
        cutterCompMode: opts.cutterCompMode,
        latheTurret: opts.latheTurret,
        finalCutterComp: rt.modal.cutterComp,
        programEndLine: defaultProgramEndLine,
        uncancelledToolChangeLines: rt.uncancelledToolChangeLines,
      });
  const finalSegments = compResult.segments;
  rt.diagnostics.push(...compResult.diagnostics);

  const { totalDurationSec, bounds } = computeResultBounds(finalSegments, opts);
  return {
    segments: finalSegments,
    diagnostics: rt.diagnostics,
    totalDurationSec,
    bounds,
    detectedUnits: rt.detectedUnits,
    lineCount: rawBlocks.length,
    ...(Object.keys(commentTools).length ? { commentTools } : {}),
  };
}
