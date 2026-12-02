import { describe, expect, it } from "vitest";
import { parseProgram } from "../../src/engine/parser/interpreter";
import type {
  MotionSegment,
  ParseOptions,
  StockConfig,
  ToolDef,
  WorkOffsetTable,
} from "../../src/engine/types";

interface Pt2 {
  x: number;
  y: number;
}

function makeWorkOffsets(): WorkOffsetTable {
  return {
    G54: { x: 0, y: 0, z: 0 },
    G55: { x: 20, y: 10, z: 0 },
    G56: { x: 0, y: 0, z: 0 },
    G57: { x: 0, y: 0, z: 0 },
    G58: { x: 0, y: 0, z: 0 },
    G59: { x: 0, y: 0, z: 0 },
  };
}

function makeMillStock(displayUnits: "mm" | "in" = "mm"): StockConfig {
  return {
    shape: "block",
    width: 120,
    depth: 120,
    height: 30,
    diameter: 120,
    length: 120,
    innerDiameter: 0,
    material: "al6061",
    datumPreset: "top_center",
    displayUnits,
  };
}

function makeTools(): Record<number, ToolDef> {
  return {
    1: {
      id: 1,
      name: "ENDMILL_10",
      type: "flat_endmill",
      diameter: 10,
      cornerRadius: 0,
      fluteLength: 25,
      stickout: 50,
      holderDiameter: 32,
      wearRadius: 0,
      wearLength: 0,
    },
    2: {
      id: 2,
      name: "DRILL_8",
      type: "drill",
      diameter: 8,
      cornerRadius: 0,
      fluteLength: 40,
      stickout: 60,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
    },
    3: {
      id: 3,
      name: "ENDMILL_6",
      type: "flat_endmill",
      diameter: 6,
      cornerRadius: 0,
      fluteLength: 20,
      stickout: 45,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
    },
  };
}

function makeOpts(overrides: Partial<ParseOptions> = {}): ParseOptions {
  return {
    machine: "mill",
    dialect: overrides.dialect ?? "fanuc",
    stock: overrides.stock ?? makeMillStock(),
    workOffsets: overrides.workOffsets ?? makeWorkOffsets(),
    tools: overrides.tools ?? makeTools(),
    cutterCompMode: overrides.cutterCompMode ?? "control",
    latheTurret: "rear",
  };
}

/** Strict point-in-polygon (ray casting) for simple convex or concave polygons. */
function isPointInPolygon(pt: Pt2, poly: Pt2[]): boolean {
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
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq)
  );
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distPointToPolygonBoundary(p: Pt2, poly: Pt2[]): number {
  let minD = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const d = distPointToSegment(p, a, b);
    if (d < minD) minD = d;
  }
  return minD;
}

function sampleSegmentXY(seg: MotionSegment, samples = 20): Pt2[] {
  const pts: Pt2[] = [];
  if (
    (seg.type === "cw_arc" || seg.type === "ccw_arc") &&
    seg.arcCenter &&
    seg.arcRadius !== undefined
  ) {
    const cx = seg.arcCenter.x;
    const cy = seg.arcCenter.y;
    const r = seg.arcRadius;
    const startA = Math.atan2(seg.start.y - cy, seg.start.x - cx);
    const endA = Math.atan2(seg.end.y - cy, seg.end.x - cx);
    const chord = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
    const ccw = seg.type === "ccw_arc";
    let sweep: number;
    if (chord < 1e-5) {
      sweep = ccw ? 2 * Math.PI : -2 * Math.PI;
    } else {
      const diff = endA - startA;
      if (ccw) {
        sweep = diff <= 1e-9 ? diff + 2 * Math.PI : diff;
      } else {
        sweep = diff >= -1e-9 ? diff - 2 * Math.PI : diff;
      }
    }
    for (let i = 0; i <= samples; i++) {
      const a = startA + (sweep * i) / samples;
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return pts;
  }

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    pts.push({
      x: seg.start.x + (seg.end.x - seg.start.x) * t,
      y: seg.start.y + (seg.end.y - seg.start.y) * t,
    });
  }
  return pts;
}

