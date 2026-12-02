import {
  runSimulation,
  type MeshFrameOptions,
  type SimConfig,
  type SimulationSession,
} from "./stock/simulate";
import type { Diagnostic, ParseResult, StockMeshBuffers } from "./types";

export type WorkerRequest =
  | {
      type: "SIMULATE";
      requestId: number;
      source: string;
      config: SimConfig;
      colorByTool?: boolean;
      cutaway?: "none" | "quarter" | "half";
    }
  | {
      type: "GET_FRAME";
      requestId: number;
      targetIndex: number;
      colorByTool?: boolean;
      cutaway?: "none" | "quarter" | "half";
    };

export type WorkerResponse =
  | {
      type: "SIMULATED";
      requestId: number;
      parseResult: ParseResult;
      diagnostics: Diagnostic[];
      totalSegments: number;
      initialMesh: StockMeshBuffers;
    }
  | {
      type: "FRAME";
      requestId: number;
      targetIndex: number;
      mesh: StockMeshBuffers;
    }
  | {
      type: "ERROR";
      requestId: number;
      message: string;
    };

export function collectMeshTransferables(
  mesh: StockMeshBuffers
): Transferable[] {
  const seen = new Set<ArrayBuffer>();
  const add = (buf: ArrayBufferLike) => {
    if (buf instanceof ArrayBuffer) {
      seen.add(buf);
    }
  };

  add(mesh.positions.buffer);
  add(mesh.normals.buffer);
  add(mesh.colors.buffer);
  add(mesh.machinedAttr.buffer);
  if (mesh.threadAttr) {
    add(mesh.threadAttr.buffer);
  }
  add(mesh.indices.buffer);

  return Array.from(seen);
}

export type WorkerPostFn = (
  message: WorkerResponse,
  transfer?: Transferable[]
) => void;

export function createWorkerMessageHandler(
  post: WorkerPostFn
): (req: WorkerRequest) => void {
  let activeSession: SimulationSession | null = null;

  return (req: WorkerRequest): void => {
    try {
      if (req.type === "SIMULATE") {
        const session = runSimulation(req.source, req.config);
        activeSession = session;
        const totalSegments = session.parseResult.segments.length;
        const frameOpts: MeshFrameOptions = {
          colorByTool: req.colorByTool,
          cutaway: req.cutaway,
        };
        const initialMesh = session.getMeshAtSegment(
          totalSegments - 1,
          frameOpts
        );
        const transfer = collectMeshTransferables(initialMesh);
        post(
          {
            type: "SIMULATED",
            requestId: req.requestId,
            parseResult: session.parseResult,
            diagnostics: session.diagnostics,
            totalSegments,
            initialMesh,
          },
          transfer
        );
        return;
      }

      if (req.type === "GET_FRAME") {
        if (!activeSession) {
          post({
            type: "ERROR",
            requestId: req.requestId,
            message: "No active simulation session. Run SIMULATE first.",
          });
          return;
        }
        const mesh = activeSession.getMeshAtSegment(req.targetIndex, {
          colorByTool: req.colorByTool,
          cutaway: req.cutaway,
        });
        const transfer = collectMeshTransferables(mesh);
        post(
          {
            type: "FRAME",
            requestId: req.requestId,
            targetIndex: req.targetIndex,
            mesh,
          },
          transfer
        );
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Unknown worker simulation error";
      post({
        type: "ERROR",
        requestId:
          (req as Partial<WorkerRequest> | undefined)?.requestId ?? -1,
        message,
      });
    }
  };
}

interface WorkerGlobalScopeLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
}

if (
  typeof self !== "undefined" &&
  typeof document === "undefined" &&
  typeof (self as unknown as WorkerGlobalScopeLike).postMessage === "function"
) {
  const scope = self as unknown as WorkerGlobalScopeLike;
  const handle = createWorkerMessageHandler((msg, transfer) => {
    scope.postMessage(msg, transfer ?? []);
  });
  scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
    handle(event.data);
  };
}
