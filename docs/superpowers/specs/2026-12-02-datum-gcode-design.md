# Datum — CNC Mill & Lathe G-Code Verification Simulator (Design Spec)

## 1. Intent & Why
**Datum** is a fast, accurate, web-based G-code verification simulator for **simple-to-moderate 3-axis CNC milling** and **2-axis CNC turning**, built primarily for verifying hand-written (and CAM-posted) G-code before it reaches a spindle. Users paste, upload (`.nc`, `.tap`, `.gcode`, `.ngc`, `.mpf`, `.txt`), or pick a built-in program; choose machine type and controller dialect; define CAM-style stock, workholding, offsets, and tools; inspect 3D toolpaths and smart error diagnostics (crashes, offsets, coolant, modal/syntax traps); and watch material removal resolve to a realistic machined finished-stock appearance.

## 2. Goals, Non-Goals & Anti-Goals
**Goals**
- **Dual-machine support:** 3-Axis Vertical Mill (`X/Y/Z`) and 2-Axis CNC Lathe (`X/Z` OD turning, facing, grooving, parting, threading, and ID drilling/boring).
- **6 Controller dialects with native modes:** Fanuc (`0i/31i`), Haas (`NGC`), Siemens Sinumerik (`840D/828D`), Mazak (`EIA/ISO`), LinuxCNC, and GRBL (mill-only strict mode).
- **CAM-style setup:** Block or cylindrical stock (mill) and bar stock with optional pre-drilled ID bore (lathe); 5 realistic material presets (6061-T6 Aluminum, 4140 Steel, 304 Stainless, C360 Brass, Acetal/Delrin); workholding keep-out zones (mill vise jaws, lathe 3-jaw chuck); work offsets (`G54–G59`); and editable tool table (`T1–T20`) with real tool dimensions.
- **Smart error catching:** Deterministic Pass 1 (static/modal/dialect) and Pass 2 (live geometric collision against stock & workholding) diagnostics categorized into **Crash**, **Offset**, **Coolant**, and **Syntax/Math**, bidirectionally linked to G-code line numbers, timeline scrubber ticks, and 3D collision markers.
- **Toolpath + finished-stock visualization:** Toggleable color-coded toolpaths (rapid/feed/arc/crash), animated 3D cutter & holder, and high-res PBR metallic stock separating raw mill-scale/bar stock from freshly machined faces (plus tool-color inspection mode and lathe 90°/180° cutaway view for ID bores).
- **Playback & inspection:** Play/Pause, speed control (`0.5x–16x` + Instant), timeline scrubber with error ticks and fast checkpoint scrubbing, single-block step, jump-to-next-issue, and live DRO (Work XYZ, active T/H/D, RPM/SFM, Feed, modals, coolant, cycle time estimate).
- **GitHub Pages ready:** Static Vite build with base-path safety and `.github/workflows/deploy.yml` (Node 24 LTS).

**Non-Goals**
- 4-axis/5-axis milling or live-tooling mill-turn (`C`/`Y` axis).
- CAM toolpath generation from STEP/STL files.
- Undercut milling geometry (T-slots, dovetails) — explicit trade-off of the heightmap dexel mill kernel.
- Turing-complete Custom Macro B (`WHILE`/`DO`/`GOTO`, `#` math) and external multi-file subprograms — emit a clear informational notice and continue cleanly instead of crashing.
- User accounts, backend APIs, or cloud storage (100% client-side; `localStorage` persistence for custom tools/stock/code).

**Anti-Goals**
- Generic AI-slop UI (purple gradients, glowing orbs, `● LIVE` eyebrow pills, `01 //` mono kickers, card-in-card nesting, marketing landing page, `Inter`/`Space Grotesk` defaults).
- Blobby/clay-like stock that obscures crisp machined steps, bores, or metallic reflections.
- Silent parser failures or false-positive crash spam on normal safe retracts.
- UI freezes on 5,000+ line programs.

## 3. Constraints
- **Stack:** Vite + React + TypeScript + Tailwind CSS v4 + Three.js + CodeMirror 6 + Motion (`motion/react`) + Vitest.
- **Zero-WASM static hosting:** Runs cleanly on GitHub Pages (`base: "./"` / `VITE_BASE_PATH` + `404.html` copy, no COOP/COEP headers required).
- **UI craft (`SkinnDeep/unslop`):** Archetype 5 (*Flat Instrument Workspace*), `100svh` layout, zero horizontal overflow at `360px`/`768px`/`1280px`, `prefers-reduced-motion` honored, `<300ms` `ease-out` micro-interactions, accessible keyboard/focus rings.
- **Performance:** Stock simulation executes inside a dedicated Web Worker with periodic checkpoints (~20 snapshots) so scrubbing and playback stay at 60fps.

