import { useEffect, useMemo, useRef } from "react";
import { DIALECTS } from "../engine/dialects";
import type {
  MotionSegment,
  StockMeshBuffers,
  ToolDef,
  Vec3,
  WorkOffsetKey,
} from "../engine/types";
import {
  formatUnitValue,
  toDisplayUnits,
  useSimulatorStore,
  type LatheCutaway,
} from "../store/useSimulatorStore";
import {
  SceneController,
  type CameraPreset,
} from "../viewport/SceneController";

const EMPTY_BUFFERS: StockMeshBuffers = {
  positions: new Float32Array(0),
  normals: new Float32Array(0),
  colors: new Float32Array(0),
  machinedAttr: new Float32Array(0),
  threadAttr: new Float32Array(0),
  indices: new Uint32Array(0),
  removedVolumeRatio: 0,
};

const LAYER_BUTTONS: {
  key:
    | "showStock"
    | "showRawWireframe"
    | "showToolpath"
    | "showRapids"
    | "showTool"
    | "showWorkholding"
    | "colorByTool";
  label: string;
}[] = [
  { key: "showStock", label: "Stock" },
  { key: "showRawWireframe", label: "Wireframe" },
  { key: "showToolpath", label: "Path" },
  { key: "showRapids", label: "Rapids" },
  { key: "showTool", label: "Tool" },
  { key: "showWorkholding", label: "Hold" },
  { key: "colorByTool", label: "Tool Color" },
];

const CUTAWAY_OPTIONS: { value: LatheCutaway; label: string }[] = [
  { value: "none", label: "Full" },
  { value: "quarter", label: "90°" },
  { value: "half", label: "180°" },
];

const CAMERA_PRESETS: { preset: CameraPreset; label: string }[] = [
  { preset: "iso", label: "Iso" },
  { preset: "top", label: "Top" },
  { preset: "front", label: "Front" },
  { preset: "right", label: "Right" },
  { preset: "fit", label: "Fit" },
];

