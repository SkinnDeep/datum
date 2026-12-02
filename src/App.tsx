import { MotionConfig } from "motion/react";

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-[100svh] w-full flex-col bg-bg text-ink overflow-hidden">
        <header className="flex h-[44px] shrink-0 items-center justify-between border-b border-border bg-surface px-4">
          <div className="flex items-center gap-2.5">
            <img src="./favicon.svg" alt="" className="h-5 w-5" />
            <span className="text-sm font-medium tracking-tight text-ink">Datum</span>
            <span className="font-mono text-xs text-ink-muted">CNC G-Code Verifier</span>
          </div>
          <span className="font-mono text-xs text-ink-muted tabular-nums">IDLE</span>
        </header>
        <main className="flex flex-1 items-center justify-center bg-bg">
          <p className="font-mono text-xs text-ink-muted">
            Inspection bench initializing…
          </p>
        </main>
      </div>
    </MotionConfig>
  );
}