## 4. Approaches Considered
- **Approach A *(Selected)* — Dual-Kernel 3D Engine (Three.js + Heightmap Dexels for Mill + Revolved Radial Profile for Lathe, Pure TS Core + Web Worker):** Sub-second verification, razor-sharp machined edges and metallic PBR finish, accurate real-time collision against live stock, fast checkpoint scrubbing, and zero-header GitHub Pages deploy. Trades off undercut milling (outside scope).
- **Approach B *(Rejected)* — Unified 3D Voxel / SDF Marching Cubes:** Supports undercuts, but needs heavy CPU/memory to avoid blobby edges on sharp chamfers/threads and slows interactive scrubbing.
- **Approach C *(Rejected)* — Lightweight 2D/2.5D Canvas Backplotter:** Fast and simple, but lacks a realistic 3D finished-stock visualization.

## 5. Architecture & Technical Decisions

### 5.1 Dialects, Kinematics & Canned Cycles
- **6 Selectable Dialects:**
  - **Fanuc (`0i/31i`)**: ISO mill; System A lathe (`G98/G99` feed/min vs. feed/rev, `U/W` incremental, `T0101` tool+offset, default X-diameter, 2-block `G71/G72/G74/G75/G76`).
  - **Haas (`NGC`)**: Fanuc-compatible plus strict `G43 H === T` check, `M88` TSC coolant, **Haas `G150` General Purpose Pocket Milling** (and `G12`/`G13` circular pocket), 1-block & 2-block lathe `G71/G72/G76`, `M97` local subprograms.
  - **Siemens Sinumerik (`840D/828D`)**: `;` comments, `DIAMON`/`DIAMOF`, `LIMS=` max RPM clamp, `T="name"` / `T1 D1` edge offsets, `CR=` arcs, `CYCLE81`/`CYCLE83` mill drilling, ISO lathe `G70–G76`.
  - **Mazak (`EIA/ISO`)**: System A lathe (`T0101`), `M51` through-spindle coolant, `G53.5`/`G54–G59`, ISO canned cycles.
  - **LinuxCNC**: ISO `G90/G91`, `G94/G95`, lathe `G7`/`G8` diameter/radius toggle, `O### sub/endsub` subroutines, `G71 Q#` profile calling.
  - **GRBL**: Mill-only dialect that explicitly flags unsupported codes (`M6`, `G41/G42`, `G43`, `G81–G85`, and lathe codes) matching real GRBL alarms.
- **Canned Cycles:**
  - **Mill:** `G81` (drill), `G82` (spot/dwell), `G83` (peck drill), `G73` (chip-break), `G84` (rigid tap with pitch/RPM check), `G85` (bore), Siemens `CYCLE81`/`CYCLE83`, **Haas `G150` general pocket** (`P####` closed subprogram contour, `Z` depth, `Q` depth pass, `R` retract, `I`/`J` stepover, `K` finish allowance, `D` offset, `F` feed), plus Haas `G12`/`G13` circular pocket.
  - **Lathe:** System A single-pass `G90` (OD/ID turn), `G92` (thread), `G94` (face); multi-pass `G71` (OD/ID roughing, **Type I monotonic & Type II non-monotonic valleys/pockets**), `G72` (face roughing), `G70` (finishing over `P..Q`), `G74` (peck drill/face groove), `G75` (OD/ID groove), `G76` (multi-pass thread) — accepting both 2-block Fanuc and 1-block Haas syntax.
- **In-File Subprograms:** Supports same-file `M97 P####`, `M98 P#### L#` / `M99`, and LinuxCNC `O### sub/endsub` with recursion/iteration caps (max depth 8, max 2,000 calls) and per-invocation line-to-segment mapping.
- **Coordinate & Offset Kinematics:**
  - Canonical internal unit: **millimeters (mm)**; `G20`/`G21` scales coordinates accurately while flagging `OFFSET_UNIT_MISMATCH` if program units differ from Setup display units.
  - **Virtual touch-off baseline:** `G54` anchors to the selected stock datum preset (`G54–G59` editable in Setup). When `G43 H[T]` matches active `T` (or Siemens `D1`, or lathe `T0101`), tip offset delta is `0`. When `H ≠ T`, `G43` is omitted/cancelled (`G49`), `G44` is used, or lathe `T0100` is active, Pass 1 flags the error **and** Pass 2 applies the physical stickout difference (`tool[H].stickout - tool[T].stickout` or `-tool[T].stickout`) so offset crashes visibly plunge or air-cut in 3D.
  - **Machine Home (`G53`, `G28`, `G30`):** Anchored at a safe machine envelope above/behind stock (Mill `Z_home = stockTop + 150 mm`; Lathe `X_home = stockOD + 120 mm`, `Z_home = stockLength + 120 mm`).