describe("millCycles — Drilling, Spot, Peck, Chip-Break, Boring (G81–G85, G73)", () => {
  it("executes G81 modal drilling across multiple XY blocks with G98/G99 retract and G80 cancel", () => {
    const src = [
      "G90 G21 G17 G54",
      "T2 M6",
      "G43 H2",
      "S1800 M3 M8",
      "G0 X0 Y0 Z25",
      "G81 G98 X10 Y10 Z-12 R2 F180",
      "G99 X30 Y10",
      "X50 Y10",
      "G98 X50 Y30",
      "G80",
      "G0 X0 Y0 Z50",
      "M9",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts());
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    // 4 holes drilled -> 4 downward linear feeds to Z=-12
    const plunges = res.segments.filter(
      (s) => s.type === "linear" && s.end.z < s.start.z
    );
    expect(plunges).toHaveLength(4);
    expect(plunges.map((s) => [s.end.x, s.end.y, s.end.z])).toEqual([
      [10, 10, -12],
      [30, 10, -12],
      [50, 10, -12],
      [50, 30, -12],
    ]);

    // Check retract Z after each plunge:
    // Hole 1 (G98) -> Z=25, Hole 2 (G99) -> Z=2, Hole 3 (G99) -> Z=2, Hole 4 (G98) -> Z=25
    const retractsAfterPlunge = plunges.map((p) => res.segments[p.index + 1]);
    expect(retractsAfterPlunge.map((r) => [r.type, r.end.z])).toEqual([
      ["rapid", 25],
      ["rapid", 2],
      ["rapid", 2],
      ["rapid", 25],
    ]);

    // Final G0 after G80 moves cleanly to (0,0,50) without drilling a 5th hole
    const lastSeg = res.segments[res.segments.length - 1];
    expect(lastSeg.type).toBe("rapid");
    expect(lastSeg.end).toEqual({ x: 0, y: 0, z: 50 });
  });

  it("cancels modal drilling on G0/G1 without G80 and supports L0 and G91 L# repeat counts", () => {
    const src = [
      "G90 G21 G17 G54",
      "T2 M6 G43 H2",
      "S1500 M3",
      "G0 X0 Y0 Z20",
      "G81 G98 Z-10 R2 F150 L0",
      "G91 X15 L3",
      "G90 G0 X0 Y0 Z30",
      "X10 Y10",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts());
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    // L0 skips drilling on definition line; G91 X15 L3 drills at X=15, 30, 45
    const plunges = res.segments.filter(
      (s) => s.type === "linear" && s.end.z < s.start.z
    );
    expect(plunges).toHaveLength(3);
    expect(plunges.map((s) => s.end.x)).toEqual([15, 30, 45]);

    // G0 cancels G81 so subsequent "X10 Y10" is a rapid move at Z=30, not a drill!
    const lastSeg = res.segments[res.segments.length - 1];
    expect(lastSeg.type).toBe("rapid");
    expect(lastSeg.end).toEqual({ x: 10, y: 10, z: 30 });
  });

  it("executes G82 spot drill with dwell P added to durationSec", () => {
    const baseHeader = [
      "G90 G21 G17 G54",
      "T2 M6 G43 H2",
      "S2000 M3",
      "G0 X0 Y0 Z20",
    ];
    const g81Res = parseProgram(
      [...baseHeader, "G81 G98 X10 Y10 Z-3 R2 F150", "G80", "M30"].join("\n"),
      makeOpts()
    );
    const g82MsRes = parseProgram(
      [...baseHeader, "G82 G98 X10 Y10 Z-3 R2 P500 F150", "G80", "M30"].join(
        "\n"
      ),
      makeOpts()
    );
    const g82SecRes = parseProgram(
      [...baseHeader, "G82 G98 X10 Y10 Z-3 R2 P1.5 F150", "G80", "M30"].join(
        "\n"
      ),
      makeOpts()
    );

    expect(g82MsRes.totalDurationSec - g81Res.totalDurationSec).toBeCloseTo(
      0.5,
      3
    );
    expect(g82SecRes.totalDurationSec - g81Res.totalDurationSec).toBeCloseTo(
      1.5,
      3
    );
  });

  it("executes G83 deep peck drill with full retracts to R-plane between pecks", () => {
    const src = [
      "G90 G21 G17 G54",
      "T2 M6 G43 H2",
      "S1500 M3",
      "G0 X0 Y0 Z25",
      "G83 G98 X20 Y20 Z-20 R2 Q5 F120",
      "G80",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts());
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    const plunges = res.segments.filter(
      (s) => s.type === "linear" && s.end.z < s.start.z
    );
    // From R=2 to Z=-20 by Q=5 -> depths -3, -8, -13, -18, -20 (5 pecks)
    expect(plunges.length).toBeGreaterThanOrEqual(4);
    expect(plunges[plunges.length - 1].end.z).toBeCloseTo(-20, 4);

    // Every intermediate retract between pecks returns all the way to R=2
    for (let i = 0; i < plunges.length - 1; i++) {
      const retract = res.segments[plunges[i].index + 1];
      expect(retract.type).toBe("rapid");
      expect(retract.end.z).toBeCloseTo(2, 4);
    }

    // Final retract returns to G98 initial Z=25
    const finalRetract = res.segments[plunges[plunges.length - 1].index + 1];
    expect(finalRetract.type).toBe("rapid");
    expect(finalRetract.end.z).toBeCloseTo(25, 4);
  });

  it("executes G73 chip-break peck drill with small 0.5–1.0 mm retracts instead of full R retract", () => {
    const src = [
      "G90 G21 G17 G54",
      "T2 M6 G43 H2",
      "S1800 M3",
      "G0 X0 Y0 Z25",
      "G73 G99 X15 Y15 Z-20 R2 Q5 F200",
      "G80",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts());
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    const plunges = res.segments.filter(
      (s) => s.type === "linear" && s.end.z < s.start.z
    );
    expect(plunges.length).toBeGreaterThanOrEqual(4);
    expect(plunges[plunges.length - 1].end.z).toBeCloseTo(-20, 4);

    // Intermediate retracts are small chip-break steps (0.5..1.0 mm), NOT back to R=2
    for (let i = 0; i < plunges.length - 1; i++) {
      const retract = res.segments[plunges[i].index + 1];
      const deltaZ = retract.end.z - retract.start.z;
      expect(deltaZ).toBeGreaterThanOrEqual(0.5 - 1e-6);
      expect(deltaZ).toBeLessThanOrEqual(1.0 + 1e-6);
      expect(retract.end.z).toBeLessThan(2);
    }

    // Final retract goes to G99 R-plane (2)
    const finalRetract = res.segments[plunges[plunges.length - 1].index + 1];
    expect(finalRetract.type).toBe("rapid");
    expect(finalRetract.end.z).toBeCloseTo(2, 4);
  });

  it("executes G85 boring cycle with feed-in and feed-out to R, then rapid to G98", () => {
    const src = [
      "G90 G21 G17 G54",
      "T1 M6 G43 H1",
      "S1000 M3",
      "G0 X0 Y0 Z25",
      "G85 G98 X10 Y20 Z-15 R3 F120",
      "G80",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts());
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    const plunge = res.segments.find(
      (s) => s.type === "linear" && s.end.z === -15
    );
    expect(plunge).toBeDefined();

    // Feed out to R=3 must be linear (NOT rapid!)
    const feedOut = res.segments[plunge!.index + 1];
    expect(feedOut.type).toBe("linear");
    expect(feedOut.end.z).toBeCloseTo(3, 4);

    // Rapid from R=3 to G98 initial Z=25
    const finalRetract = res.segments[plunge!.index + 2];
    expect(finalRetract.type).toBe("rapid");
    expect(finalRetract.end.z).toBeCloseTo(25, 4);
  });
});

