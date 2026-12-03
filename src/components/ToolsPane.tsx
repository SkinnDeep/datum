import { useEffect, useMemo, useState } from "react";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import type { ToolDef, ToolType } from "../engine/types";
import {
  toDisplayUnits,
  useSimulatorStore,
} from "../store/useSimulatorStore";
import { DraftNumberInput, UnitNumberInput } from "./SetupPane";

const MILL_TOOL_TYPES: { value: ToolType; label: string }[] = [
  { value: "flat_endmill", label: "Flat Endmill" },
  { value: "ball_endmill", label: "Ball Endmill" },
  { value: "bull_endmill", label: "Bull-Nose Endmill" },
  { value: "face_mill", label: "Face Mill" },
  { value: "drill", label: "Twist Drill" },
  { value: "spot_drill", label: "Spot Drill" },
  { value: "chamfer", label: "Chamfer Mill" },
];

const LATHE_TOOL_TYPES: { value: ToolType; label: string }[] = [
  { value: "lathe_od_turn", label: "OD Turning Insert" },
  { value: "lathe_id_bore", label: "ID Boring Bar" },
  { value: "lathe_groove", label: "OD/ID Grooving" },
  { value: "lathe_thread", label: "Threading Insert" },
  { value: "lathe_drill", label: "Centerline Drill" },
];

const ISO_QUADRANT_LABELS: Record<number, string> = {
  0: "0 — Centerline",
  1: "1 — +X +Z",
  2: "2 — -X +Z (ID Bore)",
  3: "3 — -X -Z (OD Turn)",
  4: "4 — +X -Z",
  5: "5 — +Z Center",
  6: "6 — -X Center",
  7: "7 — -Z Center",
  8: "8 — +X Center (Groove)",
  9: "9 — Nose Center",
};

function fmtDim(mm: number, units: "mm" | "in"): string {
  const v = toDisplayUnits(mm, units);
  return `${units === "in" ? v.toFixed(3) : Number(v.toFixed(2))}${units}`;
}

