import { parseProgram } from "../parser/interpreter";
import type {
  CutterCompMode,
  Diagnostic,
  DialectId,
  MachineType,
  ParseResult,
  StockConfig,
  StockMeshBuffers,
  ToolDef,
  WorkOffsetTable,
  WorkholdingConfig,
} from "../types";
import { CheckpointStore } from "./checkpoints";
import { LatheStockKernel } from "./latheKernel";
import { MillStockKernel } from "./millKernel";

export interface SimConfig {
  machine: MachineType;
  dialect: DialectId;
  stock: StockConfig;
  workholding: WorkholdingConfig;
  workOffsets: WorkOffsetTable;
  tools: Record<number, ToolDef>;
  cutterCompMode: CutterCompMode;
  resolution?: 256 | 384;
}

export interface MeshFrameOptions {
  colorByTool?: boolean;
  cutaway?: "none" | "quarter" | "half";
}

export interface SimulationSession {
  parseResult: ParseResult;
  diagnostics: Diagnostic[];
  segmentTools: ToolDef[];
  getMeshAtSegment(
    targetIndex: number,
    opts?: MeshFrameOptions
  ): StockMeshBuffers;
}

function fallbackTool(id: number, machine: MachineType): ToolDef {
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

function mergeAndSortDiagnostics(
  pass1: Diagnostic[],
  pass2: Diagnostic[]
): Diagnostic[] {
  const seen = new Set<string>();
  const merged: Diagnostic[] = [];

  for (const list of [pass1, pass2]) {
    for (const d of list) {
      const key = `${d.code}::${d.lineNumber}::${d.segmentIndex ?? -1}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(d);
    }
  }

  merged.sort((a, b) => {
    if (a.lineNumber !== b.lineNumber) {
      return a.lineNumber - b.lineNumber;
    }
    return (a.segmentIndex ?? -1) - (b.segmentIndex ?? -1);
  });

  return merged;
}

/**
 * Runs Pass 1 (parse + toolpath) and Pass 2 (stock removal + collision checks),
 * caching ~20 kernel checkpoints for instant scrubbing.
 */
export function runSimulation(
  source: string,
  config: SimConfig
): SimulationSession {
  const parseResult = parseProgram(source, {
    machine: config.machine,
    dialect: config.dialect,
    stock: config.stock,
    workOffsets: config.workOffsets,
    tools: config.tools,
    cutterCompMode: config.cutterCompMode,
    latheTurret: config.workholding.latheTurret,
    haasCycleDeltaMm: config.workholding.haasCycleDeltaMm,
    haasRetractAboveRMm: config.workholding.haasRetractAboveRMm,
    haasBoringShiftDirection: config.workholding.haasBoringShiftDirection,
    haasCycleWithoutAxes: config.workholding.haasCycleWithoutAxes,
    haasTapRetractMultiple: config.workholding.haasTapRetractMultiple,
  });

  const segments = parseResult.segments;
  const totalSegments = segments.length;
  const firstBackBore = segments.findIndex((segment) => segment.cycleTag === "G77");
  const verifiedSegmentCount = firstBackBore < 0 ? totalSegments : firstBackBore;
  const interval = Math.max(1, Math.floor(verifiedSegmentCount / 20));
  const checkpoints = new CheckpointStore(interval);

  const millKernel =
    config.machine === "mill"
      ? new MillStockKernel(
          config.stock,
          config.workholding,
          config.resolution ?? 256
        )
      : null;
  const latheKernel =
    config.machine === "lathe"
      ? new LatheStockKernel(config.stock, config.workholding)
      : null;

  const captureSnapshot = () =>
    millKernel
      ? ({ kind: "mill", data: millKernel.cloneSnapshot() } as const)
      : ({ kind: "lathe", data: latheKernel!.cloneSnapshot() } as const);

  // Save blank raw stock at segment -1
  checkpoints.save(-1, captureSnapshot());

  const segmentTools: ToolDef[] = new Array(totalSegments);
  const pass2Diagnostics: Diagnostic[] = [];
  if (firstBackBore >= 0) {
    pass2Diagnostics.push({
      id: "stock_verification_incomplete_g77",
      severity: "warning", category: "syntax", code: "STOCK_VERIFICATION_INCOMPLETE",
      lineNumber: segments[firstBackBore].lineNumber, segmentIndex: firstBackBore,
      message: "G77 requires oriented back-boring and undercut geometry. Stock and collision verification end before this cycle. Toolpath playback continues.",
    });
  }
  const dryCutAllowed = config.workholding.dryCutAllowed;

  for (let i = 0; i < totalSegments; i++) {
    const seg = segments[i];
    const tool =
      parseResult.commentTools?.[seg.toolNumber] ??
      config.tools[seg.toolNumber] ??
      fallbackTool(seg.toolNumber, config.machine);
    segmentTools[i] = tool;
    if (i >= verifiedSegmentCount) continue;

    const stepDiags = seg.type === "dwell" ? [] : millKernel
      ? millKernel.stepSegment(seg, tool, dryCutAllowed)
      : latheKernel!.stepSegment(seg, tool, dryCutAllowed);
    if (stepDiags.length > 0) {
      pass2Diagnostics.push(...stepDiags);
    }

    if ((i + 1) % interval === 0 || i === verifiedSegmentCount - 1) {
      checkpoints.save(i, captureSnapshot());
    }
  }

  const diagnostics = mergeAndSortDiagnostics(
    parseResult.diagnostics,
    pass2Diagnostics
  );

  const getMeshAtSegment = (
    targetIndex: number,
    opts?: MeshFrameOptions
  ): StockMeshBuffers => {
    const clampedTarget =
      verifiedSegmentCount === 0 || !Number.isFinite(targetIndex) || targetIndex < 0
        ? -1
        : Math.min(verifiedSegmentCount - 1, Math.floor(targetIndex));

    const cp = checkpoints.findNearestBefore(clampedTarget);
    let replayStart = 0;

    if (cp) {
      if (millKernel && cp.snapshot.kind === "mill") {
        millKernel.restoreSnapshot(cp.snapshot.data);
      } else if (latheKernel && cp.snapshot.kind === "lathe") {
        latheKernel.restoreSnapshot(cp.snapshot.data);
      }
      replayStart = cp.segmentIndex + 1;
    }

    for (let i = replayStart; i <= clampedTarget; i++) {
      const seg = segments[i];
      if (seg.type === "dwell") continue;
      const tool = segmentTools[i];
      if (millKernel) {
        millKernel.stepSegment(seg, tool, dryCutAllowed);
      } else if (latheKernel) {
        latheKernel.stepSegment(seg, tool, dryCutAllowed);
      }
    }

    if (millKernel) {
      return millKernel.buildMeshData({ colorByTool: opts?.colorByTool });
    }
    return latheKernel!.buildMeshData({
      colorByTool: opts?.colorByTool,
      cutaway: opts?.cutaway,
    });
  };

  return {
    parseResult,
    diagnostics,
    segmentTools,
    getMeshAtSegment,
  };
}