describe("millCycles — G84 Rigid Tapping & Safety Checks", () => {
  it("executes valid G84 tapping with synchronized feed down and reversed spindle feed out", () => {
    const src = [
      "G90 G21 G17 G54",
      "T2 M6 G43 H2",
      "S500 M3",
      "G0 X0 Y0 Z25",
      "G84 G98 X10 Y10 Z-15 R3 F500",
      "G80",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts());
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(
      res.diagnostics.some((d) => d.code === "PROCESS_TAP_FEED_MISMATCH")
    ).toBe(false);

    const tapDown = res.segments.find(
      (s) => s.type === "linear" && s.end.z === -15
    );
    expect(tapDown).toBeDefined();
    expect(tapDown!.spindleState).toBe("cw");

    const tapOut = res.segments[tapDown!.index + 1];
    expect(tapOut.type).toBe("linear");
    expect(tapOut.end.z).toBeCloseTo(3, 4);
    expect(tapOut.spindleState).toBe("ccw");

    const finalRetract = res.segments[tapDown!.index + 2];
    expect(finalRetract.type).toBe("rapid");
    expect(finalRetract.end.z).toBeCloseTo(25, 4);
  });

  it("emits error when G84 is called with spindle off and warnings/errors on bad feed", () => {
    const spindleOff = parseProgram(
      [
        "G90 G21 G17 G54",
        "T2 M6 G43 H2",
        "G0 X0 Y0 Z20",
        "G84 G98 X10 Y10 Z-10 R2 F500",
        "G80",
        "M30",
      ].join("\n"),
      makeOpts()
    );
    expect(
      spindleOff.diagnostics.some(
        (d) =>
          (d.code === "PROCESS_TAP_SPINDLE_OFF" ||
            d.code === "CRASH_SPINDLE_OFF_CUT") &&
          d.severity === "error"
      )
    ).toBe(true);

    const missingFeed = parseProgram(
      [
        "G90 G21 G17 G54",
        "T2 M6 G43 H2",
        "S500 M3",
        "G0 X0 Y0 Z20",
        "G84 G98 X10 Y10 Z-10 R2",
        "G80",
        "M30",
      ].join("\n"),
      makeOpts()
    );
    expect(
      missingFeed.diagnostics.some(
        (d) => d.code === "PROCESS_MISSING_FEED" && d.severity === "error"
      )
    ).toBe(true);

    // S100 with F2000 -> 20 mm/rev (> 10 mm/rev) -> PROCESS_TAP_FEED_MISMATCH warning
    const tooFast = parseProgram(
      [
        "G90 G21 G17 G54",
        "T2 M6 G43 H2",
        "S100 M3",
        "G0 X0 Y0 Z20",
        "G84 G98 X10 Y10 Z-10 R2 F2000",
        "G80",
        "M30",
      ].join("\n"),
      makeOpts()
    );
    expect(
      tooFast.diagnostics.some(
        (d) =>
          d.code === "PROCESS_TAP_FEED_MISMATCH" && d.severity === "warning"
      )
    ).toBe(true);

    // S5000 with F100 -> 0.02 mm/rev (< 0.1 mm/rev) -> PROCESS_TAP_FEED_MISMATCH warning
    const tooSlow = parseProgram(
      [
        "G90 G21 G17 G54",
        "T2 M6 G43 H2",
        "S5000 M3",
        "G0 X0 Y0 Z20",
        "G84 G98 X10 Y10 Z-10 R2 F100",
        "G80",
        "M30",
      ].join("\n"),
      makeOpts()
    );
    expect(
      tooSlow.diagnostics.some(
        (d) =>
          d.code === "PROCESS_TAP_FEED_MISMATCH" && d.severity === "warning"
      )
    ).toBe(true);
  });
});

