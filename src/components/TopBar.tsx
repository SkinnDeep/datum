import { useRef, type ChangeEvent } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RotateCcw,
  Upload,
} from "lucide-react";
import { DIALECTS } from "../engine/dialects";
import type { DialectId } from "../engine/types";
import { SAMPLE_PROGRAMS } from "../samples/programs";
import { useSimulatorStore } from "../store/useSimulatorStore";

const DIALECT_ORDER: DialectId[] = [
  "fanuc",
  "haas",
  "siemens",
  "mazak",
  "linuxcnc",
  "grbl",
];

const MILL_SAMPLES = SAMPLE_PROGRAMS.filter((s) => s.machine === "mill");
const LATHE_SAMPLES = SAMPLE_PROGRAMS.filter((s) => s.machine === "lathe");

export function TopBar() {
  const {
    state,
    selectSample,
    loadUploadedCode,
    resetDefaults,
    setMachine,
    setDialect,
    updateStock,
    setLeftTab,
    setMobileView,
  } = useSimulatorStore();

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const errorCount = state.diagnostics.filter(
    (d) => d.severity === "error"
  ).length;
  const warningCount = state.diagnostics.filter(
    (d) => d.severity === "warning"
  ).length;
  const isGrbl = state.dialect === "grbl";
  const incomplete = state.diagnostics.some((d) =>
    d.code === "VERIFICATION_INCOMPLETE" || d.code === "STOCK_VERIFICATION_INCOMPLETE");

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      loadUploadedCode(text, file.name);
    } finally {
      e.target.value = "";
    }
  };

  const handleStatusClick = () => {
    setLeftTab("issues");
    setMobileView("issues");
  };

  return (
    <header className="flex h-[44px] shrink-0 items-center justify-between gap-1.5 sm:gap-2 border-b border-border bg-surface px-2 sm:px-3 overflow-x-hidden">
      {/* Left: Brand & Machine Toggle */}
      <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
        <div className="flex items-center gap-2 shrink-0">
          <img
            src="./favicon.svg"
            alt="Datum"
            className="h-5 w-5 shrink-0 select-none"
          />
          <span className="hidden min-[460px]:inline text-sm font-medium tracking-tight text-ink">
            Datum
          </span>
        </div>

        <div
          role="group"
          aria-label="Machine Type"
          className="flex h-7 items-center border border-border bg-bg"
        >
          <button
            type="button"
            onClick={() => setMachine("mill")}
            className={`h-full px-2 text-xs font-medium transition-colors duration-150 ease-out cursor-pointer ${
              state.machine === "mill"
                ? "bg-surface-elevated text-accent"
                : "text-ink-muted hover-surface"
            }`}
          >
            Mill
          </button>
          <div className="h-4 w-px bg-border" />
          <button
            type="button"
            disabled={isGrbl}
            title={
              isGrbl
                ? "GRBL 1.1 supports 3-axis Mill only"
                : "Switch to 2-axis Lathe"
            }
            onClick={() => setMachine("lathe")}
            className={`h-full px-2 text-xs font-medium transition-colors duration-150 ease-out ${
              isGrbl
                ? "text-ink-muted/40 cursor-not-allowed"
                : state.machine === "lathe"
                  ? "bg-surface-elevated text-accent cursor-pointer"
                  : "text-ink-muted hover-surface cursor-pointer"
            }`}
          >
            Lathe
          </button>
        </div>
      </div>

      {/* Center / Right Controls */}
      <div className="flex flex-1 min-w-0 items-center justify-end gap-1 sm:gap-2">
        {/* Dialect Selector */}
        <label className="sr-only" htmlFor="datum-dialect-select">
          CNC Dialect
        </label>
        <select
          id="datum-dialect-select"
          value={state.dialect}
          onChange={(e) => setDialect(e.target.value as DialectId)}
          title={DIALECTS[state.dialect].description}
          className="h-7 min-w-0 w-auto flex-1 basis-0 sm:flex-initial sm:basis-auto max-w-[110px] sm:max-w-[160px] lg:max-w-[220px] border border-border bg-bg pl-1.5 sm:pl-2 pr-6 text-base min-[960px]:text-xs text-ink truncate cursor-pointer"
        >
          {DIALECT_ORDER.map((id) => {
            const d = DIALECTS[id];
            return (
              <option key={id} value={id}>
                {d.name}
              </option>
            );
          })}
        </select>

        {/* Sample Selector */}
        <label className="sr-only" htmlFor="datum-sample-select">
          Program Sample
        </label>
        <select
          id="datum-sample-select"
          value={state.activeSampleId}
          onChange={(e) => {
            if (e.target.value !== "custom") {
              selectSample(e.target.value);
            }
          }}
          className="h-7 min-w-0 w-auto flex-[1.4] basis-0 sm:flex-initial sm:basis-auto max-w-[160px] sm:max-w-[220px] lg:max-w-[320px] border border-border bg-bg pl-1.5 sm:pl-2 pr-6 text-base min-[960px]:text-xs text-ink truncate cursor-pointer"
        >
          {state.activeSampleId === "custom" && (
            <option value="custom">Custom Program</option>
          )}
          <optgroup label="3-Axis Mill">
            {MILL_SAMPLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </optgroup>
          <optgroup label="2-Axis Lathe">
            {LATHE_SAMPLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </optgroup>
        </select>

        {/* Upload Button */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".nc,.tap,.gcode,.ngc,.mpf,.txt"
          onChange={handleFileChange}
          className="hidden"
          aria-label="Upload G-code file"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Open G-code file (.nc, .tap, .gcode, .ngc, .mpf, .txt)"
          className="flex h-7 shrink-0 items-center gap-1.5 border border-border bg-bg px-2 text-xs font-medium text-ink-muted hover-surface transition-colors duration-150 ease-out cursor-pointer"
        >
          <Upload className="h-3.5 w-3.5 shrink-0" />
          <span className="hidden lg:inline">Open</span>
        </button>

        {/* Reset Defaults */}
        <button
          type="button"
          onClick={resetDefaults}
          title="Reset workspace to default sample"
          className="hidden sm:flex h-7 shrink-0 items-center gap-1 border border-border bg-bg px-2 text-xs font-medium text-ink-muted hover-surface transition-colors duration-150 ease-out cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5 shrink-0" />
          <span className="hidden xl:inline">Reset</span>
        </button>

        {/* Units Toggle */}
        <button
          type="button"
          onClick={() =>
            updateStock({
              displayUnits: state.stock.displayUnits === "mm" ? "in" : "mm",
            })
          }
          title="Toggle display units (mm / in)"
          className="flex h-7 w-8 shrink-0 items-center justify-center border border-border bg-bg font-mono text-xs font-medium text-accent tabular-nums hover-surface transition-colors duration-150 ease-out cursor-pointer"
        >
          {state.stock.displayUnits}
        </button>

        {/* Verification Status Pill (clickable -> Issues tab) */}
        <button
          type="button"
          onClick={handleStatusClick}
          title="Open Issues & Verification Diagnostics"
          className={`flex h-7 shrink-0 items-center gap-1.5 border px-2 font-mono text-xs tabular-nums transition-colors duration-150 ease-out cursor-pointer ${
            state.simulating
              ? "border-border bg-bg text-ink-muted"
              : errorCount > 0
                ? "border-crash/50 bg-crash/10 text-crash"
                : warningCount > 0
                  ? "border-warn/50 bg-warn/10 text-warn"
                  : "border-ok/40 bg-ok/10 text-ok"
          }`}
        >
          {state.simulating ? (
            <>
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
              <span className="hidden md:inline">Simulating</span>
            </>
          ) : incomplete ? (
            <>
              <AlertOctagon className="h-3.5 w-3.5 shrink-0" />
              <span>Incomplete</span>
            </>
          ) : errorCount > 0 || warningCount > 0 ? (
            <>
              {errorCount > 0 ? (
                <AlertOctagon className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="hidden md:inline">
                {errorCount} {errorCount === 1 ? "Error" : "Errors"} ·{" "}
                {warningCount} {warningCount === 1 ? "Warning" : "Warnings"}
              </span>
              <span className="md:hidden">
                {errorCount}/{warningCount}
              </span>
            </>
          ) : (
            <>
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden md:inline">No issues found</span>
            </>
          )}
        </button>
      </div>
    </header>
  );
}