function ToolBlueprintSvg({
  tool,
  units,
}: {
  tool: ToolDef;
  units: "mm" | "in";
}) {
  const isLatheInsert =
    tool.type === "lathe_od_turn" ||
    tool.type === "lathe_id_bore" ||
    tool.type === "lathe_groove" ||
    tool.type === "lathe_thread";

  const isTapered =
    tool.type === "drill" ||
    tool.type === "spot_drill" ||
    tool.type === "chamfer" ||
    tool.type === "lathe_drill";

  const dia = Math.max(1, tool.diameter);
  const holderDia = Math.max(dia + 2, tool.holderDiameter);
  const stickout = Math.max(4, tool.stickout);
  const flute = Math.min(stickout, Math.max(2, tool.fluteLength));

  if (isLatheInsert) {
    // Horizontal cross-section: holder block on right, shank/bar + insert tip on left
    const maxLen = Math.max(20, stickout + 24);
    const scaleX = 165 / maxLen;
    const barPx = Math.max(12, Math.min(44, dia * 1.4));
    const holderPx = Math.max(barPx + 8, Math.min(68, holderDia * 1.3));
    const stickPx = Math.max(36, Math.min(130, stickout * scaleX));
    const cy = 78;
    const tipX = 82;
    const holderX = tipX + stickPx;
    const grooveW = Math.max(4, Math.min(20, (tool.grooveWidth ?? 3) * 2.4));

    return (
      <svg
        viewBox="0 0 360 156"
        className="w-full h-[156px] bg-surface border border-border select-none"
        role="img"
        aria-label={`Technical blueprint for T${tool.id} ${tool.name}`}
      >
        {/* Centerline */}
        <line
          x1="28"
          y1={cy}
          x2="332"
          y2={cy}
          stroke="var(--color-border)"
          strokeWidth="1"
          strokeDasharray="4 3"
        />

        {/* Holder Block */}
        <rect
          x={holderX}
          y={cy - holderPx / 2}
          width={Math.max(28, 286 - holderX)}
          height={holderPx}
          fill="oklch(0.215 0.008 230)"
          stroke="var(--color-ink-muted)"
          strokeWidth="1"
        />

        {/* Tool Shank / Boring Bar */}
        <rect
          x={tipX + 12}
          y={cy - barPx / 2}
          width={Math.max(12, stickPx - 12)}
          height={barPx}
          fill="oklch(0.18 0.007 230)"
          stroke="var(--color-ink)"
          strokeWidth="1"
        />

        {/* Insert Geometry */}
        {tool.type === "lathe_groove" ? (
          <path
            d={`M ${tipX} ${cy - grooveW / 2} L ${tipX + 16} ${cy - grooveW / 2} L ${tipX + 16} ${cy + grooveW / 2} L ${tipX} ${cy + grooveW / 2} Z`}
            fill="oklch(0.79 0.15 80 / 0.25)"
            stroke="var(--color-warn)"
            strokeWidth="1.2"
          />
        ) : tool.type === "lathe_thread" ? (
          <polygon
            points={`${tipX},${cy} ${tipX + 16},${cy - barPx * 0.42} ${tipX + 16},${cy + barPx * 0.42}`}
            fill="oklch(0.79 0.15 80 / 0.25)"
            stroke="var(--color-warn)"
            strokeWidth="1.2"
          />
        ) : (
          <polygon
            points={`${tipX},${cy} ${tipX + 14},${cy - barPx * 0.45} ${tipX + 20},${cy} ${tipX + 14},${cy + barPx * 0.45}`}
            fill="oklch(0.79 0.15 80 / 0.25)"
            stroke="var(--color-warn)"
            strokeWidth="1.2"
          />
        )}

        {/* Stickout SO dimension line (bottom) */}
        <line
          x1={tipX}
          y1={cy + holderPx / 2 + 8}
          x2={tipX}
          y2={136}
          stroke="var(--color-ink-muted)"
          strokeWidth="1"
        />
        <line
          x1={holderX}
          y1={cy + holderPx / 2 + 2}
          x2={holderX}
          y2={136}
          stroke="var(--color-ink-muted)"
          strokeWidth="1"
        />
        <line
          x1={tipX}
          y1={131}
          x2={holderX}
          y2={131}
          stroke="var(--color-accent)"
          strokeWidth="1"
        />
        <text
          x={(tipX + holderX) / 2}
          y={146}
          textAnchor="middle"
          fill="var(--color-accent)"
          fontSize="10"
          fontFamily="var(--font-mono)"
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          SO {fmtDim(stickout, units)}
        </text>

        {/* Shank Diameter Ø dimension (left) */}
        <line
          x1="68"
          y1={cy - barPx / 2}
          x2="68"
          y2={cy + barPx / 2}
          stroke="var(--color-accent)"
          strokeWidth="1"
        />
        <line
          x1="64"
          y1={cy - barPx / 2}
          x2={tipX + 12}
          y2={cy - barPx / 2}
          stroke="var(--color-border)"
          strokeWidth="1"
        />
        <line
          x1="64"
          y1={cy + barPx / 2}
          x2={tipX + 12}
          y2={cy + barPx / 2}
          stroke="var(--color-border)"
          strokeWidth="1"
        />
        <text
          x="61"
          y={cy + 3}
          textAnchor="end"
          fill="var(--color-ink)"
          fontSize="10"
          fontFamily="var(--font-mono)"
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          Ø {fmtDim(dia, units)}
        </text>

        {/* Callout badges (top right) */}
        <text
          x="348"
          y="20"
          textAnchor="end"
          fill="var(--color-ink-muted)"
          fontSize="10"
          fontFamily="var(--font-mono)"
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          {tool.type === "lathe_groove"
            ? `GW ${fmtDim(tool.grooveWidth ?? 3, units)}`
            : `R ${fmtDim(tool.cornerRadius, units)}`}
          {` · Q${tool.isoQuadrant ?? 3}`}
        </text>
        <text
          x="348"
          y="34"
          textAnchor="end"
          fill="var(--color-ink-muted)"
          fontSize="10"
          fontFamily="var(--font-mono)"
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          HD {fmtDim(holderDia, units)}
        </text>
      </svg>
    );
  }

  // Vertical rotary tool cross-section (holder at top, tip at bottom)
  const cx = 170;
  const topY = 16;
  const holderH = 26;
  const stickTop = topY + holderH;
  const maxStickPx = 88;
  const totalLen = Math.max(stickout, 10);
  const stickPx = Math.max(36, Math.min(maxStickPx, totalLen * 1.15));
  const tipY = stickTop + stickPx;
  const flutePx = Math.max(12, Math.min(stickPx - 4, (flute / totalLen) * stickPx));
  const fluteTopY = tipY - flutePx;

  const maxDiaPx = 92;
  const scaleD = maxDiaPx / Math.max(holderDia, dia, 12);
  const cutterW = Math.max(12, Math.min(62, dia * scaleD));
  const holderW = Math.max(cutterW + 10, Math.min(98, holderDia * scaleD));
  const halfC = cutterW / 2;
  const halfH = holderW / 2;

  const defaultAngle = tool.type === "drill" || tool.type === "lathe_drill" ? 118 : 90;
  const taperDeg = tool.taperAngleDeg ?? defaultAngle;
  const halfRad = (Math.min(170, Math.max(20, taperDeg)) * Math.PI) / 360;
  const coneH = isTapered
    ? Math.min(flutePx * 0.8, halfC / Math.max(0.15, Math.tan(halfRad)))
    : 0;

  const cornerR =
    tool.type === "ball_endmill"
      ? halfC
      : tool.type === "bull_endmill"
        ? Math.min(halfC * 0.85, Math.max(2, (tool.cornerRadius / Math.max(1, dia / 2)) * halfC))
        : 0;

  // Build cutter body path
  let cutterPath = "";
  if (isTapered) {
    cutterPath = `M ${cx - halfC} ${stickTop} L ${cx + halfC} ${stickTop} L ${cx + halfC} ${tipY - coneH} L ${cx} ${tipY} L ${cx - halfC} ${tipY - coneH} Z`;
  } else if (cornerR > 0.5) {
    cutterPath = `M ${cx - halfC} ${stickTop} L ${cx + halfC} ${stickTop} L ${cx + halfC} ${tipY - cornerR} Q ${cx + halfC} ${tipY} ${cx + halfC - cornerR} ${tipY} L ${cx - halfC + cornerR} ${tipY} Q ${cx - halfC} ${tipY} ${cx - halfC} ${tipY - cornerR} Z`;
  } else {
    cutterPath = `M ${cx - halfC} ${stickTop} L ${cx + halfC} ${stickTop} L ${cx + halfC} ${tipY} L ${cx - halfC} ${tipY} Z`;
  }

  return (
    <svg
      viewBox="0 0 360 156"
      className="w-full h-[156px] bg-surface border border-border select-none"
      role="img"
      aria-label={`Technical blueprint for T${tool.id} ${tool.name}`}
    >
      {/* Vertical spindle centerline */}
      <line
        x1={cx}
        y1="6"
        x2={cx}
        y2="150"
        stroke="var(--color-border)"
        strokeWidth="1"
        strokeDasharray="4 3"
      />

      {/* Holder */}
      <rect
        x={cx - halfH}
        y={topY}
        width={holderW}
        height={holderH}
        fill="oklch(0.215 0.008 230)"
        stroke="var(--color-ink-muted)"
        strokeWidth="1"
      />

      {/* Cutter shank + flute */}
      <path
        d={cutterPath}
        fill="oklch(0.18 0.007 230)"
        stroke="var(--color-ink)"
        strokeWidth="1"
      />

      {/* Flute length transition line */}
      <line
        x1={cx - halfC}
        y1={fluteTopY}
        x2={cx + halfC}
        y2={fluteTopY}
        stroke="var(--color-accent)"
        strokeWidth="1"
        strokeDasharray="2 2"
      />

      {/* Left: Stickout SO */}
      <line
        x1={cx - halfH}
        y1={stickTop}
        x2="68"
        y2={stickTop}
        stroke="var(--color-border)"
        strokeWidth="1"
      />
      <line
        x1={cx - halfC}
        y1={tipY}
        x2="68"
        y2={tipY}
        stroke="var(--color-border)"
        strokeWidth="1"
      />
      <line
        x1="74"
        y1={stickTop}
        x2="74"
        y2={tipY}
        stroke="var(--color-accent)"
        strokeWidth="1"
      />
      <text
        x="66"
        y={(stickTop + tipY) / 2 + 3}
        textAnchor="end"
        fill="var(--color-accent)"
        fontSize="10"
        fontFamily="var(--font-mono)"
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        SO {fmtDim(stickout, units)}
      </text>

      {/* Right: Flute Length FL */}
      <line
        x1={cx + halfC}
        y1={fluteTopY}
        x2="254"
        y2={fluteTopY}
        stroke="var(--color-border)"
        strokeWidth="1"
      />
      <line
        x1={cx + halfC}
        y1={tipY}
        x2="254"
        y2={tipY}
        stroke="var(--color-border)"
        strokeWidth="1"
      />
      <line
        x1="248"
        y1={fluteTopY}
        x2="248"
        y2={tipY}
        stroke="var(--color-warn)"
        strokeWidth="1"
      />
      <text
        x="258"
        y={(fluteTopY + tipY) / 2 + 3}
        textAnchor="start"
        fill="var(--color-warn)"
        fontSize="10"
        fontFamily="var(--font-mono)"
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        FL {fmtDim(flute, units)}
      </text>

      {/* Bottom: Cutter Diameter Ø */}
      <line
        x1={cx - halfC}
        y1={tipY + 8}
        x2={cx + halfC}
        y2={tipY + 8}
        stroke="var(--color-ink)"
        strokeWidth="1"
      />
      <text
        x={cx}
        y={tipY + 20}
        textAnchor="middle"
        fill="var(--color-ink)"
        fontSize="10"
        fontFamily="var(--font-mono)"
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        Ø {fmtDim(dia, units)}
      </text>

      {/* Top right: HD, R, Taper Angle */}
      <text
        x="348"
        y="20"
        textAnchor="end"
        fill="var(--color-ink-muted)"
        fontSize="10"
        fontFamily="var(--font-mono)"
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        HD {fmtDim(holderDia, units)}
      </text>
      <text
        x="348"
        y="34"
        textAnchor="end"
        fill="var(--color-ink-muted)"
        fontSize="10"
        fontFamily="var(--font-mono)"
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        {isTapered
          ? `∠ ${taperDeg}°`
          : `R ${fmtDim(
              tool.type === "ball_endmill" ? dia / 2 : tool.cornerRadius,
              units
            )}`}
      </text>
    </svg>
  );
}