describe("millCycles — Siemens CYCLE81 and CYCLE83", () => {
  it("expands Siemens CYCLE81(RTP, RFP, SDIS, DP, DPR) accurately", () => {
    const src = [
      "G90 G21 G17 G54",
      "T2 D1",
      "S1800 M3",
      "G0 X25 Y15 Z30",
      "F200",
      "CYCLE81(20, 0, 2, -15)",
      "G0 X45 Y15 Z30",
      "CYCLE81(20, 0, 2, , 12)",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ dialect: "siemens" }));
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    const plunges = res.segments.filter(
      (s) => s.type === "linear" && s.end.z < s.start.z
    );
    expect(plunges).toHaveLength(2);
    expect(plunges[0].start).toEqual({ x: 25, y: 15, z: 2 });
    expect(plunges[0].end).toEqual({ x: 25, y: 15, z: -15 });
    expect(res.segments[plunges[0].index + 1].end.z).toBeCloseTo(20, 4);

    // Second CYCLE81 used DPR=12 relative to RFP=0 -> Z=-12
    expect(plunges[1].start).toEqual({ x: 45, y: 15, z: 2 });
    expect(plunges[1].end).toEqual({ x: 45, y: 15, z: -12 });
    expect(res.segments[plunges[1].index + 1].end.z).toBeCloseTo(20, 4);
  });

  it("expands Siemens CYCLE83 deep peck drill (both negative FDEP and positive peck step)", () => {
    const src = [
      "G90 G21 G17 G54",
      "T2 D1",
      "S1500 M3",
      "G0 X10 Y10 Z25",
      "F150",
      "CYCLE83(20, 0, 2, -25, , 5)",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ dialect: "siemens" }));
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    const plunges = res.segments.filter(
      (s) => s.type === "linear" && s.end.z < s.start.z
    );
    expect(plunges.length).toBeGreaterThanOrEqual(4);
    expect(plunges[plunges.length - 1].end.z).toBeCloseTo(-25, 4);

    // Final retract reaches RTP = 20
    const finalRetract = res.segments[plunges[plunges.length - 1].index + 1];
    expect(finalRetract.type).toBe("rapid");
    expect(finalRetract.end.z).toBeCloseTo(20, 4);
  });

  it("supports Siemens MCALL CYCLE81 modal drilling and CYCLE83 VARI=0 chip-break mode", () => {
    const src = [
      "G90 G21 G17 G54",
      "T2 D1",
      "S1800 M3",
      "G0 X0 Y0 Z30",
      "F200",
      "MCALL CYCLE81(22, 0, 2, -10)",
      "X10 Y10",
      "X30 Y10",
      "MCALL ; cancel modal drill cycle",
      "G0 X50 Y50 Z30",
      "X60 Y50",
      "CYCLE83(22, 0, 2, -18, , -5, , , , , , 0)",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ dialect: "siemens" }));
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    const c81Plunges = res.segments.filter(
      (s) => s.cycleTag === "CYCLE81" && s.type === "linear" && s.end.z < s.start.z
    );
    expect(c81Plunges).toHaveLength(2);
    expect(c81Plunges.map((p) => p.end.x)).toEqual([10, 30]);
    expect(res.segments[c81Plunges[0].index + 1].end.z).toBeCloseTo(22, 4);
    expect(res.segments[c81Plunges[1].index + 1].end.z).toBeCloseTo(22, 4);

    // CYCLE83 VARI=0 chip-break retracts stay below R=2
    const c83Plunges = res.segments.filter(
      (s) => s.cycleTag === "CYCLE83" && s.type === "linear" && s.end.z < s.start.z
    );
    expect(c83Plunges.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < c83Plunges.length - 1; i++) {
      const retract = res.segments[c83Plunges[i].index + 1];
      expect(retract.end.z).toBeLessThan(2);
    }
  });
});

