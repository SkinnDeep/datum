import { describe, expect, it } from "vitest";
import {
  MillStockKernel,
  toolBottomOffset,
  type MillSnapshot,
  type StockMeshBuffers,
} from "../../src/engine/stock/millKernel";
import type {
  MotionSegment,
  StockConfig,
  ToolDef,
  Vec3,
  WorkholdingConfig,
} from "../../src/engine/types";

function makeBlockStock(overrides: Partial<StockConfig> = {}): StockConfig {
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
    ...overrides,
  };
}

function makeCylinderStock(overrides: Partial<StockConfig> = {}): StockConfig {
  return {
    shape: "cylinder",
    width: 80,
    depth: 80,
    height: 25,
    diameter: 80,
    length: 25,
    innerDiameter: 0,
    material: "al6061",
    datumPreset: "top_center",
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
    latheChuckZ: -80,
    latheChuckEnabled: false,
    latheTurret: "rear",
    dryCutAllowed: false,
    ...overrides,
  };
}

function makeTool(overrides: Partial<ToolDef> = {}): ToolDef {
  return {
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
    ...overrides,
  };
}

function makeSeg(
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
    plane: "G17",
    toolNumber: 1,
    hOffset: 1,
    dOffset: 1,
    cutterComp: "off",
    feedMmPerMin: 500,
    spindleRpm: 8000,
    spindleState: "cw",
    coolant: "flood",
    workOffset: "G54",
    durationSec: 1,
    ...overrides,
  };
}

function assertValidMeshBuffers(mesh: StockMeshBuffers): void {
  expect(mesh.positions.length).toBeGreaterThan(0);
  expect(mesh.positions.length % 3).toBe(0);
  expect(mesh.normals.length).toBe(mesh.positions.length);
  expect(mesh.colors.length).toBe(mesh.positions.length);
  const vertCount = mesh.positions.length / 3;
  expect(mesh.machinedAttr.length).toBe(vertCount);
  expect(mesh.indices.length).toBeGreaterThan(0);
  expect(mesh.indices.length % 3).toBe(0);
  expect(mesh.removedVolumeRatio).toBeGreaterThanOrEqual(0);
  expect(mesh.removedVolumeRatio).toBeLessThanOrEqual(1);

  let nonFinitePos = 0;
  let nonFiniteNorm = 0;
  let nonFiniteCol = 0;
  for (let i = 0; i < mesh.positions.length; i++) {
    if (!Number.isFinite(mesh.positions[i])) nonFinitePos++;
    if (!Number.isFinite(mesh.normals[i])) nonFiniteNorm++;
    if (!Number.isFinite(mesh.colors[i])) nonFiniteCol++;
  }
  expect(nonFinitePos).toBe(0);
  expect(nonFiniteNorm).toBe(0);
  expect(nonFiniteCol).toBe(0);

  let nonFiniteMach = 0;
  for (let i = 0; i < mesh.machinedAttr.length; i++) {
    if (!Number.isFinite(mesh.machinedAttr[i])) nonFiniteMach++;
  }
  expect(nonFiniteMach).toBe(0);

  let outOfBoundsIdx = 0;
  for (let i = 0; i < mesh.indices.length; i++) {
    const idx = mesh.indices[i];
    if (idx < 0 || idx >= vertCount) outOfBoundsIdx++;
  }
  expect(outOfBoundsIdx).toBe(0);
}

describe("mill grid resolution", () => {
  it.each([256, 384] as const)("holds a reference slot volume within 8%% at %i cells per axis", (resolution) => {
    const kernel = new MillStockKernel(makeBlockStock(), makeWorkholding(), resolution);
    const radius = 2.5;
    const depth = 4;
    const centerTravel = 40;
    const tool = makeTool({ diameter: radius * 2 });
    kernel.stepSegment(makeSeg({ x: -20, y: 0, z: -depth }, { x: 20, y: 0, z: -depth }), tool);
    const expectedVolume = (2 * radius * centerTravel + Math.PI * radius ** 2) * depth;
    const gridVolume = kernel.heights.reduce((total, height) => total - height, 0) * kernel.dx * kernel.dy;
    expect(Math.abs(gridVolume - expectedVolume) / expectedVolume).toBeLessThan(0.08);
  });
});

