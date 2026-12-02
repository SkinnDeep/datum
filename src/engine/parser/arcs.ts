import type { Diagnostic, Vec3 } from "../types";

export interface ArcSpec {
  plane: "G17" | "G18" | "G19";
  isClockwise: boolean;
  flipHandedness?: boolean;
  start: Vec3;
  end: Vec3;
  i?: number;
  j?: number;
  k?: number;
  radius?: number;
  arcDistanceMode: "inc" | "abs";
  lineNumber: number;
}

export interface ComputedArc {
  center: Vec3;
  radius: number;
  startAngle: number;
  sweepAngle: number;
  arcLength: number;
  diagnostics: Diagnostic[];
}

const ARC_RADIUS_TOLERANCE_MM = 0.05;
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

function getPlaneIJK(
  spec: ArcSpec,
  plane: "G17" | "G18" | "G19"
): { ijkU?: number; ijkV?: number } {
  if (plane === "G17") return { ijkU: spec.i, ijkV: spec.j };
  if (plane === "G18") return { ijkU: spec.k, ijkV: spec.i };
  return { ijkU: spec.j, ijkV: spec.k };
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

export function computeArcGeometry(spec: ArcSpec): ComputedArc {
  const { u, v, w } = getPlaneAxes(spec.plane);
  const { ijkU, ijkV } = getPlaneIJK(spec, spec.plane);
  const effectiveCCW = spec.flipHandedness
    ? spec.isClockwise
    : !spec.isClockwise;

  const su = spec.start[u];
  const sv = spec.start[v];
  const eu = spec.end[u];
  const ev = spec.end[v];
  const helixDelta = spec.end[w] - spec.start[w];
  const du = eu - su;
  const dv = ev - sv;
  const chord = Math.hypot(du, dv);

  const diagnostics: Diagnostic[] = [];
  let cu = (su + eu) / 2;
  let cv = (sv + ev) / 2;
  let radius = chord / 2;
  let startAngle = 0;
  let sweepAngle = 0;

  const hasIJK = ijkU !== undefined || ijkV !== undefined;

  if (hasIJK) {
    if (spec.arcDistanceMode === "inc") {
      cu = su + (ijkU ?? 0);
      cv = sv + (ijkV ?? 0);
    } else {
      cu = ijkU ?? su;
      cv = ijkV ?? sv;
    }

    const r1 = Math.hypot(su - cu, sv - cv);
    const r2 = Math.hypot(eu - cu, ev - cv);

    if (
      r1 < 1e-6 ||
      r2 < 1e-6 ||
      Math.abs(r1 - r2) > ARC_RADIUS_TOLERANCE_MM
    ) {
      diagnostics.push({
        id: `arc_err_${spec.lineNumber}`,
        severity: "error",
        category: "syntax",
        code: "SYNTAX_INVALID_ARC",
        lineNumber: spec.lineNumber,
        position: { ...spec.start },
        message: `Arc center I/J/K radius mismatch (R1=${r1.toFixed(3)} mm, R2=${r2.toFixed(3)} mm, tolerance ${ARC_RADIUS_TOLERANCE_MM} mm).`,
      });
    }

    radius = (r1 + r2) / 2;
    if (radius > 1e-6) {
      startAngle = Math.atan2(sv - cv, su - cu);
      const endAngle = Math.atan2(ev - cv, eu - cu);
      sweepAngle = resolveSweepAngle(startAngle, endAngle, chord, effectiveCCW);
    }
  } else if (spec.radius !== undefined) {
    const rAbs = Math.abs(spec.radius);
    if (
      chord < 1e-5 ||
      rAbs < 1e-6 ||
      2 * rAbs < chord - ARC_RADIUS_TOLERANCE_MM
    ) {
      diagnostics.push({
        id: `arc_err_${spec.lineNumber}`,
        severity: "error",
        category: "syntax",
        code: "SYNTAX_INVALID_ARC",
        lineNumber: spec.lineNumber,
        position: { ...spec.start },
        message:
          chord < 1e-5
            ? "Arc with R word cannot have coincident start and end points."
            : `Arc radius R=${rAbs.toFixed(3)} mm is too small for chord ${chord.toFixed(3)} mm.`,
      });
      radius = Math.max(rAbs, chord / 2);
      const arcLen = Math.hypot(chord, helixDelta);
      return {
        center: {
          ...spec.start,
          [u]: cu,
          [v]: cv,
        },
        radius,
        startAngle: 0,
        sweepAngle: 0,
        arcLength: arcLen,
        diagnostics,
      };
    }

    const rEff = Math.max(rAbs, chord / 2);
    const midU = (su + eu) / 2;
    const midV = (sv + ev) / 2;
    const h = Math.sqrt(Math.max(0, rEff * rEff - (chord / 2) * (chord / 2)));
    const nx = -dv / chord;
    const ny = du / chord;
    const sign = (effectiveCCW ? 1 : -1) * (spec.radius >= 0 ? 1 : -1);

    cu = midU + sign * h * nx;
    cv = midV + sign * h * ny;
    radius = rEff;

    startAngle = Math.atan2(sv - cv, su - cu);
    const endAngle = Math.atan2(ev - cv, eu - cu);
    sweepAngle = resolveSweepAngle(startAngle, endAngle, chord, effectiveCCW);
  } else {
    diagnostics.push({
      id: `arc_err_${spec.lineNumber}`,
      severity: "error",
      category: "syntax",
      code: "SYNTAX_INVALID_ARC",
      lineNumber: spec.lineNumber,
      position: { ...spec.start },
      message: "Arc move requires I/J/K center offsets or R/CR= radius.",
    });
  }

  const center: Vec3 = {
    ...spec.start,
    [u]: cu,
    [v]: cv,
  };

  const planarLen = Math.abs(sweepAngle) * radius;
  const arcLength =
    planarLen > 1e-9
      ? Math.hypot(planarLen, helixDelta)
      : Math.hypot(chord, helixDelta);

  return {
    center,
    radius,
    startAngle,
    sweepAngle,
    arcLength,
    diagnostics,
  };
}

export function computeArcBoundsFromCenter(
  start: Vec3,
  end: Vec3,
  center: Vec3,
  radius: number,
  plane: "G17" | "G18" | "G19",
  isClockwise: boolean,
  flipHandedness = false
): { min: Vec3; max: Vec3 } {
  const { u, v } = getPlaneAxes(plane);
  const min: Vec3 = {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    z: Math.min(start.z, end.z),
  };
  const max: Vec3 = {
    x: Math.max(start.x, end.x),
    y: Math.max(start.y, end.y),
    z: Math.max(start.z, end.z),
  };

  if (radius <= 1e-9) return { min, max };

  const cu = center[u];
  const cv = center[v];
  const startAngle = Math.atan2(start[v] - cv, start[u] - cu);
  const endAngle = Math.atan2(end[v] - cv, end[u] - cu);
  const chord = Math.hypot(end[u] - start[u], end[v] - start[v]);
  const effectiveCCW = flipHandedness ? isClockwise : !isClockwise;
  const sweepAngle = resolveSweepAngle(startAngle, endAngle, chord, effectiveCCW);

  const cardinals = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
  for (const angle of cardinals) {
    let delta = angle - startAngle;
    if (effectiveCCW) {
      while (delta < -EPS) delta += 2 * Math.PI;
      while (delta > 2 * Math.PI + EPS) delta -= 2 * Math.PI;
    } else {
      while (delta > EPS) delta -= 2 * Math.PI;
      while (delta < -2 * Math.PI - EPS) delta += 2 * Math.PI;
    }
    const inSweep = effectiveCCW
      ? delta >= -EPS && delta <= sweepAngle + EPS
      : delta <= EPS && delta >= sweepAngle - EPS;
    if (inSweep) {
      const pu = cu + radius * Math.cos(angle);
      const pv = cv + radius * Math.sin(angle);
      if (pu < min[u]) min[u] = pu;
      if (pu > max[u]) max[u] = pu;
      if (pv < min[v]) min[v] = pv;
      if (pv > max[v]) max[v] = pv;
    }
  }

  return { min, max };
}
