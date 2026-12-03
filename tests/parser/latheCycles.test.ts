import { describe, expect, it } from "vitest";
import { parseProgram } from "../../src/engine/parser/interpreter";
import type {
  DialectId,
  MotionSegment,
  ParseOptions,
  StockConfig,
  ToolDef,
  WorkOffsetTable,
} from "../../src/engine/types";

function makeWorkOffsets(): WorkOffsetTable {
  return {
    G54: { x: 0, y: 0, z: 0 },
    G55: { x: 5, y: 0, z: -2 },
    G56: { x: 0, y: 0, z: 0 },
    G57: { x: 0, y: 0, z: 0 },
    G58: { x: 0, y: 0, z: 0 },
    G59: { x: 0, y: 0, z: 0 },
  };
}

function makeLatheStock(displayUnits: "mm" | "in" = "mm"): StockConfig {
  return {
    shape: "cylinder",
    width: 60,
    depth: 60,
    height: 120,
    diameter: 60,
    length: 120,
    innerDiameter: 0,
    material: "steel4140",
    datumPreset: "lathe_front_face",
    displayUnits,
  };
}

function makeLatheTools(): Record<number, ToolDef> {
  return {
    1: {
      id: 1,
      name: "CNMG_ROUGH",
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
    2: {
      id: 2,
      name: "VNMG_FINISH",
      type: "lathe_od_turn",
      diameter: 12,
      cornerRadius: 0.4,
      fluteLength: 20,
      stickout: 45,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
      isoQuadrant: 3,
    },
    3: {
      id: 3,
      name: "GROOVE_3MM",
      type: "lathe_groove",
      diameter: 3,
      cornerRadius: 0.2,
      fluteLength: 15,
      stickout: 40,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
      grooveWidth: 3,
    },
    4: {
      id: 4,
      name: "THREAD_60",
      type: "lathe_thread",
      diameter: 12,
      cornerRadius: 0.1,
      fluteLength: 15,
      stickout: 40,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
    },
    5: {
      id: 5,
      name: "DRILL_10",
      type: "lathe_drill",
      diameter: 10,
      cornerRadius: 0,
      fluteLength: 50,
      stickout: 70,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
    },
  };
}

describe("Haas G73 irregular-path roughing", () => {
  it("translates the profile across passes and returns to the next shifted start", () => {
    const result = parseProgram(
      "G21 G18 G99\nT0101\nG97 S1000 M3\nG00 X64 Z8\nG73 P10 Q30 I3 K6 U2 W1 D3 F0.12\nN10 G00 X48 Z2\nN20 G01 Z-8 F0.3 S200 T0202\nN30 X52 Z-12\nG70 P10 Q30\nM30",
      makeOpts("haas")
    );
    const rough = result.segments.filter((segment) => segment.cycleTag === "G73");
    expect(rough.filter((segment) => segment.type === "linear").map((segment) =>
      [segment.end.x, segment.end.z, segment.feedMmPerMin, segment.spindleRpm, segment.toolNumber]
    )).toEqual([
      [28, -1, 120, 1000, 1], [30, -5, 120, 1000, 1],
      [26.5, -4, 120, 1000, 1], [28.5, -8, 120, 1000, 1],
      [25, -7, 120, 1000, 1], [27, -11, 120, 1000, 1],
    ]);
    expect(rough.filter((segment) => segment.type === "rapid").map((segment) =>
      [segment.end.x, segment.end.z]
    )).toEqual([[28, 9], [34.5, 12], [26.5, 6], [33, 9], [25, 3], [32, 8]]);
    expect(result.segments.some((s) => s.cycleTag === "G70")).toBe(true);
    expect(result.segments.some((s) => !s.cycleTag && s.lineNumber >= 6)).toBe(false);
  });

  it("uses the finish allowance for a one-pass G73 and translates an arc center with the path", () => {
    const result = parseProgram(
      "G21 G18 G98\nT0101\nG97 S1000 M3\nG00 X60 Z6\nG73 P10 Q20 I3 K6 U2 W1 D1 F120\nN10 G00 X40 Z0\nN20 G02 X44 Z-2 R2\nM30",
      makeOpts("haas")
    );
    const arc = result.segments.find((s) => s.cycleTag === "G73" && s.type === "cw_arc");
    expect(arc?.start).toMatchObject({ x: 21, z: 1 });
    expect(arc?.end).toMatchObject({ x: 23, z: -1 });
    expect(arc?.arcRadius).toBeCloseTo(2);
    expect(Math.hypot(arc!.start.x - arc!.arcCenter!.x, arc!.start.z - arc!.arcCenter!.z)).toBeCloseTo(2);
  });

  it.each(["D2.5", "D2.0", "D0", "D2 G41"])("stops an unverified G73 block with %s before profile execution", (passes) => {
    const result = parseProgram(
      `G21 G18 G98\nT0101\nG97 S1000 M3\nG00 X60 Z6\nG73 P10 Q20 I3 K6 U2 W1 ${passes} F120\nN10 G00 X40 Z0\nN20 G01 Z-10\nG00 X90\nM30`,
      makeOpts("haas")
    );
    expect(result.segments.map((segment) => segment.lineNumber)).toEqual([4]);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      lineNumber: 5, code: "VERIFICATION_INCOMPLETE",
    }));
  });
});