describe("toolBottomOffset", () => {
  it("computes flat, ball, bull, 118° drill, and 90° spot/chamfer profiles analytically", () => {
    const flat = makeTool({ type: "flat_endmill", diameter: 10 });
    expect(toolBottomOffset(0, flat)).toBe(0);
    expect(toolBottomOffset(4.9, flat)).toBe(0);

    const ball = makeTool({ type: "ball_endmill", diameter: 10 });
    // R = 5 -> at r = 0: 0; at r = 3: 5 - sqrt(25 - 9) = 1; at r = 5: 5
    expect(toolBottomOffset(0, ball)).toBeCloseTo(0, 6);
    expect(toolBottomOffset(3, ball)).toBeCloseTo(1, 6);
    expect(toolBottomOffset(5, ball)).toBeCloseTo(5, 6);

    const bull = makeTool({
      type: "bull_endmill",
      diameter: 12,
      cornerRadius: 2,
    });
    // R = 6, cr = 2, flat inner radius = 4
    expect(toolBottomOffset(3.5, bull)).toBe(0);
    expect(toolBottomOffset(4, bull)).toBeCloseTo(0, 6);
    expect(toolBottomOffset(6, bull)).toBeCloseTo(2, 6);

    const drill = makeTool({
      type: "drill",
      diameter: 10,
      taperAngleDeg: 118,
    });
    // r / tan(59°)
    expect(toolBottomOffset(0, drill)).toBeCloseTo(0, 6);
    expect(toolBottomOffset(4, drill)).toBeCloseTo(
      4 / Math.tan((59 * Math.PI) / 180),
      6
    );

    const spot = makeTool({ type: "spot_drill", diameter: 10 });
    // default 90° -> half angle 45° -> offset == r
    expect(toolBottomOffset(3.5, spot)).toBeCloseTo(3.5, 6);
  });
});

