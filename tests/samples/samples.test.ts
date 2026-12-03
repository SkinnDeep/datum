import { describe, expect, it } from "vitest";
import { runSimulation } from "../../src/engine/stock/simulate";
import { SAMPLE_PROGRAMS, type SampleProgram } from "../../src/samples/programs";

const EXPECTED_IDS = [
  "haas-mill-bracket",
  "haas-mill-crashes",
  "fanuc-lathe-shaft",
  "fanuc-lathe-crashes",
  "siemens-mill-plate",
];

function getSample(id: string): SampleProgram {
  const found = SAMPLE_PROGRAMS.find((p) => p.id === id);
  if (!found) {
    throw new Error(`Missing curated sample program "${id}"`);
  }
  return found;
}

describe("Curated Sample Programs", () => {
  it("exports all 5 curated programs with complete setup metadata", () => {
    expect(SAMPLE_PROGRAMS).toHaveLength(5);
    expect(SAMPLE_PROGRAMS.map((p) => p.id)).toEqual(EXPECTED_IDS);

    for (const p of SAMPLE_PROGRAMS) {
      expect(p.title.trim().length).toBeGreaterThan(0);
      expect(p.subtitle.trim().length).toBeGreaterThan(0);
      expect(p.code.trim().length).toBeGreaterThan(20);
      expect(Object.keys(p.tools).length).toBeGreaterThan(0);
    }
  });

  it("1. haas-mill-bracket simulates cleanly with 0 errors and removedVolumeRatio > 0.12 in < 1500 ms", () => {
    const sample = getSample("haas-mill-bracket");
    expect(sample.machine).toBe("mill");
    expect(sample.dialect).toBe("haas");
    expect(sample.stock.material).toBe("al6061");
    expect(sample.stock.displayUnits).toBe("in");
    expect(sample.stock.width).toBe(127);
    expect(sample.stock.depth).toBe(88.9);
    expect(sample.stock.height).toBe(25.4);
    expect(sample.stock.datumPreset).toBe("top_center");
    expect(sample.expectedClean).toBe(true);

    const t0 = performance.now();
    const session = runSimulation(sample.code, {
      machine: sample.machine,
      dialect: sample.dialect,
      stock: sample.stock,
      workholding: sample.workholding,
      workOffsets: sample.workOffsets,
      tools: sample.tools,
      cutterCompMode: sample.cutterCompMode,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(1500);
    expect(session.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(session.diagnostics).toEqual([]);

    const mesh = session.getMeshAtSegment(session.parseResult.segments.length - 1);
    expect(mesh.removedVolumeRatio).toBeGreaterThan(0.12);
    expect(mesh.positions.length).toBeGreaterThan(0);
    expect(mesh.indices.length).toBeGreaterThan(0);
  });

  it("2. haas-mill-crashes triggers all 4 intentional mill diagnostics in < 1500 ms", () => {
    const sample = getSample("haas-mill-crashes");
    expect(sample.machine).toBe("mill");
    expect(sample.dialect).toBe("haas");
    expect(sample.stock.material).toBe("steel4140");
    expect(sample.stock.displayUnits).toBe("in");
    expect(sample.stock.width).toBe(101.6);
    expect(sample.stock.depth).toBe(76.2);
    expect(sample.stock.height).toBe(25.4);
    expect(sample.expectedClean).toBe(false);

    const t0 = performance.now();
    const session = runSimulation(sample.code, {
      machine: sample.machine,
      dialect: sample.dialect,
      stock: sample.stock,
      workholding: sample.workholding,
      workOffsets: sample.workOffsets,
      tools: sample.tools,
      cutterCompMode: sample.cutterCompMode,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(1500);
    const codes = new Set(session.diagnostics.map((d) => d.code));
    expect(codes.has("CRASH_RAPID_IN_STOCK")).toBe(true);
    expect(codes.has("OFFSET_H_MISMATCH")).toBe(true);
    expect(codes.has("COOLANT_DRY_CUT")).toBe(true);
    expect(codes.has("CRASH_FLUTE_DEPTH_EXCEEDED")).toBe(true);
  });

  it("3. fanuc-lathe-shaft simulates cleanly with OD, groove, drill, bore, and 1.00-12 UNF thread in < 1500 ms", () => {
    const sample = getSample("fanuc-lathe-shaft");
    expect(sample.machine).toBe("lathe");
    expect(sample.dialect).toBe("fanuc");
    expect(sample.stock.material).toBe("brass360");
    expect(sample.stock.displayUnits).toBe("in");
    expect(sample.stock.diameter).toBe(50.8);
    expect(sample.stock.length).toBe(88.9);
    expect(sample.workholding.latheChuckZ).toBe(-71.12);
    expect(sample.expectedClean).toBe(true);

    const t0 = performance.now();
    const session = runSimulation(sample.code, {
      machine: sample.machine,
      dialect: sample.dialect,
      stock: sample.stock,
      workholding: sample.workholding,
      workOffsets: sample.workOffsets,
      tools: sample.tools,
      cutterCompMode: sample.cutterCompMode,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(1500);
    expect(session.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(session.diagnostics).toEqual([]);

    const mesh = session.getMeshAtSegment(
      session.parseResult.segments.length - 1,
      { cutaway: "half" }
    );
    expect(mesh.removedVolumeRatio).toBeGreaterThan(0.15);
    expect(mesh.threadAttr).toBeDefined();
    expect(mesh.threadAttr!.some((p) => p > 0)).toBe(true);

    // Verify non-zero inner bore radius exists in cutaway mesh (ID bore Ø0.750 => r=9.525 mm)
    let hasBoreSurface = false;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const r = Math.hypot(mesh.positions[i], mesh.positions[i + 1]);
      const z = mesh.positions[i + 2];
      if (r > 5.5 && r < 10.0 && z < -2 && z > -26) {
        hasBoreSurface = true;
        break;
      }
    }
    expect(hasBoreSurface).toBe(true);
  });

  it("4. fanuc-lathe-crashes triggers all 4 intentional lathe diagnostics in < 1500 ms", () => {
    const sample = getSample("fanuc-lathe-crashes");
    expect(sample.machine).toBe("lathe");
    expect(sample.dialect).toBe("fanuc");
    expect(sample.stock.material).toBe("al6061");
    expect(sample.stock.displayUnits).toBe("in");
    expect(sample.stock.diameter).toBe(50.8);
    expect(sample.stock.length).toBe(76.2);
    expect(sample.workholding.latheChuckZ).toBe(-58.42);
    expect(sample.expectedClean).toBe(false);

    const t0 = performance.now();
    const session = runSimulation(sample.code, {
      machine: sample.machine,
      dialect: sample.dialect,
      stock: sample.stock,
      workholding: sample.workholding,
      workOffsets: sample.workOffsets,
      tools: sample.tools,
      cutterCompMode: sample.cutterCompMode,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(1500);
    const codes = new Set(session.diagnostics.map((d) => d.code));
    expect(codes.has("OFFSET_LATHE_CSS_NO_CLAMP")).toBe(true);
    expect(codes.has("CRASH_WORKHOLDING")).toBe(true);
    expect(codes.has("CRASH_RAPID_IN_STOCK")).toBe(true);
    expect(codes.has("CRASH_SPINDLE_OFF_CUT")).toBe(true);
  });

  it("5. siemens-mill-plate simulates cleanly with CYCLE83 and removedVolumeRatio > 0.05 in < 1500 ms", () => {
    const sample = getSample("siemens-mill-plate");
    expect(sample.machine).toBe("mill");
    expect(sample.dialect).toBe("siemens");
    expect(sample.stock.material).toBe("al6061");
    expect(sample.stock.width).toBe(100);
    expect(sample.stock.depth).toBe(80);
    expect(sample.stock.height).toBe(20);
    expect(sample.expectedClean).toBe(true);

    const t0 = performance.now();
    const session = runSimulation(sample.code, {
      machine: sample.machine,
      dialect: sample.dialect,
      stock: sample.stock,
      workholding: sample.workholding,
      workOffsets: sample.workOffsets,
      tools: sample.tools,
      cutterCompMode: sample.cutterCompMode,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(1500);
    expect(session.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(session.diagnostics).toEqual([]);

    const mesh = session.getMeshAtSegment(session.parseResult.segments.length - 1);
    expect(mesh.removedVolumeRatio).toBeGreaterThan(0.05);
  });
});
