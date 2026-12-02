import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { MotionConfig } from "motion/react";
import {
  AlertTriangle,
  Box,
  Code2,
  SlidersHorizontal,
  Wrench,
} from "lucide-react";
import { CodePane } from "./components/CodePane";
import { IssuesPane } from "./components/IssuesPane";
import { SetupPane } from "./components/SetupPane";
import { ToolsPane } from "./components/ToolsPane";
import { TopBar } from "./components/TopBar";
import { TransportBar } from "./components/TransportBar";
import { ViewportPane } from "./components/ViewportPane";
import {
  SimulatorProvider,
  useSimulatorStore,
  type LeftTab,
  type MobileView,
} from "./store/useSimulatorStore";

const LEFT_TABS: { id: LeftTab; label: string; icon: typeof Code2 }[] = [
  { id: "code", label: "Code", icon: Code2 },
  { id: "setup", label: "Setup", icon: SlidersHorizontal },
  { id: "tools", label: "Tools", icon: Wrench },
  { id: "issues", label: "Issues", icon: AlertTriangle },
];

const MOBILE_TABS: { id: MobileView; label: string; icon: typeof Box }[] = [
  { id: "viewport", label: "3D", icon: Box },
  ...LEFT_TABS,
];

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return true;
    }
    return window.matchMedia("(min-width: 960px)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(min-width: 960px)");
    setIsDesktop(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return isDesktop;
}

function WorkbenchShell() {
  const {
    state,
    setLeftTab,
    setMobileView,
    togglePlaying,
    stepForward,
    stepBackward,
    resetPlayback,
    requestCameraPreset,
  } = useSimulatorStore();

  const isDesktop = useIsDesktop();
  const [leftWidthPct, setLeftWidthPct] = useState(38);
  const [resizing, setResizing] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);

  // Global keyboard shortcuts (ignored inside CodeMirror or form controls)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          tag === "BUTTON" ||
          tag === "A" ||
          target.isContentEditable ||
          Boolean(
            target.closest(
              ".cm-editor, [role='button'], [role='slider'], button, a"
            )
          )
        ) {
          return;
        }
      }

      if (e.key === " ") {
        e.preventDefault();
        togglePlaying();
      } else if (e.key === ".") {
        e.preventDefault();
        stepForward();
      } else if (e.key === ",") {
        e.preventDefault();
        stepBackward();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        resetPlayback();
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        requestCameraPreset("fit");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    togglePlaying,
    stepForward,
    stepBackward,
    resetPlayback,
    requestCameraPreset,
  ]);

  const handleDividerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setResizing(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleDividerPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!resizing) return;
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    setLeftWidthPct(Math.max(24, Math.min(62, pct)));
  };

  const handleDividerPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!resizing) return;
    setResizing(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const errorCount = state.diagnostics.filter(
    (d) => d.severity === "error"
  ).length;
  const warningCount = state.diagnostics.filter(
    (d) => d.severity === "warning"
  ).length;
  const issueTotal = errorCount + warningCount;

  const renderIssueCountBadge = () => {
    if (issueTotal === 0) return null;
    return (
      <span
        className={`font-mono text-[10px] tabular-nums px-1 border ${
          errorCount > 0
            ? "border-crash/40 text-crash bg-crash/10"
            : "border-warn/40 text-warn bg-warn/10"
        }`}
      >
        {issueTotal}
      </span>
    );
  };

  return (
    <div className="flex h-svh w-full flex-col overflow-hidden bg-bg text-ink">
      <TopBar />

      {!isDesktop && (
        <nav
          aria-label="Workspace Panes"
          className="grid h-[42px] shrink-0 grid-cols-5 border-b border-border bg-surface"
        >
          {MOBILE_TABS.map((tab, idx) => {
            const Icon = tab.icon;
            const active = state.mobileView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMobileView(tab.id)}
                className={`relative flex min-h-[40px] items-center justify-center gap-1 px-1 text-xs font-medium transition-colors duration-150 ease-out cursor-pointer ${
                  idx > 0 ? "border-l border-border" : ""
                } ${
                  active
                    ? "bg-surface-elevated text-accent"
                    : "text-ink-muted hover-surface"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{tab.label}</span>
                {tab.id === "issues" && renderIssueCountBadge()}
                {active && (
                  <span className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] bg-accent" />
                )}
              </button>
            );
          })}
        </nav>
      )}

      {isDesktop ? (
        <main
          ref={splitContainerRef}
          className="flex min-h-0 flex-1 overflow-hidden"
        >
          {/* Left Flat-Tabbed Workbench Pane */}
          <section
            style={{ width: `${leftWidthPct}%` }}
            className="flex min-h-0 min-w-[280px] flex-col bg-bg"
          >
            <div
              role="tablist"
              aria-label="Inspection Panels"
              className="grid h-9 shrink-0 grid-cols-4 border-b border-border bg-surface"
            >
              {LEFT_TABS.map((tab, idx) => {
                const Icon = tab.icon;
                const active = state.activeLeftTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    role="tab"
                    type="button"
                    aria-selected={active}
                    onClick={() => setLeftTab(tab.id)}
                    className={`relative flex items-center justify-center gap-1.5 px-2 text-xs font-medium transition-colors duration-150 ease-out cursor-pointer ${
                      idx > 0 ? "border-l border-border" : ""
                    } ${
                      active
                        ? "bg-bg text-ink"
                        : "text-ink-muted hover-surface"
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        active ? "text-accent" : ""
                      }`}
                    />
                    <span>{tab.label}</span>
                    {tab.id === "issues" && renderIssueCountBadge()}
                    {active && (
                      <span className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] bg-accent" />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="min-h-0 flex-1 overflow-hidden">
              <div
                className={
                  state.activeLeftTab === "code" ? "h-full" : "hidden"
                }
              >
                <CodePane />
              </div>
              {state.activeLeftTab === "setup" && <SetupPane />}
              {state.activeLeftTab === "tools" && <ToolsPane />}
              {state.activeLeftTab === "issues" && <IssuesPane />}
            </div>
          </section>

          {/* Draggable 1px Hairline Divider */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize workspace split"
            onPointerDown={handleDividerPointerDown}
            onPointerMove={handleDividerPointerMove}
            onPointerUp={handleDividerPointerUp}
            className={`group relative w-1 shrink-0 cursor-col-resize select-none transition-colors duration-150 ease-out ${
              resizing ? "bg-accent" : "bg-border hover:bg-accent/70"
            }`}
          />

          {/* Right 3D Inspection Viewport */}
          <section className="min-h-0 min-w-0 flex-1 overflow-hidden">
            <ViewportPane />
          </section>
        </main>
      ) : (
        <main className="min-h-0 flex-1 overflow-hidden">
          <div
            className={
              state.mobileView === "viewport" ? "h-full w-full" : "hidden"
            }
          >
            <ViewportPane />
          </div>
          <div
            className={state.mobileView === "code" ? "h-full w-full" : "hidden"}
          >
            <CodePane />
          </div>
          {state.mobileView === "setup" && <SetupPane />}
          {state.mobileView === "tools" && <ToolsPane />}
          {state.mobileView === "issues" && <IssuesPane />}
        </main>
      )}

      <TransportBar />
    </div>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <SimulatorProvider>
        <WorkbenchShell />
      </SimulatorProvider>
    </MotionConfig>
  );
}