describe("MillStockKernel", () => {
  it("mills a 40x40x10 mm pocket into a 100x100x25 mm block accurately", () => {
    const kernel = new MillStockKernel(makeBlockStock(), makeWorkholding(), 256);
    const tool = makeTool({ diameter: 10 });

    // Raster-clear [-15..+15] in X and Y with 10mm endmill => covers [-20..+20] x [-20..+20] = 40x40 mm
    // Plunge at (-15, -15) from Z=2 to Z=-10
    kernel.stepSegment(
      makeSeg({ x: -15, y: -15, z: 2 }, { x: -15, y: -15, z: -10 }, { index: 1 }),
      tool
    );

    let segIdx = 2;
    const stepOver = 5;
    let forward = true;
    for (let y = -15; y <= 15; y += stepOver) {
      const xStart = forward ? -15 : 15;
      const xEnd = forward ? 15 : -15;
      kernel.stepSegment(
        makeSeg({ x: xStart, y, z: -10 }, { x: xEnd, y, z: -10 }, { index: segIdx++ }),
        tool
      );
      if (y + stepOver <= 15) {
        kernel.stepSegment(
          makeSeg(
            { x: xEnd, y, z: -10 },
            { x: xEnd, y: y + stepOver, z: -10 },
            { index: segIdx++ }
          ),
          tool
        );
      }
      forward = !forward;
    }

    // Center & interior of 40x40 pocket should be -10 ± 0.15 mm and machinedMask > 0
    const res = kernel.resolution;
    let machinedCount = 0;
    let pocketBad = 0;
    let rimBad = 0;
    for (let iy = 0; iy < res; iy++) {
      const y = kernel.yMin + (iy + 0.5) * kernel.dy;
      for (let ix = 0; ix < res; ix++) {
        const x = kernel.xMin + (ix + 0.5) * kernel.dx;
        const idx = iy * res + ix;
        if (Math.abs(x) <= 18 && Math.abs(y) <= 18) {
          if (
            Math.abs(kernel.heights[idx] - -10) > 0.15 ||
            kernel.machinedMask[idx] !== 1
          ) {
            pocketBad++;
          }
          machinedCount++;
        } else if (Math.abs(x) >= 22 || Math.abs(y) >= 22) {
          if (kernel.heights[idx] !== 0 || kernel.machinedMask[idx] !== 0) {
            rimBad++;
          }
        }
      }
    }
    expect(pocketBad).toBe(0);
    expect(rimBad).toBe(0);
    expect(machinedCount).toBeGreaterThan(1000);

    const pocketMesh = kernel.buildMeshData();
    // 40*40*10 / (100*100*25) = 0.064 (rounded corners with R5 endmill reduce slightly by (4-pi)*25*10/250000 ~ 0.00086)
    expect(pocketMesh.removedVolumeRatio).toBeCloseTo(0.063, 2);
  });

  it("applies ball endmill and 118° drill analytical profiles into stock heights", () => {
    const kernel = new MillStockKernel(makeBlockStock(), makeWorkholding(), 256);

    const ball = makeTool({ id: 2, type: "ball_endmill", diameter: 10 });
    kernel.stepSegment(
      makeSeg({ x: -20, y: 0, z: 2 }, { x: -20, y: 0, z: -6 }, { index: 1 }),
      ball
    );
    const hCenterBall = kernel.getHeightAt(-20, 0);
    const hEdgeBall = kernel.getHeightAt(-20 + 3, 0);
    expect(hCenterBall).not.toBeNull();
    expect(hEdgeBall).not.toBeNull();
    // At r=3, theoretical z = -6 + (5 - sqrt(25 - 9)) = -5
    expect(hCenterBall!).toBeCloseTo(-6, 1);
    expect(hEdgeBall!).toBeCloseTo(-5, 0);
    expect(Math.abs(hEdgeBall! - -5)).toBeLessThan(0.35);

    const drill = makeTool({
      id: 3,
      type: "drill",
      diameter: 10,
      taperAngleDeg: 118,
    });
    kernel.stepSegment(
      makeSeg({ x: 20, y: 0, z: 2 }, { x: 20, y: 0, z: -8 }, { index: 2 }),
      drill
    );
    const hCenterDrill = kernel.getHeightAt(20, 0);
    const hSlopeDrill = kernel.getHeightAt(20 + 3, 0);
    const expectedAtR3 = -8 + 3 / Math.tan((59 * Math.PI) / 180);
    expect(hCenterDrill!).toBeCloseTo(-8, 0);
    expect(Math.abs(hSlopeDrill! - expectedAtR3)).toBeLessThan(0.35);
  });

  it("Review Focus #1: allows G0 surface-skimming retracts at Z=0 and Z=-0.03 without false rapid crash, but catches G0 at Z=-1.0", () => {
    const kernel = new MillStockKernel(makeBlockStock(), makeWorkholding(), 256);
    const tool = makeTool({ diameter: 10 });

    const skim0 = kernel.stepSegment(
      makeSeg(
        { x: -30, y: 0, z: 0 },
        { x: 30, y: 0, z: 0 },
        { type: "rapid", index: 1, lineNumber: 20 }
      ),
      tool
    );
    expect(skim0).toHaveLength(0);

    const skim003 = kernel.stepSegment(
      makeSeg(
        { x: -30, y: 10, z: -0.03 },
        { x: 30, y: 10, z: -0.03 },
        { type: "rapid", index: 2, lineNumber: 21 }
      ),
      tool
    );
    expect(skim003).toHaveLength(0);
    expect(kernel.crashMask.every((v) => v === 0)).toBe(true);

    const crashDiags = kernel.stepSegment(
      makeSeg(
        { x: -20, y: -15, z: -1.0 },
        { x: 20, y: -15, z: -1.0 },
        { type: "rapid", index: 3, lineNumber: 22 }
      ),
      tool
    );
    const rapidCrash = crashDiags.find((d) => d.code === "CRASH_RAPID_IN_STOCK");
    expect(rapidCrash).toBeDefined();
    expect(rapidCrash!.severity).toBe("error");
    expect(rapidCrash!.category).toBe("crash");
    expect(rapidCrash!.position).toBeDefined();
    expect(rapidCrash!.position!.x).toBeCloseTo(-20, 0);
    expect(rapidCrash!.position!.y).toBeCloseTo(-15, 0);
    expect(rapidCrash!.position!.z).toBeCloseTo(-1.0, 2);
    expect(kernel.crashMask.some((v) => v === 1)).toBe(true);
  });

  it("ignores machine-coordinate home moves (isMachineCoord === true)", () => {
    const kernel = new MillStockKernel(makeBlockStock(), makeWorkholding(), 256);
    const tool = makeTool();
    const diags = kernel.stepSegment(
      makeSeg(
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: -10 },
        { type: "rapid", isMachineCoord: true }
      ),
      tool
    );
    expect(diags).toHaveLength(0);
    expect(kernel.crashMask.every((v) => v === 0)).toBe(true);
  });

  it("emits CRASH_SPINDLE_OFF_CUT on M05 cut, CRASH_FLUTE_DEPTH_EXCEEDED on deep cut, CRASH_HOLDER_COLLISION on stickout exceed", () => {
    const kernel = new MillStockKernel(
      makeBlockStock({ height: 40 }),
      makeWorkholding(),
      256
    );
    const tool = makeTool({
      diameter: 10,
      fluteLength: 12,
      stickout: 25,
      holderDiameter: 32,
    });

    const m05Diags = kernel.stepSegment(
      makeSeg(
        { x: -20, y: -20, z: -2 },
        { x: 0, y: -20, z: -2 },
        { spindleState: "off", index: 1, lineNumber: 30 }
      ),
      tool
    );
    expect(m05Diags.some((d) => d.code === "CRASH_SPINDLE_OFF_CUT")).toBe(true);

    // Cut deeper than fluteLength (12mm) but <= stickout (25mm) -> warning
    const fluteDiags = kernel.stepSegment(
      makeSeg(
        { x: 20, y: 20, z: 0 },
        { x: 20, y: 20, z: -16 },
        { index: 2, lineNumber: 40 }
      ),
      tool
    );
    const fluteWarn = fluteDiags.find(
      (d) => d.code === "CRASH_FLUTE_DEPTH_EXCEEDED"
    );
    expect(fluteWarn).toBeDefined();
    expect(fluteWarn!.severity).toBe("warning");

    // Cut deeper than stickout (25mm) -> error + CRASH_HOLDER_COLLISION
    const stickoutDiags = kernel.stepSegment(
      makeSeg(
        { x: -25, y: 25, z: 0 },
        { x: -25, y: 25, z: -28 },
        { index: 3, lineNumber: 50 }
      ),
      tool
    );
    expect(
      stickoutDiags.some(
        (d) =>
          d.code === "CRASH_FLUTE_DEPTH_EXCEEDED" && d.severity === "error"
      )
    ).toBe(true);
    expect(
      stickoutDiags.some(
        (d) => d.code === "CRASH_HOLDER_COLLISION" && d.severity === "error"
      )
    ).toBe(true);
  });

  it("emits CRASH_WORKHOLDING when entering vise jaw keep-out zone", () => {
    const kernel = new MillStockKernel(
      makeBlockStock({ height: 25 }),
      makeWorkholding({
        millViseEnabled: true,
        millViseJawHeight: 12,
        millViseJawDepth: 15,
      }),
      256
    );
    const tool = makeTool({ diameter: 10 });

    // Top of vise jaws is at Z = -25 + 12 = -13. Moving above at Z = -10 over y=-55 is safe.
    const safeDiags = kernel.stepSegment(
      makeSeg({ x: 0, y: -55, z: -10 }, { x: 10, y: -55, z: -10 }, { index: 1 }),
      tool
    );
    expect(safeDiags.some((d) => d.code === "CRASH_WORKHOLDING")).toBe(false);

    // Moving into jaw keep-out (y = -55 in [-65, -50], Z = -16 <= -13) crashes
    const hitDiags = kernel.stepSegment(
      makeSeg({ x: 0, y: -55, z: -16 }, { x: 10, y: -55, z: -16 }, { index: 2 }),
      tool
    );
    const viseCrash = hitDiags.find((d) => d.code === "CRASH_WORKHOLDING");
    expect(viseCrash).toBeDefined();
    expect(viseCrash!.severity).toBe("error");
    expect(viseCrash!.category).toBe("crash");
  });

  it("emits COOLANT_DRY_CUT on al6061 when coolant is off, but NOT on delrin", () => {
    const tool = makeTool();

    const aluKernel = new MillStockKernel(
      makeBlockStock({ material: "al6061" }),
      makeWorkholding({ dryCutAllowed: false }),
      256
    );
    const aluDiags = aluKernel.stepSegment(
      makeSeg(
        { x: 0, y: 0, z: -2 },
        { x: 10, y: 0, z: -2 },
        { coolant: "off", index: 1 }
      ),
      tool
    );
    const dryWarn = aluDiags.find((d) => d.code === "COOLANT_DRY_CUT");
    expect(dryWarn).toBeDefined();
    expect(dryWarn!.severity).toBe("warning");
    expect(dryWarn!.category).toBe("coolant");
    expect(dryWarn!.message).toContain("6061-T6 Aluminum");

    const delrinKernel = new MillStockKernel(
      makeBlockStock({ material: "delrin" }),
      makeWorkholding({ dryCutAllowed: false }),
      256
    );
    const delrinDiags = delrinKernel.stepSegment(
      makeSeg(
        { x: 0, y: 0, z: -2 },
        { x: 10, y: 0, z: -2 },
        { coolant: "off", index: 1 }
      ),
      tool
    );
    expect(delrinDiags.some((d) => d.code === "COOLANT_DRY_CUT")).toBe(false);
  });

  it("supports G17 circular arc interpolation and top_front_left datum", () => {
    const kernel = new MillStockKernel(
      makeBlockStock({ datumPreset: "top_front_left" }),
      makeWorkholding(),
      256
    );
    const tool = makeTool({ diameter: 8 });

    // Full circle centered at (50, 50) radius 20 at Z=-5
    kernel.stepSegment(
      makeSeg(
        { x: 70, y: 50, z: -5 },
        { x: 70, y: 50, z: -5 },
        {
          type: "ccw_arc",
          arcCenter: { x: 50, y: 50, z: -5 },
          arcRadius: 20,
          index: 1,
        }
      ),
      tool
    );

    expect(kernel.getHeightAt(50, 70)!).toBeCloseTo(-5, 1);
    expect(kernel.getHeightAt(30, 50)!).toBeCloseTo(-5, 1);
    expect(kernel.getHeightAt(50, 30)!).toBeCloseTo(-5, 1);
    // Center island at (50, 50) should remain untouched
    expect(kernel.getHeightAt(50, 50)!).toBe(0);
  });

  it("clones and restores snapshots identically", () => {
    const kernel = new MillStockKernel(makeBlockStock(), makeWorkholding(), 256);
    const tool = makeTool();

    kernel.stepSegment(
      makeSeg({ x: -10, y: 0, z: -5 }, { x: 10, y: 0, z: -5 }, { index: 1 }),
      tool
    );
    const snap: MillSnapshot = kernel.cloneSnapshot();
    const afterCut = new Float32Array(kernel.heights);

    // Mutate further
    kernel.stepSegment(
      makeSeg({ x: -10, y: 20, z: -12 }, { x: 10, y: 20, z: -12 }, { index: 2 }),
      tool
    );
    expect(kernel.getHeightAt(0, 20)!).toBeCloseTo(-12, 1);

    kernel.restoreSnapshot(snap);
    expect(kernel.heights).toEqual(afterCut);
    expect(kernel.getHeightAt(0, 20)!).toBe(0);
    expect(kernel.getHeightAt(0, 0)!).toBeCloseTo(-5, 1);
  });

  it("builds valid non-NaN mesh buffers for block, cylinder, and 384x384 resolution", () => {
    const blockKernel = new MillStockKernel(
      makeBlockStock(),
      makeWorkholding(),
      256
    );
    const tool = makeTool({ id: 4, diameter: 12 });
    blockKernel.stepSegment(
      makeSeg({ x: -20, y: 0, z: -8 }, { x: 20, y: 0, z: -8 }, { index: 1 }),
      tool
    );
    const blockMesh = blockKernel.buildMeshData({
      colorByTool: true,
      toolColors: { 4: [0.2, 0.7, 0.9] },
    });
    assertValidMeshBuffers(blockMesh);
    expect(blockMesh.removedVolumeRatio).toBeGreaterThan(0);

    const cylKernel = new MillStockKernel(
      makeCylinderStock(),
      makeWorkholding(),
      256
    );
    cylKernel.stepSegment(
      makeSeg({ x: -15, y: 0, z: -5 }, { x: 15, y: 0, z: -5 }, { index: 1 }),
      tool
    );
    const cylMesh = cylKernel.buildMeshData();
    assertValidMeshBuffers(cylMesh);
    expect(cylMesh.removedVolumeRatio).toBeGreaterThan(0);
    // Outside cylinder radius (x=39, y=39 => r = 55.1 > 40) must be excluded
    expect(cylKernel.getHeightAt(39, 39)).toBeNull();

    const hiResKernel = new MillStockKernel(
      makeBlockStock(),
      makeWorkholding(),
      384
    );
    hiResKernel.stepSegment(
      makeSeg({ x: -10, y: 0, z: -4 }, { x: 10, y: 0, z: -4 }, { index: 1 }),
      tool
    );
    const hiResMesh = hiResKernel.buildMeshData();
    assertValidMeshBuffers(hiResMesh);
    // Greedy merging should keep vertex count far below unmerged 384*384*4 (589,824)
    expect(hiResMesh.positions.length / 3).toBeLessThan(60000);
  });

  it("supports helical G17 arcs, detects holder collision against uncut walls, and tags machinedAttr (-1, 0, 1)", () => {
    const kernel = new MillStockKernel(makeBlockStock(), makeWorkholding(), 256);
    const narrowShortTool = makeTool({
      id: 5,
      diameter: 6,
      fluteLength: 10,
      stickout: 10,
      holderDiameter: 30,
    });

    // Helical G17 CW ramp from Z=0 to Z=-4 around (0,0) radius 12
    kernel.stepSegment(
      makeSeg(
        { x: 12, y: 0, z: 0 },
        { x: 12, y: 0, z: -4 },
        {
          type: "cw_arc",
          arcCenter: { x: 0, y: 0, z: 0 },
          arcRadius: 12,
          index: 1,
        }
      ),
      narrowShortTool
    );
    expect(kernel.getHeightAt(12, 0)!).toBeCloseTo(-4, 0);
    expect(kernel.getHeightAt(-12, 0)!).toBeCloseTo(-2, 0);

    // Plunge to Z=-12 near uncut stock at (30, 30): holder bottom is at Z=-2, hits Z=0 uncut shoulder
    const holderDiags = kernel.stepSegment(
      makeSeg({ x: 30, y: 30, z: -5 }, { x: 30, y: 30, z: -12 }, { index: 2 }),
      narrowShortTool
    );
    expect(
      holderDiags.some(
        (d) => d.code === "CRASH_HOLDER_COLLISION" && d.severity === "error"
      )
    ).toBe(true);

    const mesh = kernel.buildMeshData();
    assertValidMeshBuffers(mesh);
    let hasRaw = false;
    let hasMachined = false;
    let hasCrash = false;
    for (let i = 0; i < mesh.machinedAttr.length; i++) {
      const v = mesh.machinedAttr[i];
      if (v === 0) hasRaw = true;
      else if (v === 1) hasMachined = true;
      else if (v === -1) hasCrash = true;
    }
    expect(hasRaw).toBe(true);
    expect(hasMachined).toBe(true);
    expect(hasCrash).toBe(true);
  });

  it("1-pass capsule sweep: horizontal face_mill cut, dry cut, first-entry rapid crash, holder collision, and vise jaw overlap", () => {
    const stock = makeBlockStock({ width: 100, depth: 100, height: 25 });
    const kernel = new MillStockKernel(stock, makeWorkholding(), 256);
    const faceMill = makeTool({
      id: 7,
      name: "FACE_MILL_50",
      type: "face_mill",
      diameter: 50,
      fluteLength: 10,
      stickout: 30,
      holderDiameter: 60,
    });

    // 1. Clean diagonal horizontal cut across block with coolant ON
    const cleanDiags = kernel.stepSegment(
      makeSeg(
        { x: -30, y: -20, z: -3 },
        { x: 30, y: 20, z: -3 },
        { index: 1, lineNumber: 10 }
      ),
      faceMill
    );
    expect(cleanDiags).toEqual([]);
    // Endpoints, midpoint, and outer edge within R=25 should be cut to -3; far corners untouched at 0
    expect(kernel.getHeightAt(-30, -20)!).toBeCloseTo(-3, 4);
    expect(kernel.getHeightAt(0, 0)!).toBeCloseTo(-3, 4);
    expect(kernel.getHeightAt(30, 20)!).toBeCloseTo(-3, 4);
    expect(kernel.getHeightAt(-45, 45)!).toBe(0);
    // Check machinedMask and toolIdMask on cut cell
    const midIdx =
      Math.floor((0 - kernel.yMin) / kernel.dy) * kernel.resolution +
      Math.floor((0 - kernel.xMin) / kernel.dx);
    expect(kernel.machinedMask[midIdx]).toBe(1);
    expect(kernel.toolIdMask[midIdx]).toBe(7);
    expect(kernel.crashMask[midIdx]).toBe(0);

    // 2. Dry cut warning on horizontal flat_endmill move (coolant off)
    const endmill = makeTool({
      id: 2,
      name: "ENDMILL_20",
      type: "flat_endmill",
      diameter: 20,
      fluteLength: 15,
      stickout: 20,
      holderDiameter: 30,
    });
    const dryDiags = kernel.stepSegment(
      makeSeg(
        { x: -45, y: 40, z: -2 },
        { x: 45, y: 40, z: -2 },
        { coolant: "off", index: 2, lineNumber: 20 }
      ),
      endmill
    );
    const dryWarn = dryDiags.find((d) => d.code === "COOLANT_DRY_CUT");
    expect(dryWarn).toBeDefined();
    expect(dryWarn!.severity).toBe("warning");
    expect(dryWarn!.position!.z).toBeCloseTo(-2, 4);

    // 3. Rapid crash entering stock from outside (-70, 30) -> (0, 30) at Z=-5:
    // Block X spans [-50, +50], tool R=10 => earliest entry into uncut stock is near x = -50 (NOT x = 0 or -35)
    const rapidCrashKernel = new MillStockKernel(
      makeBlockStock({ width: 100, depth: 100, height: 25 }),
      makeWorkholding(),
      256
    );
    const rapidDiags = rapidCrashKernel.stepSegment(
      makeSeg(
        { x: -70, y: 30, z: -5 },
        { x: 0, y: 30, z: -5 },
        { type: "rapid", index: 3, lineNumber: 30 }
      ),
      endmill
    );
    const rapidCrash = rapidDiags.find((d) => d.code === "CRASH_RAPID_IN_STOCK");
    expect(rapidCrash).toBeDefined();
    expect(rapidCrash!.position!.x).toBeLessThan(-49);
    expect(rapidCrash!.position!.x).toBeGreaterThanOrEqual(-50.5);
    expect(rapidCrash!.position!.y).toBeCloseTo(30, 0);
    expect(rapidCrash!.position!.z).toBeCloseTo(-5, 4);

    // 4. Horizontal move with holder colliding with uncut stock (stickout=5, tz=-8 => holderBottom=-3 < 0)
    const shortEndmill = makeTool({
      id: 3,
      type: "flat_endmill",
      diameter: 10,
      fluteLength: 5,
      stickout: 5,
      holderDiameter: 30,
    });
    const holderDiags = rapidCrashKernel.stepSegment(
      makeSeg(
        { x: -65, y: -30, z: -8 },
        { x: -30, y: -30, z: -8 },
        { index: 4, lineNumber: 40 }
      ),
      shortEndmill
    );
    const holderCrash = holderDiags.find(
      (d) => d.code === "CRASH_HOLDER_COLLISION"
    );
    expect(holderCrash).toBeDefined();
    expect(holderCrash!.position!.x).toBeLessThan(-49);
    expect(holderCrash!.position!.z).toBeCloseTo(-3, 4);

    // 5. Horizontal segment crossing vise jaw keep-out zone when start & end are outside jaw X bounds
    const jawKernel = new MillStockKernel(
      makeBlockStock({ width: 100, depth: 100, height: 25 }),
      makeWorkholding({
        millViseEnabled: true,
        millViseJawHeight: 12,
        millViseJawDepth: 15,
      }),
      256
    );
    // Jaw spans x in [-50, 50], y in [-65, -50], top at Z = -13. Segment crosses y = -55 from x = -80 to x = 80.
    const jawDiags = jawKernel.stepSegment(
      makeSeg(
        { x: -80, y: -55, z: -15 },
        { x: 80, y: -55, z: -15 },
        { index: 5, lineNumber: 50 }
      ),
      endmill
    );
    const jawCrash = jawDiags.find((d) => d.code === "CRASH_WORKHOLDING");
    expect(jawCrash).toBeDefined();
    expect(jawCrash!.position!.x).toBeCloseTo(-60, 0);
  });
});
