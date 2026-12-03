import { describe, expect, it } from "vitest";
import {
  LatheStockKernel,
  type LatheSnapshot,
  type StockMeshBuffers,
} from "../../src/engine/stock/latheKernel";
import type {
  MotionSegment,
  StockConfig,
  ToolDef,
  Vec3,
  WorkholdingConfig,
} from "../../src/engine/types";

function makeLatheStock(overrides: Partial<StockConfig> = {}): StockConfig {
  return {
    shape: "cylinder",
    width: 50,
    depth: 50,
    height: 80,
    diameter: 50,
    length: 80,
    innerDiameter: 0,
    material: "al6061",
    datumPreset: "lathe_front_face",
    displayUnits: "mm",
    ...overrides,
  };
}

function makeWorkholding(
  overrides: Partial<WorkholdingConfig> = {}
): WorkholdingConfig {
  return {
    millViseEnabled: false,
    millViseJawHeight: 12,
    millViseJawDepth: 15,
    latheChuckZ: -65,
    latheChuckEnabled: false,
    latheTurret: "rear",
    dryCutAllowed: false,
    ...overrides,
  };
}

function makeLatheTool(overrides: Partial<ToolDef> = {}): ToolDef {
  return {
    id: 1,
    name: "OD_TURN_CNMG",
    type: "lathe_od_turn",
    diameter: 12,
    cornerRadius: 0.4,
    fluteLength: 20,
    stickout: 40,
    holderDiameter: 25,
    wearRadius: 0,
    wearLength: 0,
    isoQuadrant: 3,
    ...overrides,
  };
}

function makeLatheSeg(
  start: Vec3,
  end: Vec3,
  overrides: Partial<MotionSegment> = {}
): MotionSegment {
  return {
    index: 0,
    lineNumber: 10,
    type: "linear",
    start,
    end,
    plane: "G18",
    toolNumber: 1,
    hOffset: 1,
    dOffset: 1,
    cutterComp: "off",
    feedMmPerMin: 200,
    spindleRpm: 1500,
    spindleState: "cw",
    coolant: "flood",
    workOffset: "G54",
    durationSec: 1,
    ...overrides,
  };
}

