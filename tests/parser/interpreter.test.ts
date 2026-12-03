import { describe, expect, it } from "vitest";
import { DIALECTS, getDialect } from "../../src/engine/dialects";
import { parseProgram } from "../../src/engine/parser/interpreter";
import type {
  DialectId,
  MachineType,
  ParseOptions,
  StockConfig,
  ToolDef,
  WorkOffsetTable,
} from "../../src/engine/types";

function makeWorkOffsets(): WorkOffsetTable {
  return {
    G54: { x: 0, y: 0, z: 0 },
    G55: { x: 50, y: 20, z: -5 },
    G56: { x: 0, y: 0, z: 0 },
    G57: { x: 0, y: 0, z: 0 },
    G58: { x: 0, y: 0, z: 0 },
    G59: { x: 0, y: 0, z: 0 },
  };
}

function makeMillStock(displayUnits: "mm" | "in" = "mm"): StockConfig {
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
    displayUnits,
  };
}

function makeLatheStock(displayUnits: "mm" | "in" = "mm"): StockConfig {
  return {
    shape: "cylinder",
    width: 50,
    depth: 50,
    height: 100,
    diameter: 50,
    length: 100,
    innerDiameter: 0,
    material: "steel4140",
    datumPreset: "lathe_front_face",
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
      stickout: 60,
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
  };
}

function makeOpts(overrides: Partial<ParseOptions> = {}): ParseOptions {
  const machine: MachineType = overrides.machine ?? "mill";
  return {
    machine,
    dialect: overrides.dialect ?? "fanuc",
    stock:
      overrides.stock ??
      (machine === "mill" ? makeMillStock() : makeLatheStock()),
    workOffsets: overrides.workOffsets ?? makeWorkOffsets(),
    tools: overrides.tools ?? makeTools(),
    cutterCompMode: overrides.cutterCompMode ?? "control",
    latheTurret: overrides.latheTurret ?? "rear",
  };
}