export function ViewportPane() {
  const {
    state,
    toggleLayer,
    setLatheCutaway,
    requestCameraPreset,
  } = useSimulatorStore();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<SceneController | null>(null);

  // Mount Three.js SceneController
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const ctrl = new SceneController();
    controllerRef.current = ctrl;
    ctrl.mount(container);

    return () => {
      ctrl.dispose();
      if (controllerRef.current === ctrl) {
        controllerRef.current = null;
      }
    };
  }, []);

  const segments: MotionSegment[] = state.parseResult?.segments ?? [];

  const crashSegmentIndices = useMemo(() => {
    const set = new Set<number>();
    for (const d of state.diagnostics) {
      if (d.category === "crash" && d.segmentIndex !== undefined) {
        set.add(d.segmentIndex);
      }
    }
    return set;
  }, [state.diagnostics]);

  const activeSeg = useMemo<MotionSegment | null>(() => {
    if (segments.length === 0) return null;
    if (state.currentSegmentIndex < 0) return null;
    return segments[state.currentSegmentIndex] ?? null;
  }, [segments, state.currentSegmentIndex]);

  const activeTool = useMemo<ToolDef | null>(() => {
    const toolNum =
      activeSeg?.toolNumber ?? segments[0]?.toolNumber ?? undefined;
    if (toolNum !== undefined) {
      const tool = state.parseResult?.commentTools?.[toolNum] ?? state.tools[toolNum];
      if (tool) return tool;
    }
    const first = Object.values(state.tools).sort((a, b) => a.id - b.id)[0];
    return first ?? null;
  }, [activeSeg, segments, state.tools, state.parseResult?.commentTools]);

  const activePos = useMemo<Vec3>(() => {
    if (activeSeg) return activeSeg.end;
    if (segments.length > 0) return segments[0].start;
    return state.machine === "lathe"
      ? { x: state.stock.diameter * 0.5 + 25, y: 0, z: 25 }
      : { x: 0, y: 0, z: 35 };
  }, [activeSeg, segments, state.machine, state.stock.diameter]);

  // Sync Workholding & Machine Root
  useEffect(() => {
    controllerRef.current?.setWorkholding(
      state.machine,
      state.stock,
      state.workholding,
      state.showWorkholding
    );
  }, [state.machine, state.stock, state.workholding, state.showWorkholding]);

  // Sync Raw Stock Wireframe
  useEffect(() => {
    controllerRef.current?.setRawWireframe(
      state.stock,
      state.machine,
      state.showRawWireframe
    );
  }, [state.stock, state.machine, state.showRawWireframe]);

  // Sync Stock Mesh
  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    if (state.showStock && state.currentMesh) {
      ctrl.setStockMesh(
        state.currentMesh,
        state.stock.material,
        state.colorByTool
      );
    } else {
      ctrl.setStockMesh(EMPTY_BUFFERS, state.stock.material, state.colorByTool);
    }
  }, [
    state.showStock,
    state.currentMesh,
    state.stock.material,
    state.colorByTool,
  ]);

  // Sync Toolpath Lines (must pass machine & latheTurret)
  useEffect(() => {
    controllerRef.current?.setToolpaths(segments, state.currentSegmentIndex, {
      showToolpath: state.showToolpath,
      showRapids: state.showRapids,
      colorByTool: state.colorByTool,
      crashSegmentIndices,
      machine: state.machine,
      latheTurret: state.workholding.latheTurret,
    });
  }, [
    segments,
    state.currentSegmentIndex,
    state.showToolpath,
    state.showRapids,
    state.colorByTool,
    crashSegmentIndices,
    state.machine,
    state.workholding.latheTurret,
  ]);

  // Sync Active Tool Mesh
  useEffect(() => {
    const spinning =
      state.playing &&
      activeSeg !== null &&
      activeSeg.spindleState !== "off";
    controllerRef.current?.setActiveTool(
      activeTool,
      state.machine,
      activePos,
      spinning,
      state.showTool
    );
  }, [
    activeTool,
    state.machine,
    activePos,
    state.playing,
    activeSeg,
    state.showTool,
  ]);

  // Sync Crash Markers
  useEffect(() => {
    controllerRef.current?.setCrashMarkers(state.diagnostics, state.machine);
  }, [state.diagnostics, state.machine]);

  // Handle Focus Point requests from IssuesPane / Transport
  useEffect(() => {
    if (!state.focusRequest) return;
    controllerRef.current?.focusPoint(state.focusRequest.pos, state.machine);
  }, [state.focusRequest, state.machine]);

  // Handle Camera Preset requests
  useEffect(() => {
    if (!state.cameraPresetRequest) return;
    controllerRef.current?.setCameraPreset(state.cameraPresetRequest.preset);
  }, [state.cameraPresetRequest]);

  // Compute DRO readout values
  const units = state.stock.displayUnits;
  const workOffsetKey = (activeSeg?.workOffset ?? "G54") as WorkOffsetKey;
  const activeOffset = state.workOffsets[workOffsetKey] ?? { x: 0, y: 0, z: 0 };
  const coordinateShift = activeSeg?.coordinateShift;
  const workPos: Vec3 = activeSeg?.isMachineCoord
    ? activePos
    : {
        x: activePos.x - activeOffset.x - (coordinateShift?.x ?? 0),
        y: activePos.y - activeOffset.y - (coordinateShift?.y ?? 0),
        z: activePos.z - activeOffset.z - (coordinateShift?.z ?? 0),
      };

  const spindleCode =
    activeSeg?.spindleState === "cw"
      ? "M3"
      : activeSeg?.spindleState === "ccw"
        ? "M4"
        : "M5";

  const coolantCode = (() => {
    const c = activeSeg?.coolant ?? "off";
    if (c === "flood") return "M8";
    if (c === "mist") return "M7";
    if (c === "tsc") {
      const code = DIALECTS[state.dialect].tscCoolantCode ?? 88;
      return `M${code}`;
    }
    return "M9";
  })();

  const cutterCompCode =
    activeSeg?.cutterComp === "left"
      ? "G41"
      : activeSeg?.cutterComp === "right"
        ? "G42"
        : "G40";

  const planeCode =
    activeSeg?.plane ?? (state.machine === "lathe" ? "G18" : "G17");
  const unitsCode =
    (state.parseResult?.detectedUnits ?? units) === "in" ? "G20" : "G21";

  const isThreading =
    activeSeg?.threadPitchMm !== undefined && activeSeg.threadPitchMm > 0;

  const pitchDisplay = isThreading
    ? formatUnitValue(activeSeg.threadPitchMm!, units)
    : null;

  const feedDisplay = activeSeg
    ? units === "in"
      ? toDisplayUnits(activeSeg.feedMmPerMin, "in").toFixed(1)
      : Math.round(activeSeg.feedMmPerMin).toString()
    : "0";

  const removedPct = (
    (state.currentMesh?.removedVolumeRatio ?? 0) * 100
  ).toFixed(1);

  return (
    <div className="relative h-full w-full min-h-0 min-w-0 overflow-hidden bg-bg">
      {/* WebGL Canvas Container */}
      <div ref={containerRef} className="h-full w-full" />

      {/* Top-Left Borderless DRO Overlay (pointer-events-none) */}
      <div className="pointer-events-none absolute top-2.5 left-3 z-10 max-w-[175px] sm:max-w-[280px] select-none font-mono text-[11px] leading-snug text-ink tabular-nums">
        <div className="space-y-0.5 bg-bg/75 px-2 py-1.5">
          {state.machine === "lathe" ? (
            <>
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-ink-muted">ØX</span>
                <span className="text-[13px] font-medium text-ink">
                  {formatUnitValue(workPos.x * 2, units)} {units}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-ink-muted">X(R)</span>
                <span>{formatUnitValue(workPos.x, units)}</span>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-ink-muted">Z</span>
                <span className="text-[13px] font-medium text-ink">
                  {formatUnitValue(workPos.z, units)} {units}
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-ink-muted">X</span>
                <span className="text-[13px] font-medium text-ink">
                  {formatUnitValue(workPos.x, units)} {units}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-ink-muted">Y</span>
                <span className="text-[13px] font-medium text-ink">
                  {formatUnitValue(workPos.y, units)} {units}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <span className="text-ink-muted">Z</span>
                <span className="text-[13px] font-medium text-ink">
                  {formatUnitValue(workPos.z, units)} {units}
                </span>
              </div>
            </>
          )}

          <div className="mt-1 border-t border-border pt-1 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px]">
            <span>
              <span className="text-ink-muted">T</span>
              {activeSeg?.toolNumber ?? activeTool?.id ?? 1}{" "}
              <span className="text-ink-muted">H</span>
              {activeSeg?.hOffset ?? 0}{" "}
              <span className="text-ink-muted">D</span>
              {activeSeg?.dOffset ?? 0}
            </span>
            <span>
              <span className="text-ink-muted">S</span>
              {Math.round(activeSeg?.spindleRpm ?? 0)}{" "}
              <span
                className={
                  spindleCode === "M5" ? "text-ink-muted" : "text-accent"
                }
              >
                {spindleCode}
              </span>
            </span>
          </div>

          <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px]">
            {pitchDisplay !== null ? (
              <span>
                <span className="text-ink-muted">P</span> {pitchDisplay}{" "}
                <span className="text-ink-muted">{units}/r</span>
              </span>
            ) : (
              <span>
                <span className="text-ink-muted">F</span> {feedDisplay}{" "}
                <span className="text-ink-muted">{units}/m</span>
              </span>
            )}
            <span
              className={
                coolantCode === "M9" ? "text-ink-muted" : "text-accent"
              }
            >
              {coolantCode}
            </span>
            <span className="text-ink-muted">
              Rem <span className="text-ink">{removedPct}%</span>
            </span>
          </div>

          <div className="text-[10px] text-ink-muted">
            {activeSeg?.isMachineCoord ? "G53" : workOffsetKey} {planeCode}{" "}
            {unitsCode} {cutterCompCode}
          </div>
        </div>

        {state.simError && (
          <div className="mt-1.5 border border-crash/60 bg-bg/90 px-2 py-1 text-[11px] text-crash">
            {state.simError}
          </div>
        )}
      </div>

      {/* Top-Right Layer & Cutaway Strip (pointer-events-auto) */}
      <div className="pointer-events-none absolute top-2.5 right-2.5 z-10 flex max-w-[calc(100%-195px)] sm:max-w-[60%] flex-col items-end gap-1.5">
        <div className="pointer-events-auto flex flex-wrap justify-end border border-border bg-surface/90">
          {LAYER_BUTTONS.map((btn, idx) => {
            const active = state[btn.key];
            return (
              <button
                key={btn.key}
                type="button"
                onClick={() => toggleLayer(btn.key)}
                className={`h-7 px-2 text-[11px] font-medium transition-colors duration-150 ease-out cursor-pointer ${
                  idx > 0 ? "border-l border-border" : ""
                } ${
                  active
                    ? "bg-surface-elevated text-accent"
                    : "text-ink-muted hover-surface"
                }`}
              >
                {btn.label}
              </button>
            );
          })}
        </div>

        {state.machine === "lathe" && (
          <div
            role="group"
            aria-label="Lathe Cutaway"
            className="pointer-events-auto flex border border-border bg-surface/90"
          >
            {CUTAWAY_OPTIONS.map((opt, idx) => {
              const active = state.latheCutaway === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLatheCutaway(opt.value)}
                  className={`h-6 px-2 font-mono text-[11px] tabular-nums transition-colors duration-150 ease-out cursor-pointer ${
                    idx > 0 ? "border-l border-border" : ""
                  } ${
                    active
                      ? "bg-surface-elevated text-accent"
                      : "text-ink-muted hover-surface"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom-Right Camera Preset Strip */}
      <div className="pointer-events-auto absolute right-2.5 bottom-2.5 z-10 flex border border-border bg-surface/90">
        {CAMERA_PRESETS.map((item, idx) => (
          <button
            key={item.preset}
            type="button"
            onClick={() => requestCameraPreset(item.preset)}
            className={`h-7 px-2.5 text-[11px] font-medium text-ink-muted hover-surface transition-colors duration-150 ease-out cursor-pointer ${
              idx > 0 ? "border-l border-border" : ""
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}
