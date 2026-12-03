import type {
  CutterCompMode,
  Diagnostic,
  MachineType,
  MotionSegment,
  ToolDef,
  Vec3,
} from "../types";

export interface CompOptions {
  machine: MachineType;
  tools: Record<number, ToolDef>;
  cutterCompMode: CutterCompMode;
  latheTurret: "rear" | "front";
  finalCutterComp?: "off" | "left" | "right";
  programEndLine?: number;
  uncancelledToolChangeLines?: number[];
}

interface Vec2 {
  u: number;
  v: number;
}

interface PlaneAxes {
  u: keyof Vec3;
  v: keyof Vec3;
  w: keyof Vec3;
}

interface OffsetPrimitive {
  segIndexInRun: number;
  seg: MotionSegment;
  kind: "linear" | "arc";
  pStart: Vec2;
  pEnd: Vec2;
  startTangent: Vec2;
  endTangent: Vec2;
  startNormal: Vec2;
  endNormal: Vec2;
  offStart: Vec2;
  offEnd: Vec2;
  curStart: Vec2;
  curEnd: Vec2;
  // Arc-only fields
  center?: Vec2;
  origRadius?: number;
  newRadius?: number;
  effectiveCCW?: boolean;
  isFullCircle?: boolean;
  gouged?: boolean;
  collapsed?: boolean;
  gougeDiag?: Diagnostic;
}

type JunctionResult =
  | { kind: "point"; point: Vec2 }
  | {
      kind: "roll";
      arcStart: Vec2;
      arcEnd: Vec2;
      center: Vec2;
      radius: number;
      isClockwise: boolean;
    }
  | { kind: "bridge"; aEnd: Vec2; bStart: Vec2 };

const RAPID_RATE_MM_PER_MIN = 15000;
const MITER_LIMIT = 2.0;
const EPS = 1e-9;

function getPlaneAxes(plane: "G17" | "G18" | "G19"): PlaneAxes {
  if (plane === "G17") return { u: "x", v: "y", w: "z" };
  if (plane === "G18") return { u: "z", v: "x", w: "y" };
  return { u: "y", v: "z", w: "x" };
}

function to2D(p: Vec3, axes: PlaneAxes): Vec2 {
  return { u: p[axes.u], v: p[axes.v] };
}

function from2D(p: Vec2, wVal: number, axes: PlaneAxes): Vec3 {
  const out: Vec3 = { x: 0, y: 0, z: 0 };
  out[axes.u] = p.u;
  out[axes.v] = p.v;
  out[axes.w] = wVal;
  return out;
}

function dist2D(a: Vec2, b: Vec2): number {
  return Math.hypot(b.u - a.u, b.v - a.v);
}

function dot2D(a: Vec2, b: Vec2): number {
  return a.u * b.u + a.v * b.v;
}

function cross2D(a: Vec2, b: Vec2): number {
  return a.u * b.v - a.v * b.u;
}

function normalize2D(a: Vec2): Vec2 {
  const len = Math.hypot(a.u, a.v);
  if (len < EPS) return { u: 1, v: 0 };
  return { u: a.u / len, v: a.v / len };
}

function offsetNormal(t: Vec2, side: 1 | -1): Vec2 {
  return side === 1 ? { u: -t.v, v: t.u } : { u: t.v, v: -t.u };
}