describe("Haas main-spindle axial cycles", () => {
  const setup = "G21 G18\nT0505\nG97 S600 M3\nG00 X0 Z10\n";

  it("uses the R plane in both lathe feed modes and cancels at G80", () => {
    const result = parseProgram(`${setup}G98 G81 R2 Z-8 F120\nG99 Z-12 F0.2\nG80\nG0 Z10\nM30`, makeOpts("haas"));
    const cycle = result.segments.filter((s) => s.cycleTag === "G81");
    expect(cycle.map((s) => [s.type, s.end.z])).toEqual([
      ["rapid", 2], ["linear", -8], ["rapid", 2], ["linear", -12], ["rapid", 2],
    ]);
    expect(cycle.filter((s) => s.type === "linear").map((s) => s.feedMmPerMin)).toEqual([120, 120]);
  });

  it("models G83 decreasing pecks, clearance and bottom dwell", () => {
    const result = parseProgram(`${setup}G99 G83 R2 Z-7 I4 J1 K2 P2 F0.2\nG80\nM30`,
      makeOpts("haas", { haasCycleDeltaMm: 1, haasRetractAboveRMm: 2 }));
    const cycle = result.segments.filter((s) => s.cycleTag === "G83");
    expect(cycle.map((s) => [s.type, s.end.z])).toEqual([
      ["rapid", 2], ["linear", -2], ["rapid", 4], ["rapid", -1],
      ["linear", -5], ["rapid", 4], ["rapid", -4], ["linear", -7], ["dwell", -7], ["rapid", 2],
    ]);
    expect(cycle.at(-2)?.durationSec).toBe(2);
  });

  it.each([[84, "cw", "ccw"], [184, "ccw", "cw"]] as const)(
    "starts G%s automatically and synchronizes both legs",
    (code, inDirection, outDirection) => {
      const result = parseProgram(`${setup.replace(" M3", "")}G99 G${code} R2 Z-8 F1.25\nG80\nM30`, makeOpts("haas"));
      expect(result.segments.filter((s) => s.cycleTag === `G${code}` && s.type === "linear")
        .map((s) => [s.end.z, s.spindleState, s.feedMmPerMin, s.threadPitchMm]))
        .toEqual([[-8, inDirection, 750, 1.25], [2, outDirection, 750, 1.25]]);
    }
  );

  it.each([[82, "rapid", true], [85, "linear", false], [86, "rapid", false], [89, "linear", true]] as const)(
    "uses the Haas G%s retract and dwell behavior", (code, retract, dwell) => {
      const result = parseProgram(`${setup}G98 G${code} Z-6 R2 F120${dwell ? " P1.5" : ""}\nG80\nM30`, makeOpts("haas"));
      const cycle = result.segments.filter((s) => s.cycleTag === `G${code}`);
      expect(cycle.at(-1)).toMatchObject({ type: retract, end: { z: 2 }, spindleState: code === 86 ? "off" : "cw" });
      expect(cycle.find((s) => s.type === "dwell")?.durationSec).toBe(dwell ? 1.5 : undefined);
    }
  );

  it.each(["G81 X6 R2 Z-8 F120", "G83 C90 R2 Z-8 Q2 F120", "G84 R2 Z-8 Q2 F120"])(
    "marks out-of-model axial form %s incomplete", (unsupported) => {
      const result = parseProgram(`${setup}${unsupported}\nG00 X70\nM30`, makeOpts("haas"));
      expect(result.segments.map((s) => s.lineNumber)).toEqual([4]);
      expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: "VERIFICATION_INCOMPLETE", lineNumber: 5 }));
    }
  );
});

