import { describe, expect, it } from "vitest";
import { CheckpointStore } from "../../src/engine/stock/checkpoints";
import { LatheStockKernel } from "../../src/engine/stock/latheKernel";
import { MillStockKernel } from "../../src/engine/stock/millKernel";
import {
  runSimulation,
  type SimConfig,
} from "../../src/engine/stock/simulate";
import {
  createWorkerMessageHandler,
  type WorkerRequest,
  type WorkerResponse,
} from "../../src/engine/worker";
import { SimulationWorkerClient } from "../../src/engine/workerClient";
import type {
  StockConfig,
  ToolDef,
  WorkOffsetTable,
  WorkholdingConfig,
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

function makeMillConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  const stock: StockConfig = {
    shape: "block",
    width: 100,
    depth: 80,
    height: 25,
    diameter: 100,
    length: 80,
    innerDiameter: 0,
    material: "al6061",
    datumPreset: "top_center",
    displayUnits: "mm",
  };
  const workholding: WorkholdingConfig = {
    millViseEnabled: false,
    millViseJawHeight: 10,
    millViseJawDepth: 15,
    latheChuckZ: -60,
    latheChuckEnabled: false,
    latheTurret: "rear",
    dryCutAllowed: false,
  };
  const tools: Record<number, ToolDef> = {
    1: {
      id: 1,
      name: "EM10",
      type: "flat_endmill",
      diameter: 10,
      cornerRadius: 0,
      fluteLength: 25,
      stickout: 45,
      holderDiameter: 32,
      wearRadius: 0,
      wearLength: 0,
    },
    2: {
      id: 2,
      name: "DRILL8",
      type: "drill",
      diameter: 8,
      cornerRadius: 0,
      fluteLength: 35,
      stickout: 55,
      holderDiameter: 25,
      taperAngleDeg: 118,
      wearRadius: 0,
      wearLength: 0,
    },
  };
  return {
    machine: "mill",
    dialect: "haas",
    stock,
    workholding,
    workOffsets: makeWorkOffsets(),
    tools,
    cutterCompMode: "control",
    resolution: 256,
    ...overrides,
  };
}

function makeLatheConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  const stock: StockConfig = {
    shape: "cylinder",
    width: 50,
    depth: 50,
    height: 80,
    diameter: 50,
    length: 80,
    innerDiameter: 0,
    material: "brass360",
    datumPreset: "lathe_front_face",
    displayUnits: "mm",
  };
  const workholding: WorkholdingConfig = {
    millViseEnabled: false,
    millViseJawHeight: 10,
    millViseJawDepth: 15,
    latheChuckZ: -65,
    latheChuckEnabled: true,
    latheTurret: "rear",
    dryCutAllowed: false,
  };
  const tools: Record<number, ToolDef> = {
    1: {
      id: 1,
      name: "OD_TURN",
      type: "lathe_od_turn",
      diameter: 12,
      cornerRadius: 0.4,
      fluteLength: 20,
      stickout: 40,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
      isoQuadrant: 3,
    },
    2: {
      id: 2,
      name: "OD_THREAD",
      type: "lathe_thread",
      diameter: 12,
      cornerRadius: 0.1,
      fluteLength: 20,
      stickout: 40,
      holderDiameter: 25,
      wearRadius: 0,
      wearLength: 0,
      isoQuadrant: 3,
    },
  };
  return {
    machine: "lathe",
    dialect: "fanuc",
    stock,
    workholding,
    workOffsets: makeWorkOffsets(),
    tools,
    cutterCompMode: "wear",
    ...overrides,
  };
}