function assertValidLatheMeshBuffers(
  mesh: StockMeshBuffers,
  opts: { allowEmpty?: boolean } = {}
): void {
  expect(mesh.positions.length % 3).toBe(0);
  expect(mesh.normals.length).toBe(mesh.positions.length);
  expect(mesh.colors.length).toBe(mesh.positions.length);

  const vertCount = mesh.positions.length / 3;
  expect(mesh.machinedAttr.length).toBe(vertCount);
  expect(mesh.threadAttr).toBeDefined();
  expect(mesh.threadAttr!.length).toBe(vertCount);
  expect(mesh.indices.length % 3).toBe(0);

  if (!opts.allowEmpty) {
    expect(mesh.positions.length).toBeGreaterThan(0);
    expect(mesh.indices.length).toBeGreaterThan(0);
  }

  expect(Number.isFinite(mesh.removedVolumeRatio)).toBe(true);
  expect(mesh.removedVolumeRatio).toBeGreaterThanOrEqual(0);
  expect(mesh.removedVolumeRatio).toBeLessThanOrEqual(1);

  let nonFinitePos = 0;
  let nonFiniteNorm = 0;
  let nonFiniteCol = 0;
  let badNormLen = 0;
  for (let i = 0; i < mesh.positions.length; i++) {
    if (!Number.isFinite(mesh.positions[i])) nonFinitePos++;
    if (!Number.isFinite(mesh.normals[i])) nonFiniteNorm++;
    if (!Number.isFinite(mesh.colors[i])) nonFiniteCol++;
  }
  for (let v = 0; v < vertCount; v++) {
    const o = v * 3;
    const len = Math.hypot(
      mesh.normals[o],
      mesh.normals[o + 1],
      mesh.normals[o + 2]
    );
    if (!Number.isFinite(len) || Math.abs(len - 1) > 1e-3) {
      badNormLen++;
    }
  }
  expect(nonFinitePos).toBe(0);
  expect(nonFiniteNorm).toBe(0);
  expect(nonFiniteCol).toBe(0);
  expect(badNormLen).toBe(0);

  let nonFiniteAttr = 0;
  for (let i = 0; i < vertCount; i++) {
    if (!Number.isFinite(mesh.machinedAttr[i])) nonFiniteAttr++;
    if (!Number.isFinite(mesh.threadAttr![i])) nonFiniteAttr++;
  }
  expect(nonFiniteAttr).toBe(0);

  let outOfBoundsIdx = 0;
  let invertedTriangles = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const i0 = mesh.indices[i];
    const i1 = mesh.indices[i + 1];
    const i2 = mesh.indices[i + 2];
    if (
      i0 < 0 ||
      i0 >= vertCount ||
      i1 < 0 ||
      i1 >= vertCount ||
      i2 < 0 ||
      i2 >= vertCount
    ) {
      outOfBoundsIdx++;
      continue;
    }

    const ax = mesh.positions[i0 * 3];
    const ay = mesh.positions[i0 * 3 + 1];
    const az = mesh.positions[i0 * 3 + 2];
    const bx = mesh.positions[i1 * 3];
    const by = mesh.positions[i1 * 3 + 1];
    const bz = mesh.positions[i1 * 3 + 2];
    const cx = mesh.positions[i2 * 3];
    const cy = mesh.positions[i2 * 3 + 1];
    const cz = mesh.positions[i2 * 3 + 2];

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;

    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const area2 = Math.hypot(nx, ny, nz);
    if (area2 > 1e-7) {
      const snx =
        (mesh.normals[i0 * 3] + mesh.normals[i1 * 3] + mesh.normals[i2 * 3]) /
        3;
      const sny =
        (mesh.normals[i0 * 3 + 1] +
          mesh.normals[i1 * 3 + 1] +
          mesh.normals[i2 * 3 + 1]) /
        3;
      const snz =
        (mesh.normals[i0 * 3 + 2] +
          mesh.normals[i1 * 3 + 2] +
          mesh.normals[i2 * 3 + 2]) /
        3;
      const dot = nx * snx + ny * sny + nz * snz;
      if (dot <= 0) {
        invertedTriangles++;
      }
    }
  }
  expect(outOfBoundsIdx).toBe(0);
  expect(invertedTriangles).toBe(0);
}

function sliceIndexAtZ(kernel: LatheStockKernel, z: number): number {
  const idx = Math.floor((z - kernel.zMin) / kernel.dz);
  return Math.max(0, Math.min(kernel.slices - 1, idx));
}