describe("millCycles — Haas G12 / G13 Circular Pockets", () => {
  it("emits SYNTAX_INVALID_POCKET when G12/G13 pocket radius is not larger than tool radius", () => {
    const res = parseProgram(
      [
        "G90 G21 G17 G54",
        "T1 M6 G43 H1",
        "S4000 M3",
        "G0 X0 Y0 Z5",
        "G13 I4 Z-5 D1 F400",
        "M30",
      ].join("\n"),
      makeOpts({ dialect: "haas" })
    );
    expect(
      res.diagnostics.some(
        (d) => d.code === "SYNTAX_INVALID_POCKET" && d.severity === "error"
      )
    ).toBe(true);
  });
  it("generates CCW G13 and CW G12 concentric circular pocket arcs inside final radius", () => {
    const src = [
      "G90 G21 G17 G54",
      "T1 M6 G43 H1",
      "S4000 M3",
      "G0 X30 Y40 Z5",
      "G13 I20 Z-5 D1 F400",
      "G0 Z10",
      "G0 X-20 Y-10 Z5",
      "G12 I8 K22 Q4 Z-6 L2 D1 F400",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ dialect: "haas" }));
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    // T1 diameter = 10 -> toolRadius = 5 in Control mode
    // G13 at (30, 40): pocket radius 20 -> tool centerline final radius = 15
    const g13Arcs = res.segments.filter(
      (s) => s.cycleTag === "G13" && s.type === "ccw_arc"
    );
    expect(g13Arcs.length).toBeGreaterThanOrEqual(1);
    const fullG13 = g13Arcs.find(
      (s) =>
        s.arcCenter &&
        Math.abs(s.arcCenter.x - 30) < 1e-3 &&
        Math.abs(s.arcCenter.y - 40) < 1e-3
    );
    expect(fullG13).toBeDefined();
    expect(fullG13!.arcRadius).toBeCloseTo(15, 3);
    expect(fullG13!.end.z).toBeCloseTo(-5, 3);
    expect(fullG13!.cutterComp).toBe("off");

    // G12 at (-20, -10): K=22 -> tool centerline final radius = 17, 2 Z passes (-3 and -6)
    const g12FullArcs = res.segments.filter(
      (s) =>
        s.cycleTag === "G12" &&
        s.type === "cw_arc" &&
        s.arcCenter &&
        Math.abs(s.arcCenter.x - -20) < 1e-3 &&
        Math.abs(s.arcCenter.y - -10) < 1e-3
    );
    // Multiple radial passes across 2 Z levels
    expect(g12FullArcs.length).toBeGreaterThanOrEqual(4);
    const maxG12Radius = Math.max(...g12FullArcs.map((s) => s.arcRadius ?? 0));
    expect(maxG12Radius).toBeCloseTo(17, 3);
    const zLevels = Array.from(
      new Set(g12FullArcs.map((s) => Math.round(s.end.z * 100) / 100))
    ).sort((a, b) => b - a);
    expect(zLevels).toEqual([-3, -6]);

    // Every G12/G13 cutting point stays strictly inside the outer pocket radius - toolRadius + tol
    for (const seg of res.segments.filter(
      (s) => s.cycleTag === "G12" && s.type !== "rapid"
    )) {
      for (const pt of sampleSegmentXY(seg, 16)) {
        const distFromCenter = Math.hypot(pt.x - -20, pt.y - -10);
        expect(distFromCenter).toBeLessThanOrEqual(17 + 0.05);
      }
    }
  });
});