describe("dialects", () => {
  it("applies GRBL G92 as a coordinate shift without emitting motion", () => {
    const result = parseProgram(
      "G21 G90\nG0 X10 Y8\nG92 X0\nG0 X2 Y3\nG91 G0 X1\nG92.1\nG90 G0 X2\nM30",
      makeOpts({ dialect: "grbl" })
    );
    expect(result.segments.map(({ lineNumber, end }) => [lineNumber, end.x, end.y]))
      .toEqual([[2, 10, 8], [4, 12, 3], [5, 13, 3], [7, 2, 3]]);
    expect(result.segments[1].coordinateShift).toEqual({ x: 10, y: 0, z: 0 });
  });

  it("includes GRBL G4 dwell as stationary playback time", () => {
    const result = parseProgram(
      "G21 G90\nG0 X10\nG4 P5\nG0 X2\nM30",
      makeOpts({ dialect: "grbl" })
    );
    const dwell = result.segments[1];
    expect(dwell).toMatchObject({ type: "dwell", durationSec: 5, lineNumber: 3 });
    expect(dwell.start).toEqual(dwell.end);
    expect(result.totalDurationSec).toBeCloseTo(5.072);
  });

  it("distinguishes decimal seconds from integer milliseconds for Haas G4", () => {
    const result = parseProgram("G21 G90\nG0 X10\nG4 P10\nG4 P10.\nG0 X2\nM30",
      makeOpts({ dialect: "haas" }));
    const dwells = result.segments.filter((segment) => segment.type === "dwell");
    expect(dwells.map((segment) => segment.durationSec)).toEqual([0.01, 10]);
    expect(dwells.every((segment) => segment.start.x === 10 && segment.end.x === 10)).toBe(true);
  });

  it.each([
    ["mill", "G87 X10 Y10 Z-4 R1 F80"],
    ["mill", "G88 X10 Y10 Z-4 R1 F80"],
    ["lathe", "G156 X10 Z-8 F0.2"],
    ["lathe", "G241 X10 Z-8 F1"],
  ] as const)("stops at an unmodeled Haas %s cycle %s", (machine, block) => {
    const result = parseProgram(
      `G21\nG0 X10\n${block}\nG0 X20\nM30`,
      makeOpts({ dialect: "haas", machine })
    );
    expect(result.segments.map((segment) => segment.lineNumber)).toEqual([2]);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "VERIFICATION_INCOMPLETE", lineNumber: 3 }),
    ]));
  });

  it("exposes all 6 dialects cleanly", () => {
    const ids: DialectId[] = [
      "fanuc",
      "haas",
      "siemens",
      "mazak",
      "linuxcnc",
      "grbl",
    ];
    for (const id of ids) {
      expect(DIALECTS[id]).toBeDefined();
      expect(getDialect(id).id).toBe(id);
    }
    expect(getDialect("grbl").supportedMachines).toEqual(["mill"]);
  });

  it("enforces GRBL mill-only strict mode while allowing G53", () => {
    const grblMill = parseProgram(
      [
        "G90 G21 G17",
        "G53 G0 Z0",
        "M6 T1",
        "G43 H1 Z10",
        "G41 D1 X10",
        "G81 X0 Y0 Z-5 R2 F100",
        "G96 S200",
        "M30",
      ].join("\n"),
      makeOpts({ dialect: "grbl", machine: "mill" })
    );

    const unsupported = grblMill.diagnostics.filter(
      (d) => d.code === "SYNTAX_UNSUPPORTED_CODE"
    );
    expect(unsupported.length).toBeGreaterThanOrEqual(5);
    expect(unsupported.every((d) => d.severity === "error")).toBe(true);
    // G53 on line 2 must NOT be flagged as unsupported
    expect(unsupported.some((d) => d.lineNumber === 2)).toBe(false);
    // GRBL must not emit OFFSET_MISSING_G43
    expect(
      grblMill.diagnostics.some((d) => d.code === "OFFSET_MISSING_G43")
    ).toBe(false);

    const grblLathe = parseProgram(
      "G0 X20 Z0\nM30",
      makeOpts({ dialect: "grbl", machine: "lathe" })
    );
    expect(
      grblLathe.diagnostics.some(
        (d) =>
          d.code === "SYNTAX_UNSUPPORTED_CODE" && d.severity === "error"
      )
    ).toBe(true);
  });
});