function resolveSweepAngle(
  startAngle: number,
  endAngle: number,
  isFullCircle: boolean,
  effectiveCCW: boolean
): number {
  if (isFullCircle) {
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

function computeLinearDuration(
  type: "rapid" | "linear",
  start: Vec3,
  end: Vec3,
  feedMmPerMin: number
): number {
  const dist = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
  const rate = type === "rapid" ? RAPID_RATE_MM_PER_MIN : feedMmPerMin;
  return rate > 0 ? (dist / rate) * 60 : 0;
}

function computeArcDuration(
  start: Vec3,
  end: Vec3,
  center: Vec3,
  radius: number,
  plane: "G17" | "G18" | "G19",
  isClockwise: boolean,
  flipHandedness: boolean,
  isFullCircle: boolean,
  feedMmPerMin: number
): number {
  if (feedMmPerMin <= 0 || !Number.isFinite(radius) || radius <= 0) return 0;
  const axes = getPlaneAxes(plane);
  const effectiveCCW = flipHandedness ? isClockwise : !isClockwise;
  const startAngle = Math.atan2(
    start[axes.v] - center[axes.v],
    start[axes.u] - center[axes.u]
  );
  const endAngle = Math.atan2(
    end[axes.v] - center[axes.v],
    end[axes.u] - center[axes.u]
  );
  const sweep = resolveSweepAngle(startAngle, endAngle, isFullCircle, effectiveCCW);
  const planarLen = Math.abs(sweep) * radius;
  const helixDelta = end[axes.w] - start[axes.w];
  const arcLen = Math.hypot(planarLen, helixDelta);
  return (arcLen / feedMmPerMin) * 60;
}

function resolveTool(seg: MotionSegment, opts: CompOptions): ToolDef | undefined {
  if (opts.machine === "lathe") {
    return (
      opts.tools[seg.toolNumber] ??
      (seg.dOffset > 0 ? opts.tools[seg.dOffset] : undefined)
    );
  }
  if (seg.dOffset > 0 && opts.tools[seg.dOffset]) {
    return opts.tools[seg.dOffset];
  }
  return opts.tools[seg.toolNumber];
}

function resolveOffsetRadius(
  tool: ToolDef | undefined,
  opts: CompOptions
): number {
  if (!tool) return 0;
  const wear = tool.wearRadius ?? 0;
  if (opts.machine === "lathe") {
    return opts.cutterCompMode === "control"
      ? (tool.cornerRadius ?? 0) + wear
      : wear;
  }
  return opts.cutterCompMode === "control" ? tool.diameter / 2 + wear : wear;
}

function resolveIsoQuadrant(tool: ToolDef | undefined): number {
  if (!tool) return 0;
  if (
    tool.isoQuadrant !== undefined &&
    Number.isFinite(tool.isoQuadrant) &&
    tool.isoQuadrant >= 0 &&
    tool.isoQuadrant <= 9
  ) {
    return Math.trunc(tool.isoQuadrant);
  }
  if (tool.type === "lathe_od_turn") return 3;
  if (tool.type === "lathe_id_bore") return 2;
  if (tool.type === "lathe_groove") return 8;
  return 0;
}

function getLatheQuadrantShiftUV(
  tool: ToolDef | undefined,
  opts: CompOptions
): { qu: number; qv: number } | null {
  if (opts.machine !== "lathe") return null;
  const q = resolveIsoQuadrant(tool);
  if (q === 0 || q === 9) return null;
  // Standard ISO 6983 imaginary tip -> nose center shift (qx, qz) on rear turret (+X up, +Z right).
  // In G18 plane axes: u = z, v = x.
  const map: Record<number, { qx: number; qz: number }> = {
    1: { qx: -1, qz: -1 },
    2: { qx: -1, qz: 1 },
    3: { qx: 1, qz: 1 },
    4: { qx: 1, qz: -1 },
    5: { qx: 0, qz: 1 },
    6: { qx: -1, qz: 0 },
    7: { qx: 0, qz: -1 },
    8: { qx: 1, qz: 0 },
  };
  const base = map[q];
  if (!base) return null;
  // +X is always radially outward from spindle centerline on both rear and front turrets;
  // front turret flips viewing handedness (G2/G3, G41/G42), not the radial +X axis sign.
  return { qu: base.qz, qv: base.qx };
}

function applyLatheBoundaryQuadrant(
  pt: Vec2,
  normal: Vec2,
  radius: number,
  shift: { qu: number; qv: number } | null
): Vec2 {
  if (!shift || Math.abs(radius) < EPS) return { ...pt };
  let u = pt.u;
  let v = pt.v;
  if (Math.abs(normal.u) < 1e-6 && shift.qu !== 0) {
    u += shift.qu * radius;
  }
  if (Math.abs(normal.v) < 1e-6 && shift.qv !== 0) {
    v += shift.qv * radius;
  }
  return { u, v };
}

function intersectLineLine(
  p1: Vec2,
  d1: Vec2,
  p2: Vec2,
  d2: Vec2
): Vec2 | null {
  const denom = cross2D(d1, d2);
  if (Math.abs(denom) < EPS) return null;
  const diff = { u: p2.u - p1.u, v: p2.v - p1.v };
  const alpha = cross2D(diff, d2) / denom;
  return { u: p1.u + alpha * d1.u, v: p1.v + alpha * d1.v };
}

function intersectLineCircle(
  linePt: Vec2,
  lineDir: Vec2,
  center: Vec2,
  radius: number
): Vec2[] {
  const d = { u: linePt.u - center.u, v: linePt.v - center.v };
  const b = dot2D(d, lineDir);
  const c = dot2D(d, d) - radius * radius;
  const disc = b * b - c;
  if (disc < -1e-6) return [];
  const root = Math.sqrt(Math.max(0, disc));
  const t1 = -b - root;
  const t2 = -b + root;
  const p1 = { u: linePt.u + t1 * lineDir.u, v: linePt.v + t1 * lineDir.v };
  if (root < 1e-7) return [p1];
  const p2 = { u: linePt.u + t2 * lineDir.u, v: linePt.v + t2 * lineDir.v };
  return [p1, p2];
}

function intersectCircleCircle(
  c1: Vec2,
  r1: number,
  c2: Vec2,
  r2: number
): Vec2[] {
  const du = c2.u - c1.u;
  const dv = c2.v - c1.v;
  const d = Math.hypot(du, dv);
  if (d < EPS || d > r1 + r2 + 1e-5 || d < Math.abs(r1 - r2) - 1e-5) {
    return [];
  }
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const hSq = Math.max(0, r1 * r1 - a * a);
  const h = Math.sqrt(hSq);
  const xm = c1.u + (a * du) / d;
  const ym = c1.v + (a * dv) / d;
  if (h < 1e-7) return [{ u: xm, v: ym }];
  const rx = (-dv * h) / d;
  const ry = (du * h) / d;
  return [
    { u: xm + rx, v: ym + ry },
    { u: xm - rx, v: ym - ry },
  ];
}

function pickClosestCandidate(
  candidates: Vec2[],
  aEnd: Vec2,
  bStart: Vec2
): Vec2 | null {
  if (candidates.length === 0) return null;
  let best = candidates[0];
  let bestScore = dist2D(best, aEnd) + dist2D(best, bStart);
  for (let i = 1; i < candidates.length; i++) {
    const score = dist2D(candidates[i], aEnd) + dist2D(candidates[i], bStart);
    if (score < bestScore) {
      bestScore = score;
      best = candidates[i];
    }
  }
  return best;
}

function makeRollResult(
  aEnd: Vec2,
  bStart: Vec2,
  vertex: Vec2,
  absRadius: number,
  effectiveSide: 1 | -1,
  flipHandedness: boolean
): JunctionResult {
  // Convex roll: left cutter (effectiveSide=+1) rolls CW (effectiveCCW=false);
  // right cutter (effectiveSide=-1) rolls CCW (effectiveCCW=true).
  const arcEffectiveCCW = effectiveSide < 0;
  const isClockwise = flipHandedness ? arcEffectiveCCW : !arcEffectiveCCW;
  return {
    kind: "roll",
    arcStart: { ...aEnd },
    arcEnd: { ...bStart },
    center: { ...vertex },
    radius: absRadius,
    isClockwise,
  };
}

function resolveJunction(
  a: OffsetPrimitive,
  b: OffsetPrimitive,
  vertex: Vec2,
  offsetRadius: number,
  effectiveSide: 1 | -1,
  flipHandedness: boolean
): JunctionResult {
  const absR = Math.abs(offsetRadius);

  // Protect clamped gouge arcs from being distorted off their safe circle.
  if (a.gouged || b.gouged) {
    if (dist2D(a.offEnd, b.offStart) < 1e-5) {
      return { kind: "point", point: { ...a.offEnd } };
    }
    return { kind: "bridge", aEnd: { ...a.offEnd }, bStart: { ...b.offStart } };
  }

  // Already tangent/continuous within tolerance.
  if (dist2D(a.offEnd, b.offStart) < 1e-5) {
    const pt =
      b.kind === "arc"
        ? { ...b.offStart }
        : a.kind === "arc"
          ? { ...a.offEnd }
          : {
              u: (a.offEnd.u + b.offStart.u) / 2,
              v: (a.offEnd.v + b.offStart.v) / 2,
            };
    return { kind: "point", point: pt };
  }

  const cross = cross2D(a.endTangent, b.startTangent);
  const dot = dot2D(a.endTangent, b.startTangent);
  const isConvex =
    effectiveSide * cross < -1e-7 || (Math.abs(cross) <= 1e-7 && dot < 0);

  let intersection: Vec2 | null = null;

  if (a.kind === "linear" && b.kind === "linear") {
    intersection = intersectLineLine(
      a.offEnd,
      a.endTangent,
      b.offStart,
      b.startTangent
    );
  } else if (a.kind === "linear" && b.kind === "arc") {
    const pts = intersectLineCircle(
      a.offEnd,
      a.endTangent,
      b.center!,
      b.newRadius!
    );
    intersection = pickClosestCandidate(pts, a.offEnd, b.offStart);
  } else if (a.kind === "arc" && b.kind === "linear") {
    const pts = intersectLineCircle(
      b.offStart,
      b.startTangent,
      a.center!,
      a.newRadius!
    );
    intersection = pickClosestCandidate(pts, a.offEnd, b.offStart);
  } else {
    const pts = intersectCircleCircle(
      a.center!,
      a.newRadius!,
      b.center!,
      b.newRadius!
    );
    intersection = pickClosestCandidate(pts, a.offEnd, b.offStart);
  }

  if (isConvex) {
    if (
      intersection === null ||
      dist2D(intersection, vertex) > MITER_LIMIT * absR + 1e-6
    ) {
      return makeRollResult(
        a.offEnd,
        b.offStart,
        vertex,
        absR,
        effectiveSide,
        flipHandedness
      );
    }
    return { kind: "point", point: intersection };
  }

  if (intersection !== null) {
    return { kind: "point", point: intersection };
  }

  return { kind: "bridge", aEnd: { ...a.offEnd }, bStart: { ...b.offStart } };
}

function canCollapseGougedArc(
  a: OffsetPrimitive,
  b: OffsetPrimitive,
  c: OffsetPrimitive,
  offsetRadius: number,
  effectiveSide: 1 | -1,
  flipHandedness: boolean
): boolean {
  if (a.gouged || c.gouged || b.isFullCircle) return false;
  const absR = Math.abs(offsetRadius);
  const vertex = b.center ?? a.pEnd;
  const junc = resolveJunction(
    a,
    c,
    vertex,
    offsetRadius,
    effectiveSide,
    flipHandedness
  );
  if (junc.kind !== "point") return false;
  const p = junc.point;
  const origR = b.origRadius ?? 0;
  const margin = absR * 2 + origR * 2;

  if (a.kind === "linear") {
    const lenA = dist2D(a.pStart, a.pEnd);
    const tA = dot2D(
      { u: p.u - a.offStart.u, v: p.v - a.offStart.v },
      a.endTangent
    );
    if (tA < -1e-4 || tA > lenA + margin) return false;
  }

  if (c.kind === "linear") {
    const lenC = dist2D(c.pStart, c.pEnd);
    const tC = dot2D(
      { u: p.u - c.offStart.u, v: p.v - c.offStart.v },
      c.startTangent
    );
    if (tC < -margin || tC > lenC + 1e-4) return false;
  }

  const maxDist = absR * 4 + origR * 4 + dist2D(a.pEnd, c.pStart) * 2;
  if (dist2D(p, vertex) > maxDist) return false;

  return true;
}

function isPlanarMove(seg: MotionSegment, axes: PlaneAxes): boolean {
  if (seg.type === "cw_arc" || seg.type === "ccw_arc") {
    return (seg.arcRadius ?? 0) > 1e-6 && seg.arcCenter !== undefined;
  }
  const du = seg.end[axes.u] - seg.start[axes.u];
  const dv = seg.end[axes.v] - seg.start[axes.v];
  return Math.hypot(du, dv) > 1e-6;
}

export function applyCutterCompensation(
  segments: MotionSegment[],
  opts: CompOptions
): { segments: MotionSegment[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  let diagCounter = 0;

  const pushDiag = (
    code: string,
    lineNumber: number,
    message: string,
    extra?: { segmentIndex?: number; position?: Vec3 }
  ): Diagnostic => {
    diagCounter += 1;
    const diag: Diagnostic = {
      id: `comp_diag_${diagCounter}`,
      severity: "error",
      category: "offset",
      code,
      lineNumber,
      segmentIndex: extra?.segmentIndex,
      position: extra?.position,
      message,
    };
    diagnostics.push(diag);
    return diag;
  };

  // 1. Report uncancelled cutter comp across toolchanges provided by interpreter
  if (opts.uncancelledToolChangeLines && opts.uncancelledToolChangeLines.length > 0) {
    for (const lineNumber of opts.uncancelledToolChangeLines) {
      pushDiag(
        "OFFSET_COMP_UNCANCELLED",
        lineNumber,
        "Cutter radius compensation (G41/G42) was not cancelled with G40 before toolchange."
      );
    }
  }

  if (segments.length === 0) {
    if (opts.finalCutterComp && opts.finalCutterComp !== "off") {
      pushDiag(
        "OFFSET_COMP_UNCANCELLED",
        opts.programEndLine ?? 1,
        "Cutter radius compensation (G41/G42) remained active at program end."
      );
    }
    return { segments: [], diagnostics };
  }

  const out: MotionSegment[] = [];
  let prevEndedOffset: Vec3 | null = null;
  let prevCompState: "off" | "left" | "right" = "off";
  let prevToolNumber: number | null = null;
  let lastRapidLeadInIdx: number | null = null;

  let i = 0;
  while (i < segments.length) {
    const seg = segments[i];
    if (seg.type === "dwell") {
      const position = out.at(-1)?.end ?? seg.start;
      out.push({ ...seg, start: { ...position }, end: { ...position } });
      i += 1;
      continue;
    }

    // Direct-call toolchange check (when interpreter did not pre-collect toolchange events)
    if (
      opts.uncancelledToolChangeLines === undefined &&
      prevCompState !== "off" &&
      seg.cutterComp !== "off" &&
      prevToolNumber !== null &&
      seg.toolNumber !== prevToolNumber
    ) {
      pushDiag(
        "OFFSET_COMP_UNCANCELLED",
        seg.lineNumber,
        `Cutter radius compensation (G41/G42) remained active across toolchange to T${seg.toolNumber}.`,
        { segmentIndex: out.length, position: { ...seg.start } }
      );
    }

    // Uncompensated segment (including G40 lead-out)
    if (seg.cutterComp === "off") {
      const cloned: MotionSegment = {
        ...seg,
        start: prevEndedOffset ? { ...prevEndedOffset } : { ...seg.start },
        end: { ...seg.end },
        arcCenter: seg.arcCenter ? { ...seg.arcCenter } : undefined,
      };
      if (prevEndedOffset) {
        if (cloned.type === "linear" || cloned.type === "rapid") {
          cloned.durationSec = computeLinearDuration(
            cloned.type,
            cloned.start,
            cloned.end,
            cloned.feedMmPerMin
          );
        }
        prevEndedOffset = null;
      }
      out.push(cloned);
      prevCompState = "off";
      prevToolNumber = seg.toolNumber;
      lastRapidLeadInIdx = null;
      i += 1;
      continue;
    }

    // Rapid move while cutter comp is active -> emit OFFSET_COMP_UNCANCELLED
    if (seg.type === "rapid") {
      const axes = getPlaneAxes(seg.plane);
      const nextSeg = segments[i + 1];
      const clearlyRapidPositioning =
        prevCompState !== "off" ||
        Boolean(seg.isMachineCoord) ||
        !isPlanarMove(seg, axes) ||
        !nextSeg ||
        nextSeg.cutterComp !== seg.cutterComp ||
        nextSeg.type === "rapid";

      if (clearlyRapidPositioning) {
        pushDiag(
          "OFFSET_COMP_UNCANCELLED",
          seg.lineNumber,
          "G0 rapid move executed while cutter radius compensation (G41/G42) is active.",
          { segmentIndex: out.length, position: { ...seg.start } }
        );
      }

      const cloned: MotionSegment = {
        ...seg,
        start: prevEndedOffset ? { ...prevEndedOffset } : { ...seg.start },
        end: { ...seg.end },
      };
      if (prevEndedOffset) {
        cloned.durationSec = computeLinearDuration(
          "rapid",
          cloned.start,
          cloned.end,
          cloned.feedMmPerMin
        );
        prevEndedOffset = null;
      }
      out.push(cloned);
      lastRapidLeadInIdx = !clearlyRapidPositioning ? out.length - 1 : null;
      prevCompState = seg.cutterComp;
      prevToolNumber = seg.toolNumber;
      i += 1;
      continue;
    }

    // Collect a contiguous cutting run with matching cutterComp, plane, tool, dOffset
    const runComp: "left" | "right" = seg.cutterComp;
    const runPlane: "G17" | "G18" | "G19" = seg.plane;
    const runTool: number = seg.toolNumber;
    const runD: number = seg.dOffset;
    const runStartIdx = i;
    while (
      i < segments.length &&
      segments[i].cutterComp === runComp &&
      segments[i].plane === runPlane &&
      segments[i].toolNumber === runTool &&
      segments[i].dOffset === runD &&
      segments[i].type !== "rapid" &&
      segments[i].type !== "dwell"
    ) {
      i += 1;
    }
    const run = segments.slice(runStartIdx, i);

    const tool = resolveTool(run[0], opts);
    const offsetRadius = resolveOffsetRadius(tool, opts);
    const axes = getPlaneAxes(runPlane);
    const flipHandedness =
      opts.machine === "lathe" && opts.latheTurret === "front";

    // Base side: G41 (left) = +1, G42 (right) = -1; front-turret lathe flips side.
    const rawSide: 1 | -1 = runComp === "left" ? 1 : -1;
    const side: 1 | -1 = flipHandedness ? (rawSide === 1 ? -1 : 1) : rawSide;
    const effectiveSide: 1 | -1 =
      offsetRadius >= 0 ? side : side === 1 ? -1 : 1;

    // Zero offset radius (e.g. Wear mode with wearRadius=0): leave path unchanged
    if (Math.abs(offsetRadius) < EPS) {
      for (const s of run) {
        const cloned: MotionSegment = {
          ...s,
          start: prevEndedOffset ? { ...prevEndedOffset } : { ...s.start },
          end: { ...s.end },
          arcCenter: s.arcCenter ? { ...s.arcCenter } : undefined,
        };
        prevEndedOffset = null;
        out.push(cloned);
      }
      prevCompState = runComp;
      prevToolNumber = runTool;
      lastRapidLeadInIdx = null;
      continue;
    }

    // Identify planar segments in the run and determine if there is an explicit lead-in move
    const planarIndices: number[] = [];
    for (let r = 0; r < run.length; r++) {
      if (isPlanarMove(run[r], axes)) {
        planarIndices.push(r);
      }
    }

    // If no planar moves exist in the run, pass through at current offset position
    if (planarIndices.length === 0) {
      for (const s of run) {
        const startPos: Vec3 = prevEndedOffset
          ? {
              ...prevEndedOffset,
              [axes.w]: s.start[axes.w],
            }
          : { ...s.start };
        const endPos: Vec3 = prevEndedOffset
          ? {
              ...prevEndedOffset,
              [axes.w]: s.end[axes.w],
            }
          : { ...s.end };
        out.push({
          ...s,
          start: startPos,
          end: endPos,
          durationSec: computeLinearDuration(
            "linear",
            startPos,
            endPos,
            s.feedMmPerMin
          ),
        });
        if (prevEndedOffset) prevEndedOffset = { ...endPos };
      }
      prevCompState = runComp;
      prevToolNumber = runTool;
      continue;
    }

    const isLeadInRun = prevCompState === "off";
    const firstPlanarRunIdx = planarIndices[0];
    const hasLeadInMove =
      isLeadInRun &&
      planarIndices.length >= 2 &&
      run[firstPlanarRunIdx].type === "linear";

    const leadInRunIdx = hasLeadInMove ? firstPlanarRunIdx : -1;
    const contourRunIndices = hasLeadInMove
      ? planarIndices.slice(1)
      : planarIndices;

    // Build offset primitives for all contour segments
    const primitives: OffsetPrimitive[] = [];
    for (const runIdx of contourRunIndices) {
      const s = run[runIdx];
      const pStart = to2D(s.start, axes);
      const pEnd = to2D(s.end, axes);

      if (s.type === "linear") {
        const tangent = normalize2D({
          u: pEnd.u - pStart.u,
          v: pEnd.v - pStart.v,
        });
        const normal = offsetNormal(tangent, side);
        const offStart = {
          u: pStart.u + offsetRadius * normal.u,
          v: pStart.v + offsetRadius * normal.v,
        };
        const offEnd = {
          u: pEnd.u + offsetRadius * normal.u,
          v: pEnd.v + offsetRadius * normal.v,
        };
        primitives.push({
          segIndexInRun: runIdx,
          seg: s,
          kind: "linear",
          pStart,
          pEnd,
          startTangent: tangent,
          endTangent: tangent,
          startNormal: normal,
          endNormal: normal,
          offStart,
          offEnd,
          curStart: { ...offStart },
          curEnd: { ...offEnd },
        });
      } else {
        // Arc segment (cw_arc or ccw_arc)
        const center = to2D(s.arcCenter!, axes);
        const origR = s.arcRadius ?? dist2D(pStart, center);
        const effectiveCCW = flipHandedness
          ? s.type === "cw_arc"
          : s.type === "ccw_arc";
        const radialSign: 1 | -1 = effectiveCCW
          ? side === 1
            ? -1
            : 1
          : side;
        const deltaR = radialSign * offsetRadius;
        const rawNewR = origR + deltaR;
        const isFullCircle = dist2D(pStart, pEnd) < 1e-5;

        let newR = rawNewR;
        let gouged = false;
        let gougeDiag: Diagnostic | undefined;
        if (deltaR < 0 && origR < Math.abs(offsetRadius) - 1e-4) {
          gouged = true;
          newR = Math.max(0.01, Math.min(origR * 0.25, 0.05));
          gougeDiag = pushDiag(
            "OFFSET_COMP_INNER_ARC_GOUGE",
            s.lineNumber,
            `Inside arc radius R=${origR.toFixed(3)} mm is smaller than active compensation radius ${Math.abs(offsetRadius).toFixed(3)} mm; radius clamped to ${newR.toFixed(3)} mm to prevent self-intersection.`,
            { position: { ...s.start } }
          );
        } else if (rawNewR < 1e-4) {
          gouged = true;
          newR = 1e-4;
        }

        const rStart = normalize2D({
          u: pStart.u - center.u,
          v: pStart.v - center.v,
        });
        const rEnd = normalize2D({
          u: pEnd.u - center.u,
          v: pEnd.v - center.v,
        });
        const startTangent = effectiveCCW
          ? { u: -rStart.v, v: rStart.u }
          : { u: rStart.v, v: -rStart.u };
        const endTangent = effectiveCCW
          ? { u: -rEnd.v, v: rEnd.u }
          : { u: rEnd.v, v: -rEnd.u };
        const startNormal = offsetNormal(startTangent, side);
        const endNormal = offsetNormal(endTangent, side);

        const offStart = {
          u: center.u + rStart.u * newR,
          v: center.v + rStart.v * newR,
        };
        const offEnd = {
          u: center.u + rEnd.u * newR,
          v: center.v + rEnd.v * newR,
        };

        primitives.push({
          segIndexInRun: runIdx,
          seg: s,
          kind: "arc",
          pStart,
          pEnd,
          startTangent,
          endTangent,
          startNormal,
          endNormal,
          offStart,
          offEnd,
          curStart: { ...offStart },
          curEnd: { ...offEnd },
          center,
          origRadius: origR,
          newRadius: newR,
          effectiveCCW,
          isFullCircle,
          gouged,
          gougeDiag,
        });
      }
    }

    // Collapse gouged inner arcs flanked by valid intersecting neighbors so we trim the corner cleanly
    // instead of creating a self-intersecting loop through the original arc center.
    for (let p = 1; p < primitives.length - 1; p++) {
      const prim = primitives[p];
      if (!prim.gouged || prim.kind !== "arc" || prim.isFullCircle) continue;
      let prevIdx = p - 1;
      while (prevIdx >= 0 && primitives[prevIdx].collapsed) prevIdx -= 1;
      let nextIdx = p + 1;
      while (nextIdx < primitives.length && primitives[nextIdx].collapsed) {
        nextIdx += 1;
      }
      if (prevIdx < 0 || nextIdx >= primitives.length) continue;
      if (
        canCollapseGougedArc(
          primitives[prevIdx],
          prim,
          primitives[nextIdx],
          offsetRadius,
          effectiveSide,
          flipHandedness
        )
      ) {
        prim.collapsed = true;
      }
    }

    const activePrimitives = primitives.filter((pr) => !pr.collapsed);

    // Apply lathe ISO quadrant boundary shift at start/end of open contour chains
    const latheShift = getLatheQuadrantShiftUV(tool, opts);
    if (latheShift && activePrimitives.length > 0) {
      const firstPrim = activePrimitives[0];
      const lastPrim = activePrimitives[activePrimitives.length - 1];
      if (firstPrim.kind === "linear") {
        firstPrim.curStart = applyLatheBoundaryQuadrant(
          firstPrim.curStart,
          firstPrim.startNormal,
          offsetRadius,
          latheShift
        );
      }
      if (lastPrim.kind === "linear") {
        lastPrim.curEnd = applyLatheBoundaryQuadrant(
          lastPrim.curEnd,
          lastPrim.endNormal,
          offsetRadius,
          latheShift
        );
      }
    }

    // Resolve closed concave interior contours (e.g. pockets) so lead-in/lead-out do not gouge the closing wall
    if (activePrimitives.length >= 2) {
      const firstPrim = activePrimitives[0];
      const lastPrim = activePrimitives[activePrimitives.length - 1];
      if (
        !firstPrim.gouged &&
        !lastPrim.gouged &&
        dist2D(firstPrim.pStart, lastPrim.pEnd) < 1e-4
      ) {
        const closingCross = cross2D(
          lastPrim.endTangent,
          firstPrim.startTangent
        );
        if (effectiveSide * closingCross > 1e-7) {
          const closingJunction = resolveJunction(
            lastPrim,
            firstPrim,
            firstPrim.pStart,
            offsetRadius,
            effectiveSide,
            flipHandedness
          );
          if (closingJunction.kind === "point") {
            firstPrim.curStart = { ...closingJunction.point };
            lastPrim.curEnd = { ...closingJunction.point };
          }
        }
      }
    }

    // Resolve all internal consecutive active contour junctions
    const junctionsAfterPrim = new Map<OffsetPrimitive, JunctionResult>();

    for (let p = 0; p < activePrimitives.length - 1; p++) {
      const a = activePrimitives[p];
      const b = activePrimitives[p + 1];
      const vertex =
        dist2D(a.pEnd, b.pStart) < 1e-4
          ? a.pEnd
          : {
              u: (a.pEnd.u + b.pStart.u) / 2,
              v: (a.pEnd.v + b.pStart.v) / 2,
            };
      const junc = resolveJunction(
        a,
        b,
        vertex,
        offsetRadius,
        effectiveSide,
        flipHandedness
      );
      junctionsAfterPrim.set(a, junc);
      if (junc.kind === "point") {
        a.curEnd = { ...junc.point };
        b.curStart = { ...junc.point };
      } else if (junc.kind === "roll") {
        a.curEnd = { ...junc.arcStart };
        b.curStart = { ...junc.arcEnd };
      } else {
        a.curEnd = { ...junc.aEnd };
        b.curStart = { ...junc.bStart };
      }
    }

    // If the immediately preceding segment was a rapid lead-in (G41/G42 G0),
    // smoothly connect its end to the first active compensated start point.
    if (
      lastRapidLeadInIdx !== null &&
      lastRapidLeadInIdx === out.length - 1 &&
      activePrimitives.length > 0 &&
      !hasLeadInMove
    ) {
      const rapidSeg = out[lastRapidLeadInIdx];
      const firstPrim = activePrimitives[0];
      const newRapidEnd = from2D(firstPrim.curStart, rapidSeg.end[axes.w], axes);
      rapidSeg.end = newRapidEnd;
      rapidSeg.durationSec = computeLinearDuration(
        "rapid",
        rapidSeg.start,
        rapidSeg.end,
        rapidSeg.feedMmPerMin
      );
      prevEndedOffset = { ...newRapidEnd };
    }
    const resumedUncompensatedAfterRapid =
      !isLeadInRun &&
      prevEndedOffset === null &&
      !hasLeadInMove &&
      activePrimitives.length > 0;
    lastRapidLeadInIdx = null;

    // Map contour run indices to primitives for ordered emission
    const runIdxToPrim = new Map<number, OffsetPrimitive>();
    for (const prim of primitives) {
      runIdxToPrim.set(prim.segIndexInRun, prim);
    }

    // Emit all segments of the run in original order, inserting rolling arcs / bridges at junctions
    let currentCursor: Vec3 | null = prevEndedOffset
      ? { ...prevEndedOffset }
      : null;

    for (let r = 0; r < run.length; r++) {
      const s = run[r];

      // Explicit lead-in linear move (off -> left/right)
      if (r === leadInRunIdx) {
        const firstPrim = activePrimitives[0] ?? primitives[0];
        const leadStart = currentCursor ? { ...currentCursor } : { ...s.start };
        const leadEnd = from2D(firstPrim.curStart, s.end[axes.w], axes);
        out.push({
          ...s,
          start: leadStart,
          end: leadEnd,
          durationSec: computeLinearDuration(
            "linear",
            leadStart,
            leadEnd,
            s.feedMmPerMin
          ),
        });
        currentCursor = { ...leadEnd };
        continue;
      }

      const prim = runIdxToPrim.get(r);
      if (prim !== undefined) {
        // Collapsed gouged inner arc: omit segment (flanking neighbors already meet at trimmed corner)
        if (prim.collapsed) {
          if (prim.gougeDiag) {
            prim.gougeDiag.segmentIndex = Math.max(0, out.length - 1);
          }
          continue;
        }

        const isFirstActivePrim = activePrimitives[0] === prim;
        // Single-segment lead-in or post-rapid resumption starting from uncompensated position
        const rampFromUncompensated =
          isFirstActivePrim &&
          ((isLeadInRun && !hasLeadInMove) || resumedUncompensatedAfterRapid);

        if (rampFromUncompensated && prim.kind === "arc") {
          const rampStart = currentCursor ? { ...currentCursor } : { ...s.start };
          const rampEnd = from2D(prim.curStart, s.start[axes.w], axes);
          if (dist2D(to2D(rampStart, axes), prim.curStart) > 1e-5) {
            out.push({
              ...s,
              type: "linear",
              start: rampStart,
              end: rampEnd,
              arcCenter: undefined,
              arcRadius: undefined,
              durationSec: computeLinearDuration(
                "linear",
                rampStart,
                rampEnd,
                s.feedMmPerMin
              ),
            });
            currentCursor = { ...rampEnd };
          }
        }

        const segStart =
          rampFromUncompensated && prim.kind === "linear"
            ? currentCursor
              ? { ...currentCursor }
              : { ...s.start }
            : from2D(prim.curStart, s.start[axes.w], axes);
        const segEnd = from2D(prim.curEnd, s.end[axes.w], axes);

        if (prim.kind === "linear") {
          out.push({
            ...s,
            start: segStart,
            end: segEnd,
            durationSec: computeLinearDuration(
              "linear",
              segStart,
              segEnd,
              s.feedMmPerMin
            ),
          });
        } else {
          const newCenter = from2D(prim.center!, s.start[axes.w], axes);
          const newRadius = prim.newRadius!;
          const dur = computeArcDuration(
            segStart,
            segEnd,
            newCenter,
            newRadius,
            s.plane,
            s.type === "cw_arc",
            flipHandedness,
            Boolean(prim.isFullCircle),
            s.feedMmPerMin
          );
          if (prim.gougeDiag) {
            prim.gougeDiag.segmentIndex = out.length;
          }
          out.push({
            ...s,
            start: segStart,
            end: segEnd,
            arcCenter: newCenter,
            arcRadius: newRadius,
            durationSec: dur,
          });
        }

        currentCursor = { ...segEnd };

        // Emit rolling fillet arc or bridge connector if resolved for this junction
        const junc = junctionsAfterPrim.get(prim);
        if (junc && junc.kind === "roll") {
          const wVal = s.end[axes.w];
          const rollStart = from2D(junc.arcStart, wVal, axes);
          const rollEnd = from2D(junc.arcEnd, wVal, axes);
          const rollCenter = from2D(junc.center, wVal, axes);
          const rollType = junc.isClockwise ? "cw_arc" : "ccw_arc";
          const rollDur = computeArcDuration(
            rollStart,
            rollEnd,
            rollCenter,
            junc.radius,
            s.plane,
            junc.isClockwise,
            flipHandedness,
            false,
            s.feedMmPerMin
          );
          out.push({
            ...s,
            type: rollType,
            start: rollStart,
            end: rollEnd,
            arcCenter: rollCenter,
            arcRadius: junc.radius,
            durationSec: rollDur,
          });
          currentCursor = { ...rollEnd };
        } else if (
          junc &&
          junc.kind === "bridge" &&
          dist2D(junc.aEnd, junc.bStart) > 1e-5
        ) {
          const wVal = s.end[axes.w];
          const bridgeStart = from2D(junc.aEnd, wVal, axes);
          const bridgeEnd = from2D(junc.bStart, wVal, axes);
          out.push({
            ...s,
            type: "linear",
            start: bridgeStart,
            end: bridgeEnd,
            arcCenter: undefined,
            arcRadius: undefined,
            durationSec: computeLinearDuration(
              "linear",
              bridgeStart,
              bridgeEnd,
              s.feedMmPerMin
            ),
          });
          currentCursor = { ...bridgeEnd };
        }
      } else {
        // Out-of-plane move (e.g. pure Z move) within compensated run: preserve current (u, v)
        const baseUV = currentCursor
          ? to2D(currentCursor, axes)
          : to2D(s.start, axes);
        const startPos = from2D(baseUV, s.start[axes.w], axes);
        const endPos = from2D(baseUV, s.end[axes.w], axes);
        out.push({
          ...s,
          start: startPos,
          end: endPos,
          durationSec: computeLinearDuration(
            "linear",
            startPos,
            endPos,
            s.feedMmPerMin
          ),
        });
        currentCursor = { ...endPos };
      }
    }

    prevEndedOffset = currentCursor;
    prevCompState = runComp;
    prevToolNumber = runTool;
  }

  // Check uncancelled cutter comp at program end / EOF
  if (opts.finalCutterComp !== undefined) {
    if (opts.finalCutterComp !== "off") {
      pushDiag(
        "OFFSET_COMP_UNCANCELLED",
        opts.programEndLine ?? segments[segments.length - 1].lineNumber,
        "Cutter radius compensation (G41/G42) remained active at program end."
      );
    }
  } else if (segments[segments.length - 1].cutterComp !== "off") {
    pushDiag(
      "OFFSET_COMP_UNCANCELLED",
      segments[segments.length - 1].lineNumber,
      "Cutter radius compensation (G41/G42) remained active at end of program."
    );
  }

  // Re-index output segments cleanly
  for (let idx = 0; idx < out.length; idx++) {
    out[idx].index = idx;
  }

  return { segments: out, diagnostics };
}
