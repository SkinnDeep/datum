import { useCallback, useMemo, useRef, type PointerEvent } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
} from "lucide-react";
import {
  useSimulatorStore,
  type PlaybackSpeed,
} from "../store/useSimulatorStore";

const SPEEDS: PlaybackSpeed[] = [0.5, 1, 2, 4, 8, 16];

function formatCycleTime(seconds: number): string {
  const totalTenths = Math.round(Math.max(0, seconds) * 10);
  const mins = Math.floor(totalTenths / 600);
  const remTenths = totalTenths % 600;
  const wholeSec = Math.floor(remTenths / 10);
  const tenth = remTenths % 10;
  return `${String(mins).padStart(2, "0")}:${String(wholeSec).padStart(
    2,
    "0"
  )}.${tenth}`;
}

export function TransportBar() {
  const {
    state,
    togglePlaying,
    stepBackward,
    stepForward,
    resetPlayback,
    jumpToEnd,
    setSegmentIndex,
    setSpeed,
    stepIssue,
  } = useSimulatorStore();

  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const segments = state.parseResult?.segments ?? [];
  const totalSegments = segments.length;
  const maxIndex = totalSegments - 1;

  // Prefix-sum elapsed times for O(1) readout at any segment index
  const prefixTimes = useMemo(() => {
    const sums = new Float64Array(totalSegments);
    let acc = 0;
    for (let i = 0; i < totalSegments; i++) {
      acc += segments[i].durationSec;
      sums[i] = acc;
    }
    return sums;
  }, [segments, totalSegments]);

  const elapsedSec =
    state.currentSegmentIndex >= 0 && state.currentSegmentIndex < totalSegments
      ? prefixTimes[state.currentSegmentIndex]
      : 0;
  const totalSec = state.parseResult?.totalDurationSec ?? 0;

  const activeLine =
    state.currentSegmentIndex >= 0 && state.currentSegmentIndex < totalSegments
      ? segments[state.currentSegmentIndex].lineNumber
      : 1;

  const progressPct =
    totalSegments > 0
      ? ((state.currentSegmentIndex + 1) / totalSegments) * 100
      : 0;

  // Plotted crimson/amber issue ticks at normalized scrubber positions
  const issueTicks = useMemo(() => {
    if (totalSegments <= 0) return [];
    const bySeg = new Map<number, "error" | "warning">();
    for (const d of state.diagnostics) {
      if (d.segmentIndex === undefined) continue;
      if (d.severity !== "error" && d.severity !== "warning") continue;
      const idx = Math.max(0, Math.min(totalSegments - 1, d.segmentIndex));
      const existing = bySeg.get(idx);
      if (!existing || d.severity === "error") {
        bySeg.set(idx, d.severity);
      }
    }
    return Array.from(bySeg.entries()).map(([segIdx, severity]) => ({
      segIdx,
      severity,
      pct: ((segIdx + 1) / totalSegments) * 100,
    }));
  }, [state.diagnostics, totalSegments]);

  const hasIssues = state.diagnostics.some(
    (d) => d.severity === "error" || d.severity === "warning"
  );

  const scrubToClientX = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      if (!track || totalSegments === 0) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const target = Math.round(ratio * totalSegments) - 1;
      setSegmentIndex(Math.max(-1, Math.min(maxIndex, target)));
    },
    [totalSegments, maxIndex, setSegmentIndex]
  );

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (totalSegments === 0) return;
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubToClientX(e.clientX);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    scrubToClientX(e.clientX);
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <footer className="flex min-h-[52px] sm:h-[52px] shrink-0 flex-wrap sm:flex-nowrap items-center gap-x-2.5 gap-y-1.5 border-t border-border bg-surface px-2 sm:px-3 py-1.5 sm:py-0 overflow-x-hidden">
      {/* Transport Buttons */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={resetPlayback}
          title="Reset to Raw Stock (R)"
          aria-label="Reset to Raw Stock"
          className="flex h-7 w-7 items-center justify-center border border-border bg-bg text-ink-muted hover-surface transition-colors duration-150 ease-out cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={stepBackward}
          disabled={state.currentSegmentIndex < 0}
          title="Step Back (,)"
          aria-label="Step Back"
          className={`flex h-7 w-7 items-center justify-center border border-border bg-bg transition-colors duration-150 ease-out ${
            state.currentSegmentIndex < 0
              ? "text-ink-muted/40 cursor-not-allowed"
              : "text-ink-muted hover-surface cursor-pointer"
          }`}
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={togglePlaying}
          disabled={totalSegments === 0}
          title={state.playing ? "Pause (Space)" : "Play (Space)"}
          aria-label={state.playing ? "Pause" : "Play"}
          className={`flex h-7 w-8 items-center justify-center border transition-colors duration-150 ease-out ${
            totalSegments === 0
              ? "border-border bg-bg text-ink-muted/40 cursor-not-allowed"
              : state.playing
                ? "border-accent bg-surface-elevated text-accent cursor-pointer"
                : "border-accent/60 bg-bg text-accent hover-surface cursor-pointer"
          }`}
        >
          {state.playing ? (
            <Pause className="h-3.5 w-3.5" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
        </button>

        <button
          type="button"
          onClick={stepForward}
          disabled={state.currentSegmentIndex >= maxIndex}
          title="Step Forward (.)"
          aria-label="Step Forward"
          className={`flex h-7 w-7 items-center justify-center border border-border bg-bg transition-colors duration-150 ease-out ${
            state.currentSegmentIndex >= maxIndex
              ? "text-ink-muted/40 cursor-not-allowed"
              : "text-ink-muted hover-surface cursor-pointer"
          }`}
        >
          <ChevronRight className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={jumpToEnd}
          disabled={totalSegments === 0 || state.currentSegmentIndex >= maxIndex}
          title="Jump to End"
          aria-label="Jump to End"
          className={`flex h-7 w-7 items-center justify-center border border-border bg-bg transition-colors duration-150 ease-out ${
            totalSegments === 0 || state.currentSegmentIndex >= maxIndex
              ? "text-ink-muted/40 cursor-not-allowed"
              : "text-ink-muted hover-surface cursor-pointer"
          }`}
        >
          <SkipForward className="h-3.5 w-3.5" />
        </button>

        <label className="sr-only" htmlFor="transport-speed">
          Playback Speed
        </label>
        <select
          id="transport-speed"
          value={state.speed}
          onChange={(e) => setSpeed(Number(e.target.value) as PlaybackSpeed)}
          title="Playback Speed"
          className="h-7 border border-border bg-bg px-1.5 font-mono text-base min-[960px]:text-xs text-ink tabular-nums cursor-pointer"
        >
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}x
            </option>
          ))}
        </select>

        {/* Prev / Next Issue Jump */}
        <div className="hidden min-[440px]:flex items-center border border-border bg-bg">
          <button
            type="button"
            disabled={!hasIssues}
            onClick={() => stepIssue(-1)}
            title="Previous Issue"
            className={`flex h-7 items-center gap-0.5 px-1.5 text-[11px] font-medium transition-colors duration-150 ease-out ${
              hasIssues
                ? "text-warn hover-surface cursor-pointer"
                : "text-ink-muted/40 cursor-not-allowed"
            }`}
          >
            <SkipBack className="h-3 w-3" />
            <span className="hidden lg:inline">Prev Issue</span>
          </button>
          <div className="h-4 w-px bg-border" />
          <button
            type="button"
            disabled={!hasIssues}
            onClick={() => stepIssue(1)}
            title="Next Issue"
            className={`flex h-7 items-center gap-0.5 px-1.5 text-[11px] font-medium transition-colors duration-150 ease-out ${
              hasIssues
                ? "text-warn hover-surface cursor-pointer"
                : "text-ink-muted/40 cursor-not-allowed"
            }`}
          >
            <span className="hidden lg:inline">Next Issue</span>
            <SkipForward className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Custom Scrubber with Plotted Issue Ticks */}
      <div className="order-last w-full sm:order-none sm:w-auto sm:flex-1 min-w-[120px] px-1">
        <div
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-label="Simulation timeline scrubber"
          aria-valuemin={-1}
          aria-valuemax={Math.max(-1, maxIndex)}
          aria-valuenow={state.currentSegmentIndex}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") {
              e.preventDefault();
              stepForward();
            } else if (e.key === "ArrowLeft") {
              e.preventDefault();
              stepBackward();
            } else if (e.key === "Home") {
              e.preventDefault();
              resetPlayback();
            } else if (e.key === "End") {
              e.preventDefault();
              jumpToEnd();
            }
          }}
          className="relative flex h-6 w-full items-center cursor-pointer touch-none select-none"
        >
          {/* Base Track */}
          <div className="relative h-1.5 w-full bg-bg border border-border overflow-hidden">
            {/* Progress Fill */}
            <div
              className="h-full bg-accent/80"
              style={{ width: `${Math.max(0, Math.min(100, progressPct))}%` }}
            />
          </div>

          {/* Error / Warning Ticks */}
          {issueTicks.map((tick) => (
            <span
              key={tick.segIdx}
              aria-hidden="true"
              style={{ left: `${tick.pct}%` }}
              className={`pointer-events-none absolute top-0.5 bottom-0.5 w-[2px] -translate-x-1/2 ${
                tick.severity === "error" ? "bg-crash" : "bg-warn"
              }`}
            />
          ))}

          {/* Playhead Thumb */}
          <span
            aria-hidden="true"
            style={{ left: `${Math.max(0, Math.min(100, progressPct))}%` }}
            className="pointer-events-none absolute top-1/2 h-3.5 w-1.5 -translate-x-1/2 -translate-y-1/2 bg-ink border border-bg"
          />
        </div>
      </div>

      {/* Right Numeric Readout */}
      <div className="ml-auto flex items-center gap-2 sm:gap-3 font-mono text-[11px] text-ink-muted tabular-nums shrink-0">
        <span>
          <span className="hidden md:inline">Block </span>
          <span className="text-ink">
            {state.currentSegmentIndex + 1} / {totalSegments}
          </span>
        </span>

        <span className="border-l border-border pl-2 text-ink">
          L{activeLine}
        </span>

        <span className="hidden min-[400px]:inline border-l border-border pl-2">
          <span className="text-ink">{formatCycleTime(elapsedSec)}</span>
          <span className="text-ink-muted"> / {formatCycleTime(totalSec)}</span>
        </span>
      </div>
    </footer>
  );
}
