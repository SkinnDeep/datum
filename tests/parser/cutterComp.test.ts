import { describe, expect, it } from "vitest";
import { applyCutterCompensation } from "../../src/engine/parser/cutterComp";
import { parseProgram } from "../../src/engine/parser/interpreter";
import type {
  MotionSegment,
  ParseOptions,
  StockConfig,
  ToolDef,
  WorkOffsetTable,
} from "../../src/engine/types";

function makeWorkOffsets(): WorkOffsetTable {
  return {
    G54: { x: 0, y: 0, z: 0 },
    G55: { x: 0, y: 0, z: 0 },
    G56: { x: 0, y: 0, z: 0 },
    G57: { x: 0, y: 0, z: 0 },
    G58: { x: 0, y: 0, z: 0 },
    G59: { x: 0, y: 0, z: 0 },
  };
}

function makeMillStock(): StockConfig {
  return {
    shape: "block",
    width: 100,
    depth: 100,
    height: 25,
    diameter: 100,
    length: 100,
    innerDiameter: 0,
    material: "al6061",
    datumPreset: "top_center",
    displayUnits: "mm",
  };
}

function makeLatheStock(): StockConfig {
  return {
    shape: "cylinder",
    width: 60,
    depth: 60,
    height: 100,
    diameter: 60,
    length: 100,
    innerDiameter: 20,
    material: "steel4140",
    datumPreset: "lathe_front_face",
    displayUnits: "mm",
  };
}

function makeTools(overrides: Partial<Record<number, ToolDef>> = {}): Record<number, ToolDef> {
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
      name: "ENDMILL_6",
      type: "flat_endmill",
      diameter: 6,
      cornerRadius: 0,
      fluteLength: 18,
      stickout: 40,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
    },
    3: {
      id: 3,
      name: "OD_TURN_RH",
      type: "lathe_od_turn",
      diameter: 12,
      cornerRadius: 0.8,
      fluteLength: 20,
      stickout: 45,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
      isoQuadrant: 3,
    },
    4: {
      id: 4,
      name: "ID_BORE_RH",
      type: "lathe_id_bore",
      diameter: 12,
      cornerRadius: 0.8,
      fluteLength: 25,
      stickout: 50,
      holderDiameter: 20,
      wearRadius: 0,
      wearLength: 0,
      isoQuadrant: 2,
    },
    ...overrides,
  };
}

function makeOpts(overrides: Partial<ParseOptions> = {}): ParseOptions {
  const machine = overrides.machine ?? "mill";
  return {
    machine,
    dialect: overrides.dialect ?? "fanuc",
    stock: overrides.stock ?? (machine === "mill" ? makeMillStock() : makeLatheStock()),
    workOffsets: overrides.workOffsets ?? makeWorkOffsets(),
    tools: overrides.tools ?? makeTools(),
    cutterCompMode: overrides.cutterCompMode ?? "control",
    latheTurret: overrides.latheTurret ?? "rear",
  };
}