function makeOpts(
  dialect: DialectId = "fanuc",
  overrides: Partial<ParseOptions> = {}
): ParseOptions {
  return {
    machine: "lathe",
    haasCycleDeltaMm: overrides.haasCycleDeltaMm,
    haasRetractAboveRMm: overrides.haasRetractAboveRMm,
    dialect,
    stock: overrides.stock ?? makeLatheStock(),
    workOffsets: overrides.workOffsets ?? makeWorkOffsets(),
    tools: overrides.tools ?? makeLatheTools(),
    cutterCompMode: overrides.cutterCompMode ?? "control",
    latheTurret: overrides.latheTurret ?? "rear",
  };
}

function getCycleSegs(segments: MotionSegment[], tag: string): MotionSegment[] {
  return segments.filter((s) => s.cycleTag === tag);
}

describe("lathe canned cycles", () => {
  describe("System A single-pass cycles (G90, G92, G94)", () => {
    it("executes modal G90 OD turning box cycle with radial R taper and cancels on G0", () => {
      const src = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X54 Z2",
        "G90 X48 Z-30 R-3 F0.25",
        "X42",
        "G0 X60 Z5",
        "M30",
      ].join("\n");

      const res = parseProgram(src, makeOpts("fanuc"));
      expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

      const g90Segs = getCycleSegs(res.segments, "G90");
      // 2 passes * 4 moves = 8 segments
      expect(g90Segs).toHaveLength(8);

      // Pass 1: X48 (r=24) with radial R=-3 => starts cut at r=21, feeds to (r=24, z=-30)
      expect(g90Segs[0].type).toBe("rapid");
      expect(g90Segs[0].end.x).toBeCloseTo(21, 4);
      expect(g90Segs[0].end.z).toBeCloseTo(2, 4);

      expect(g90Segs[1].type).toBe("linear");
      expect(g90Segs[1].end.x).toBeCloseTo(24, 4);
      expect(g90Segs[1].end.z).toBeCloseTo(-30, 4);

      expect(g90Segs[2].type).toBe("linear");
      expect(g90Segs[2].end.x).toBeCloseTo(27, 4); // back to startX=27 (Ø54)
      expect(g90Segs[2].end.z).toBeCloseTo(-30, 4);

      expect(g90Segs[3].type).toBe("rapid");
      expect(g90Segs[3].end.x).toBeCloseTo(27, 4);
      expect(g90Segs[3].end.z).toBeCloseTo(2, 4);

      // Pass 2 (modal X42 -> r=21, keeps R=-3 => starts cut at r=18, feeds to r=21)
      expect(g90Segs[4].end.x).toBeCloseTo(18, 4);
      expect(g90Segs[5].end.x).toBeCloseTo(21, 4);
      expect(g90Segs[5].end.z).toBeCloseTo(-30, 4);

      // Feed-only line inside modal G90 updates feed without adding an extra cut pass
      const feedOnlyRes = parseProgram(
        [
          "G21 G18 G99",
          "T0101",
          "G97 S1200 M3",
          "G0 X54 Z2",
          "G90 X48 Z-30 F0.25",
          "F0.15",
          "X42",
          "G0 X60 Z5",
          "M30",
        ].join("\n"),
        makeOpts("fanuc")
      );
      expect(getCycleSegs(feedOnlyRes.segments, "G90")).toHaveLength(8);
      expect(getCycleSegs(feedOnlyRes.segments, "G90")[5].feedMmPerMin).toBeCloseTo(
        0.15 * 1200,
        2
      );

      // Last segment is G0 X60 Z5 (cancelled G90)
      const lastSeg = res.segments[res.segments.length - 1];
      expect(lastSeg.cycleTag).toBeUndefined();
      expect(lastSeg.type).toBe("rapid");
      expect(lastSeg.end.x).toBeCloseTo(30, 4);
      expect(lastSeg.end.z).toBeCloseTo(5, 4);
    });

    it("executes G92 single-pass threading cycle and attaches threadPitchMm", () => {
      const src = [
        "G21 G18 G99",
        "T0404",
        "G97 S800 M3",
        "G0 X32 Z3",
        "G92 X29.2 Z-25 F1.5",
        "X28.6",
        "G0 X50 Z5",
        "M30",
      ].join("\n");

      const res = parseProgram(src, makeOpts("haas"));
      expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

      const g92Segs = getCycleSegs(res.segments, "G92");
      expect(g92Segs).toHaveLength(8);

      // Threading cut segments are index 1 and 5
      expect(g92Segs[1].type).toBe("linear");
      expect(g92Segs[1].end.x).toBeCloseTo(14.6, 4);
      expect(g92Segs[1].end.z).toBeCloseTo(-25, 4);
      expect(g92Segs[1].threadPitchMm).toBeCloseTo(1.5, 4);
      expect(g92Segs[1].feedMmPerMin).toBeCloseTo(1.5 * 800, 2);

      // Retract out in X is rapid
      expect(g92Segs[2].type).toBe("rapid");
      expect(g92Segs[2].end.x).toBeCloseTo(16, 4);

      expect(g92Segs[5].type).toBe("linear");
      expect(g92Segs[5].end.x).toBeCloseTo(14.3, 4);
      expect(g92Segs[5].threadPitchMm).toBeCloseTo(1.5, 4);
    });

    it("executes G94 facing box cycle (including G20 inch scaling) and does not hijack LinuxCNC G90/G94", () => {
      const src = [
        "G20 G18 G99",
        "T0101",
        "G97 S1000 M3",
        "G0 X2.2 Z0.2",
        "G94 X0 Z-0.05 F0.01",
        "Z-0.1",
        "G0 X2.5 Z0.5",
        "M30",
      ].join("\n");

      const res = parseProgram(src, makeOpts("mazak"));
      const g94Segs = getCycleSegs(res.segments, "G94");
      expect(g94Segs).toHaveLength(8);

      // Rapid Z to -0.05 in (-1.27 mm), feed X to 0, feed Z to 0.2 in (5.08 mm), rapid X to 2.2 in (r=27.94 mm)
      expect(g94Segs[0].type).toBe("rapid");
      expect(g94Segs[0].end.z).toBeCloseTo(-1.27, 3);
      expect(g94Segs[1].type).toBe("linear");
      expect(g94Segs[1].end.x).toBeCloseTo(0, 4);
      expect(g94Segs[2].type).toBe("linear");
      expect(g94Segs[2].end.z).toBeCloseTo(5.08, 3);
      expect(g94Segs[3].type).toBe("rapid");
      expect(g94Segs[3].end.x).toBeCloseTo(27.94, 3);

      // LinuxCNC G90/G94 are modal distance/feed modes, NOT System A turning/facing cycles
      const linuxSrc = [
        "G90 G21 G18 G94",
        "T1 M6",
        "S1000 M3",
        "G0 X40 Z2",
        "G1 X30 Z-10 F200",
        "M2",
      ].join("\n");
      const linuxRes = parseProgram(linuxSrc, makeOpts("linuxcnc"));
      expect(getCycleSegs(linuxRes.segments, "G90")).toHaveLength(0);
      expect(getCycleSegs(linuxRes.segments, "G94")).toHaveLength(0);
      expect(linuxRes.segments).toHaveLength(2);
    });
  });

  describe("G71 Type I & G70 finishing (Fanuc 2-block, Haas 1-block, LinuxCNC Q#)", () => {
    it("executes Fanuc 2-block G71 Type I roughing + G70 finishing without running N(P)..N(Q) twice", () => {
      const src = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X54 Z2",
        "G71 U2.0 R1.0",
        "G71 P100 Q200 U0.5 W0.1 F0.25",
        "N100 G0 X20",
        "G1 Z-15 F0.15",
        "X36 Z-25",
        "N200 X50",
        "T0202",
        "G97 S1800 M3",
        "G0 X54 Z2",
        "G70 P100 Q200",
        "M30",
      ].join("\n");

      const res = parseProgram(src, makeOpts("fanuc"));
      expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

      const roughSegs = getCycleSegs(res.segments, "G71");
      const finishSegs = getCycleSegs(res.segments, "G70");
      expect(roughSegs.length).toBeGreaterThan(8);
      expect(finishSegs.length).toBeGreaterThanOrEqual(4);

      // Roughing respects radial allowance U0.5 (0.25 mm radial) => never cuts below r = 10.25
      const minRoughX = Math.min(...roughSegs.map((s) => Math.min(s.start.x, s.end.x)));
      expect(minRoughX).toBeGreaterThanOrEqual(10.25 - 1e-3);

      // Roughing respects axial allowance W0.1 on Z-15 shoulder => doesn't overshoot past Z-24.9
      const roughLinearZ = roughSegs
        .filter((s) => s.type === "linear" && Math.abs(s.start.x - s.end.x) < 1e-4)
        .map((s) => s.end.z);
      expect(Math.min(...roughLinearZ)).toBeGreaterThanOrEqual(-25 + 0.1 - 1e-3);

      // Finish pass (G70) reaches exact contour X20 (r=10), Z-15, X36 (r=18) Z-25, X50 (r=25)
      const finishMinX = Math.min(...finishSegs.map((s) => Math.min(s.start.x, s.end.x)));
      expect(finishMinX).toBeCloseTo(10, 3);
      expect(finishSegs.some((s) => Math.abs(s.end.x - 18) < 1e-3 && Math.abs(s.end.z + 25) < 1e-3)).toBe(true);

      // N100..N200 must NOT have executed raw (untagged) between T0101 rough and T0202 finish
      const untaggedAfterRough = res.segments.filter(
        (s) => !s.cycleTag && s.toolNumber === 1 && s.type === "linear"
      );
      expect(untaggedAfterRough).toHaveLength(0);
    });

    it("executes Haas 1-block G71 Type I with G2/G3 arc in contour and G70 finish", () => {
      const src = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X44 Z2",
        "G71 P10 Q20 U0.4 W0.1 D2.0 F0.2",
        "N10 G0 X20",
        "G1 Z-10 F0.12",
        "G3 X30 Z-15 R5",
        "N20 G1 X40",
        "G70 P10 Q20",
        "M30",
      ].join("\n");

      const res = parseProgram(src, makeOpts("haas"));
      expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

      const g71Segs = getCycleSegs(res.segments, "G71");
      const g70Segs = getCycleSegs(res.segments, "G70");
      expect(g71Segs.length).toBeGreaterThan(6);
      expect(g70Segs.some((s) => s.type === "ccw_arc")).toBe(true);

      const minRoughX = Math.min(...g71Segs.map((s) => Math.min(s.start.x, s.end.x)));
      expect(minRoughX).toBeGreaterThanOrEqual(10.2 - 1e-3);
      const minFinishX = Math.min(...g70Segs.map((s) => Math.min(s.start.x, s.end.x)));
      expect(minFinishX).toBeCloseTo(10, 3);
    });

    it("supports LinuxCNC G71 Q# and G70 Q# referencing an O### sub profile", () => {
      const src = [
        "O100 sub",
        "G0 X20 Z0",
        "G1 Z-15 F150",
        "G1 X36 Z-25",
        "O100 endsub",
        "G90 G21 G18 G94",
        "T1 M6",
        "S1200 M3",
        "G0 X44 Z2",
        "G71 Q100 D2.0 U0.4 W0.1 F200",
        "G70 Q100",
        "M2",
      ].join("\n");

      const res = parseProgram(src, makeOpts("linuxcnc"));
      expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

      const g71Segs = getCycleSegs(res.segments, "G71");
      const g70Segs = getCycleSegs(res.segments, "G70");
      expect(g71Segs.length).toBeGreaterThan(4);
      expect(g70Segs.length).toBeGreaterThanOrEqual(3);
      expect(Math.min(...g70Segs.map((s) => Math.min(s.start.x, s.end.x)))).toBeCloseTo(10, 3);
    });
  });

  describe("Review Focus #5: G71 Type II non-monotonic pocket/valley roughing", () => {
    it("clears non-monotonic valley (Ø40 -> Ø26 -> Ø36) without any horizontal pass crossing into rising 26 -> 36 mm wall", () => {
      const src = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X44 Z2",
        "G71 U1.5 R0.5",
        "G71 P100 Q200 U0.4 W0.1 F0.2",
        "N100 G0 X40 Z0",
        "G1 X26 Z-20",
        "N200 G1 X36 Z-30",
        "M30",
      ].join("\n");

      const res = parseProgram(src, makeOpts("fanuc"));
      expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

      const g71Segs = getCycleSegs(res.segments, "G71");
      expect(g71Segs.length).toBeGreaterThan(8);

      // Helper: for any Z in [-30, -20], the rising wall radius is r_wall(z) = 13 + 5 * (-z - 20) / 10
      const risingWallRadiusAtZ = (z: number) => 13 + 5 * ((-z - 20) / 10);

      // Every horizontal roughing pass (constant X, feeding in -Z) inside the valley
      // MUST stop strictly outside the rising wall + radial allowance (r >= r_wall(z) + 0.2)!
      const horizontalPasses = g71Segs.filter(
        (s) =>
          s.type === "linear" &&
          Math.abs(s.start.x - s.end.x) < 1e-4 &&
          s.end.z < s.start.z - 0.1
      );
      expect(horizontalPasses.length).toBeGreaterThanOrEqual(3);

      for (const pass of horizontalPasses) {
        const r = pass.end.x;
        // Check end Z (the deepest point toward -30 of this horizontal pass)
        if (pass.end.z <= -20 && pass.end.z >= -30 && r < 18.2) {
          const wallR = risingWallRadiusAtZ(pass.end.z);
          expect(r).toBeGreaterThanOrEqual(wallR + 0.2 - 1e-3);
        }
        // Check that no pass with r < 18 reaches Z = -30
        if (r < 18) {
          expect(pass.end.z).toBeGreaterThan(-30);
        }
      }

      // Also verify passes actually descend into the pocket below Ø36 (r < 18) down toward Ø26 (r ~ 13.2)
      const pocketPasses = horizontalPasses.filter((p) => p.end.x < 17.5);
      expect(pocketPasses.length).toBeGreaterThanOrEqual(2);
      const minPocketR = Math.min(...pocketPasses.map((p) => p.end.x));
      expect(minPocketR).toBeLessThan(15);
      expect(minPocketR).toBeGreaterThanOrEqual(13.2 - 1e-3);
    });

    it("also handles Haas 1-block G71 Type II starting right on rim diameter (X40 Z2)", () => {
      const src = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X40 Z2",
        "G71 P100 Q200 U0.4 W0.1 D1.5 F0.2",
        "N100 G0 X40 Z0",
        "G1 X26 Z-20",
        "N200 G1 X36 Z-30",
        "M30",
      ].join("\n");

      const res = parseProgram(src, makeOpts("haas"));
      expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

      const g71Segs = getCycleSegs(res.segments, "G71");
      const horizontalPasses = g71Segs.filter(
        (s) =>
          s.type === "linear" &&
          Math.abs(s.start.x - s.end.x) < 1e-4 &&
          s.end.z < s.start.z - 0.1
      );
      expect(horizontalPasses.length).toBeGreaterThanOrEqual(3);

      for (const pass of horizontalPasses) {
        if (pass.end.x < 18 && pass.end.z <= -20 && pass.end.z >= -30) {
          const wallR = 13 + 5 * ((-pass.end.z - 20) / 10);
          expect(pass.end.x).toBeGreaterThanOrEqual(wallR + 0.2 - 1e-3);
        }
      }
    });

    it("clears multi-pocket Type II contours and supports ID boring G71", () => {
      const multiPocketSrc = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X42 Z2",
        "G71 U2.0 R0.5",
        "G71 P100 Q200 U0.4 W0.1 F0.2",
        "N100 G0 X40 Z0",
        "G1 X28 Z-10",
        "G1 X36 Z-18",
        "G1 X24 Z-28",
        "N200 G1 X40 Z-36",
        "M30",
      ].join("\n");

      const mpRes = parseProgram(multiPocketSrc, makeOpts("fanuc"));
      expect(mpRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
      const mpSegs = getCycleSegs(mpRes.segments, "G71");
      // At r=15 (Ø30), both pockets (< Ø36 bridge) should be cleared as separate passes
      const passesAtR15 = mpSegs.filter(
        (s) =>
          s.type === "linear" &&
          Math.abs(s.start.x - 15) < 0.05 &&
          Math.abs(s.end.x - 15) < 0.05 &&
          s.end.z < s.start.z - 0.1
      );
      expect(passesAtR15.length).toBeGreaterThanOrEqual(2);
      // Neither pass at r=15 may cross the Ø36 bridge around Z=-18
      expect(passesAtR15.some((p) => p.end.z > -18 && p.start.z > -18)).toBe(true);
      expect(passesAtR15.some((p) => p.start.z < -18 && p.end.z < -18)).toBe(true);

      // ID boring G71
      const idSrc = [
        "G21 G18 G99",
        "T0101",
        "G97 S1000 M3",
        "G0 X16 Z2",
        "G71 P100 Q200 U-0.4 W0.1 D1.5 F0.15",
        "N100 G0 X30",
        "G1 Z-15",
        "N200 X20 Z-25",
        "M30",
      ].join("\n");
      const idRes = parseProgram(idSrc, makeOpts("haas"));
      expect(idRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
      const idSegs = getCycleSegs(idRes.segments, "G71");
      const maxIdX = Math.max(...idSegs.map((s) => Math.max(s.start.x, s.end.x)));
      expect(maxIdX).toBeLessThanOrEqual(15 - 0.2 + 1e-3);
    });

    it("roughs Z=2..0 cleanly without phantom diagonal when startPos differs from N(P) in both X and Z (and skips comments between 2-block G71)", () => {
      const src = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X50 Z2",
        "G71 U2.0 R0.5",
        "(SECOND BLOCK COMMENT)",
        "G71 P100 Q200 U0.4 W0.1 F0.2",
        "N100 G0 X40 Z0",
        "G1 X26 Z-20",
        "N200 G1 X36 Z-30",
        "M30",
      ].join("\n");

      const res = parseProgram(src, makeOpts("fanuc"));
      expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

      const g71Segs = getCycleSegs(res.segments, "G71");
      // Roughing passes at r=23 and r=21 (above Ø40 rim) must cut all the way across Z=2..0
      const topPasses = g71Segs.filter(
        (s) =>
          s.type === "linear" &&
          Math.abs(s.start.x - s.end.x) < 1e-4 &&
          s.end.x > 20.5 &&
          s.start.z >= 1.9 &&
          s.end.z <= -29
      );
      expect(topPasses.length).toBeGreaterThanOrEqual(2);

      // Semi-finish must NOT emit a diagonal linear cut from startPos (25, 2) to N100 (20.2, 0)
      const phantomDiag = g71Segs.find(
        (s) =>
          s.type === "linear" &&
          Math.abs(s.start.x - 25) < 0.1 &&
          Math.abs(s.start.z - 2) < 0.1 &&
          Math.abs(s.end.x - 20.2) < 0.1 &&
          Math.abs(s.end.z - 0) < 0.1
      );
      expect(phantomDiag).toBeUndefined();
    });
  });

  describe("G72 face roughing, G74 peck drilling, G75 grooving, G76 threading", () => {
    it("executes Fanuc 2-block and Haas 1-block G72 face roughing", () => {
      const fanucSrc = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X54 Z2",
        "G72 W1.5 R0.5",
        "G72 P100 Q200 U0.4 W0.2 F0.2",
        "N100 G0 Z-10",
        "G1 X40",
        "Z-4",
        "N200 X20",
        "M30",
      ].join("\n");

      const fanucRes = parseProgram(fanucSrc, makeOpts("fanuc"));
      expect(fanucRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
      const g72Fanuc = getCycleSegs(fanucRes.segments, "G72");
      expect(g72Fanuc.length).toBeGreaterThan(6);
      // Respects W0.2 axial allowance: face cuts do not go past Z = -9.8
      const minZ = Math.min(...g72Fanuc.map((s) => Math.min(s.start.z, s.end.z)));
      expect(minZ).toBeGreaterThanOrEqual(-10 + 0.2 - 1e-3);

      const haasSrc = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X54 Z2",
        "G72 P100 Q200 U0.4 W0.2 D1.5 F0.2",
        "N100 G0 Z-8",
        "G1 X20",
        "N200 Z0",
        "M30",
      ].join("\n");

      const haasRes = parseProgram(haasSrc, makeOpts("haas"));
      expect(haasRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
      expect(getCycleSegs(haasRes.segments, "G72").length).toBeGreaterThan(6);

      // Non-monotonic G72 face pocket (X50 Z0 -> X36 Z-8 -> X24 Z-2): retract must clear safeClearZ=2.5 before rapid in X
      const pocketFaceSrc = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X54 Z2",
        "G72 W1.5 R0.5",
        "G72 P100 Q200 U0.4 W0.2 F0.2",
        "N100 G0 X50 Z0",
        "G1 X36 Z-8",
        "N200 G1 X24 Z-2",
        "M30",
      ].join("\n");

      const pfRes = parseProgram(pocketFaceSrc, makeOpts("fanuc"));
      expect(pfRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
      const pfSegs = getCycleSegs(pfRes.segments, "G72");
      // Pocket passes below Z=-2 (levelZ < -2) must retract to safeClearZ (2.5) before any X rapid across shoulders
      const unsafeXRapids = pfSegs.filter(
        (s) =>
          s.type === "rapid" &&
          Math.abs(s.start.x - s.end.x) > 0.5 &&
          s.start.z < 0 &&
          s.end.z < 0
      );
      expect(unsafeXRapids).toHaveLength(0);
      expect(pfSegs.some((s) => s.type === "rapid" && Math.abs(s.end.z - 2.5) < 1e-3)).toBe(true);
    });

    it("executes G74 Z-axis peck drilling at X0 (Fanuc 2-block and Haas 1-block)", () => {
      const fanucSrc = [
        "G21 G18 G99",
        "T0505",
        "G97 S900 M3",
        "G0 X0 Z3",
        "G74 R1.0",
        "G74 Z-25 Q5000 F0.12",
        "M30",
      ].join("\n");

      const fanucRes = parseProgram(fanucSrc, makeOpts("fanuc"));
      expect(fanucRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
      const g74Fanuc = getCycleSegs(fanucRes.segments, "G74");
      // 28 mm total stroke / 5 mm peck => 6 pecks, each with plunge + retract
      const cutPecks = g74Fanuc.filter((s) => s.type === "linear" && s.end.z < s.start.z);
      expect(cutPecks).toHaveLength(6);
      expect(cutPecks[0].end.z).toBeCloseTo(-2, 3);
      expect(cutPecks[5].end.z).toBeCloseTo(-25, 3);
      expect(g74Fanuc[g74Fanuc.length - 1].end.z).toBeCloseTo(3, 3);

      const haasSrc = [
        "G21 G18 G99",
        "T0505",
        "G97 S900 M3",
        "G0 X0 Z2",
        "G74 Z-20 K5.0 D1.0 F0.12",
        "M30",
      ].join("\n");

      const haasRes = parseProgram(haasSrc, makeOpts("haas"));
      expect(haasRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
      const g74Haas = getCycleSegs(haasRes.segments, "G74");
      const haasPecks = g74Haas.filter((s) => s.type === "linear" && s.end.z < s.start.z);
      expect(haasPecks.length).toBeGreaterThanOrEqual(4);
      expect(haasPecks[haasPecks.length - 1].end.z).toBeCloseTo(-20, 3);
    });

    it("executes G75 OD radial grooving with radial peck and axial stepover", () => {
      const fanucSrc = [
        "G21 G18 G99",
        "T0303",
        "G97 S600 M3",
        "G0 X42 Z-15",
        "G75 R0.5",
        "G75 X30 Z-21 P2000 Q3000 F0.08",
        "M30",
      ].join("\n");

      const res = parseProgram(fanucSrc, makeOpts("fanuc"));
      expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

      const g75Segs = getCycleSegs(res.segments, "G75");
      expect(g75Segs.length).toBeGreaterThan(10);

      // Axial stations: Z=-15, Z=-18, Z=-21; groove bottom radius r = 15 (Ø30)
      const bottomPlunges = g75Segs.filter(
        (s) => s.type === "linear" && Math.abs(s.end.x - 15) < 1e-3
      );
      expect(bottomPlunges.map((s) => s.end.z)).toEqual([-15, -18, -21]);
      expect(g75Segs[g75Segs.length - 1].end.x).toBeCloseTo(21, 3);
      expect(g75Segs[g75Segs.length - 1].end.z).toBeCloseTo(-15, 3);
    });

    it("executes both 2-block Fanuc and 1-block Haas G76 multi-pass threading with threadPitchMm", () => {
      const fanucSrc = [
        "G21 G18 G99",
        "T0404",
        "G97 S800 M3",
        "G0 X32 Z3",
        "G76 P020060 Q100 R0.05",
        "G76 X28.05 Z-25 R0 P975 Q350 F1.5",
        "M30",
      ].join("\n");

      const fanucRes = parseProgram(fanucSrc, makeOpts("fanuc"));
      expect(fanucRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

      const g76Fanuc = getCycleSegs(fanucRes.segments, "G76");
      const threadCuts = g76Fanuc.filter((s) => s.type === "linear");
      expect(threadCuts.length).toBeGreaterThanOrEqual(5);
      for (const cut of threadCuts) {
        expect(cut.threadPitchMm).toBeCloseTo(1.5, 4);
        expect(cut.end.z).toBeCloseTo(-25, 4);
      }
      // Progressively deeper passes down to final radius X28.05/2 = 14.025
      expect(threadCuts[0].end.x).toBeGreaterThan(threadCuts[threadCuts.length - 1].end.x);
      expect(threadCuts[threadCuts.length - 1].end.x).toBeCloseTo(14.025, 4);

      const haasSrc = [
        "G21 G18 G99",
        "T0404",
        "G97 S800 M3",
        "G0 X32 Z3",
        "G76 X28.05 Z-25 K0.975 D0.35 A60 F1.5",
        "M30",
      ].join("\n");

      const haasRes = parseProgram(haasSrc, makeOpts("haas"));
      expect(haasRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
      const g76Haas = getCycleSegs(haasRes.segments, "G76");
      const haasCuts = g76Haas.filter((s) => s.type === "linear");
      expect(haasCuts.length).toBeGreaterThanOrEqual(4);
      for (const cut of haasCuts) {
        expect(cut.threadPitchMm).toBeCloseTo(1.5, 4);
      }
      expect(haasCuts[haasCuts.length - 1].end.x).toBeCloseTo(14.025, 4);
    });

    it("emits SYNTAX_INVALID_CYCLE when G71/G70 P/Q bounds are missing", () => {
      const src = [
        "G21 G18 G99",
        "T0101",
        "G97 S1200 M3",
        "G0 X50 Z2",
        "G71 U2 R1",
        "G71 P100 Q999 U0.5 W0.1 F0.2",
        "N100 G0 X20",
        "M30",
      ].join("\n");

      const res = parseProgram(src, makeOpts("fanuc"));
      expect(
        res.diagnostics.some(
          (d) => d.code === "SYNTAX_INVALID_CYCLE" && d.severity === "error"
        )
      ).toBe(true);
    });
  });
});