describe("parseProgram — unit scaling and offsets", () => {
  it("emits OFFSET_UNIT_MISMATCH on G20 vs mm setup while scaling motion into canonical mm", () => {
    const src = [
      "G90 G20 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3 M8",
      "G0 X1.0 Y2.0 Z0.5",
      "G1 Z-0.25 F10.0",
      "M9",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ stock: makeMillStock("mm") }));
    expect(res.detectedUnits).toBe("in");

    const mismatch = res.diagnostics.filter(
      (d) => d.code === "OFFSET_UNIT_MISMATCH"
    );
    expect(mismatch).toHaveLength(1);
    expect(mismatch[0].category).toBe("offset");

    const rapid = res.segments[0];
    expect(rapid.end.x).toBeCloseTo(25.4, 4);
    expect(rapid.end.y).toBeCloseTo(50.8, 4);
    expect(rapid.end.z).toBeCloseTo(12.7, 4);

    const cut = res.segments[1];
    expect(cut.end.z).toBeCloseTo(-6.35, 4);
    expect(cut.feedMmPerMin).toBeCloseTo(254, 4);
  });

  it("applies work offsets (G54/G55), G91 incremental, G28/G30, and G53 machine home", () => {
    const src = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S2000 M3",
      "G0 X10 Y10 Z5",
      "G55 G0 X0",
      "G91 G0 Y5",
      "G28 G91 Z0",
      "G53 G0 Z-10",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts());
    // seg 0: home (0,0,150) -> G54 (10, 10, 5)
    expect(res.segments[0].start).toEqual({ x: 0, y: 0, z: 150 });
    expect(res.segments[0].end).toEqual({ x: 10, y: 10, z: 5 });

    // seg 1: G55 (50, 20, -5) X0 -> x=50, y stays 10, z stays 5
    expect(res.segments[1].end).toEqual({ x: 50, y: 10, z: 5 });
    expect(res.segments[1].workOffset).toBe("G55");

    // seg 2: G91 Y5 -> y=15
    expect(res.segments[2].end).toEqual({ x: 50, y: 15, z: 5 });

    // seg 3: G28 G91 Z0 -> rapid Z to home 150
    expect(res.segments[3].end).toEqual({ x: 50, y: 15, z: 150 });
    expect(res.segments[3].isMachineCoord).toBe(true);

    // seg 4: G53 G0 Z-10 -> machine home 150 - 10 = 140
    expect(res.segments[4].end).toEqual({ x: 50, y: 15, z: 140 });
    expect(res.segments[4].isMachineCoord).toBe(true);
  });

  it("handles mill G43 H!=T stickout delta, G44 negative warning, and missing G43", () => {
    // H2 (stickout 40) with T1 (stickout 60) => zToolDelta = 40 - 60 = -20
    const hMismatchSrc = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H2",
      "S3000 M3 M8",
      "G0 X0 Y0 Z5",
      "G1 Z-2 F300",
      "M9",
      "M30",
    ].join("\n");

    const haasRes = parseProgram(
      hMismatchSrc,
      makeOpts({ dialect: "haas", machine: "mill" })
    );
    const haasErr = haasRes.diagnostics.find(
      (d) => d.code === "OFFSET_H_MISMATCH"
    );
    expect(haasErr?.severity).toBe("error");
    expect(haasRes.segments[0].end.z).toBeCloseTo(5 - 20, 4);
    expect(haasRes.segments[1].end.z).toBeCloseTo(-2 - 20, 4);

    const fanucRes = parseProgram(
      hMismatchSrc,
      makeOpts({ dialect: "fanuc", machine: "mill" })
    );
    const fanucWarn = fanucRes.diagnostics.find(
      (d) => d.code === "OFFSET_H_MISMATCH"
    );
    expect(fanucWarn?.severity).toBe("warning");

    // G44 negative offset
    const g44Src = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G44 H1",
      "S3000 M3",
      "G0 X0 Y0 Z10",
      "M30",
    ].join("\n");
    const g44Res = parseProgram(g44Src, makeOpts({ dialect: "fanuc" }));
    expect(
      g44Res.diagnostics.some(
        (d) => d.code === "OFFSET_G44_NEGATIVE" && d.severity === "warning"
      )
    ).toBe(true);
    expect(g44Res.segments[0].end.z).toBeCloseTo(10 - 60, 4);

    // Missing G43 on feed below Z=0
    const noG43Src = [
      "G90 G21 G17 G54",
      "T1 M6",
      "S3000 M3",
      "G0 X0 Y0 Z10",
      "G1 Z-2 F300",
      "M30",
    ].join("\n");
    const noG43Res = parseProgram(noG43Src, makeOpts({ dialect: "fanuc" }));
    expect(
      noG43Res.diagnostics.some(
        (d) => d.code === "OFFSET_MISSING_G43" && d.severity === "error"
      )
    ).toBe(true);
    expect(noG43Res.segments[1].end.z).toBeCloseTo(-2 - 60, 4);

    // G49 followed by XY-only G1 without Z/W must still apply -stickout shift and OFFSET_MISSING_G43
    const g49XyOnlySrc = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1",
      "S3000 M3",
      "G0 X0 Y0 Z5",
      "G1 Z-2 F300",
      "G49",
      "G1 X25 F300",
      "M30",
    ].join("\n");
    const g49XyRes = parseProgram(g49XyOnlySrc, makeOpts({ dialect: "fanuc" }));
    expect(
      g49XyRes.diagnostics.some(
        (d) => d.code === "OFFSET_MISSING_G43" && d.severity === "error"
      )
    ).toBe(true);
    expect(g49XyRes.segments[2].end.x).toBeCloseTo(25, 4);
    expect(g49XyRes.segments[2].end.z).toBeCloseTo(-2 - 60, 4);
  });

  it("allows multi-tool mill toolchanges (T1 M6 / G43 H1 ... T2 M6 / G43 H2) without false H mismatch and catches missing G43 H2", () => {
    const cleanMultiTool = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1 Z25",
      "S3000 M3 M8",
      "G0 X0 Y0",
      "G1 Z-2 F300",
      "G0 Z25",
      "G28 G91 Z0",
      "M9",
      "T2 M6",
      "G90 G0 X20 Y20",
      "G43 H2 Z25",
      "S4000 M3 M8",
      "G1 Z-4 F250",
      "M9",
      "M30",
    ].join("\n");

    const cleanHaas = parseProgram(
      cleanMultiTool,
      makeOpts({ dialect: "haas", machine: "mill" })
    );
    expect(cleanHaas.diagnostics).toEqual([]);
    expect(cleanHaas.segments.at(-1)?.toolNumber).toBe(2);
    expect(cleanHaas.segments.at(-1)?.end.z).toBeCloseTo(-4, 4);

    // T2 M6 without updating G43 H2 (H1 stickout=60 vs T2 stickout=40 => +20mm shift)
    const missingH2 = [
      "G90 G21 G17 G54",
      "T1 M6",
      "G43 H1 Z25",
      "S3000 M3 M8",
      "G1 Z-2 F300",
      "G0 Z25",
      "M9",
      "T2 M6",
      "S4000 M3 M8",
      "G0 X20 Y20 Z10",
      "G1 Z-4 F250",
      "M9",
      "M30",
    ].join("\n");

    const haasMissingH2 = parseProgram(
      missingH2,
      makeOpts({ dialect: "haas", machine: "mill" })
    );
    const mismatch = haasMissingH2.diagnostics.find(
      (d) => d.code === "OFFSET_H_MISMATCH"
    );
    expect(mismatch).toBeDefined();
    expect(mismatch?.severity).toBe("error");
    expect(mismatch?.lineNumber).toBe(10);
    expect(haasMissingH2.segments.at(-1)?.end.z).toBeCloseTo(-4 + 20, 4);
  });

  it("ignores G04 dwell X-word as motion and keeps GRBL cutterComp off on G41/G42", () => {
    const src = [
      "G90 G21 G17",
      "S3000 M3",
      "G0 X10 Y10 Z5",
      "G04 X1.5",
      "G41 D1",
      "G1 X30 F300",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ dialect: "grbl", machine: "mill" }));
    // Only two physical moves: G0 X10 Y10 Z5 and G1 X30 (G04 X1.5 must NOT emit a move to X1.5)
    expect(res.segments).toHaveLength(2);
    expect(res.segments[0].end).toEqual({ x: 10, y: 10, z: 5 });
    expect(res.segments[1].start).toEqual({ x: 10, y: 10, z: 5 });
    expect(res.segments[1].end).toEqual({ x: 30, y: 10, z: 5 });
    expect(res.segments[1].cutterComp).toBe("off");
  });

  it("resolves Siemens T=\"name\" D1 without false H mismatch", () => {
    const src = [
      "; Siemens mill test",
      "G90 G21 G17 G54",
      'T="ENDMILL_6" D1',
      "S4000 M3 M8",
      "G0 X0 Y0 Z10",
      "G1 Z-3 F500",
      "M9",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ dialect: "siemens", machine: "mill" }));
    expect(res.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(res.segments[1].toolNumber).toBe(2);
    expect(res.segments[1].end.z).toBeCloseTo(-3, 4);
  });
});