- **`G41/G42` Cutter Compensation:**
  - **Default: Control mode (full tool radius)** for hand-written G-code, with a Setup toggle to **Wear mode** (`D = editable wear`, default `0`) for CAM-posted files.
  - Lathe `G18` `G41/G42` uses tool nose radius `R` + ISO quadrant orientation (`0–9`) under default **rear-turret slant-bed** kinematics (with a front-turret toggle in Setup).

### 5.2 Smart Error Verification Engine
- **Pass 1 (Static / Modal / Dialect):** Missing `G43 H` or `D`, `H ≠ T` (Error on Haas, Warning on Fanuc/Mazak), uncancelled `G41/G42` on rapid/toolchange/end, `G41/G42` inside-arc gouge (`R_arc < R_tool`), lathe `G96` without `G50 S` / `LIMS=` clamp, `T0100` zero offset while cutting, `G20/G21` mismatch vs. setup, invalid arc `IJK`/`R` (>0.05 mm mismatch), unsupported code for dialect, missing `F`/`S`, missing `M30`/`M02`, coolant left on at toolchange/end, undefined `T#`.
- **Pass 2 (Live Stock & Workholding Geometry):** `G0` rapid intersecting remaining stock (>0.05 mm tolerance), feeding into stock with spindle stopped (`M05`) or reversed, cut engagement depth exceeding `fluteLength` (shank rub) or `stickout` (holder crash), tool/holder entering mill vise jaws or lathe 3-jaw chuck keep-out zone, dry cut (`M09`) into coolant-required metals (suppressed for Acetal/Delrin or user dry-cut override).

### 5.3 Dual Stock-Removal Kernels & 3D PBR Stage
- **Mill (`MillStockKernel`):** `256×256` default (`384×384` high detail) heightmap dexel grid (`Float32Array` Z + `machinedMask` + `crashMask`), analytical bottom profiles for Flat/Face, Ball, Bull/Corner-Radius, Twist Drill, and Spot/Chamfer tools; crease-aware indexed `BufferGeometry` preserving sharp vertical walls.
- **Lathe (`LatheStockKernel`):** `512` axial Z slices tracking `outerR[i]` and `innerR[i]` + machined/crash masks; supports OD turning/grooving/parting/threading and ID drilling/boring; closed 72-segment revolved `BufferGeometry` with optional 90°/180° cutaway view.
- **3D Viewport (`src/viewport/`):** Direct Three.js + OrbitControls + built-in `RoomEnvironment` PMREM lighting (zero external HDRI requests). Distinct PBR materials for raw vs. freshly machined metal across all 5 material presets, color-coded toolpaths, animated 3D cutter & holder, translucent vise/chuck keep-out, and pulsing crimson crash reticles.

### 5.4 Visual Direction (`SkinnDeep/unslop`)
- **Physical Scene & Archetype:** **Dark Inspection Bench** using **Archetype 5 (*Flat Instrument Workspace*)** — opens directly into a full-viewport (`100svh`) hairline-divided workbench (`1px` borders, zero drop shadows, zero nested cards).
- **Tokens (OKLCH):** `--color-bg: oklch(0.145 0.006 230)`, `--color-surface: oklch(0.18 0.007 230)`, `--color-surface-elevated: oklch(0.215 0.008 230)`, `--color-border: oklch(0.92 0.004 230 / 0.12)`, `--color-ink: oklch(0.95 0.004 230)`, `--color-ink-muted: oklch(0.68 0.006 230)`, `--color-accent: oklch(0.74 0.12 195)`, `--color-crash: oklch(0.65 0.21 25)`, `--color-warn: oklch(0.79 0.15 80)`, `--color-ok: oklch(0.72 0.14 152)`.
- **Typography & Icons:** `Albert Sans Variable` (`400`/`500`) + `IBM Plex Mono` (`tabular-nums`); `lucide-react` icons only.
- **Layout:** Top instrument bar (`44px`), split main workspace (resizable left flat-tabbed pane `Code` | `Setup` | `Tools` | `Issues` + right full-bleed 3D stage with borderless DRO and layer toggles), bottom transport strip (`52px`). Responsive `<960px` switches cleanly to tabbed single-pane view with zero horizontal overflow.

## 6. Left to the Builder
- Exact file/module layout, TypeScript interfaces, and Vitest test suites.
- Exact curated sample G-code programs (at least 5 covering clean/flawed Mill + Lathe across dialects).
- Exact CodeMirror 6 G-code syntax grammar and keyboard shortcuts.
