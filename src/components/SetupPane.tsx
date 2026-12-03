import { useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { DEFAULT_HAAS_CYCLE_DELTA_MM } from "../engine/dialects";
import type {
  HaasBoringShiftDirection,
  MaterialId,
  StockConfig,
  WorkOffsetKey,
} from "../engine/types";
import {
  formatDisplayInput,
  fromDisplayUnits,
  toDisplayUnits,
  useSimulatorStore,
} from "../store/useSimulatorStore";
import { MATERIAL_PRESETS } from "../viewport/materials";

const WORK_OFFSET_KEYS: WorkOffsetKey[] = [
  "G54",
  "G55",
  "G56",
  "G57",
  "G58",
  "G59",
];

const MATERIAL_IDS: MaterialId[] = [
  "al6061",
  "steel4140",
  "ss304",
  "brass360",
  "delrin",
];

interface DraftNumberInputProps {
  id?: string;
  formattedValue: string;
  step: string;
  min?: number;
  max?: number;
  allowNegative?: boolean;
  ariaLabel?: string;
  onCommitValue: (nextVal: number) => void;
  className?: string;
}

export function DraftNumberInput({
  id,
  formattedValue,
  step,
  min,
  max,
  allowNegative = false,
  ariaLabel,
  onCommitValue,
  className = "",
}: DraftNumberInputProps) {
  const [draft, setDraft] = useState(formattedValue);
  const [focused, setFocused] = useState(false);
  const skipBlurCommitRef = useRef(false);

  useEffect(() => {
    if (!focused) {
      setDraft(formattedValue);
    }
  }, [formattedValue, focused]);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed === formattedValue) {
      setDraft(formattedValue);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setDraft(formattedValue);
      return;
    }
    let nextVal = parsed;
    if (!allowNegative && nextVal < 0) nextVal = 0;
    if (min !== undefined && nextVal < min) nextVal = min;
    if (max !== undefined && nextVal > max) nextVal = max;
    onCommitValue(nextVal);
  };

  return (
    <input
      id={id}
      type="number"
      inputMode="decimal"
      step={step}
      aria-label={ariaLabel}
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setFocused(false);
        if (skipBlurCommitRef.current) {
          skipBlurCommitRef.current = false;
          return;
        }
        commit(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          skipBlurCommitRef.current = true;
          commit(draft);
          (e.currentTarget as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          skipBlurCommitRef.current = true;
          setDraft(formattedValue);
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
      className={`h-8 w-full border border-border bg-bg px-2 font-mono text-base min-[960px]:text-xs text-ink tabular-nums ${className}`}
    />
  );
}

interface UnitNumberInputProps {
  id?: string;
  valueMm: number;
  units: "mm" | "in";
  minMm?: number;
  maxMm?: number;
  allowNegative?: boolean;
  ariaLabel?: string;
  onCommitMm: (nextMm: number) => void;
  className?: string;
}

export function UnitNumberInput({
  id,
  valueMm,
  units,
  minMm,
  maxMm,
  allowNegative = false,
  ariaLabel,
  onCommitMm,
  className = "",
}: UnitNumberInputProps) {
  const formatted = formatDisplayInput(valueMm, units);
  const minDisplay =
    minMm !== undefined ? Number(formatDisplayInput(minMm, units)) : undefined;
  const maxDisplay =
    maxMm !== undefined ? Number(formatDisplayInput(maxMm, units)) : undefined;

  return (
    <DraftNumberInput
      id={id}
      formattedValue={formatted}
      step={units === "in" ? "0.01" : "0.5"}
      min={minDisplay}
      max={maxDisplay}
      allowNegative={allowNegative}
      ariaLabel={ariaLabel}
      onCommitValue={(val) => {
        let nextMm = fromDisplayUnits(val, units);
        if (!allowNegative && nextMm < 0) nextMm = 0;
        if (minMm !== undefined && nextMm < minMm) nextMm = minMm;
        if (maxMm !== undefined && nextMm > maxMm) nextMm = maxMm;
        if (Math.abs(nextMm - valueMm) > 1e-9) {
          onCommitMm(nextMm);
        }
      }}
      className={className}
    />
  );
}

function SectionHeading({
  title,
  right,
}: {
  title: string;
  right?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2 pb-2.5">
      <h2 className="text-xs font-medium tracking-wide text-ink uppercase">
        {title}
      </h2>
      {right}
    </div>
  );
}

export function SetupPane() {
  const {
    state,
    updateStock,
    updateWorkholding,
    setWorkOffset,
    zeroWorkOffsets,
    setCutterCompMode,
    setResolution,
    resetDefaults,
  } = useSimulatorStore();

  const { machine, stock, workholding, workOffsets, cutterCompMode, resolution } =
    state;
  const units = stock.displayUnits;
  const cellWidth = toDisplayUnits((stock.shape === "cylinder" ? stock.diameter : stock.width) / resolution, units);
  const cellDepth = toDisplayUnits((stock.shape === "cylinder" ? stock.diameter : stock.depth) / resolution, units);

  return (
    <div className="h-full overflow-y-auto bg-bg divide-y divide-border">
      {/* Stock Blank */}
      <section className="p-3.5">
        <SectionHeading
          title="Stock Blank"
          right={
            <span className="font-mono text-xs text-ink-muted tabular-nums">
              {units}
            </span>
          }
        />

        {machine === "mill" ? (
          <div className="mb-3 flex h-8 border border-border bg-surface">
            {(["block", "cylinder"] as const).map((shape) => (
              <button
                key={shape}
                type="button"
                onClick={() => updateStock({ shape })}
                className={`flex-1 text-xs font-medium transition-colors duration-150 ease-out cursor-pointer ${
                  stock.shape === shape
                    ? "bg-surface-elevated text-accent"
                    : "text-ink-muted hover-surface"
                }`}
              >
                {shape === "block" ? "Block" : "Cylinder"}
              </button>
            ))}
          </div>
        ) : (
          <div className="mb-3 flex items-center justify-between border border-border bg-surface px-2.5 py-1.5 text-xs text-ink-muted">
            <span>Bar Stock + Optional ID Bore</span>
            <span className="font-mono text-ink tabular-nums">
              {stock.innerDiameter > 0 ? "Tube" : "Solid Bar"}
            </span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-2 mb-3">
          {machine === "mill" ? (
            stock.shape === "block" ? (
              <>
                <div>
                  <label
                    htmlFor="stock-width"
                    className="mb-1 block text-[11px] text-ink-muted"
                  >
                    Width X ({units})
                  </label>
                  <UnitNumberInput
                    id="stock-width"
                    valueMm={stock.width}
                    units={units}
                    minMm={2}
                    maxMm={1000}
                    onCommitMm={(width) => updateStock({ width })}
                  />
                </div>
                <div>
                  <label
                    htmlFor="stock-depth"
                    className="mb-1 block text-[11px] text-ink-muted"
                  >
                    Depth Y ({units})
                  </label>
                  <UnitNumberInput
                    id="stock-depth"
                    valueMm={stock.depth}
                    units={units}
                    minMm={2}
                    maxMm={1000}
                    onCommitMm={(depth) => updateStock({ depth })}
                  />
                </div>
                <div>
                  <label
                    htmlFor="stock-height"
                    className="mb-1 block text-[11px] text-ink-muted"
                  >
                    Height Z ({units})
                  </label>
                  <UnitNumberInput
                    id="stock-height"
                    valueMm={stock.height}
                    units={units}
                    minMm={2}
                    maxMm={500}
                    onCommitMm={(height) => updateStock({ height })}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="col-span-2">
                  <label
                    htmlFor="stock-mill-dia"
                    className="mb-1 block text-[11px] text-ink-muted"
                  >
                    Diameter Ø ({units})
                  </label>
                  <UnitNumberInput
                    id="stock-mill-dia"
                    valueMm={stock.diameter}
                    units={units}
                    minMm={2}
                    maxMm={1000}
                    onCommitMm={(diameter) => updateStock({ diameter })}
                  />
                </div>
                <div>
                  <label
                    htmlFor="stock-mill-h"
                    className="mb-1 block text-[11px] text-ink-muted"
                  >
                    Height Z ({units})
                  </label>
                  <UnitNumberInput
                    id="stock-mill-h"
                    valueMm={stock.height}
                    units={units}
                    minMm={2}
                    maxMm={500}
                    onCommitMm={(height) => updateStock({ height })}
                  />
                </div>
              </>
            )
          ) : (
            <>
              <div>
                <label
                  htmlFor="stock-od"
                  className="mb-1 block text-[11px] text-ink-muted"
                >
                  OD Ø ({units})
                </label>
                <UnitNumberInput
                  id="stock-od"
                  valueMm={stock.diameter}
                  units={units}
                  minMm={2}
                  maxMm={600}
                  onCommitMm={(diameter) => updateStock({ diameter })}
                />
              </div>
              <div>
                <label
                  htmlFor="stock-len"
                  className="mb-1 block text-[11px] text-ink-muted"
                >
                  Length Z ({units})
                </label>
                <UnitNumberInput
                  id="stock-len"
                  valueMm={stock.length}
                  units={units}
                  minMm={5}
                  maxMm={1200}
                  onCommitMm={(length) => updateStock({ length })}
                />
              </div>
              <div>
                <label
                  htmlFor="stock-id"
                  className="mb-1 block text-[11px] text-ink-muted"
                >
                  ID Bore ({units})
                </label>
                <UnitNumberInput
                  id="stock-id"
                  valueMm={stock.innerDiameter}
                  units={units}
                  minMm={0}
                  maxMm={Math.max(0, stock.diameter - 1)}
                  onCommitMm={(innerDiameter) => updateStock({ innerDiameter })}
                />
              </div>
            </>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mb-3">
          <div>
            <label
              htmlFor="stock-material"
              className="mb-1 block text-[11px] text-ink-muted"
            >
              Material
            </label>
            <select
              id="stock-material"
              value={stock.material}
              onChange={(e) =>
                updateStock({ material: e.target.value as MaterialId })
              }
              className="h-8 w-full border border-border bg-bg px-2 text-base min-[960px]:text-xs text-ink cursor-pointer"
            >
              {MATERIAL_IDS.map((id) => (
                <option key={id} value={id}>
                  {MATERIAL_PRESETS[id].label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="stock-datum"
              className="mb-1 block text-[11px] text-ink-muted"
            >
              Work Datum Preset
            </label>
            <select
              id="stock-datum"
              value={stock.datumPreset}
              onChange={(e) =>
                updateStock({
                  datumPreset: e.target.value as StockConfig["datumPreset"],
                })
              }
              className="h-8 w-full border border-border bg-bg px-2 text-base min-[960px]:text-xs text-ink cursor-pointer"
            >
              {machine === "mill" ? (
                <>
                  <option value="top_center">Top Center (Z0 Top)</option>
                  <option value="top_front_left">
                    Top Front-Left (X0 Y0 Z0)
                  </option>
                </>
              ) : (
                <option value="lathe_front_face">
                  Lathe Front Face (X0 Center, Z0 Face)
                </option>
              )}
            </select>
          </div>
        </div>

        {state.dialect === "haas" && (
          <div className="grid gap-2">
            <div>
              <label htmlFor="haas-cycle-delta" className="mb-1 block text-[11px] text-ink-muted">
                Haas Setting 22 · Can Cycle Delta Z ({units})
              </label>
              <UnitNumberInput
                id="haas-cycle-delta"
                valueMm={workholding.haasCycleDeltaMm ?? DEFAULT_HAAS_CYCLE_DELTA_MM}
                units={units}
                minMm={0}
                onCommitMm={(haasCycleDeltaMm) => updateWorkholding({ haasCycleDeltaMm })}
              />
            </div>
            {machine === "mill" && <div>
              <label htmlFor="haas-bore-shift" className="mb-1 block text-[11px] text-ink-muted">
                Haas Setting 27 · G76/G77 shift direction
              </label>
              <select
                id="haas-bore-shift"
                value={workholding.haasBoringShiftDirection ?? ""}
                onChange={(event) => updateWorkholding({
                  haasBoringShiftDirection: (event.target.value || undefined) as HaasBoringShiftDirection | undefined,
                })}
                className="h-8 w-full border border-border bg-surface px-2 text-xs text-ink"
              >
                <option value="">Select machine direction</option>
                <option value="X+">X+</option>
                <option value="X-">X-</option>
                <option value="Y+">Y+</option>
                <option value="Y-">Y-</option>
              </select>
            </div>}
            {machine === "mill" && (
              <label className="flex items-center gap-2 text-xs text-ink">
                <input type="checkbox"
                  checked={workholding.haasCycleWithoutAxes ?? true}
                  onChange={(event) => updateWorkholding({ haasCycleWithoutAxes: event.target.checked })}
                />
                Haas Setting 28 · Run cycle without X/Y
              </label>
            )}
            <div>
              <label htmlFor="haas-retract-above-r" className="mb-1 block text-[11px] text-ink-muted">
                Haas Setting 52 · G83 Retract Above R ({units})
              </label>
              <UnitNumberInput
                id="haas-retract-above-r"
                valueMm={workholding.haasRetractAboveRMm ?? 0}
                units={units}
                minMm={0}
                onCommitMm={(haasRetractAboveRMm) => updateWorkholding({ haasRetractAboveRMm })}
              />
            </div>
            {machine === "mill" && <div>
              <label htmlFor="haas-tap-retract" className="mb-1 block text-[11px] text-ink-muted">
                Haas Setting 130 · Tap retract speed
              </label>
              <select id="haas-tap-retract" value={workholding.haasTapRetractMultiple ?? 1}
                className="h-8 w-full border border-border bg-surface px-2 text-xs text-ink"
                onChange={(event) => updateWorkholding({ haasTapRetractMultiple: Number(event.target.value) })}>
                {Array.from({ length: 9 }, (_, index) => (
                  <option key={index + 1} value={index + 1}>{index + 1}×</option>
                ))}
              </select>
            </div>}
          </div>
        )}

        <div>
          <span className="mb-1 block text-[11px] text-ink-muted">
            Stock Mesh Resolution{machine === "mill" && (
              ` · ${cellWidth.toPrecision(3)} × ${cellDepth.toPrecision(3)} ${units}/cell`
            )}
          </span>
          <div className="flex h-8 border border-border bg-surface">
            <button
              type="button"
              onClick={() => setResolution(256)}
              className={`flex-1 font-mono text-xs tabular-nums transition-colors duration-150 ease-out cursor-pointer ${
                resolution === 256
                  ? "bg-surface-elevated text-accent"
                  : "text-ink-muted hover-surface"
              }`}
            >
              Standard 256
            </button>
            <div className="w-px bg-border" />
            <button
              type="button"
              onClick={() => setResolution(384)}
              className={`flex-1 font-mono text-xs tabular-nums transition-colors duration-150 ease-out cursor-pointer ${
                resolution === 384
                  ? "bg-surface-elevated text-accent"
                  : "text-ink-muted hover-surface"
              }`}
            >
              High 384
            </button>
          </div>
        </div>
      </section>

      {/* Cutter Comp & Turret */}
      <section className="p-3.5">
        <SectionHeading title="Cutter Compensation & Turret" />
        <div className="space-y-2.5">
          <div>
            <span className="mb-1 block text-[11px] text-ink-muted">
              G41 / G42 Compensation Mode
            </span>
            <div className="flex h-8 border border-border bg-surface">
              <button
                type="button"
                onClick={() => setCutterCompMode("control")}
                className={`flex-1 text-xs font-medium transition-colors duration-150 ease-out cursor-pointer ${
                  cutterCompMode === "control"
                    ? "bg-surface-elevated text-accent"
                    : "text-ink-muted hover-surface"
                }`}
              >
                Control (Full Radius)
              </button>
              <div className="w-px bg-border" />
              <button
                type="button"
                onClick={() => setCutterCompMode("wear")}
                className={`flex-1 text-xs font-medium transition-colors duration-150 ease-out cursor-pointer ${
                  cutterCompMode === "wear"
                    ? "bg-surface-elevated text-accent"
                    : "text-ink-muted hover-surface"
                }`}
              >
                Wear (D Register)
              </button>
            </div>
          </div>

          {machine === "lathe" && (
            <div>
              <span className="mb-1 block text-[11px] text-ink-muted">
                Lathe Turret Position
              </span>
              <div className="flex h-8 border border-border bg-surface">
                <button
                  type="button"
                  onClick={() => updateWorkholding({ latheTurret: "rear" })}
                  className={`flex-1 text-xs font-medium transition-colors duration-150 ease-out cursor-pointer ${
                    workholding.latheTurret === "rear"
                      ? "bg-surface-elevated text-accent"
                      : "text-ink-muted hover-surface"
                  }`}
                >
                  Rear Slant-Bed
                </button>
                <div className="w-px bg-border" />
                <button
                  type="button"
                  onClick={() => updateWorkholding({ latheTurret: "front" })}
                  className={`flex-1 text-xs font-medium transition-colors duration-150 ease-out cursor-pointer ${
                    workholding.latheTurret === "front"
                      ? "bg-surface-elevated text-accent"
                      : "text-ink-muted hover-surface"
                  }`}
                >
                  Front Turret
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Workholding & Coolant */}
      <section className="p-3.5">
        <SectionHeading title="Workholding & Coolant" />

        {machine === "mill" ? (
          <div className="space-y-2.5 mb-3">
            <label className="flex items-center justify-between gap-2 text-xs text-ink cursor-pointer">
              <span>Mill Vise Keep-Out Zone</span>
              <input
                type="checkbox"
                checked={workholding.millViseEnabled}
                onChange={(e) =>
                  updateWorkholding({ millViseEnabled: e.target.checked })
                }
                className="h-4 w-4 accent-[var(--color-accent)] cursor-pointer"
              />
            </label>
            {workholding.millViseEnabled && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="vise-jaw-h"
                    className="mb-1 block text-[11px] text-ink-muted"
                  >
                    Jaw Height ({units})
                  </label>
                  <UnitNumberInput
                    id="vise-jaw-h"
                    valueMm={workholding.millViseJawHeight}
                    units={units}
                    minMm={1}
                    maxMm={200}
                    onCommitMm={(millViseJawHeight) =>
                      updateWorkholding({ millViseJawHeight })
                    }
                  />
                </div>
                <div>
                  <label
                    htmlFor="vise-jaw-d"
                    className="mb-1 block text-[11px] text-ink-muted"
                  >
                    Jaw Depth ({units})
                  </label>
                  <UnitNumberInput
                    id="vise-jaw-d"
                    valueMm={workholding.millViseJawDepth}
                    units={units}
                    minMm={1}
                    maxMm={200}
                    onCommitMm={(millViseJawDepth) =>
                      updateWorkholding({ millViseJawDepth })
                    }
                  />
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2.5 mb-3">
            <label className="flex items-center justify-between gap-2 text-xs text-ink cursor-pointer">
              <span>3-Jaw Chuck Keep-Out Zone</span>
              <input
                type="checkbox"
                checked={workholding.latheChuckEnabled}
                onChange={(e) =>
                  updateWorkholding({ latheChuckEnabled: e.target.checked })
                }
                className="h-4 w-4 accent-[var(--color-accent)] cursor-pointer"
              />
            </label>
            {workholding.latheChuckEnabled && (
              <div>
                <label
                  htmlFor="lathe-chuck-z"
                  className="mb-1 block text-[11px] text-ink-muted"
                >
                  Chuck Jaw Face Z Limit ({units})
                </label>
                <UnitNumberInput
                  id="lathe-chuck-z"
                  valueMm={workholding.latheChuckZ}
                  units={units}
                  allowNegative
                  minMm={-1000}
                  maxMm={0}
                  onCommitMm={(latheChuckZ) =>
                    updateWorkholding({ latheChuckZ })
                  }
                />
              </div>
            )}
          </div>
        )}

        <label className="flex items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-ink cursor-pointer">
          <div>
            <div>Dry-Cut Override</div>
            <div className="text-[11px] text-ink-muted">
              Suppress missing M8/M7/M88 coolant warnings
            </div>
          </div>
          <input
            type="checkbox"
            checked={workholding.dryCutAllowed}
            onChange={(e) =>
              updateWorkholding({ dryCutAllowed: e.target.checked })
            }
            className="h-4 w-4 shrink-0 accent-[var(--color-accent)] cursor-pointer"
          />
        </label>
      </section>

      {/* Work Offsets G54-G59 */}
      <section className="p-3.5">
        <SectionHeading
          title={`Work Offsets (${units})`}
          right={
            <button
              type="button"
              onClick={zeroWorkOffsets}
              className="border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-muted hover-surface transition-colors duration-150 ease-out cursor-pointer"
            >
              Zero All
            </button>
          }
        />

        <div className="border border-border divide-y divide-border">
          <div className="grid grid-cols-[48px_1fr_1fr_1fr] bg-surface px-2 py-1 text-[11px] font-medium text-ink-muted">
            <span>Offset</span>
            <span className="pl-1">X</span>
            <span className="pl-1">Y</span>
            <span className="pl-1">Z</span>
          </div>
          {WORK_OFFSET_KEYS.map((key) => {
            const val = workOffsets[key];
            return (
              <div
                key={key}
                className="grid grid-cols-[48px_1fr_1fr_1fr] items-center gap-1 px-2 py-1 bg-bg"
              >
                <span className="font-mono text-xs font-medium text-accent tabular-nums">
                  {key}
                </span>
                <UnitNumberInput
                  ariaLabel={`${key} X offset`}
                  valueMm={val.x}
                  units={units}
                  allowNegative
                  onCommitMm={(v) => setWorkOffset(key, "x", v)}
                  className="h-7 px-1.5"
                />
                <UnitNumberInput
                  ariaLabel={`${key} Y offset`}
                  valueMm={val.y}
                  units={units}
                  allowNegative
                  onCommitMm={(v) => setWorkOffset(key, "y", v)}
                  className="h-7 px-1.5"
                />
                <UnitNumberInput
                  ariaLabel={`${key} Z offset`}
                  valueMm={val.z}
                  units={units}
                  allowNegative
                  onCommitMm={(v) => setWorkOffset(key, "z", v)}
                  className="h-7 px-1.5"
                />
              </div>
            );
          })}
        </div>
      </section>

      {/* Reset Defaults */}
      <section className="p-3.5">
        <button
          type="button"
          onClick={resetDefaults}
          className="flex h-8 w-full items-center justify-center gap-1.5 border border-border bg-surface text-xs font-medium text-ink-muted hover-surface transition-colors duration-150 ease-out cursor-pointer"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Reset All Setup &amp; Code to Defaults</span>
        </button>
      </section>
    </div>
  );
}
