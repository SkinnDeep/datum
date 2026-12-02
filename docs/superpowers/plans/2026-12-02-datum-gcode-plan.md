# Datum Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build **Datum**, a studio-grade client-side web G-code verification simulator for 3-axis CNC mills and 2-axis CNC lathes supporting 6 controller dialects, CAM-style stock & tool setup, smart Pass 1/Pass 2 error catching, and realistic PBR finished-stock visualization, deployable to GitHub Pages.

**Architecture:** A pure-TypeScript CNC parser/dialect/canned-cycle engine produces normalized millimeter `MotionSegment[]` and Pass 1 static/modal diagnostics; a dedicated Web Worker runs dual stock-removal kernels (`MillStockKernel` heightmap dexels and `LatheStockKernel` revolved OD/ID slices) with periodic checkpoints for instant scrubbing and Pass 2 live collision detection; an imperative Three.js PBR viewport renders raw-vs-machined metallic stock inside a `SkinnDeep/unslop` Dark Inspection Bench flat instrument workspace.

**Tech Stack:** Vite 6+, React 19, TypeScript 5, Tailwind CSS v4 (`@tailwindcss/vite`), Three.js (`RoomEnvironment`, `OrbitControls`), CodeMirror 6 (`@codemirror/view`, `@codemirror/state`, `@codemirror/language`, `@codemirror/commands`, `@codemirror/search`), Motion (`motion/react`), Lucide React, `@fontsource-variable/albert-sans`, `@fontsource/ibm-plex-mono`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-datum-gcode-design.md`

## Global Constraints
- Workspace path: `C:\Users\funny\.gemini\antigravity\scratch\datum-gcode` (new git repository).
- Zero WASM / zero backend / zero external HDRI or CDN font dependencies; static GitHub Pages compatible (`base: process.env.VITE_BASE_PATH || "./"`, relative `./favicon.svg`, `cp dist/index.html dist/404.html` in `.github/workflows/deploy.yml` on Node `24`).
- Visual craft (`SkinnDeep/unslop`): Dark Inspection Bench using Archetype 5 (*Flat Instrument Workspace*), `1px` hairlines, zero drop shadows, zero nested cards, `100svh`, OKLCH tokens (`--color-bg: oklch(0.145 0.006 230)`, `--color-surface: oklch(0.18 0.007 230)`, `--color-surface-elevated: oklch(0.215 0.008 230)`, `--color-border: oklch(0.92 0.004 230 / 0.12)`, `--color-ink: oklch(0.95 0.004 230)`, `--color-ink-muted: oklch(0.68 0.006 230)`, `--color-accent: oklch(0.74 0.12 195)`, `--color-crash: oklch(0.65 0.21 25)`, `--color-warn: oklch(0.79 0.15 80)`, `--color-ok: oklch(0.72 0.14 152)`).
- Typography & icons: `Albert Sans Variable` (`400`/`500`) + `IBM Plex Mono` (`tabular-nums`); `lucide-react` only; never use `Inter`, `Space Grotesk`, `JetBrains Mono`, eyebrow dot pills, `01 //` kickers, or `framer-motion`.
- Micro-craft: `< 300ms` `ease-out`, never `scale(0)`, `pointer-events-none` on overlays/scrims, `@media (hover: hover)`, zero hover `font-weight` shift, `<MotionConfig reducedMotion="user">`, zero horizontal overflow at `360px`/`768px`/`1280px`.
- Internal canonical units: millimeters (`mm`); default cutter comp mode: **Control** (hand-written G-code), toggleable to **Wear**.

## Review Focus
1. **Z=0 surface-skimming rapid retracts:** Lateral `G0` moves at `Z = 0` (exact stock top) or within `0.05 mm` tolerance must NOT false-alarm `CRASH_RAPID_IN_STOCK`; plunges `> 0.05 mm` into uncut stock must trigger it. *(Pinned in Tasks 6 & 7.)*
2. **Program/Setup unit mismatch (`G20` vs `mm` or `G21` vs `in`):** Must emit `OFFSET_UNIT_MISMATCH` while still scaling motion accurately into canonical millimeters so part geometry and collision math remain physically exact. *(Pinned in Task 2.)*
3. **Infinite or missing-`M99` subprogram recursion (`M97`/`M98`/`O-sub`):** Must terminate safely at depth `8` or `2,000` calls with a clear diagnostic instead of hanging the worker. *(Pinned in Task 2.)*
4. **Lathe parting-off and full through-bore (`innerR >= outerR`):** Must generate watertight/clean geometry with zero `NaN` normals or inverted faces when parting to `X0` or drilling through the rear face. *(Pinned in Task 7.)*
5. **Haas `G150` concave/L-shaped pocket & `G71` Type II non-monotonic valley:** Pocket passes must stay strictly inside concave contours, and Type II roughing must clear valleys without gouging upward walls. *(Pinned in Tasks 4 & 5.)*

---

## Tasks 1–11
1. Task 1: Project Scaffolding, Spec/Plan Docs, Design Tokens & GitHub Pages CI
2. Task 2: Canonical Engine Types, 6 Dialects, Tokenizer, Subprograms & Core Modal Interpreter (+ Pass 1 Verifier)
3. Task 3: 2D Cutter Radius Compensation (`G41`/`G42` Control & Wear, Mill `G17` & Lathe `G18`)
4. Task 4: Mill Canned Cycles (`G81–G85`, `G73`, Siemens `CYCLE81`/`CYCLE83`, Haas `G150` Pocket & `G12`/`G13`)
5. Task 5: Lathe Canned Cycles (System A `G90`/`G92`/`G94`, Fanuc 2-Block & Haas 1-Block `G70`/`G71` Type I & II / `G72`/`G74`/`G75`/`G76`)
6. Task 6: Mill Heightmap Dexel Stock Kernel (`MillStockKernel`) + Pass 2 Collisions
7. Task 7: Lathe Revolved OD/ID Stock Kernel (`LatheStockKernel`) + Pass 2 Collisions
8. Task 8: Simulation Orchestrator, Checkpoint Scrubber, Web Worker & 5 Curated Sample Programs
9. Task 9: Three.js PBR Viewport (`SceneController`, Materials, Tool/Workholding Meshes & Toolpaths)
10. Task 10: Flat Instrument Workspace UI (`SkinnDeep/unslop` Dark Inspection Bench)
11. Task 11: End-to-End Verification, `unslop` Visual AI-Tell Audit & Final Polish