describe("CheckpointStore", () => {
  it("stores snapshots and resolves nearest checkpoint <= targetIndex", () => {
    const store = new CheckpointStore(5);
    const kernel = new MillStockKernel(
      makeMillConfig().stock,
      makeMillConfig().workholding,
      256
    );
    expect(store.findNearestBefore(0)).toBeNull();

    store.save(-1, { kind: "mill", data: kernel.cloneSnapshot() });
    kernel.heights[0] = -2;
    store.save(4, { kind: "mill", data: kernel.cloneSnapshot() });
    kernel.heights[0] = -5;
    store.save(9, { kind: "mill", data: kernel.cloneSnapshot() });

    expect(store.findNearestBefore(-2)).toBeNull();
    expect(store.findNearestBefore(-1)?.segmentIndex).toBe(-1);
    expect(store.findNearestBefore(0)?.segmentIndex).toBe(-1);
    expect(store.findNearestBefore(4)?.segmentIndex).toBe(4);
    expect(store.findNearestBefore(8)?.segmentIndex).toBe(4);
    expect(store.findNearestBefore(9)?.segmentIndex).toBe(9);
    expect(store.findNearestBefore(99)?.segmentIndex).toBe(9);

    store.clear();
    expect(store.findNearestBefore(9)).toBeNull();
  });
});

