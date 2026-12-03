import { useMemo, useState } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  Info,
} from "lucide-react";
import type { Diagnostic, DiagnosticCategory } from "../engine/types";
import { useSimulatorStore } from "../store/useSimulatorStore";

type FilterKey = "all" | DiagnosticCategory;

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "crash", label: "Crash" },
  { key: "offset", label: "Offset" },
  { key: "coolant", label: "Coolant" },
  { key: "syntax", label: "Syntax" },
];

export function IssuesPane() {
  const { state, selectDiagnostic, setLeftTab, setMobileView } = useSimulatorStore();
  const [filter, setFilter] = useState<FilterKey>("all");

  const counts = useMemo(() => {
    const map: Record<FilterKey, number> = {
      all: state.diagnostics.length,
      crash: 0,
      offset: 0,
      coolant: 0,
      syntax: 0,
    };
    for (const d of state.diagnostics) {
      map[d.category] += 1;
    }
    return map;
  }, [state.diagnostics]);

  const filtered = useMemo(() => {
    if (filter === "all") return state.diagnostics;
    return state.diagnostics.filter((d) => d.category === filter);
  }, [state.diagnostics, filter]);

  const renderSeverityIcon = (severity: Diagnostic["severity"]) => {
    if (severity === "error") {
      return <AlertOctagon className="h-3.5 w-3.5 shrink-0 text-crash" />;
    }
    if (severity === "warning") {
      return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warn" />;
    }
    return <Info className="h-3.5 w-3.5 shrink-0 text-accent" />;
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      {state.parseResult?.toolCommentDrafts?.length ? (
        <button type="button" className="border-b border-border px-2.5 py-2 text-left text-sm text-crash hover-surface"
          onClick={() => { setLeftTab("code"); setMobileView("code"); }}>
          Preview paused. Resolve tool comments in Code.
        </button>
      ) : state.diagnostics.some((diagnostic) => diagnostic.code === "VERIFICATION_INCOMPLETE") && (
        <div role="status" className="border-b border-border px-2.5 py-2 text-sm text-crash">
          Verification incomplete. Check the highlighted diagnostic for where the preview stops.
        </div>
      )}
      {state.diagnostics.some((diagnostic) => diagnostic.code === "STOCK_VERIFICATION_INCOMPLETE") && (
        <div role="status" className="border-b border-border px-2.5 py-2 text-sm text-warn">
          Stock and collision verification stop before G77. The toolpath remains available.
        </div>
      )}
      {/* Filter Bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border bg-surface px-2.5 py-2">
        {FILTERS.map((f) => {
          const active = filter === f.key;
          return (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`flex h-7 items-center gap-1.5 border px-2 text-xs font-medium transition-colors duration-150 ease-out cursor-pointer ${
                active
                  ? "border-accent bg-surface-elevated text-accent"
                  : "border-border bg-bg text-ink-muted hover-surface"
              }`}
            >
              <span>{f.label}</span>
              <span className="font-mono text-[11px] tabular-nums opacity-80">
                {counts[f.key]}
              </span>
            </button>
          );
        })}
      </div>

      {/* Diagnostic List */}
      <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-border">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
            <CheckCircle2 className="h-6 w-6 text-ok" />
            <div className="text-xs font-medium text-ink">
              {state.diagnostics.length === 0
                ? "Program verified clean"
                : "No diagnostics in this category"}
            </div>
            <p className="max-w-xs text-xs text-ink-muted">
              {state.diagnostics.length === 0
                ? "Zero crash, workholding, offset, coolant, or syntax issues detected."
                : "Select All above to inspect other diagnostic categories."}
            </p>
          </div>
        ) : (
          filtered.map((diag) => {
            const isSelected = state.selectedDiagnosticId === diag.id;
            const barClass =
              diag.severity === "error"
                ? "bg-crash"
                : diag.severity === "warning"
                  ? "bg-warn"
                  : "bg-accent";

            return (
              <div
                key={diag.id}
                className={`relative flex items-stretch transition-colors duration-150 ease-out ${
                  isSelected ? "bg-surface-elevated" : "bg-bg hover-surface"
                }`}
              >
                <span className={`w-0.5 shrink-0 ${barClass}`} />

                <button
                  type="button"
                  onClick={() => selectDiagnostic(diag, "code")}
                  className="min-w-0 flex-1 px-3 py-2.5 text-left space-y-1 cursor-pointer"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {renderSeverityIcon(diag.severity)}
                      <span className="font-mono text-xs font-medium text-ink tabular-nums">
                        {diag.code}
                      </span>
                      <span className="border border-border bg-surface px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-ink-muted">
                        {diag.category}
                      </span>
                    </div>

                    <span className="font-mono text-xs text-ink-muted tabular-nums shrink-0">
                      L{diag.lineNumber}
                    </span>
                  </div>

                  <p className="text-xs leading-relaxed text-ink/90">
                    {diag.message}
                  </p>
                </button>

                {diag.position && (
                  <div className="flex items-start py-2.5 pr-3 shrink-0">
                    <button
                      type="button"
                      title="Focus in 3D Viewport"
                      onClick={() => selectDiagnostic(diag, "viewport")}
                      className="flex h-6 items-center gap-1 border border-border bg-surface px-1.5 font-mono text-[10px] text-accent hover-surface cursor-pointer"
                    >
                      <Crosshair className="h-2.5 w-2.5" />
                      <span>3D</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