export function ToolsPane() {
  const { state, upsertTool, deleteTool, resetTools, setLeftTab, setMobileView } = useSimulatorStore();
  const units = state.stock.displayUnits;
  const programTools = Object.values(state.parseResult?.commentTools ?? {});

  const toolList = useMemo(
    () => Object.values(state.tools).sort((a, b) => a.id - b.id),
    [state.tools]
  );

  const [selectedId, setSelectedId] = useState<number>(
    () => toolList[0]?.id ?? 1
  );

  useEffect(() => {
    if (!state.tools[selectedId] && toolList.length > 0) {
      setSelectedId(toolList[0].id);
    }
  }, [state.tools, selectedId, toolList]);

  const activeTool = state.tools[selectedId] ?? toolList[0];

  const nextAvailableSlot = useMemo(() => {
    for (let i = 1; i <= 20; i++) {
      if (!state.tools[i]) return i;
    }
    return null;
  }, [state.tools]);

  const handleAddTool = () => {
    if (nextAvailableSlot === null) return;
    const isLathe = state.machine === "lathe";
    const newTool: ToolDef = isLathe
      ? {
          id: nextAvailableSlot,
          name: `LATHE_TOOL_${nextAvailableSlot}`,
          type: "lathe_od_turn",
          diameter: 12,
          cornerRadius: 0.4,
          fluteLength: 20,
          stickout: 40,
          holderDiameter: 25,
          wearRadius: 0,
          wearLength: 0,
          isoQuadrant: 3,
        }
      : {
          id: nextAvailableSlot,
          name: `ENDMILL_${nextAvailableSlot}`,
          type: "flat_endmill",
          diameter: 10,
          cornerRadius: 0,
          fluteLength: 25,
          stickout: 45,
          holderDiameter: 32,
          wearRadius: 0,
          wearLength: 0,
        };
    upsertTool(newTool);
    setSelectedId(newTool.id);
  };

  if (!activeTool) return null;

  const patchTool = (patch: Partial<ToolDef>) => {
    upsertTool({ ...activeTool, ...patch });
  };

  const showTaperAngle =
    activeTool.type === "drill" ||
    activeTool.type === "spot_drill" ||
    activeTool.type === "chamfer" ||
    activeTool.type === "lathe_drill";

  const showIsoQuadrant =
    activeTool.type === "lathe_od_turn" ||
    activeTool.type === "lathe_id_bore" ||
    activeTool.type === "lathe_groove" ||
    activeTool.type === "lathe_thread";

  const showGrooveWidth = activeTool.type === "lathe_groove";

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      {programTools.length > 0 && (
        <div className="max-h-24 shrink-0 overflow-y-auto border-b border-border bg-surface p-2.5">
          <button type="button" className="text-xs font-medium text-accent"
            onClick={() => { setLeftTab("code"); setMobileView("code"); }}>
            Tools from program comments
          </button>
          <ul className="mt-1 text-xs text-ink">
            {programTools.map((tool) => (
              <li key={tool.id}>
                {tool.name} · {fmtDim(tool.diameter, units)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* Tool Selector Header */}
      <div className="shrink-0 border-b border-border bg-surface p-2.5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-medium uppercase tracking-wide text-ink">
            Tool Magazine ({toolList.length}/20)
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleAddTool}
              disabled={nextAvailableSlot === null}
              className={`flex h-7 items-center gap-1 border border-border bg-bg px-2 text-xs font-medium transition-colors duration-150 ease-out ${
                nextAvailableSlot === null
                  ? "text-ink-muted/40 cursor-not-allowed"
                  : "text-accent hover-surface cursor-pointer"
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Tool</span>
            </button>
            <button
              type="button"
              onClick={resetTools}
              title="Reset tools to sample defaults"
              className="flex h-7 items-center gap-1 border border-border bg-bg px-2 text-xs font-medium text-ink-muted hover-surface transition-colors duration-150 ease-out cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
          {toolList.map((tool) => {
            const selected = tool.id === activeTool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => setSelectedId(tool.id)}
                className={`flex h-7 items-center gap-1.5 border px-2 font-mono text-xs tabular-nums transition-colors duration-150 ease-out cursor-pointer ${
                  selected
                    ? "border-accent bg-surface-elevated text-accent"
                    : "border-border bg-bg text-ink-muted hover-surface"
                }`}
              >
                <span>T{tool.id}</span>
                <span className="max-w-[96px] truncate font-sans text-[11px] text-ink">
                  {tool.name}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Tool Blueprint & Inspector */}
      <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-border">
        <div className="p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="font-mono text-xs text-ink tabular-nums">
              T{activeTool.id} — {activeTool.name}
            </div>
            <button
              type="button"
              disabled={toolList.length <= 1}
              onClick={() => deleteTool(activeTool.id)}
              title={
                toolList.length <= 1
                  ? "At least one tool is required"
                  : `Delete T${activeTool.id}`
              }
              className={`flex h-7 items-center gap-1 border border-border px-2 text-xs transition-colors duration-150 ease-out ${
                toolList.length <= 1
                  ? "text-ink-muted/40 cursor-not-allowed"
                  : "text-crash hover-surface cursor-pointer"
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Remove</span>
            </button>
          </div>

          <ToolBlueprintSvg tool={activeTool} units={units} />
        </div>

        <div className="p-3.5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="tool-name"
                className="mb-1 block text-[11px] text-ink-muted"
              >
                Tool Name
              </label>
              <input
                id="tool-name"
                type="text"
                value={activeTool.name}
                onChange={(e) => patchTool({ name: e.target.value })}
                className="h-8 w-full border border-border bg-bg px-2 font-mono text-base min-[960px]:text-xs text-ink"
              />
            </div>

            <div>
              <label
                htmlFor="tool-type"
                className="mb-1 block text-[11px] text-ink-muted"
              >
                Tool Type
              </label>
              <select
                id="tool-type"
                value={activeTool.type}
                onChange={(e) => {
                  const nextType = e.target.value as ToolType;
                  const nextPatch: Partial<ToolDef> = { type: nextType };
                  if (nextType === "drill" || nextType === "lathe_drill") {
                    nextPatch.taperAngleDeg = activeTool.taperAngleDeg ?? 118;
                  } else if (
                    nextType === "spot_drill" ||
                    nextType === "chamfer"
                  ) {
                    nextPatch.taperAngleDeg = activeTool.taperAngleDeg ?? 90;
                  }
                  if (
                    nextType === "lathe_groove" &&
                    activeTool.grooveWidth === undefined
                  ) {
                    nextPatch.grooveWidth = 3;
                  }
                  if (
                    nextType.startsWith("lathe_") &&
                    nextType !== "lathe_drill" &&
                    activeTool.isoQuadrant === undefined
                  ) {
                    nextPatch.isoQuadrant =
                      nextType === "lathe_id_bore"
                        ? 2
                        : nextType === "lathe_groove"
                          ? 8
                          : 3;
                  }
                  patchTool(nextPatch);
                }}
                className="h-8 w-full border border-border bg-bg px-2 text-base min-[960px]:text-xs text-ink cursor-pointer"
              >
                {state.machine === "mill" ? (
                  <>
                    <optgroup label="Mill Tools">
                      {MILL_TOOL_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Lathe Tools">
                      {LATHE_TOOL_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </optgroup>
                  </>
                ) : (
                  <>
                    <optgroup label="Lathe Tools">
                      {LATHE_TOOL_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Mill Tools">
                      {MILL_TOOL_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </optgroup>
                  </>
                )}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            <div>
              <label
                htmlFor="tool-dia"
                className="mb-1 block text-[11px] text-ink-muted"
              >
                Diameter ({units})
              </label>
              <UnitNumberInput
                id="tool-dia"
                valueMm={activeTool.diameter}
                units={units}
                minMm={0.5}
                maxMm={200}
                onCommitMm={(diameter) => patchTool({ diameter })}
              />
            </div>

            <div>
              <label
                htmlFor="tool-cr"
                className="mb-1 block text-[11px] text-ink-muted"
              >
                Corner Radius ({units})
              </label>
              <UnitNumberInput
                id="tool-cr"
                valueMm={activeTool.cornerRadius}
                units={units}
                minMm={0}
                maxMm={activeTool.diameter * 0.5}
                onCommitMm={(cornerRadius) => patchTool({ cornerRadius })}
              />
            </div>

            <div>
              <label
                htmlFor="tool-fl"
                className="mb-1 block text-[11px] text-ink-muted"
              >
                Flute Length ({units})
              </label>
              <UnitNumberInput
                id="tool-fl"
                valueMm={activeTool.fluteLength}
                units={units}
                minMm={1}
                maxMm={300}
                onCommitMm={(fluteLength) => patchTool({ fluteLength })}
              />
            </div>

            <div>
              <label
                htmlFor="tool-so"
                className="mb-1 block text-[11px] text-ink-muted"
              >
                Stickout ({units})
              </label>
              <UnitNumberInput
                id="tool-so"
                valueMm={activeTool.stickout}
                units={units}
                minMm={2}
                maxMm={400}
                onCommitMm={(stickout) => patchTool({ stickout })}
              />
            </div>

            <div>
              <label
                htmlFor="tool-hd"
                className="mb-1 block text-[11px] text-ink-muted"
              >
                Holder Ø ({units})
              </label>
              <UnitNumberInput
                id="tool-hd"
                valueMm={activeTool.holderDiameter}
                units={units}
                minMm={1}
                maxMm={300}
                onCommitMm={(holderDiameter) => patchTool({ holderDiameter })}
              />
            </div>

            <div>
              <label
                htmlFor="tool-wear-r"
                className="mb-1 block text-[11px] text-ink-muted"
              >
                Wear Radius ({units})
              </label>
              <UnitNumberInput
                id="tool-wear-r"
                valueMm={activeTool.wearRadius}
                units={units}
                allowNegative
                minMm={-10}
                maxMm={10}
                onCommitMm={(wearRadius) => patchTool({ wearRadius })}
              />
            </div>

            <div>
              <label
                htmlFor="tool-wear-l"
                className="mb-1 block text-[11px] text-ink-muted"
              >
                Wear Length ({units})
              </label>
              <UnitNumberInput
                id="tool-wear-l"
                valueMm={activeTool.wearLength}
                units={units}
                allowNegative
                minMm={-25}
                maxMm={25}
                onCommitMm={(wearLength) => patchTool({ wearLength })}
              />
            </div>

            {showTaperAngle && (
              <div>
                <label
                  htmlFor="tool-angle"
                  className="mb-1 block text-[11px] text-ink-muted"
                >
                  Point / Taper (°)
                </label>
                <DraftNumberInput
                  id="tool-angle"
                  formattedValue={String(activeTool.taperAngleDeg ?? 118)}
                  step="1"
                  min={15}
                  max={175}
                  onCommitValue={(deg) => {
                    const clamped = Math.min(175, Math.max(15, deg));
                    if (clamped !== (activeTool.taperAngleDeg ?? 118)) {
                      patchTool({ taperAngleDeg: clamped });
                    }
                  }}
                />
              </div>
            )}

            {showGrooveWidth && (
              <div>
                <label
                  htmlFor="tool-gw"
                  className="mb-1 block text-[11px] text-ink-muted"
                >
                  Groove Width ({units})
                </label>
                <UnitNumberInput
                  id="tool-gw"
                  valueMm={activeTool.grooveWidth ?? 3}
                  units={units}
                  minMm={0.2}
                  maxMm={50}
                  onCommitMm={(grooveWidth) => patchTool({ grooveWidth })}
                />
              </div>
            )}

            {showIsoQuadrant && (
              <div className="col-span-2 sm:col-span-2">
                <label
                  htmlFor="tool-quad"
                  className="mb-1 block text-[11px] text-ink-muted"
                >
                  ISO Nose Quadrant (0–9)
                </label>
                <select
                  id="tool-quad"
                  value={activeTool.isoQuadrant ?? 3}
                  onChange={(e) =>
                    patchTool({ isoQuadrant: Number(e.target.value) })
                  }
                  className="h-8 w-full border border-border bg-bg px-2 font-mono text-base min-[960px]:text-xs text-ink cursor-pointer"
                >
                  {Object.entries(ISO_QUADRANT_LABELS).map(([q, label]) => (
                    <option key={q} value={q}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