describe("runSimulation & checkpoint scrubbing", () => {
  it("keeps the G77 path available while freezing stock verification before the undercut", () => {
    const config = makeMillConfig();
    const source = "G21 G90 G17\nT1 M6 G43 H1\nS1000 M3 M8\nG0 Z15\nG1 Z-3 F100\nG0 Z15\nG77 X12 Z-24 R-32 I1 F100\nG80\nG0 X-10\nG1 Z-6 F100\nM9\nM30";
    const simulation = runSimulation(source, config);
    const firstBackBore = simulation.parseResult.segments.find((s) => s.cycleTag === "G77")!;
    const last = simulation.parseResult.segments.at(-1)!;
    expect(last.lineNumber).toBe(10);
    expect(simulation.diagnostics).toContainEqual(expect.objectContaining({
      code: "STOCK_VERIFICATION_INCOMPLETE", lineNumber: 7,
    }));
    const startAmount = simulation.getMeshAtSegment(firstBackBore.index - 1).removedVolumeRatio;
    expect(startAmount).toBeGreaterThan(0);
    expect(simulation.getMeshAtSegment(last.index).removedVolumeRatio).toBe(startAmount);
    expect(simulation.getMeshAtSegment(-1).removedVolumeRatio).toBe(0);
    expect(simulation.getMeshAtSegment(last.index).removedVolumeRatio).toBe(startAmount);
  });

  it("scrubs mill programs forward & backward bit-identically to linear replay", () => {
    const gcode = `
G90 G21 G17 G54
T1 M6
G43 H1
S8000 M3
M8
G0 X-35. Y-20. Z5.
G1 Z-4. F400.
G1 X35. F900.
G1 Y0.
G1 X-35.
G1 Y20.
G1 X35.
G0 Z25.
M9
T2 M6
G43 H2
S3000 M3
M8
G83 X-20. Y-10. Z-14. Q4. R2. F240.
X0. Y-10.
X20. Y-10.
X20. Y10.
X0. Y10.
X-20. Y10.
G80
G0 Z25.
M9
M30
`;
    const cfg = makeMillConfig();
    const session = runSimulation(gcode, cfg);

    expect(session.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const total = session.parseResult.segments.length;
    expect(total).toBeGreaterThan(20);
    expect(session.segmentTools.length).toBe(total);

    const blankMesh = session.getMeshAtSegment(-1);
    expect(blankMesh.removedVolumeRatio).toBe(0);

    const endMesh = session.getMeshAtSegment(total - 1);
    expect(endMesh.removedVolumeRatio).toBeGreaterThan(0.01);
    expect(session.getMeshAtSegment(total + 50).removedVolumeRatio).toBe(
      endMesh.removedVolumeRatio
    );

    // Build ground-truth linear replay meshes at multiple checkpoints/non-checkpoints
    const sampleTargets = [-1, 3, 7, Math.floor(total / 2), total - 3, total - 1];
    const groundTruth = new Map<number, ReturnType<MillStockKernel["buildMeshData"]>>();
    const refKernel = new MillStockKernel(cfg.stock, cfg.workholding, 256);
    groundTruth.set(-1, refKernel.buildMeshData());
    for (let i = 0; i < total; i++) {
      refKernel.stepSegment(
        session.parseResult.segments[i],
        session.segmentTools[i],
        cfg.workholding.dryCutAllowed
      );
      if (sampleTargets.includes(i)) {
        groundTruth.set(i, refKernel.buildMeshData());
      }
    }

    // Scrub out-of-order: forward, backward, jump to start, jump to end
    const scrubOrder = [
      total - 1,
      7,
      Math.floor(total / 2),
      -1,
      total - 3,
      3,
      total - 1,
    ];
    for (const idx of scrubOrder) {
      const mesh = session.getMeshAtSegment(idx);
      const expected = groundTruth.get(idx)!;
      expect(mesh.removedVolumeRatio).toBe(expected.removedVolumeRatio);
      expect(mesh.positions).toEqual(expected.positions);
      expect(mesh.normals).toEqual(expected.normals);
      expect(mesh.colors).toEqual(expected.colors);
      expect(mesh.machinedAttr).toEqual(expected.machinedAttr);
      expect(mesh.indices).toEqual(expected.indices);
    }

    // Color-by-tool changes colors compared to material mode
    const toolColorMesh = session.getMeshAtSegment(total - 1, {
      colorByTool: true,
    });
    expect(toolColorMesh.colors).not.toEqual(endMesh.colors);
  });

  it("scrubs lathe programs bit-identically and supports cutaway views", () => {
    const gcode = `
G99 G21 G18
G50 S2500
T0101
G96 S180 M03
M08
G0 X52. Z2.
G1 X40. Z0. F0.25
G1 Z-40.
G1 X52.
G0 Z2.
M09
T0202
G97 S900 M03
M08
G0 X44. Z2.
G76 P010060 Q100 R0.05
G76 X38.16 Z-25. P920 Q300 F1.5
G0 X60. Z20.
M09
M30
`;
    const cfg = makeLatheConfig();
    const session = runSimulation(gcode, cfg);
    expect(session.diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    const total = session.parseResult.segments.length;
    expect(total).toBeGreaterThan(5);

    const targets = [-1, 2, Math.floor(total / 2), total - 1];
    const refKernel = new LatheStockKernel(cfg.stock, cfg.workholding);
    const truth = new Map<number, ReturnType<LatheStockKernel["buildMeshData"]>>();
    truth.set(-1, refKernel.buildMeshData({ cutaway: "half" }));
    for (let i = 0; i < total; i++) {
      refKernel.stepSegment(
        session.parseResult.segments[i],
        session.segmentTools[i],
        cfg.workholding.dryCutAllowed
      );
      if (targets.includes(i)) {
        truth.set(i, refKernel.buildMeshData({ cutaway: "half" }));
      }
    }

    for (const idx of [total - 1, 2, -1, Math.floor(total / 2)]) {
      const m = session.getMeshAtSegment(idx, { cutaway: "half" });
      const exp = truth.get(idx)!;
      expect(m.removedVolumeRatio).toBe(exp.removedVolumeRatio);
      expect(m.positions).toEqual(exp.positions);
      expect(m.threadAttr).toEqual(exp.threadAttr);
      expect(m.indices).toEqual(exp.indices);
    }

    const fullMesh = session.getMeshAtSegment(total - 1, { cutaway: "none" });
    const halfMesh = session.getMeshAtSegment(total - 1, { cutaway: "half" });
    expect(fullMesh.threadAttr?.some((v) => v > 0)).toBe(true);
    expect(halfMesh.positions.length).not.toBe(fullMesh.positions.length);
  });

  it("merges, deduplicates, and sorts Pass 1 + Pass 2 diagnostics by lineNumber then segmentIndex", () => {
    const gcode = `
G90 G21 G17 G54
T1 M6
G43 H2
S6000 M3
M9
G0 X0. Y0. Z-15.
G1 X20. F500.
G0 Z25.
M30
`;
    const cfg = makeMillConfig();
    const session = runSimulation(gcode, cfg);
    const codes = session.diagnostics.map((d) => d.code);

    expect(codes).toContain("OFFSET_H_MISMATCH");
    expect(codes).toContain("CRASH_RAPID_IN_STOCK");
    expect(codes).toContain("COOLANT_DRY_CUT");

    // Verify sorted order
    for (let i = 1; i < session.diagnostics.length; i++) {
      const prev = session.diagnostics[i - 1];
      const curr = session.diagnostics[i];
      const prevLine = prev.lineNumber;
      const currLine = curr.lineNumber;
      const prevSeg = prev.segmentIndex ?? -1;
      const currSeg = curr.segmentIndex ?? -1;
      expect(
        prevLine < currLine || (prevLine === currLine && prevSeg <= currSeg)
      ).toBe(true);
    }

    // Verify deduplication on (code, lineNumber, segmentIndex)
    const keys = session.diagnostics.map(
      (d) => `${d.code}::${d.lineNumber}::${d.segmentIndex ?? -1}`
    );
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("worker & SimulationWorkerClient", () => {
  it("suspends verification for incomplete tool geometry and uses the completed comment in the worker", () => {
    const config = makeMillConfig();
    const incomplete = "(T7 6 mm flat end mill, stickout 22 mm)";
    const complete = "(T7 6 mm flat end mill, stickout 22 mm, flute length 10 mm, holder 28 mm)";
    const program = "G21 G90\nT7 M6 G43 H7\nS1000 M3 M8\nG0 Z10\nG1 Z-1 F100\nM9\nM30";
    const missing = runSimulation(`${incomplete}\n${program}`, config);
    expect(missing.parseResult.segments).toEqual([]);
    expect(missing.diagnostics).toContainEqual(expect.objectContaining({
      code: "VERIFICATION_INCOMPLETE", lineNumber: 1,
    }));
    expect(missing.parseResult.toolCommentDrafts?.[0].missing).toEqual(["fluteLength", "holderDiameter"]);

    const resolved = runSimulation(`${complete}\n${program}`, config);
    const cut = resolved.parseResult.segments.find((segment) => segment.type === "linear");
    expect(cut?.end.z).toBe(-1);
    expect(resolved.segmentTools[cut!.index]).toMatchObject({ id: 7, diameter: 6, holderDiameter: 28 });
    expect(resolved.getMeshAtSegment(cut!.index).removedVolumeRatio).toBeGreaterThan(0);
    expect(resolved.diagnostics.some((d) => d.code === "TOOL_NOT_DEFINED")).toBe(false);
    expect(config.tools[7]).toBeUndefined();
  });

  it.each([[98, 15, false], [99, 2, true]] as const)(
    "preserves the Haas G%s clearance between G72 holes in the worker",
    (retract, traverseZ, collides) => {
      const config = makeMillConfig();
      config.workholding.millViseEnabled = true;
      config.workholding.millViseJawHeight = 31;
      const responses: WorkerResponse[] = [];
      const handle = createWorkerMessageHandler((response) => responses.push(response));
      handle({
        type: "SIMULATE",
        requestId: 1,
        config,
        source: `G21 G90 G17\nT2 M6 G43 H2\nS1000 M3 M8\nG0 Y-65 Z15\nG${retract} G81 Z-3 R2 F100 L0\nG72 I65 J90 L2\nG80\nM9\nM30`,
      });
      const response = responses[0];
      if (response.type !== "SIMULATED") throw new Error("Worker simulation failed");
      const traverse = response.parseResult.segments.find(
        (segment) => segment.lineNumber === 6 && segment.start.y < -60 && Math.abs(segment.end.y) < 0.01
      );
      expect(traverse?.start.z).toBe(traverseZ);
      expect(traverse?.end.z).toBe(traverseZ);
      expect(response.diagnostics.some((d) =>
        d.code === "CRASH_WORKHOLDING" && d.segmentIndex === traverse?.index
      )).toBe(collides);
    }
  );

  it.each([[98, 15, false], [99, 2, true]] as const)(
    "reports the Haas G%s traverse and vise collision through the worker",
    (retract, traverseZ, collides) => {
      const config = makeMillConfig();
      config.workholding.millViseEnabled = true;
      config.workholding.millViseJawHeight = 31;
      const responses: WorkerResponse[] = [];
      const handle = createWorkerMessageHandler((response) => responses.push(response));
      handle({
        type: "SIMULATE",
        requestId: 1,
        config,
        source: `G21 G90 G17\nT2 M6 G43 H2\nS1000 M3 M8\nG0 Y-65 Z15\nG${retract} G81 Z-3 R2 F100\nY0\nG80\nM9\nM30`,
      });
      const response = responses[0];
      if (response.type !== "SIMULATED") throw new Error("Worker simulation failed");
      const traverse = response.parseResult.segments.find(
        (segment) => segment.lineNumber === 6 && segment.start.y !== segment.end.y
      );
      expect(traverse?.start.z).toBe(traverseZ);
      expect(traverse?.end.z).toBe(traverseZ);
      expect(response.diagnostics.some((d) =>
        d.code === "CRASH_WORKHOLDING" && d.segmentIndex === traverse?.index
      )).toBe(collides);
    }
  );

  it("transfers mesh ArrayBuffers zero-copy in worker handler", () => {
    const posted: { msg: WorkerResponse; transfer: Transferable[] }[] = [];
    const handle = createWorkerMessageHandler((msg, transfer) => {
      posted.push({ msg, transfer: transfer ?? [] });
    });

    const cfg = makeMillConfig();
    const gcode = `
G90 G21 G17 G54
T1 M6
G43 H1
S8000 M3
M8
G0 X0. Y0. Z5.
G1 Z-3. F400.
G1 X25. F800.
G0 Z25.
M9
M30
`;

    // Frame before simulate returns ERROR
    handle({ type: "GET_FRAME", requestId: 1, targetIndex: 0 });
    expect(posted[0].msg.type).toBe("ERROR");

    handle({ type: "SIMULATE", requestId: 2, source: gcode, config: cfg });
    const simResp = posted[1].msg;
    expect(simResp.type).toBe("SIMULATED");
    if (simResp.type === "SIMULATED") {
      expect(simResp.requestId).toBe(2);
      expect(simResp.totalSegments).toBeGreaterThan(2);
      expect(posted[1].transfer).toContain(simResp.initialMesh.positions.buffer);
      expect(posted[1].transfer).toContain(simResp.initialMesh.normals.buffer);
      expect(posted[1].transfer).toContain(simResp.initialMesh.colors.buffer);
      expect(posted[1].transfer).toContain(simResp.initialMesh.machinedAttr.buffer);
      expect(posted[1].transfer).toContain(simResp.initialMesh.indices.buffer);
      expect(new Set(posted[1].transfer).size).toBe(posted[1].transfer.length);
    }

    handle({ type: "GET_FRAME", requestId: 3, targetIndex: 1, colorByTool: true });
    const frameResp = posted[2].msg;
    expect(frameResp.type).toBe("FRAME");
    if (frameResp.type === "FRAME") {
      expect(frameResp.requestId).toBe(3);
      expect(frameResp.targetIndex).toBe(1);
      expect(posted[2].transfer.length).toBe(5);
    }
  });

  it("ignores stale requestId responses during rapid typing or scrubbing", async () => {
    // Build a deferred mock Worker to simulate out-of-order async replies
    const msgListeners = new Set<(ev: MessageEvent<WorkerResponse>) => void>();
    const errListeners = new Set<(ev: ErrorEvent) => void>();
    const inbox: WorkerRequest[] = [];
    const queuedReplies: WorkerResponse[] = [];

    const handle = createWorkerMessageHandler((msg) => {
      queuedReplies.push(msg);
    });

    const mockWorker = {
      postMessage(msg: WorkerRequest) {
        inbox.push(msg);
        handle(msg);
      },
      addEventListener(type: string, fn: EventListener) {
        if (type === "message") {
          msgListeners.add(fn as (ev: MessageEvent<WorkerResponse>) => void);
        } else if (type === "error") {
          errListeners.add(fn as (ev: ErrorEvent) => void);
        }
      },
      removeEventListener(type: string, fn: EventListener) {
        if (type === "message") {
          msgListeners.delete(fn as (ev: MessageEvent<WorkerResponse>) => void);
        } else if (type === "error") {
          errListeners.delete(fn as (ev: ErrorEvent) => void);
        }
      },
      terminate() {
        msgListeners.clear();
        errListeners.clear();
      },
    } as unknown as Worker;

    const emitReply = (msg: WorkerResponse) => {
      for (const fn of msgListeners) {
        fn({ data: msg } as MessageEvent<WorkerResponse>);
      }
    };

    const client = new SimulationWorkerClient(mockWorker);
    const cfg = makeMillConfig();
    const gcodeA = "G90 G21 G17 G54\nT1 M6\nG43 H1\nS6000 M3\nM8\nG0 X0. Y0. Z5.\nG1 Z-2. F400.\nM9\nM30";
    const gcodeB = "G90 G21 G17 G54\nT1 M6\nG43 H1\nS6000 M3\nM8\nG0 X0. Y0. Z5.\nG1 Z-5. F400.\nG1 X20.\nM9\nM30";

    const simP1 = client.simulate(gcodeA, cfg);
    const simP2 = client.simulate(gcodeB, cfg);

    // Deliver stale response (id=1) first, then latest (id=2)
    expect(queuedReplies.length).toBe(2);
    emitReply(queuedReplies[0]);
    emitReply(queuedReplies[1]);

    await expect(simP1).rejects.toThrow();
    const res2 = await simP2;
    expect(res2.totalSegments).toBe(3);

    // Rapid scrubbing: issue frame(1) then frame(2), deliver frame(2) then stale frame(1)
    const f1 = client.getFrame(1);
    const f2 = client.getFrame(2);
    const frameReply1 = queuedReplies[2];
    const frameReply2 = queuedReplies[3];
    emitReply(frameReply2);
    emitReply(frameReply1);

    await expect(f1).rejects.toThrow();
    const frame2 = await f2;
    expect(frame2.targetIndex).toBe(2);

    // dispose() rejects any pending request and further calls
    const f3 = client.getFrame(0);
    client.dispose();
    await expect(f3).rejects.toThrow();
    await expect(client.getFrame(0)).rejects.toThrow();
  });

  it("guards non-finite targetIndex in getMeshAtSegment and malformed requests in worker handler", () => {
    const cfg = makeMillConfig();
    const gcode = `
G90 G21 G17 G54
T1 M6
G43 H1
S8000 M3
M8
G0 X0. Y0. Z5.
G1 Z-3. F400.
G1 X25. F800.
G0 Z25.
M9
M30
`;
    const session = runSimulation(gcode, cfg);
    const nanMesh = session.getMeshAtSegment(Number.NaN);
    expect(nanMesh.removedVolumeRatio).toBe(0);
    const infMesh = session.getMeshAtSegment(Number.POSITIVE_INFINITY);
    expect(infMesh.removedVolumeRatio).toBe(0);

    const posted: WorkerResponse[] = [];
    const handle = createWorkerMessageHandler((msg) => {
      posted.push(msg);
    });
    handle(undefined as unknown as WorkerRequest);
    expect(posted.length).toBe(1);
    expect(posted[0]).toMatchObject({
      type: "ERROR",
      requestId: -1,
    });
  });
});