describe("2D Cutter Radius Compensation (G41/G42)", () => {
  it("offsets a 40x40 mm mill G17 exterior square contour outward by tool.diameter/2 in Control mode", () => {
    // CW exterior square with G41 (cutter left = outside) and 10mm endmill (R = 5mm)
    const cwExteriorG41 = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-15 Y-15 Z5",
      "G1 Z-3 F300",
      "G41 D1 G1 X0 Y0 F400",
      "G1 X0 Y40",
      "G1 X40 Y40",
      "G1 X40 Y0",
      "G1 X0 Y0",
      "G40 G1 X-15 Y-15",
      "M30",
    ].join("\n");

    const res = parseProgram(cwExteriorG41, makeOpts({ cutterCompMode: "control" }));
    expect(res.diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    const compMoves = res.segments.filter((s) => s.cutterComp === "left");
    expect(compMoves.length).toBeGreaterThanOrEqual(5);

    // Lead-in starts at uncompensated (-15, -15) and transitions cleanly to (-5, 0)
    expect(compMoves[0].start.x).toBeCloseTo(-15, 4);
    expect(compMoves[0].start.y).toBeCloseTo(-15, 4);
    expect(compMoves[0].end.x).toBeCloseTo(-5, 4);
    expect(compMoves[0].end.y).toBeCloseTo(0, 4);

    // Exterior square contour vertices sit at x=-5, y=45, x=45, y=-5
    expect(compMoves[1].end.x).toBeCloseTo(-5, 4);
    expect(compMoves[1].end.y).toBeCloseTo(45, 4);
    expect(compMoves[2].end.x).toBeCloseTo(45, 4);
    expect(compMoves[2].end.y).toBeCloseTo(45, 4);
    expect(compMoves[3].end.x).toBeCloseTo(45, 4);
    expect(compMoves[3].end.y).toBeCloseTo(-5, 4);
    expect(compMoves[4].end.y).toBeCloseTo(-5, 4);

    // Lead-out returns cleanly to (-15, -15)
    const leadOut = res.segments.at(-1)!;
    expect(leadOut.cutterComp).toBe("off");
    expect(leadOut.end.x).toBeCloseTo(-15, 4);
    expect(leadOut.end.y).toBeCloseTo(-15, 4);

    // CCW exterior square with G42 (cutter right = outside) also offsets outward to [-5, 45]
    const ccwExteriorG42 = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-15 Y-15 Z5",
      "G1 Z-3 F300",
      "G42 D1 G1 X0 Y0 F400",
      "G1 X40 Y0",
      "G1 X40 Y40",
      "G1 X0 Y40",
      "G1 X0 Y0",
      "G40 G1 X-15 Y-15",
      "M30",
    ].join("\n");

    const ccwRes = parseProgram(ccwExteriorG42, makeOpts({ cutterCompMode: "control" }));
    expect(ccwRes.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const ccwComp = ccwRes.segments.filter((s) => s.cutterComp === "right");
    expect(ccwComp[1].end.x).toBeCloseTo(45, 4);
    expect(ccwComp[1].end.y).toBeCloseTo(-5, 4);
    expect(ccwComp[2].end.x).toBeCloseTo(45, 4);
    expect(ccwComp[2].end.y).toBeCloseTo(45, 4);
    expect(ccwComp[3].end.x).toBeCloseTo(-5, 4);
    expect(ccwComp[3].end.y).toBeCloseTo(45, 4);

    // CCW interior pocket with G41 (cutter left = inside) offsets inward to [5, 35]
    const ccwPocketG41 = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X20 Y20 Z5",
      "G1 Z-3 F300",
      "G41 D1 G1 X0 Y0 F400",
      "G1 X40 Y0",
      "G1 X40 Y40",
      "G1 X0 Y40",
      "G1 X0 Y0",
      "G40 G1 X20 Y20",
      "M30",
    ].join("\n");

    const pocketRes = parseProgram(ccwPocketG41, makeOpts({ cutterCompMode: "control" }));
    expect(pocketRes.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const pocketComp = pocketRes.segments.filter((s) => s.cutterComp === "left");
    expect(pocketComp[1].start.x).toBeCloseTo(5, 4);
    expect(pocketComp[1].start.y).toBeCloseTo(5, 4);
    expect(pocketComp[1].end.x).toBeCloseTo(35, 4);
    expect(pocketComp[1].end.y).toBeCloseTo(5, 4);
    expect(pocketComp[2].end.x).toBeCloseTo(35, 4);
    expect(pocketComp[2].end.y).toBeCloseTo(35, 4);
    expect(pocketComp[3].end.x).toBeCloseTo(5, 4);
    expect(pocketComp[3].end.y).toBeCloseTo(35, 4);
    expect(pocketComp[4].end.x).toBeCloseTo(5, 4);
    expect(pocketComp[4].end.y).toBeCloseTo(5, 4);
  });

  it("handles Mill G17 G41 Wear mode (wearRadius=0 unchanged, wearRadius=0.1 shifts by 0.1 mm)", () => {
    const src = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-10 Y-10 Z5",
      "G1 Z-2 F300",
      "G41 D1 G1 X0 Y0 F400",
      "G1 X0 Y40",
      "G1 X40 Y40",
      "G1 X40 Y0",
      "G1 X0 Y0",
      "G40 G1 X-10 Y-10",
      "M30",
    ].join("\n");

    // wearRadius = 0 -> path unchanged
    const zeroWear = parseProgram(
      src,
      makeOpts({ cutterCompMode: "wear" })
    );
    expect(zeroWear.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const zwMoves = zeroWear.segments.filter((s) => s.cutterComp === "left");
    expect(zwMoves[1].start).toEqual({ x: 0, y: 0, z: -2 });
    expect(zwMoves[1].end).toEqual({ x: 0, y: 40, z: -2 });
    expect(zwMoves[2].end).toEqual({ x: 40, y: 40, z: -2 });
    expect(zwMoves[3].end).toEqual({ x: 40, y: 0, z: -2 });

    // wearRadius = 0.1 -> shifts outward by 0.1 mm
    const toolsWithWear = makeTools({
      1: { ...makeTools()[1], wearRadius: 0.1 },
    });
    const smallWear = parseProgram(
      src,
      makeOpts({ cutterCompMode: "wear", tools: toolsWithWear })
    );
    expect(smallWear.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const swMoves = smallWear.segments.filter((s) => s.cutterComp === "left");
    expect(swMoves[0].end.x).toBeCloseTo(-0.1, 4);
    expect(swMoves[1].end.x).toBeCloseTo(-0.1, 4);
    expect(swMoves[1].end.y).toBeCloseTo(40.1, 4);
    expect(swMoves[2].end.x).toBeCloseTo(40.1, 4);
    expect(swMoves[2].end.y).toBeCloseTo(40.1, 4);
    expect(swMoves[3].end.x).toBeCloseTo(40.1, 4);
    expect(swMoves[3].end.y).toBeCloseTo(-0.1, 4);
  });

  it("inserts rolling fillet arcs around sharp convex corners when miter limit is exceeded", () => {
    // Acute convex spike: (0,0) -> (30,0) -> (0,-5) turning CW/right with G41 (left = outside)
    const src = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-10 Y-10 Z5",
      "G1 Z-2 F300",
      "G41 D1 G1 X0 Y0 F400",
      "G1 X30 Y0",
      "G1 X0 Y-5",
      "G40 G1 X-10 Y-10",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ cutterCompMode: "control" }));
    expect(res.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const rollingArc = res.segments.find((s) => s.type === "cw_arc");
    expect(rollingArc).toBeDefined();
    expect(rollingArc!.arcCenter?.x).toBeCloseTo(30, 4);
    expect(rollingArc!.arcCenter?.y).toBeCloseTo(0, 4);
    expect(rollingArc!.arcRadius).toBeCloseTo(5, 4);
    expect(rollingArc!.start.x).toBeCloseTo(30, 4);
    expect(rollingArc!.start.y).toBeCloseTo(5, 4);
    const endDist = Math.hypot(
      rollingArc!.end.x - 30,
      rollingArc!.end.y - 0
    );
    expect(endDist).toBeCloseTo(5, 4);
    expect(rollingArc!.durationSec).toBeGreaterThan(0);
  });

  it("recomputes arcRadius/arcCenter/durationSec and emits OFFSET_COMP_INNER_ARC_GOUGE without self-intersecting loops", () => {
    // Valid inside arc: approach from off-contour (-10, -10) so G1 X12 Y0 is a compensated contour move
    // R=12 with 10mm endmill (R_tool=5) => R_new = 7
    const validArcSrc = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-10 Y-10 Z5",
      "G1 Z-2 F300",
      "G41 D1 G1 X0 Y0 F600",
      "G1 X12 Y0",
      "G3 X24 Y12 I0 J12",
      "G1 X24 Y30",
      "G40 G1 X30 Y30",
      "M30",
    ].join("\n");

    const validRes = parseProgram(validArcSrc, makeOpts({ cutterCompMode: "control" }));
    expect(validRes.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const validArc = validRes.segments.find((s) => s.type === "ccw_arc");
    expect(validArc).toBeDefined();
    expect(validArc!.arcCenter).toEqual({ x: 12, y: 12, z: -2 });
    expect(validArc!.arcRadius).toBeCloseTo(7, 4);
    expect(validArc!.start.x).toBeCloseTo(12, 4);
    expect(validArc!.start.y).toBeCloseTo(5, 4);
    expect(validArc!.end.x).toBeCloseTo(19, 4);
    expect(validArc!.end.y).toBeCloseTo(12, 4);
    expect(validArc!.durationSec).toBeCloseTo((((Math.PI / 2) * 7) / 600) * 60, 3);

    // Gouging inside arc flanked by two lines: R=3 mm with 10mm endmill (tool radius = 5 mm)
    // Flanking offset lines y=5 and x=8 intersect cleanly at (8, 5); arc is collapsed so no self-intersecting loop occurs
    const gougeArcSrc = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-10 Y-10 Z5",
      "G1 Z-2 F300",
      "G41 D1 G1 X0 Y0 F400",
      "G1 X10 Y0",
      "G3 X13 Y3 I0 J3",
      "G1 X13 Y20",
      "G40 G1 X20 Y20",
      "M30",
    ].join("\n");

    const gougeRes = parseProgram(gougeArcSrc, makeOpts({ cutterCompMode: "control" }));
    const gougeDiag = gougeRes.diagnostics.find(
      (d) => d.code === "OFFSET_COMP_INNER_ARC_GOUGE"
    );
    expect(gougeDiag).toBeDefined();
    expect(gougeDiag!.severity).toBe("error");
    expect(gougeDiag!.category).toBe("offset");
    expect(gougeDiag!.lineNumber).toBe(9);

    const gougeComp = gougeRes.segments.filter((s) => s.cutterComp === "left");
    // No inverted or bridged gouge loop
    expect(gougeComp.some((s) => s.type === "ccw_arc")).toBe(false);
    // Lead-in: (-10,-10) -> (0,5)
    expect(gougeComp[0].end.x).toBeCloseTo(0, 4);
    expect(gougeComp[0].end.y).toBeCloseTo(5, 4);
    // First contour line trimmed cleanly at corner intersection (8, 5) — zero X overshoot past 8
    expect(gougeComp[1].start.x).toBeCloseTo(0, 4);
    expect(gougeComp[1].start.y).toBeCloseTo(5, 4);
    expect(gougeComp[1].end.x).toBeCloseTo(8, 4);
    expect(gougeComp[1].end.y).toBeCloseTo(5, 4);
    // Second contour line starts cleanly at (8, 5) — zero Y overshoot below 5
    expect(gougeComp[2].start.x).toBeCloseTo(8, 4);
    expect(gougeComp[2].start.y).toBeCloseTo(5, 4);
    expect(gougeComp[2].end.x).toBeCloseTo(8, 4);
    expect(gougeComp[2].end.y).toBeCloseTo(20, 4);
    // Full path continuity check across all segments
    for (let k = 1; k < gougeRes.segments.length; k++) {
      expect(gougeRes.segments[k].start.x).toBeCloseTo(gougeRes.segments[k - 1].end.x, 4);
      expect(gougeRes.segments[k].start.y).toBeCloseTo(gougeRes.segments[k - 1].end.y, 4);
    }
    expect(Number.isNaN(gougeRes.totalDurationSec)).toBe(false);

    // Standalone full-circle gouge (no valid neighbor trim): clamps radius > 0 safely
    const fullCircleGouge = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X0 Y0 Z5",
      "G1 Z-2 F300",
      "G41 D1 G1 X3 Y0 F400",
      "G3 X3 Y0 I-3 J0",
      "G40 G1 X0 Y0",
      "M30",
    ].join("\n");
    const circleRes = parseProgram(fullCircleGouge, makeOpts({ cutterCompMode: "control" }));
    expect(
      circleRes.diagnostics.some((d) => d.code === "OFFSET_COMP_INNER_ARC_GOUGE")
    ).toBe(true);
    const clampedArc = circleRes.segments.find((s) => s.type === "ccw_arc");
    expect(clampedArc).toBeDefined();
    expect(clampedArc!.arcRadius!).toBeGreaterThan(0);
    expect(Number.isFinite(clampedArc!.durationSec)).toBe(true);
    expect(Number.isNaN(circleRes.totalDurationSec)).toBe(false);
  });

  it("emits OFFSET_COMP_UNCANCELLED on G0 rapid positioning, toolchange, or program end", () => {
    // Case 1: G0 rapid while G41 remains active
    const rapidWithComp = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-10 Y-10 Z5",
      "G1 Z-2 F300",
      "G41 D1 G1 X0 Y0 F400",
      "G1 X40 Y0",
      "G0 Z25",
      "G40 G0 X0 Y0",
      "M30",
    ].join("\n");

    const rapidRes = parseProgram(rapidWithComp, makeOpts());
    const rapidErr = rapidRes.diagnostics.find(
      (d) => d.code === "OFFSET_COMP_UNCANCELLED"
    );
    expect(rapidErr).toBeDefined();
    expect(rapidErr!.severity).toBe("error");
    expect(rapidErr!.category).toBe("offset");
    expect(rapidErr!.lineNumber).toBe(9);

    // Case 2: Uncancelled at program end M30
    const uncancelledEnd = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-10 Y-10 Z5",
      "G1 Z-2 F300",
      "G41 D1 G1 X0 Y0 F400",
      "G1 X40 Y0",
      "M30",
    ].join("\n");

    const endRes = parseProgram(uncancelledEnd, makeOpts());
    const endErr = endRes.diagnostics.find(
      (d) => d.code === "OFFSET_COMP_UNCANCELLED"
    );
    expect(endErr).toBeDefined();
    expect(endErr!.severity).toBe("error");
    expect(endErr!.category).toBe("offset");

    // Case 3: Across a toolchange without prior G40
    const toolchangeWithComp = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-10 Y-10 Z5",
      "G1 Z-2 F300",
      "G41 D1 G1 X0 Y0 F400",
      "G1 X40 Y0",
      "T2 M6",
      "G43 H2",
      "G40 G1 X50 Y0",
      "M30",
    ].join("\n");

    const tcRes = parseProgram(toolchangeWithComp, makeOpts());
    const tcErr = tcRes.diagnostics.find(
      (d) => d.code === "OFFSET_COMP_UNCANCELLED"
    );
    expect(tcErr).toBeDefined();
    expect(tcErr!.severity).toBe("error");

    // Case 4: Standalone G40 before M30 must NOT false-alarm
    const cleanStandaloneG40 = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-10 Y-10 Z5",
      "G1 Z-2 F300",
      "G41 D1 G1 X0 Y0 F400",
      "G1 X40 Y0",
      "G40",
      "M30",
    ].join("\n");

    const cleanRes = parseProgram(cleanStandaloneG40, makeOpts());
    expect(
      cleanRes.diagnostics.some((d) => d.code === "OFFSET_COMP_UNCANCELLED")
    ).toBe(false);

    // Case 5: Direct call to applyCutterCompensation detects trailing active comp at EOF
    const rawSegs: MotionSegment[] = [
      {
        index: 0,
        lineNumber: 5,
        type: "linear",
        start: { x: 0, y: 0, z: -2 },
        end: { x: 20, y: 0, z: -2 },
        plane: "G17",
        toolNumber: 1,
        hOffset: 1,
        dOffset: 1,
        cutterComp: "left",
        feedMmPerMin: 300,
        spindleRpm: 3000,
        spindleState: "cw",
        coolant: "off",
        workOffset: "G54",
        durationSec: 4,
      },
    ];
    const directRes = applyCutterCompensation(rawSegs, {
      machine: "mill",
      tools: makeTools(),
      cutterCompMode: "control",
      latheTurret: "rear",
    });
    expect(
      directRes.diagnostics.some((d) => d.code === "OFFSET_COMP_UNCANCELLED")
    ).toBe(true);
  });

  it("offsets Lathe G18 G42 OD contour outward (+X) for rear turret ISO quadrant 3 and flips side on front turret", () => {
    const latheSrc = [
      "G21 G18 G98",
      "T0303",
      "G97 S1200 M3",
      "G0 X50 Z2",
      "G42 G1 X40 Z0 F200",
      "G1 Z-20",
      "G1 X50 Z-25",
      "G40 G0 X60 Z5",
      "M30",
    ].join("\n");

    // Rear turret: OD turning -Z (G42, cornerRadius = 0.8) shifts radially outward +X (+0.8mm)
    const rearRes = parseProgram(
      latheSrc,
      makeOpts({ machine: "lathe", dialect: "fanuc", latheTurret: "rear" })
    );
    expect(rearRes.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const rearComp = rearRes.segments.filter((s) => s.cutterComp === "right");
    // rearComp[0]: lead-in X50 Z2 -> X=40/2=20 + 0.8 = 20.8
    // rearComp[1]: G1 Z-20 at radial x = 20.8
    expect(rearComp[1].start.x).toBeCloseTo(20.8, 4);
    expect(rearComp[1].end.x).toBeCloseTo(20.8, 4);
    // Corner miter into 45-deg taper shifts Z positively (+0.8*tan(22.5) = +0.3314)
    expect(rearComp[1].end.z).toBeCloseTo(-20 + 0.8 * Math.tan(Math.PI / 8), 4);
    // 45-deg chamfer shifts both +X and +Z by 0.8 / sqrt(2)
    expect(rearComp[2].end.x).toBeCloseTo(25 + 0.8 / Math.SQRT2, 4);
    expect(rearComp[2].end.z).toBeCloseTo(-25 + 0.8 / Math.SQRT2, 4);

    // Front turret: flips left/right side cleanly (-0.8mm in X)
    const frontRes = parseProgram(
      latheSrc,
      makeOpts({ machine: "lathe", dialect: "fanuc", latheTurret: "front" })
    );
    expect(frontRes.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const frontComp = frontRes.segments.filter((s) => s.cutterComp === "right");
    expect(frontComp[1].start.x).toBeCloseTo(19.2, 4);
    expect(frontComp[1].end.x).toBeCloseTo(19.2, 4);
    expect(frontComp[2].end.x).toBeCloseTo(25 - 0.8 / Math.SQRT2, 4);
    expect(frontComp[2].end.z).toBeCloseTo(-25 - 0.8 / Math.SQRT2, 4);

    // Lathe Wear mode with wearRadius=0 leaves X at programmed 20.0
    const latheWearZero = parseProgram(
      latheSrc,
      makeOpts({
        machine: "lathe",
        dialect: "fanuc",
        latheTurret: "rear",
        cutterCompMode: "wear",
      })
    );
    const wearComp = latheWearZero.segments.filter((s) => s.cutterComp === "right");
    expect(wearComp[1].start.x).toBeCloseTo(20, 4);
    expect(wearComp[1].end.x).toBeCloseTo(20, 4);

    // Lathe ID boring G41 with ISO quadrant 2 shifts inward (-X)
    const idBoreSrc = [
      "G21 G18 G98",
      "T0404",
      "G97 S1200 M3",
      "G0 X16 Z2",
      "G41 G1 X20 Z0 F150",
      "G1 Z-20",
      "G40 G0 X16 Z5",
      "M30",
    ].join("\n");
    const boreRes = parseProgram(
      idBoreSrc,
      makeOpts({ machine: "lathe", dialect: "fanuc", latheTurret: "rear" })
    );
    expect(boreRes.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const boreComp = boreRes.segments.filter((s) => s.cutterComp === "left");
    expect(boreComp[1].start.x).toBeCloseTo(9.2, 4);
    expect(boreComp[1].end.x).toBeCloseTo(9.2, 4);
    // Quadrant 2 axial tangent Z+0.8 protects blind bore bottom from overcutting past Z-20
    expect(boreComp[1].end.z).toBeCloseTo(-19.2, 4);
  });

  it("combines tool radius + wearRadius in Control mode and resolves default lathe ISO quadrants", () => {
    // Mill control mode with wearRadius = 0.25 -> offsetRadius = 5 + 0.25 = 5.25
    const millSrc = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-15 Y-15 Z5",
      "G1 Z-2 F300",
      "G41 D1 G1 X0 Y0 F400",
      "G1 X0 Y40",
      "G1 X40 Y40",
      "G40 G1 X50 Y50",
      "M30",
    ].join("\n");
    const toolsWithWear = makeTools({
      1: { ...makeTools()[1], wearRadius: 0.25 },
      3: { ...makeTools()[3], wearRadius: 0.2, isoQuadrant: undefined },
    });
    const millRes = parseProgram(
      millSrc,
      makeOpts({ cutterCompMode: "control", tools: toolsWithWear })
    );
    const millComp = millRes.segments.filter((s) => s.cutterComp === "left");
    expect(millComp[1].start.x).toBeCloseTo(-5.25, 4);
    expect(millComp[1].end.y).toBeCloseTo(45.25, 4);

    // Lathe control mode with omitted isoQuadrant defaults to 3 for lathe_od_turn
    // and cornerRadius (0.8) + wearRadius (0.2) = 1.0
    const latheSrc = [
      "G21 G18 G98",
      "T0303",
      "G97 S1200 M3",
      "G0 X50 Z2",
      "G42 G1 X40 Z0 F200",
      "G1 Z-20",
      "G40 G0 X60 Z5",
      "M30",
    ].join("\n");
    const latheRes = parseProgram(
      latheSrc,
      makeOpts({
        machine: "lathe",
        dialect: "fanuc",
        cutterCompMode: "control",
        latheTurret: "rear",
        tools: toolsWithWear,
      })
    );
    const latheComp = latheRes.segments.filter((s) => s.cutterComp === "right");
    expect(latheComp[1].start.x).toBeCloseTo(21.0, 4);
    expect(latheComp[1].end.x).toBeCloseTo(21.0, 4);
    expect(latheComp[1].end.z).toBeCloseTo(-19.0, 4);
  });

  it("keeps front-turret lathe ISO quadrant +X radially outward on G41 OD facing + turning, and maintains rapid lead-in continuity", () => {
    // Front turret OD facing outward (X0 -> X40 at Z0) then turning OD (Z0 -> Z-20) uses G41
    // Tool T0301 uses tool 3 geometry (cornerRadius = 0.8, isoQuadrant = 3) despite offset register 01
    const frontOdG41 = [
      "G21 G18 G98",
      "T0301",
      "G97 S1200 M3",
      "G0 X10 Z5",
      "G41 G1 X0 Z0 F200",
      "G1 X40 Z0",
      "G1 Z-20",
      "G40 G0 X60 Z5",
      "M30",
    ].join("\n");

    const frontOdRes = parseProgram(
      frontOdG41,
      makeOpts({
        machine: "lathe",
        dialect: "fanuc",
        latheTurret: "front",
        cutterCompMode: "control",
      })
    );
    expect(frontOdRes.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const frontOdComp = frontOdRes.segments.filter((s) => s.cutterComp === "left");
    // Facing start at X0 with ISO quadrant 3 must shift radially outward to +0.8 (never -0.8 across centerline)
    expect(frontOdComp[1].start.x).toBeCloseTo(0.8, 4);
    expect(frontOdComp[1].start.z).toBeCloseTo(0.8, 4);
    // Corner between face (Z=+0.8) and OD (X=20.8) meets at (20.8, 0.8)
    expect(frontOdComp[1].end.x).toBeCloseTo(20.8, 4);
    expect(frontOdComp[1].end.z).toBeCloseTo(0.8, 4);
    // OD turn runs at X=20.8 and stops axially at Z=-19.2
    expect(frontOdComp[2].start.x).toBeCloseTo(20.8, 4);
    expect(frontOdComp[2].end.x).toBeCloseTo(20.8, 4);
    expect(frontOdComp[2].end.z).toBeCloseTo(-19.2, 4);

    // Rapid lead-in (G41 D1 G0 X0 Y0) connects continuously to first compensated cutting segment
    const rapidLeadInSrc = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X-15 Y-15 Z5",
      "G1 Z-2 F300",
      "G41 D1 G0 X0 Y0",
      "G1 X0 Y40 F400",
      "G1 X40 Y40",
      "G40 G1 X50 Y50",
      "M30",
    ].join("\n");
    const rapidLeadRes = parseProgram(
      rapidLeadInSrc,
      makeOpts({ cutterCompMode: "control" })
    );
    expect(rapidLeadRes.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    for (let k = 1; k < rapidLeadRes.segments.length; k++) {
      expect(rapidLeadRes.segments[k].start.x).toBeCloseTo(
        rapidLeadRes.segments[k - 1].end.x,
        4
      );
      expect(rapidLeadRes.segments[k].start.y).toBeCloseTo(
        rapidLeadRes.segments[k - 1].end.y,
        4
      );
    }
    const rapidCompCuts = rapidLeadRes.segments.filter(
      (s) => s.cutterComp === "left" && s.type === "linear"
    );
    expect(rapidCompCuts[0].start.x).toBeCloseTo(-5, 4);
    expect(rapidCompCuts[0].start.y).toBeCloseTo(0, 4);
    expect(rapidCompCuts[0].end.x).toBeCloseTo(-5, 4);
    expect(rapidCompCuts[0].end.y).toBeCloseTo(45, 4);
  });
});