describe("millCycles — Haas G150 General Purpose Pocket Milling (Review Focus #5)", () => {
  it("mills a rectangular pocket with Q depth passes, K finish allowance, and does not double-run subprogram after M30", () => {
    const src = [
      "G90 G21 G17 G54",
      "T1 M6 G43 H1",
      "S4000 M3 M8",
      "G0 X20 Y15 Z10",
      "G150 P100 X20 Y15 Z-10 Q5 R2 I4 K0.5 D1 F400",
      "M9",
      "M30",
      "N100 G01 X0 Y0",
      "X40",
      "Y30",
      "X0",
      "Y0",
      "M99",
    ].join("\n");

    const rectPoly: Pt2[] = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 30 },
      { x: 0, y: 30 },
    ];

    const res = parseProgram(src, makeOpts({ dialect: "haas" }));
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    const g150Segs = res.segments.filter((s) => s.cycleTag === "G150");
    expect(g150Segs.length).toBeGreaterThan(5);

    // No non-G150 segments from N100..M99 lines (lines 8..13)
    const straySubSegs = res.segments.filter(
      (s) => s.cycleTag !== "G150" && s.lineNumber >= 8
    );
    expect(straySubSegs).toHaveLength(0);

    // All G150 segments tagged cutterComp === "off"
    expect(g150Segs.every((s) => s.cutterComp === "off")).toBe(true);

    // Verify 2 Z cutting levels (-5 and -10)
    const cutSegs = g150Segs.filter(
      (s) => s.type !== "rapid" && s.start.z === s.end.z
    );
    const zLevels = Array.from(
      new Set(cutSegs.map((s) => Math.round(s.end.z * 100) / 100))
    ).sort((a, b) => b - a);
    expect(zLevels).toEqual([-5, -10]);

    // Every cutting XY point stays strictly inside rectPoly with >= toolRadius (5mm) wall clearance
    const toolRadius = 5;
    for (const seg of g150Segs.filter((s) => s.type !== "rapid")) {
      for (const pt of sampleSegmentXY(seg, 20)) {
        expect(isPointInPolygon(pt, rectPoly)).toBe(true);
        expect(distPointToPolygonBoundary(pt, rectPoly)).toBeGreaterThanOrEqual(
          toolRadius - 0.15
        );
      }
    }

    // Finish pass reaches toolRadius=5.0 from outer walls (max X ~ 35, min X ~ 5, max Y ~ 25, min Y ~ 5)
    const xs = cutSegs.flatMap((s) => [s.start.x, s.end.x]);
    const ys = cutSegs.flatMap((s) => [s.start.y, s.end.y]);
    expect(Math.min(...xs)).toBeCloseTo(5, 1);
    expect(Math.max(...xs)).toBeCloseTo(35, 1);
    expect(Math.min(...ys)).toBeCloseTo(5, 1);
    expect(Math.max(...ys)).toBeCloseTo(25, 1);

    // Final retract returns cleanly to R = 2
    expect(g150Segs[g150Segs.length - 1].type).toBe("rapid");
    expect(g150Segs[g150Segs.length - 1].end.z).toBeCloseTo(2, 4);
  });

  it("Review Focus #5: mills an L-shaped concave pocket where EVERY cutting XY point stays strictly inside the L-shaped boundary", () => {
    const src = [
      "G90 G21 G17 G54",
      "T1 M6 G43 H1",
      "S4000 M3 M8",
      "G0 X15 Y15 Z10",
      "G150 P200 X15 Y15 Z-10 Q5 R2 I4 K0.5 D1 F400",
      "M9",
      "M30",
      "N200 G01 X0 Y0",
      "X60",
      "Y25",
      "X25",
      "Y60",
      "X0",
      "Y0",
      "M99",
    ].join("\n");

    const lPoly: Pt2[] = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 25 },
      { x: 25, y: 25 },
      { x: 25, y: 60 },
      { x: 0, y: 60 },
    ];

    const res = parseProgram(src, makeOpts({ dialect: "haas" }));
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    const g150Segs = res.segments.filter((s) => s.cycleTag === "G150");
    const cutSegs = g150Segs.filter((s) => s.type !== "rapid");
    expect(cutSegs.length).toBeGreaterThan(10);
    expect(g150Segs.every((s) => s.cutterComp === "off")).toBe(true);

    // CRITICAL REVIEW FOCUS #5 ASSERTION:
    // Every single sampled XY point on EVERY cutting segment must lie strictly inside lPoly
    // and maintain >= toolRadius (5.0 mm) clearance from all edges including the (25,25) re-entrant corner!
    const toolRadius = 5;
    let reachedBottomLeg = false;
    let reachedTopLeg = false;

    for (const seg of cutSegs) {
      for (const pt of sampleSegmentXY(seg, 24)) {
        const inside = isPointInPolygon(pt, lPoly);
        const dist = distPointToPolygonBoundary(pt, lPoly);
        expect(
          inside,
          `Cutting point (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)}) escaped L-shaped boundary`
        ).toBe(true);
        expect(
          dist,
          `Cutting point (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)}) gouged boundary (dist=${dist.toFixed(2)} < ${toolRadius})`
        ).toBeGreaterThanOrEqual(toolRadius - 0.15);

        if (pt.x > 45 && pt.y < 20) reachedBottomLeg = true;
        if (pt.x < 20 && pt.y > 45) reachedTopLeg = true;
      }
    }

    // Verify both legs of the L-shape were actually milled
    expect(reachedBottomLeg).toBe(true);
    expect(reachedTopLeg).toBe(true);

    // Final retract returns to R = 2
    expect(g150Segs[g150Segs.length - 1].type).toBe("rapid");
    expect(g150Segs[g150Segs.length - 1].end.z).toBeCloseTo(2, 4);
  });

  it("handles U-shaped concave pocket, CW contour with J stepover, and G2/G3 filleted contour strictly inside boundaries", () => {
    // U-shaped concave pocket with deep central notch (x in [25, 45], y in [22, 60])
    const uSrc = [
      "G90 G21 G17 G54",
      "T3 M6 G43 H3", // Ø6 endmill -> toolRadius = 3
      "S5000 M3 M8",
      "G0 X12 Y12 Z10",
      "G150 P210 X12 Y12 Z-6 Q6 R2 J3 K0.5 D3 F500",
      "M9",
      "M30",
      "N210 G01 X0 Y0",
      "X0 Y60",
      "X25 Y60",
      "X25 Y22",
      "X45 Y22",
      "X45 Y60",
      "X70 Y60",
      "X70 Y0",
      "X0 Y0",
      "M99",
    ].join("\n");

    const uPoly: Pt2[] = [
      { x: 0, y: 0 },
      { x: 70, y: 0 },
      { x: 70, y: 60 },
      { x: 45, y: 60 },
      { x: 45, y: 22 },
      { x: 25, y: 22 },
      { x: 25, y: 60 },
      { x: 0, y: 60 },
    ];

    const uRes = parseProgram(uSrc, makeOpts({ dialect: "haas" }));
    expect(uRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    const uCutSegs = uRes.segments.filter(
      (s) => s.cycleTag === "G150" && s.type !== "rapid"
    );
    expect(uCutSegs.length).toBeGreaterThan(15);

    let hitLeftArm = false;
    let hitRightArm = false;
    for (const seg of uCutSegs) {
      for (const pt of sampleSegmentXY(seg, 24)) {
        expect(isPointInPolygon(pt, uPoly)).toBe(true);
        expect(distPointToPolygonBoundary(pt, uPoly)).toBeGreaterThanOrEqual(
          3 - 0.15
        );
        if (pt.x < 20 && pt.y > 45) hitLeftArm = true;
        if (pt.x > 50 && pt.y > 45) hitRightArm = true;
      }
    }
    expect(hitLeftArm).toBe(true);
    expect(hitRightArm).toBe(true);

    // Rounded-corner pocket using G3 arcs inside N220..M99
    const arcSrc = [
      "G90 G21 G17 G54",
      "T3 M6 G43 H3",
      "S5000 M3",
      "G0 X20 Y15 Z10",
      "G150 P220 X20 Y15 Z-4 Q4 R2 I3 D3 F400",
      "M30",
      "N220 G01 X10 Y0",
      "X30 Y0",
      "G03 X40 Y10 R10",
      "G01 X40 Y20",
      "G03 X30 Y30 R10",
      "G01 X10 Y30",
      "G03 X0 Y20 R10",
      "G01 X0 Y10",
      "G03 X10 Y0 R10",
      "M99",
    ].join("\n");

    const arcRes = parseProgram(arcSrc, makeOpts({ dialect: "haas" }));
    expect(arcRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(
      0
    );
    const arcCutSegs = arcRes.segments.filter(
      (s) => s.cycleTag === "G150" && s.type !== "rapid"
    );
    expect(arcCutSegs.length).toBeGreaterThan(8);
    // Every point stays inside the [0..40] x [0..30] rounded bounding box and outside corner fillets
    for (const seg of arcCutSegs) {
      for (const pt of sampleSegmentXY(seg, 16)) {
        expect(pt.x).toBeGreaterThanOrEqual(3 - 0.15);
        expect(pt.x).toBeLessThanOrEqual(37 + 0.15);
        expect(pt.y).toBeGreaterThanOrEqual(3 - 0.15);
        expect(pt.y).toBeLessThanOrEqual(27 + 0.15);
      }
    }
  });

  it("emits SYNTAX_INVALID_POCKET when G150 subprogram is missing or contour is open", () => {
    const missingSub = parseProgram(
      [
        "G90 G21 G17 G54",
        "T1 M6 G43 H1",
        "S4000 M3",
        "G0 X10 Y10 Z5",
        "G150 P999 X10 Y10 Z-5 Q5 R2 I4 D1 F300",
        "M30",
      ].join("\n"),
      makeOpts({ dialect: "haas" })
    );
    expect(
      missingSub.diagnostics.some(
        (d) => d.code === "SYNTAX_INVALID_POCKET" && d.severity === "error"
      )
    ).toBe(true);

    const openContour = parseProgram(
      [
        "G90 G21 G17 G54",
        "T1 M6 G43 H1",
        "S4000 M3",
        "G0 X10 Y10 Z5",
        "G150 P300 X10 Y10 Z-5 Q5 R2 I4 D1 F300",
        "M30",
        "N300 G01 X0 Y0",
        "X40",
        "Y30",
        "M99",
      ].join("\n"),
      makeOpts({ dialect: "haas" })
    );
    expect(
      openContour.diagnostics.some(
        (d) => d.code === "SYNTAX_INVALID_POCKET" && d.severity === "error"
      )
    ).toBe(true);
  });

  it("keeps L-shaped G150 strictly inside boundary with interior roughing in wear mode (K=0 and K=0.05)", () => {
    const lPoly: Pt2[] = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 25 },
      { x: 25, y: 25 },
      { x: 25, y: 60 },
      { x: 0, y: 60 },
    ];

    for (const kWord of ["", "K0.05"]) {
      const src = [
        "G90 G21 G17 G54",
        "T1 M6 G43 H1",
        "S4000 M3 M8",
        "G0 X15 Y15 Z10",
        `G150 P200 X15 Y15 Z-6 Q6 R2 I5 ${kWord} D1 F400`,
        "M9",
        "M30",
        "N200 G01 X0 Y0",
        "X60",
        "Y25",
        "X25",
        "Y60",
        "X0",
        "Y0",
        "M99",
      ].join("\n");

      const res = parseProgram(
        src,
        makeOpts({ dialect: "haas", cutterCompMode: "wear" })
      );
      expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(
        0
      );

      const cutSegs = res.segments.filter(
        (s) => s.cycleTag === "G150" && s.type !== "rapid"
      );
      // Must include interior scanline roughing + perimeter passes (well above just the 6-edge boundary)
      expect(cutSegs.length).toBeGreaterThan(15);

      let reachedBottomLeg = false;
      let reachedTopLeg = false;
      for (const seg of cutSegs) {
        for (const pt of sampleSegmentXY(seg, 24)) {
          expect(
            isPointInPolygon(pt, lPoly),
            `Wear mode (${kWord || "K0"}) cutting point (${pt.x.toFixed(4)}, ${pt.y.toFixed(4)}) escaped L-shape`
          ).toBe(true);
          expect(distPointToPolygonBoundary(pt, lPoly)).toBeGreaterThan(1e-4);
          if (pt.x > 45 && pt.y < 20) reachedBottomLeg = true;
          if (pt.x < 20 && pt.y > 45) reachedTopLeg = true;
        }
      }
      expect(reachedBottomLeg).toBe(true);
      expect(reachedTopLeg).toBe(true);
    }
  });

  it("handles concave G150 pockets with short shelf/step edges (< toolRadius) adjacent to reflex corners without gap errors", () => {
    // 1. Short 3mm stepped shelf at the re-entrant corner with Ø10 endmill (r=5 > 3)
    const steppedPoly: Pt2[] = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 25 },
      { x: 28, y: 25 },
      { x: 28, y: 28 },
      { x: 25, y: 28 },
      { x: 25, y: 60 },
      { x: 0, y: 60 },
    ];
    const steppedSrc = [
      "G90 G21 G17 G54",
      "T1 M6 G43 H1",
      "S4000 M3",
      "G0 X15 Y15 Z10",
      "G150 P230 X15 Y15 Z-6 Q6 R2 I4 K0.5 D1 F400",
      "M30",
      "N230 G01 X0 Y0",
      "X60 Y0",
      "X60 Y25",
      "X28 Y25",
      "X28 Y28",
      "X25 Y28",
      "X25 Y60",
      "X0 Y60",
      "X0 Y0",
      "M99",
    ].join("\n");

    const steppedRes = parseProgram(steppedSrc, makeOpts({ dialect: "haas" }));
    expect(
      steppedRes.diagnostics.filter((d) => d.severity === "error")
    ).toHaveLength(0);
    const steppedCuts = steppedRes.segments.filter(
      (s) => s.cycleTag === "G150" && s.type !== "rapid"
    );
    expect(steppedCuts.length).toBeGreaterThan(10);
    for (const seg of steppedCuts) {
      for (const pt of sampleSegmentXY(seg, 20)) {
        expect(isPointInPolygon(pt, steppedPoly)).toBe(true);
        expect(
          distPointToPolygonBoundary(pt, steppedPoly)
        ).toBeGreaterThanOrEqual(5 - 0.15);
      }
    }

    // 2. Short 3mm horizontal shelf adjacent to a reflex corner on the right leg
    const shelfPoly: Pt2[] = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 25 },
      { x: 57, y: 25 },
      { x: 57, y: 28 },
      { x: 25, y: 28 },
      { x: 25, y: 60 },
      { x: 0, y: 60 },
    ];
    const shelfSrc = [
      "G90 G21 G17 G54",
      "T1 M6 G43 H1",
      "S4000 M3",
      "G0 X15 Y15 Z10",
      "G150 P240 X15 Y15 Z-6 Q6 R2 I4 D1 F400",
      "M30",
      "N240 G01 X0 Y0",
      "X60 Y0",
      "X60 Y25",
      "X57 Y25",
      "X57 Y28",
      "X25 Y28",
      "X25 Y60",
      "X0 Y60",
      "X0 Y0",
      "M99",
    ].join("\n");

    const shelfRes = parseProgram(shelfSrc, makeOpts({ dialect: "haas" }));
    expect(
      shelfRes.diagnostics.filter((d) => d.severity === "error")
    ).toHaveLength(0);
    const shelfCuts = shelfRes.segments.filter(
      (s) => s.cycleTag === "G150" && s.type !== "rapid"
    );
    expect(shelfCuts.length).toBeGreaterThan(10);
    for (const seg of shelfCuts) {
      for (const pt of sampleSegmentXY(seg, 20)) {
        expect(isPointInPolygon(pt, shelfPoly)).toBe(true);
        expect(
          distPointToPolygonBoundary(pt, shelfPoly)
        ).toBeGreaterThanOrEqual(5 - 0.15);
      }
    }
  });

  it("does not double-offset or emit OFFSET_COMP_UNCANCELLED when G41 appears directly on a G150 block", () => {
    const src = [
      "G90 G21 G17 G54",
      "T1 M6 G43 H1",
      "S4000 M3 M8",
      "G0 X20 Y15 Z10",
      "G150 G41 P100 X20 Y15 Z-8 Q8 R2 I4 D1 F400",
      "G0 Z50",
      "M9",
      "M30",
      "N100 G01 X0 Y0",
      "X40",
      "Y30",
      "X0",
      "Y0",
      "M99",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ dialect: "haas" }));
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(
      res.diagnostics.some((d) => d.code === "OFFSET_COMP_UNCANCELLED")
    ).toBe(false);

    const cutSegs = res.segments.filter(
      (s) => s.cycleTag === "G150" && s.type !== "rapid" && s.start.z === s.end.z
    );
    expect(cutSegs.length).toBeGreaterThan(4);
    expect(cutSegs.every((s) => s.cutterComp === "off")).toBe(true);

    // Single toolRadius=5 offset (X in [5, 35], Y in [5, 25]), NOT double-offset [10, 30] x [10, 20]
    const xs = cutSegs.flatMap((s) => [s.start.x, s.end.x]);
    const ys = cutSegs.flatMap((s) => [s.start.y, s.end.y]);
    expect(Math.min(...xs)).toBeCloseTo(5, 1);
    expect(Math.max(...xs)).toBeCloseTo(35, 1);
    expect(Math.min(...ys)).toBeCloseTo(5, 1);
    expect(Math.max(...ys)).toBeCloseTo(25, 1);
  });
});
