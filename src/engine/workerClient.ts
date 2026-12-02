import type { MeshFrameOptions, SimConfig } from "./stock/simulate";
import type { Diagnostic, ParseResult, StockMeshBuffers } from "./types";
import type { WorkerRequest, WorkerResponse } from "./worker";

export type FrameOpts = MeshFrameOptions;

export interface SimulateResponse {
  parseResult: ParseResult;
  diagnostics: Diagnostic[];
  totalSegments: number;
  initialMesh: StockMeshBuffers;
}

export interface FrameResponse {
  targetIndex: number;
  mesh: StockMeshBuffers;
}

export class StaleRequestError extends Error {
  readonly isCancelled = true;

  constructor(message = "Request superseded by a newer request") {
    super(message);
    this.name = "StaleRequestError";
  }
}

interface PendingRequest {
  kind: "SIMULATE" | "GET_FRAME";
  resolve: (value: never) => void;
  reject: (reason?: unknown) => void;
}

export class SimulationWorkerClient {
  private readonly worker: Worker;
  private readonly pending = new Map<number, PendingRequest>();
  private nextRequestId = 0;
  private latestSimRequestId = 0;
  private latestFrameRequestId = 0;
  private disposed = false;

  private readonly onMessage = (event: MessageEvent<WorkerResponse>) => {
    const data = event.data;
    if (!data || typeof data.requestId !== "number") return;

    const entry = this.pending.get(data.requestId);
    if (!entry) return;
    this.pending.delete(data.requestId);

    if (data.type === "ERROR") {
      entry.reject(new Error(data.message));
      return;
    }

    if (data.type === "SIMULATED") {
      if (data.requestId !== this.latestSimRequestId) {
        entry.reject(new StaleRequestError());
        return;
      }
      (entry.resolve as (v: SimulateResponse) => void)({
        parseResult: data.parseResult,
        diagnostics: data.diagnostics,
        totalSegments: data.totalSegments,
        initialMesh: data.initialMesh,
      });
      return;
    }

    if (data.type === "FRAME") {
      if (data.requestId !== this.latestFrameRequestId) {
        entry.reject(new StaleRequestError());
        return;
      }
      (entry.resolve as (v: FrameResponse) => void)({
        targetIndex: data.targetIndex,
        mesh: data.mesh,
      });
    }
  };

  private readonly onError = (event: ErrorEvent) => {
    const err = new Error(event.message || "Simulation worker error");
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      entry.reject(err);
    }
  };

  constructor(worker?: Worker) {
    this.worker =
      worker ??
      new Worker(new URL("./worker.ts", import.meta.url), {
        type: "module",
      });
    this.worker.addEventListener("message", this.onMessage as EventListener);
    this.worker.addEventListener("error", this.onError as EventListener);
  }

  private cancelPendingByKind(
    kinds: ReadonlySet<"SIMULATE" | "GET_FRAME">,
    reason: string
  ): void {
    for (const [id, entry] of this.pending.entries()) {
      if (kinds.has(entry.kind)) {
        this.pending.delete(id);
        entry.reject(new StaleRequestError(reason));
      }
    }
  }

  simulate(
    source: string,
    config: SimConfig,
    opts?: FrameOpts
  ): Promise<SimulateResponse> {
    if (this.disposed) {
      return Promise.reject(new StaleRequestError("Worker client disposed"));
    }

    this.cancelPendingByKind(
      new Set(["SIMULATE", "GET_FRAME"]),
      "Superseded by newer simulation"
    );

    const requestId = ++this.nextRequestId;
    this.latestSimRequestId = requestId;
    // Reset latest frame id so any in-flight frame from old simulation is ignored
    this.latestFrameRequestId = 0;

    return new Promise<SimulateResponse>((resolve, reject) => {
      this.pending.set(requestId, {
        kind: "SIMULATE",
        resolve: resolve as (v: never) => void,
        reject,
      });
      const req: WorkerRequest = {
        type: "SIMULATE",
        requestId,
        source,
        config,
        colorByTool: opts?.colorByTool,
        cutaway: opts?.cutaway,
      };
      this.worker.postMessage(req);
    });
  }

  getFrame(targetIndex: number, opts?: FrameOpts): Promise<FrameResponse> {
    if (this.disposed) {
      return Promise.reject(new StaleRequestError("Worker client disposed"));
    }

    this.cancelPendingByKind(
      new Set(["GET_FRAME"]),
      "Superseded by newer frame request"
    );

    const requestId = ++this.nextRequestId;
    this.latestFrameRequestId = requestId;

    return new Promise<FrameResponse>((resolve, reject) => {
      this.pending.set(requestId, {
        kind: "GET_FRAME",
        resolve: resolve as (v: never) => void,
        reject,
      });
      const req: WorkerRequest = {
        type: "GET_FRAME",
        requestId,
        targetIndex,
        colorByTool: opts?.colorByTool,
        cutaway: opts?.cutaway,
      };
      this.worker.postMessage(req);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.worker.removeEventListener("message", this.onMessage as EventListener);
    this.worker.removeEventListener("error", this.onError as EventListener);
    this.cancelPendingByKind(
      new Set(["SIMULATE", "GET_FRAME"]),
      "Worker client disposed"
    );
    this.worker.terminate();
  }
}