describe("LatheStockKernel", () => {
  it("turns OD from Ø50 (R25) down to Ø30 (R15) over Z=0..-40 mm and sets outerMachined", () => {
    const kernel = new LatheStockKernel(
      makeLatheStock({ diameter: 50, length: 80 }),
      makeWorkholding(),
      512
    );
    const tool = makeLatheTool({ type: "lathe_od_turn", cornerRadius: 0.4 });

    const diags = kernel.stepSegment(
      makeLatheSeg({ x: 15, y: 0, z: 0 }, { x: 15, y: 0, z: -40 }, { index: 1 }),
      tool
    );
    expect(diags).toHaveLength(0);

    // Turned region Z in [-39.4, -0.2] should have outerR == 15 and outerMachined == 1
    for (const z of [-1, -10, -20, -35, -39.2]) {
      const idx = sliceIndexAtZ(kernel, z);
      expect(kernel.outerR[idx]).toBeCloseTo(15, 2);
      expect(kernel.outerMachined[idx]).toBe(1);
    }

    // Unturned rear region Z in [-80, -41] should remain R25 and outerMachined == 0
    for (const z of [-42, -60, -78]) {
      const idx = sliceIndexAtZ(kernel, z);
      expect(kernel.outerR[idx]).toBe(25);
      expect(kernel.outerMachined[idx]).toBe(0);
    }

    const mesh = kernel.buildMeshData();
    assertValidLatheMeshBuffers(mesh);
    // Removed volume ratio: (40/80) * (25^2 - 15^2) / 25^2 = 0.5 * 400 / 625 = 0.32
    expect(mesh.removedVolumeRatio).toBeCloseTo(0.32, 2);
  });

  it("center-drills with 118° tip taper at X0 and expands innerR with ID boring bar", () => {
    const kernel = new LatheStockKernel(
      makeLatheStock({ diameter: 50, length: 80 }),
      makeWorkholding(),
      512
    );

    const drill = makeLatheTool({
      id: 2,
      name: "DRILL_10",
      type: "lathe_drill",
      diameter: 10,
      taperAngleDeg: 118,
      cornerRadius: 0,
    });
    const drillDiags = kernel.stepSegment(
      makeLatheSeg({ x: 0, y: 0, z: 2 }, { x: 0, y: 0, z: -30 }, { index: 1 }),
      drill
    );
    expect(drillDiags).toHaveLength(0);

    // Cylindrical bore region (cone height = 5 / tan(59°) ≈ 3.004 mm -> full Ø10 above Z = -26.9)
    expect(kernel.innerR[sliceIndexAtZ(kernel, -10)]).toBeCloseTo(5, 2);
    expect(kernel.innerR[sliceIndexAtZ(kernel, -25)]).toBeCloseTo(5, 2);
    expect(kernel.innerMachined[sliceIndexAtZ(kernel, -10)]).toBe(1);

    // Cone tip region at Z = -28 (zDelta = 2 mm from -30): r ≈ 2 * tan(59°) ≈ 3.328 mm
    const tipZ = -28;
    const tipIdx = sliceIndexAtZ(kernel, tipZ);
    const tipCenterZ = kernel.zMin + (tipIdx + 0.5) * kernel.dz;
    const expectedTipR = (tipCenterZ - -30) * Math.tan((59 * Math.PI) / 180);
    expect(kernel.innerR[tipIdx]).toBeCloseTo(expectedTipR, 1);

    // Ahead of drill tip should remain solid (innerR = 0)
    expect(kernel.innerR[sliceIndexAtZ(kernel, -35)]).toBe(0);

    // ID boring bar expands bore to X = 8 mm (Ø16) down to Z = -25
    const boreTool = makeLatheTool({
      id: 3,
      name: "ID_BORE_16",
      type: "lathe_id_bore",
      diameter: 12,
      cornerRadius: 0.4,
      isoQuadrant: 2,
    });
    const boreDiags = kernel.stepSegment(
      makeLatheSeg({ x: 8, y: 0, z: 1 }, { x: 8, y: 0, z: -25 }, { index: 2 }),
      boreTool
    );
    expect(boreDiags).toHaveLength(0);
    expect(kernel.innerR[sliceIndexAtZ(kernel, -5)]).toBeCloseTo(8, 2);
    expect(kernel.innerR[sliceIndexAtZ(kernel, -20)]).toBeCloseTo(8, 2);
    expect(kernel.innerMachined[sliceIndexAtZ(kernel, -20)]).toBe(1);
    expect(kernel.innerToolId[sliceIndexAtZ(kernel, -20)]).toBe(3);

    const mesh = kernel.buildMeshData({ cutaway: "quarter" });
    assertValidLatheMeshBuffers(mesh);
  });

  it("Review Focus #1: allows G0 skimming within 0.05 mm of OD or front face, but catches G0 plunging 1 mm into stock", () => {
    const kernel = new LatheStockKernel(
      makeLatheStock({ diameter: 50, length: 80 }),
      makeWorkholding(),
      512
    );
    const tool = makeLatheTool({ type: "lathe_od_turn", cornerRadius: 0.4 });

    // Skim OD at r = 24.97 (0.03 mm inside R25)
    const skimOD = kernel.stepSegment(
      makeLatheSeg(
        { x: 24.97, y: 0, z: 2 },
        { x: 24.97, y: 0, z: -30 },
        { type: "rapid", index: 1, lineNumber: 20 }
      ),
      tool
    );
    expect(skimOD.some((d) => d.code === "CRASH_RAPID_IN_STOCK")).toBe(false);
    expect(kernel.outerCrash.every((v) => v === 0)).toBe(true);

    // Skim front face at Z = -0.03 (0.03 mm inside Z=0)
    const skimFace = kernel.stepSegment(
      makeLatheSeg(
        { x: 26, y: 0, z: -0.03 },
        { x: 0, y: 0, z: -0.03 },
        { type: "rapid", index: 2, lineNumber: 21 }
      ),
      tool
    );
    expect(skimFace.some((d) => d.code === "CRASH_RAPID_IN_STOCK")).toBe(false);
    expect(kernel.outerCrash.every((v) => v === 0)).toBe(true);

    // Plunge 1 mm into OD at r = 24.0
    const plungeOD = kernel.stepSegment(
      makeLatheSeg(
        { x: 24.0, y: 0, z: 2 },
        { x: 24.0, y: 0, z: -10 },
        { type: "rapid", index: 3, lineNumber: 22 }
      ),
      tool
    );
    const crashOD = plungeOD.find((d) => d.code === "CRASH_RAPID_IN_STOCK");
    expect(crashOD).toBeDefined();
    expect(crashOD!.severity).toBe("error");
    expect(crashOD!.category).toBe("crash");
    expect(crashOD!.position).toBeDefined();
    expect(crashOD!.position!.x).toBeCloseTo(24.0, 1);
    expect(crashOD!.position!.y).toBe(0);
    expect(crashOD!.position!.z).toBeLessThan(0);
    expect(kernel.outerCrash.some((v) => v === 1)).toBe(true);

    // Plunge 1 mm into front face at Z = -1.0
    const kernel2 = new LatheStockKernel(
      makeLatheStock({ diameter: 50, length: 80 }),
      makeWorkholding(),
      512
    );
    const plungeFace = kernel2.stepSegment(
      makeLatheSeg(
        { x: 26, y: 0, z: -1.0 },
        { x: 15, y: 0, z: -1.0 },
        { type: "rapid", index: 4, lineNumber: 23 }
      ),
      tool
    );
    const crashFace = plungeFace.find((d) => d.code === "CRASH_RAPID_IN_STOCK");
    expect(crashFace).toBeDefined();
    expect(crashFace!.position!.z).toBeCloseTo(-1.0, 2);
  });

  it("ignores machine-coordinate home moves and detects chuck crash, M05 spindle-off cut, and dry cut", () => {
    const kernel = new LatheStockKernel(
      makeLatheStock({ diameter: 50, length: 80, material: "steel4140" }),
      makeWorkholding({
        latheChuckEnabled: true,
        latheChuckZ: -60,
        dryCutAllowed: false,
      }),
      512
    );
    const tool = makeLatheTool();

    // Machine-coord home move ignored
    const homeDiags = kernel.stepSegment(
      makeLatheSeg(
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: -70 },
        { type: "rapid", isMachineCoord: true, index: 0 }
      ),
      tool
    );
    expect(homeDiags).toHaveLength(0);

    // Safe clearance outside chuck jaw radial envelope (x = 60 > 25 + 30)
    const safeClear = kernel.stepSegment(
      makeLatheSeg(
        { x: 60, y: 0, z: -55 },
        { x: 60, y: 0, z: -65 },
        { type: "rapid", index: 1 }
      ),
      tool
    );
    expect(safeClear.some((d) => d.code === "CRASH_WORKHOLDING")).toBe(false);

    // Chuck jaw crash (z < -60 and x <= 55)
    const chuckDiags = kernel.stepSegment(
      makeLatheSeg(
        { x: 26, y: 0, z: -58 },
        { x: 26, y: 0, z: -64 },
        { type: "rapid", index: 2, lineNumber: 30 }
      ),
      tool
    );
    const chuckCrash = chuckDiags.find((d) => d.code === "CRASH_WORKHOLDING");
    expect(chuckCrash).toBeDefined();
    expect(chuckCrash!.severity).toBe("error");
    expect(chuckCrash!.category).toBe("crash");

    // M05 cut + dry cut on steel4140
    const m05DryDiags = kernel.stepSegment(
      makeLatheSeg(
        { x: 22, y: 0, z: 0 },
        { x: 22, y: 0, z: -20 },
        { spindleState: "off", coolant: "off", index: 3, lineNumber: 40 }
      ),
      tool
    );
    expect(
      m05DryDiags.some(
        (d) => d.code === "CRASH_SPINDLE_OFF_CUT" && d.severity === "error"
      )
    ).toBe(true);
    expect(
      m05DryDiags.some(
        (d) =>
          d.code === "COOLANT_DRY_CUT" &&
          d.severity === "warning" &&
          d.message.includes("4140 Steel")
      )
    ).toBe(true);

    // Delrin never triggers COOLANT_DRY_CUT
    const delrinKernel = new LatheStockKernel(
      makeLatheStock({ material: "delrin" }),
      makeWorkholding({ dryCutAllowed: false }),
      512
    );
    const delrinDiags = delrinKernel.stepSegment(
      makeLatheSeg(
        { x: 22, y: 0, z: 0 },
        { x: 22, y: 0, z: -15 },
        { coolant: "off", index: 4 }
      ),
      tool
    );
    expect(delrinDiags.some((d) => d.code === "COOLANT_DRY_CUT")).toBe(false);
  });

  it("Review Focus #4: parting off to X0 at Z=-35 and full through-bore build valid non-NaN, non-inverted meshes in none, quarter, and half cutaway modes", () => {
    // 1. Parting off to X0 at Z = -35 after turning & boring
    const partKernel = new LatheStockKernel(
      makeLatheStock({ diameter: 50, length: 80 }),
      makeWorkholding(),
      512
    );
    const odTool = makeLatheTool({ id: 1, type: "lathe_od_turn", cornerRadius: 0.4 });
    const grooveTool = makeLatheTool({
      id: 2,
      name: "PART_OFF_3",
      type: "lathe_groove",
      diameter: 3,
      grooveWidth: 3,
      cornerRadius: 0.1,
    });
    const drillTool = makeLatheTool({
      id: 3,
      name: "DRILL_12",
      type: "lathe_drill",
      diameter: 12,
      taperAngleDeg: 118,
    });

    // Turn OD to R18 over Z=0..-36, drill through-bore R6, then part off to X0 at Z=-35
    partKernel.stepSegment(
      makeLatheSeg({ x: 18, y: 0, z: 0 }, { x: 18, y: 0, z: -36 }, { index: 1 }),
      odTool
    );
    partKernel.stepSegment(
      makeLatheSeg({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -85 }, { index: 2 }),
      drillTool
    );
    const partDiags = partKernel.stepSegment(
      makeLatheSeg({ x: 20, y: 0, z: -35 }, { x: 0, y: 0, z: -35 }, { index: 3 }),
      grooveTool
    );
    expect(partDiags).toHaveLength(0);
    expect(partKernel.outerR[sliceIndexAtZ(partKernel, -34)]).toBeCloseTo(
      partKernel.innerR[sliceIndexAtZ(partKernel, -34)],
      3
    );

    for (const cutaway of ["none", "quarter", "half"] as const) {
      const mesh = partKernel.buildMeshData({ cutaway });
      assertValidLatheMeshBuffers(mesh);
    }

    // 2. Full through-bore (innerR = 12 across entire length)
    const boreKernel = new LatheStockKernel(
      makeLatheStock({ diameter: 50, length: 80 }),
      makeWorkholding(),
      512
    );
    const boreTool = makeLatheTool({
      id: 4,
      type: "lathe_id_bore",
      cornerRadius: 0.4,
    });
    boreKernel.stepSegment(
      makeLatheSeg({ x: 12, y: 0, z: 1 }, { x: 12, y: 0, z: -82 }, { index: 1 }),
      boreTool
    );
    for (const cutaway of ["none", "quarter", "half"] as const) {
      const mesh = boreKernel.buildMeshData({ cutaway });
      assertValidLatheMeshBuffers(mesh);
    }

    // 3. Complete through-bore exceeding OD (empty remaining stock) -> no NaNs
    const emptyKernel = new LatheStockKernel(
      makeLatheStock({ diameter: 20, length: 40 }),
      makeWorkholding(),
      256
    );
    emptyKernel.stepSegment(
      makeLatheSeg({ x: 15, y: 0, z: 1 }, { x: 15, y: 0, z: -42 }, { index: 1 }),
      boreTool
    );
    for (const cutaway of ["none", "quarter", "half"] as const) {
      const mesh = emptyKernel.buildMeshData({ cutaway });
      assertValidLatheMeshBuffers(mesh, { allowEmpty: true });
      expect(mesh.removedVolumeRatio).toBeCloseTo(1, 3);
    }
  });

  it("supports G18 circular arc interpolation, G76 threading threadAttr, colorByTool, and snapshot clone/restore", () => {
    const kernel = new LatheStockKernel(
      makeLatheStock({ diameter: 50, length: 80 }),
      makeWorkholding(),
      512
    );
    const odTool = makeLatheTool({ id: 1, type: "lathe_od_turn", cornerRadius: 0 });
    const threadTool = makeLatheTool({
      id: 7,
      name: "THREAD_EXT",
      type: "lathe_thread",
      cornerRadius: 0.1,
    });

    // G18 CW arc fillet from (X15, Z-10) to (X20, Z-15) centered at (X20, Z-10), R=5
    const arcDiags = kernel.stepSegment(
      makeLatheSeg(
        { x: 15, y: 0, z: -10 },
        { x: 20, y: 0, z: -15 },
        {
          type: "cw_arc",
          arcCenter: { x: 20, y: 0, z: -10 },
          arcRadius: 5,
          index: 1,
        }
      ),
      odTool
    );
    expect(arcDiags).toHaveLength(0);
    const arcIdx = sliceIndexAtZ(kernel, -12.5);
    const arcZc = kernel.zMin + (arcIdx + 0.5) * kernel.dz;
    const expectedArcR = 20 - Math.sqrt(25 - (arcZc - -10) ** 2);
    expect(Math.abs(kernel.outerR[arcIdx] - expectedArcR)).toBeLessThan(0.1);

    // Turn cylindrical OD to R15 over Z=0..-30, then G76 thread pitch 1.5 mm over Z=-5..-25
    kernel.stepSegment(
      makeLatheSeg({ x: 15, y: 0, z: 0 }, { x: 15, y: 0, z: -30 }, { index: 2 }),
      odTool
    );
    const threadDiags = kernel.stepSegment(
      makeLatheSeg(
        { x: 14.1, y: 0, z: -5 },
        { x: 14.1, y: 0, z: -25 },
        { index: 3, threadPitchMm: 1.5 }
      ),
      threadTool
    );
    expect(threadDiags).toHaveLength(0);
    expect(kernel.threadPitch[sliceIndexAtZ(kernel, -15)]).toBeCloseTo(1.5, 4);
    expect(kernel.threadPitch[sliceIndexAtZ(kernel, -2)]).toBe(0);

    const mesh = kernel.buildMeshData({
      cutaway: "half",
      colorByTool: true,
      toolColors: { 7: [0.1, 0.8, 0.4] },
    });
    assertValidLatheMeshBuffers(mesh);
    expect(mesh.threadAttr!.some((v) => v > 0)).toBe(true);

    // Verify custom tool color [0.1, 0.8, 0.4] appears in mesh colors
    let foundCustomToolColor = false;
    for (let i = 0; i < mesh.colors.length; i += 3) {
      if (
        Math.abs(mesh.colors[i] - 0.1) < 1e-3 &&
        Math.abs(mesh.colors[i + 1] - 0.8) < 1e-3 &&
        Math.abs(mesh.colors[i + 2] - 0.4) < 1e-3
      ) {
        foundCustomToolColor = true;
        break;
      }
    }
    expect(foundCustomToolColor).toBe(true);

    // Clone & restore snapshot
    const snap: LatheSnapshot = kernel.cloneSnapshot();
    const savedOuter = new Float32Array(kernel.outerR);
    const savedPitch = new Float32Array(kernel.threadPitch);

    kernel.stepSegment(
      makeLatheSeg({ x: 10, y: 0, z: 0 }, { x: 10, y: 0, z: -20 }, { index: 4 }),
      odTool
    );
    expect(kernel.outerR[sliceIndexAtZ(kernel, -10)]).toBeCloseTo(10, 2);
    expect(kernel.threadPitch[sliceIndexAtZ(kernel, -10)]).toBe(0);

    kernel.restoreSnapshot(snap);
    expect(kernel.outerR).toEqual(savedOuter);
    expect(kernel.threadPitch).toEqual(savedPitch);
  });

  it("checks ID bore rapid tolerance (0.05 mm), dryCutAllowed override, and crash mesh attributes", () => {
    const kernel = new LatheStockKernel(
      makeLatheStock({ diameter: 50, length: 60, innerDiameter: 16 }),
      makeWorkholding(),
      512
    );
    const boreTool = makeLatheTool({
      id: 5,
      type: "lathe_id_bore",
      cornerRadius: 0.4,
    });

    // G0 skimming ID bore at r = 8.03 (within 0.05 mm of innerR = 8) -> zero crash
    const skimID = kernel.stepSegment(
      makeLatheSeg(
        { x: 8.03, y: 0, z: 2 },
        { x: 8.03, y: 0, z: -20 },
        { type: "rapid", index: 1 }
      ),
      boreTool
    );
    expect(skimID.some((d) => d.code === "CRASH_RAPID_IN_STOCK")).toBe(false);

    // G0 plunging 1 mm into ID wall at r = 9.0 -> CRASH_RAPID_IN_STOCK + innerCrash
    const crashID = kernel.stepSegment(
      makeLatheSeg(
        { x: 9.0, y: 0, z: 2 },
        { x: 9.0, y: 0, z: -15 },
        { type: "rapid", index: 2 }
      ),
      boreTool
    );
    expect(crashID.some((d) => d.code === "CRASH_RAPID_IN_STOCK")).toBe(true);
    expect(kernel.innerCrash.some((v) => v === 1)).toBe(true);

    // dryCutAllowed=true argument suppresses COOLANT_DRY_CUT
    const dryOk = kernel.stepSegment(
      makeLatheSeg(
        { x: 10.0, y: 0, z: 0 },
        { x: 10.0, y: 0, z: -20 },
        { coolant: "off", index: 3 }
      ),
      boreTool,
      true
    );
    expect(dryOk.some((d) => d.code === "COOLANT_DRY_CUT")).toBe(false);

    const mesh = kernel.buildMeshData({ cutaway: "quarter" });
    assertValidLatheMeshBuffers(mesh);
    let hasCrashAttr = false;
    for (let i = 0; i < mesh.machinedAttr.length; i++) {
      if (mesh.machinedAttr[i] === -1) {
        hasCrashAttr = true;
        break;
      }
    }
    expect(hasCrashAttr).toBe(true);
  });

  it("regression: sub-step size <= dz*0.5 ensures zero skipped slices on 80 mm bar with cornerRadius=0, and catches light 0.02 mm M05/M09 cuts", () => {
    const kernel = new LatheStockKernel(
      makeLatheStock({ diameter: 50, length: 80 }),
      makeWorkholding(),
      512
    );
    const sharpTurn = makeLatheTool({
      id: 1,
      type: "lathe_od_turn",
      cornerRadius: 0,
    });
    const sharpThread = makeLatheTool({
      id: 2,
      type: "lathe_thread",
      cornerRadius: 0,
    });

    // Turn Z=0..-40 on 80mm bar (dz ≈ 0.156 mm < 0.2 mm) with cornerRadius=0
    kernel.stepSegment(
      makeLatheSeg({ x: 18, y: 0, z: 0 }, { x: 18, y: 0, z: -40 }, { index: 1 }),
      sharpTurn
    );
    const turnStart = sliceIndexAtZ(kernel, -39.9);
    const turnEnd = sliceIndexAtZ(kernel, -0.1);
    for (let i = turnStart; i <= turnEnd; i++) {
      expect(kernel.outerR[i]).toBeCloseTo(18, 4);
      expect(kernel.outerMachined[i]).toBe(1);
    }

    // Thread Z=-5..-25 with cornerRadius=0 and pitch=1.5 mm
    kernel.stepSegment(
      makeLatheSeg(
        { x: 17.2, y: 0, z: -5 },
        { x: 17.2, y: 0, z: -25 },
        { index: 2, threadPitchMm: 1.5 }
      ),
      sharpThread
    );
    const thStart = sliceIndexAtZ(kernel, -24.9);
    const thEnd = sliceIndexAtZ(kernel, -5.1);
    for (let i = thStart; i <= thEnd; i++) {
      expect(kernel.outerR[i]).toBeCloseTo(17.2, 4);
      expect(kernel.threadPitch[i]).toBeCloseTo(1.5, 4);
    }

    // Light finishing pass (0.02 mm) with spindle OFF and coolant OFF must still flag
    const lightDiags = kernel.stepSegment(
      makeLatheSeg(
        { x: 17.98, y: 0, z: -26 },
        { x: 17.98, y: 0, z: -38 },
        { index: 3, spindleState: "off", coolant: "off" }
      ),
      sharpTurn
    );
    expect(lightDiags.some((d) => d.code === "CRASH_SPINDLE_OFF_CUT")).toBe(true);
    expect(lightDiags.some((d) => d.code === "COOLANT_DRY_CUT")).toBe(true);
  });

  it("regression: G0 radial retract immediately after OD nose-radius cut (cr > dz*0.5) emits zero false rapid crashes", () => {
    const kernel = new LatheStockKernel(
      makeLatheStock({ diameter: 50.8, length: 88.9 }),
      makeWorkholding(),
      512
    );
    const noseTurn = makeLatheTool({
      id: 1,
      type: "lathe_od_turn",
      cornerRadius: 0.4,
    });
    const noseThread = makeLatheTool({
      id: 2,
      type: "lathe_thread",
      cornerRadius: 0.1,
    });

    // Cut to Z=-13.97 with cornerRadius=0.1 (> dz*0.5 = 0.0868 mm), then G0 radial retract
    const cutDiags = kernel.stepSegment(
      makeLatheSeg({ x: 11.94, y: 0, z: 0 }, { x: 11.94, y: 0, z: -13.97 }, { index: 1 }),
      noseThread
    );
    expect(cutDiags).toEqual([]);

    const retractDiags = kernel.stepSegment(
      makeLatheSeg(
        { x: 11.94, y: 0, z: -13.97 },
        { x: 15, y: 0, z: -13.97 },
        { index: 2, type: "rapid" }
      ),
      noseThread
    );
    expect(retractDiags).toEqual([]);

    // Same for 0.4 mm nose radius turning tool, while real plunge into uncut stock still crashes
    kernel.stepSegment(
      makeLatheSeg({ x: 11.0, y: 0, z: 0 }, { x: 11.0, y: 0, z: -20.0 }, { index: 3 }),
      noseTurn
    );
    const turnRetract = kernel.stepSegment(
      makeLatheSeg(
        { x: 11.0, y: 0, z: -20.0 },
        { x: 18.0, y: 0, z: -20.0 },
        { index: 4, type: "rapid" }
      ),
      noseTurn
    );
    expect(turnRetract).toEqual([]);

    const realPlunge = kernel.stepSegment(
      makeLatheSeg(
        { x: 28, y: 0, z: -40 },
        { x: 15, y: 0, z: -40 },
        { index: 5, type: "rapid" }
      ),
      noseTurn
    );
    expect(realPlunge.some((d) => d.code === "CRASH_RAPID_IN_STOCK")).toBe(true);
  });
});