describe("parseProgram — lathe kinematics, arcs, subprograms, and pass 1 checks", () => {
  it("handles System A lathe diameter mode, U/W incremental, G99 per-rev feed, T0100 zero offset, and G96 CSS clamp", () => {
    const src = [
      "G21 G18 G54 G99",
      "G50 S2500",
      "T0303",
      "G96 S200 M3 M8",
      "G0 X50.0 Z2.0",
      "G1 W-22.0 F0.2",
      "G0 U4.0 Z10.0",
      "T0300",
      "G1 Z0.0 F0.2",
      "G28 U0 W0",
      "M9",
      "M30",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ machine: "lathe", dialect: "fanuc" }));
    // Home: X = 50/2 + 120 = 145, Z = 120
    expect(res.segments[0].start).toEqual({ x: 145, y: 0, z: 120 });
    // G0 X50 Z2 => radial x = 25, z = 2
    expect(res.segments[0].end).toEqual({ x: 25, y: 0, z: 2 });

    // G1 W-22 => x=25, z=-20; CSS S200 at D=50 => 1000*200/(pi*50) = 1273.24 RPM; F0.2 mm/rev => ~254.65 mm/min
    const turnCut = res.segments[1];
    expect(turnCut.end).toEqual({ x: 25, y: 0, z: -20 });
    expect(turnCut.spindleRpm).toBeCloseTo(1273.24, 1);
    expect(turnCut.feedMmPerMin).toBeCloseTo(254.65, 1);

    // G0 U4 => radial x = 25 + 4/2 = 27
    expect(res.segments[2].end).toEqual({ x: 27, y: 0, z: 10 });

    // T0300 during G1 => OFFSET_LATHE_ZERO_OFFSET & -25mm Z shift
    const zeroOffErr = res.diagnostics.find(
      (d) => d.code === "OFFSET_LATHE_ZERO_OFFSET"
    );
    expect(zeroOffErr?.severity).toBe("error");
    expect(res.segments[3].end.z).toBeCloseTo(-25, 4);

    // G28 U0 W0 => back to lathe machine home (145, 0, 120)
    expect(res.segments[4].end).toEqual({ x: 145, y: 0, z: 120 });
    expect(res.segments[4].isMachineCoord).toBe(true);

    // No CSS clamp warning since G50 S2500 was provided
    expect(
      res.diagnostics.some((d) => d.code === "OFFSET_LATHE_CSS_NO_CLAMP")
    ).toBe(false);

    // Unclamped G96 must warn
    const noClamp = parseProgram(
      "G21 G18 G96 S180 M3\nG0 X40 Z0\nG1 Z-10 F100\nM30",
      makeOpts({ machine: "lathe", dialect: "haas" })
    );
    expect(
      noClamp.diagnostics.some((d) => d.code === "OFFSET_LATHE_CSS_NO_CLAMP")
    ).toBe(true);
  });

  it("computes G17, G18 (rear vs front turret), G19 arcs, Siemens CR=, and flags SYNTAX_INVALID_ARC", () => {
    // G17 full circle + R>180 major arc
    const millArc = parseProgram(
      [
        "G90 G21 G17 G54",
        "T1 M6 G43 H1",
        "S3000 M3",
        "G0 X10 Y0 Z0",
        "G3 X0 Y10 R-10 F400",
        "G2 X0 Y10 I0 J-10",
        "G19 G3 Y0 Z10 J-10 K0",
        "G17 G2 X20 Y0 I50 J0", // invalid: R1=50 vs R2!=50
        "M30",
      ].join("\n"),
      makeOpts({ machine: "mill", dialect: "fanuc" })
    );

    // R-10 G3 from (10,0) to (0,10): major CCW arc center is (10,10)
    expect(millArc.segments[1].arcCenter).toEqual({ x: 10, y: 10, z: 0 });
    expect(millArc.segments[1].arcRadius).toBeCloseTo(10, 4);
    expect(millArc.segments[1].durationSec).toBeGreaterThan(0);

    // Full circle G2 from (0,10) with I0 J-10 => center (0,0), radius 10, circumference ~62.83
    expect(millArc.segments[2].arcCenter).toEqual({ x: 0, y: 0, z: 0 });
    expect(millArc.segments[2].durationSec).toBeCloseTo(
      ((2 * Math.PI * 10) / 400) * 60,
      3
    );

    // G19 YZ arc: start (0,10,0) -> (0,0,10) with J-10 K0 => center (0,0,0)
    expect(millArc.segments[3].plane).toBe("G19");
    expect(millArc.segments[3].arcCenter).toEqual({ x: 0, y: 0, z: 0 });

    // Invalid arc mismatch > 0.05mm
    expect(
      millArc.diagnostics.some(
        (d) => d.code === "SYNTAX_INVALID_ARC" && d.severity === "error"
      )
    ).toBe(true);
    expect(Number.isNaN(millArc.totalDurationSec)).toBe(false);

    // Lathe G18 rear turret convex OD corner fillet: X20(dia)->X40(dia), Z0->Z-10, R10 with G03
    const latheRear = parseProgram(
      [
        "G21 G18 G98",
        "T0303",
        "G97 S1200 M3",
        "G0 X20 Z0",
        "G3 X40 Z-10 R10 F200",
        "M30",
      ].join("\n"),
      makeOpts({ machine: "lathe", dialect: "fanuc", latheTurret: "rear" })
    );
    // Radial start (x=10, z=0) -> end (x=20, z=-10), convex G03 center is (x=10, z=-10)
    expect(latheRear.segments[1].arcCenter?.x).toBeCloseTo(10, 4);
    expect(latheRear.segments[1].arcCenter?.z).toBeCloseTo(-10, 4);

    // Front turret flips handedness: same G03 places center at (x=20, z=0)
    const latheFront = parseProgram(
      [
        "G21 G18 G98",
        "T0303",
        "G97 S1200 M3",
        "G0 X20 Z0",
        "G3 X40 Z-10 R10 F200",
        "M30",
      ].join("\n"),
      makeOpts({ machine: "lathe", dialect: "fanuc", latheTurret: "front" })
    );
    expect(latheFront.segments[1].arcCenter?.x).toBeCloseTo(20, 4);
    expect(latheFront.segments[1].arcCenter?.z).toBeCloseTo(0, 4);
  });

  it("expands M97, M98/M99, and LinuxCNC O-subs, and enforces recursion depth 8 and 2000 call cap", () => {
    const validSubs = parseProgram(
      [
        "G90 G21 G17 G54",
        "T1 M6 G43 H1",
        "S3000 M3",
        "G0 X0 Y0 Z5",
        "M98 P1000 L2",
        "M97 P500 L1",
        "M30",
        "O1000",
        "G91 G1 X10 F300",
        "M99",
        "N500 G90 G0 Z20",
        "M99",
      ].join("\n"),
      makeOpts({ dialect: "haas", machine: "mill" })
    );
    // rapid to (0,0,5), then two M98 moves (+10, +10 -> X20), then N500 Z20
    expect(validSubs.segments).toHaveLength(4);
    expect(validSubs.segments[1].lineNumber).toBe(9);
    expect(validSubs.segments[2].lineNumber).toBe(9);
    expect(validSubs.segments[2].end.x).toBeCloseTo(20, 4);
    expect(validSubs.segments[3].lineNumber).toBe(11);
    expect(validSubs.segments[3].end.z).toBeCloseTo(20, 4);

    // LinuxCNC O### sub / endsub / call (body must not run until called)
    const linuxSub = parseProgram(
      [
        "O100 sub",
        "G1 X15 F300",
        "O100 endsub",
        "G90 G21 G17 G54",
        "T1 M6 G43 H1",
        "S2000 M3",
        "G0 X0 Y0 Z0",
        "O100 call",
        "M2",
      ].join("\n"),
      makeOpts({ dialect: "linuxcnc", machine: "mill" })
    );
    expect(linuxSub.segments).toHaveLength(2);
    expect(linuxSub.segments[1].end.x).toBeCloseTo(15, 4);

    // Recursive O1000 -> M98 P1000 hits depth limit 8
    const infiniteRecursion = parseProgram(
      [
        "G90 G21 G17 G54",
        "M98 P1000",
        "M30",
        "O1000",
        "G91 G1 X1 F200",
        "M98 P1000",
        "M99",
      ].join("\n"),
      makeOpts({ dialect: "fanuc", machine: "mill" })
    );
    expect(
      infiniteRecursion.diagnostics.some(
        (d) => d.code === "SYNTAX_SUBPROGRAM_LIMIT" && d.severity === "error"
      )
    ).toBe(true);
    expect(infiniteRecursion.segments.length).toBeLessThanOrEqual(10);

    // Excessive L2500 hits 2,000 call cap
    const excessiveLoop = parseProgram(
      [
        "G90 G21 G17 G54",
        "T1 M6 G43 H1",
        "S2000 M3",
        "G0 X0 Y0 Z0",
        "M98 P2000 L2500",
        "M30",
        "O2000",
        "G91 G1 X0.1 F500",
        "M99",
      ].join("\n"),
      makeOpts({ dialect: "fanuc", machine: "mill" })
    );
    expect(
      excessiveLoop.diagnostics.some(
        (d) => d.code === "SYNTAX_SUBPROGRAM_LIMIT" && d.severity === "error"
      )
    ).toBe(true);
    expect(excessiveLoop.segments.length).toBeLessThanOrEqual(2002);
  });

  it("stops before an ignored macro can affect motion", () => {
    const result = parseProgram("G21 G90\nG0 Z20\n#100 = 5\nG1 X#100 F120\nG0 X90\nM30",
      makeOpts({ dialect: "fanuc" }));
    expect(result.segments.map((segment) => segment.lineNumber)).toEqual([2]);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "VERIFICATION_INCOMPLETE", lineNumber: 3,
    }));
  });

  it.each(["G10 L2 P1 X10", "G68 X0 Y0 R30", "G31 Z-10 F50", "G92 X10"])(
    "stops a Haas mill program before an unmodeled coordinate change or probe block %s", (block) => {
      const result = parseProgram(`G21 G90\nG0 Z20\n${block}\nG0 X99\nM30`, makeOpts({ dialect: "haas" }));
      expect(result.segments.map((segment) => segment.lineNumber)).toEqual([2]);
      expect(result.diagnostics).toContainEqual(expect.objectContaining({
        code: "VERIFICATION_INCOMPLETE", lineNumber: 3,
      }));
    }
  );

  it("emits Pass 1 checks for missing feed/spindle, coolant left on, missing prog end, and undefined tool", () => {
    const src = [
      "G90 G21 G17 G54",
      "T9 M6",
      "G43 H9",
      "G0 X0 Y0 Z5",
      "M8",
      "G1 Z-2",
      "T1 M6",
    ].join("\n");

    const res = parseProgram(src, makeOpts({ dialect: "fanuc", machine: "mill" }));

    expect(
      res.diagnostics.some(
        (d) => d.code === "TOOL_NOT_DEFINED" && d.severity === "warning"
      )
    ).toBe(true);
    expect(
      res.diagnostics.some((d) => d.code === "PROCESS_MISSING_FEED")
    ).toBe(true);
    expect(
      res.diagnostics.some((d) => d.code === "PROCESS_MISSING_SPINDLE")
    ).toBe(true);
    expect(
      res.diagnostics.some(
        (d) => d.code === "COOLANT_LEFT_ON" && d.severity === "warning"
      )
    ).toBe(true);
    expect(
      res.diagnostics.some(
        (d) => d.code === "SYNTAX_MISSING_PROG_END" && d.severity === "warning"
      )
    ).toBe(true);
  });

  it("supports Siemens DIAMON/DIAMOF, LIMS=, CR= arcs, LinuxCNC G7/G8, Haas M88, Mazak M51, G90.1, and missing-M99 safety", () => {
    // Siemens lathe DIAMON/DIAMOF + LIMS= + CR=
    const siemensLathe = parseProgram(
      [
        "G90 G21 G18",
        "DIAMON",
        "LIMS=1500",
        "T3 D1",
        "G96 S250 M3",
        "G0 X20 Z0",
        "G3 X40 Z-10 CR=10 F200",
        "DIAMOF",
        "G1 X25 F200",
        "M30",
      ].join("\n"),
      makeOpts({ machine: "lathe", dialect: "siemens" })
    );
    expect(
      siemensLathe.diagnostics.some((d) => d.code === "OFFSET_LATHE_CSS_NO_CLAMP")
    ).toBe(false);
    // DIAMON X20 => radial x=10; CR=10 G3 to X40(r=20) Z-10 => center (x=10, z=-10)
    expect(siemensLathe.segments[0].end.x).toBeCloseTo(10, 4);
    expect(siemensLathe.segments[1].arcCenter?.x).toBeCloseTo(10, 4);
    expect(siemensLathe.segments[1].arcCenter?.z).toBeCloseTo(-10, 4);
    expect(siemensLathe.segments[1].spindleRpm).toBeLessThanOrEqual(1500);
    // DIAMOF X25 => radial x=25
    expect(siemensLathe.segments[2].end.x).toBeCloseTo(25, 4);

    // LinuxCNC G7 / G8 diameter/radius toggle
    const linuxLathe = parseProgram(
      [
        "G90 G21 G18 G94",
        "T3 M6",
        "S1200 M3",
        "G0 X40 Z0",
        "G8",
        "G1 X30 F200",
        "G7",
        "G1 X40 F200",
        "M2",
      ].join("\n"),
      makeOpts({ machine: "lathe", dialect: "linuxcnc" })
    );
    expect(linuxLathe.segments[0].end.x).toBeCloseTo(20, 4);
    expect(linuxLathe.segments[1].end.x).toBeCloseTo(30, 4);
    expect(linuxLathe.segments[2].end.x).toBeCloseTo(20, 4);

    // Haas M88 and Mazak M51 TSC coolant
    const haasTsc = parseProgram(
      "G90 G21 G17\nT1 M6 G43 H1\nS3000 M3 M88\nG0 X0 Y0 Z5\nG1 Z-2 F200\nM9\nM30",
      makeOpts({ dialect: "haas", machine: "mill" })
    );
    expect(haasTsc.segments[1].coolant).toBe("tsc");

    const mazakTsc = parseProgram(
      "G90 G21 G17\nT1 M6 G43 H1\nS3000 M3 M51\nG0 X0 Y0 Z5\nG1 Z-2 F200\nM9\nM30",
      makeOpts({ dialect: "mazak", machine: "mill" })
    );
    expect(mazakTsc.segments[1].coolant).toBe("tsc");

    // G90.1 absolute IJK and missing M99 safety
    const absIjkAndMissingM99 = parseProgram(
      [
        "G90 G21 G17 G90.1",
        "T1 M6 G43 H1",
        "S2000 M3",
        "G0 X10 Y0 Z0",
        "G3 X0 Y10 I0 J0 F300",
        "M98 P1000",
        "M30",
        "O1000",
        "G1 X5 F300",
      ].join("\n"),
      makeOpts({ dialect: "fanuc", machine: "mill" })
    );
    expect(absIjkAndMissingM99.segments[1].arcCenter).toEqual({
      x: 0,
      y: 0,
      z: 0,
    });
    expect(absIjkAndMissingM99.segments[2].end.x).toBeCloseTo(5, 4);
    expect(
      absIjkAndMissingM99.diagnostics.some(
        (d) => d.code === "SYNTAX_MISSING_M99"
      )
    ).toBe(true);
  });
});
