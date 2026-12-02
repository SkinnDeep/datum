import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { getDialect } from "../engine/dialects";
import {
  SimulationWorkerClient,
  StaleRequestError,
} from "../engine/workerClient";
import type {
  CutterCompMode,
  Diagnostic,
  DialectId,
  MachineType,
  MotionSegment,
  ParseResult,
  StockConfig,
  StockMeshBuffers,
  ToolDef,
  Vec3,
  WorkOffsetKey,
  WorkOffsetTable,
  WorkholdingConfig,
} from "../engine/types";
import type { CameraPreset } from "../viewport/SceneController";
import { SAMPLE_PROGRAMS, type SampleProgram } from "../samples/programs";

export const STORAGE_KEY = "datum_state_v1";
export const MM_PER_INCH = 25.4;

export type PlaybackSpeed = 0.5 | 1 | 2 | 4 | 8 | 16;
export type LatheCutaway = "none" | "quarter" | "half";
export type LeftTab = "code" | "setup" | "tools" | "issues";
export type MobileView = "viewport" | LeftTab;

export interface SimulatorState {
  activeSampleId: string;
  machine: MachineType;
  dialect: DialectId;
  code: string;
  stock: StockConfig;
  workholding: WorkholdingConfig;
  workOffsets: WorkOffsetTable;
  tools: Record<number, ToolDef>;
  cutterCompMode: CutterCompMode;
  resolution: 256 | 384;

  simulating: boolean;
  parseResult: ParseResult | null;
  diagnostics: Diagnostic[];
  currentMesh: StockMeshBuffers | null;
  simError: string | null;

  playing: boolean;
  speed: PlaybackSpeed;
  currentSegmentIndex: number;

  showStock: boolean;
  showRawWireframe: boolean;
  showToolpath: boolean;
  showRapids: boolean;
  showTool: boolean;
  showWorkholding: boolean;
  colorByTool: boolean;
  latheCutaway: LatheCutaway;

  activeLeftTab: LeftTab;
  mobileView: MobileView;
  selectedLine: number | null;
  selectedLineSeq: number;
  selectedDiagnosticId: string | null;
  focusRequest: { pos: Vec3; seq: number } | null;
  cameraPresetRequest: { preset: CameraPreset; seq: number } | null;

  simTrigger: number;
  simDebounceMs: number;
}

interface PersistedState {
  activeSampleId: string;
  machine: MachineType;
  dialect: DialectId;
  code: string;
  stock: StockConfig;
  workholding: WorkholdingConfig;
  workOffsets: WorkOffsetTable;
  tools: Record<number, ToolDef>;
  cutterCompMode: CutterCompMode;
  resolution: 256 | 384;
  showStock: boolean;
  showRawWireframe: boolean;
  showToolpath: boolean;
  showRapids: boolean;
  showTool: boolean;
  showWorkholding: boolean;
  colorByTool: boolean;
  latheCutaway: LatheCutaway;
}

export function toDisplayUnits(mm: number, units: "mm" | "in"): number {
  return units === "in" ? mm / MM_PER_INCH : mm;
}

export function fromDisplayUnits(val: number, units: "mm" | "in"): number {
  return units === "in" ? val * MM_PER_INCH : val;
}

export function formatUnitValue(mm: number, units: "mm" | "in"): string {
  const v = toDisplayUnits(mm, units);
  return units === "in" ? v.toFixed(4) : v.toFixed(3);
}

export function formatDisplayInput(mm: number, units: "mm" | "in"): string {
  const v = toDisplayUnits(mm, units);
  const rounded = units === "in" ? Number(v.toFixed(4)) : Number(v.toFixed(3));
  return String(rounded);
}

function cloneSampleConfig(sample: SampleProgram) {
  return {
    activeSampleId: sample.id,
    machine: sample.machine,
    dialect: sample.dialect,
    code: sample.code,
    stock: { ...sample.stock },
    workholding: { ...sample.workholding },
    workOffsets: {
      G54: { ...sample.workOffsets.G54 },
      G55: { ...sample.workOffsets.G55 },
      G56: { ...sample.workOffsets.G56 },
      G57: { ...sample.workOffsets.G57 },
      G58: { ...sample.workOffsets.G58 },
      G59: { ...sample.workOffsets.G59 },
    },
    tools: Object.fromEntries(
      Object.entries(sample.tools).map(([k, v]) => [Number(k), { ...v }])
    ) as Record<number, ToolDef>,
    cutterCompMode: sample.cutterCompMode,
  };
}

function defaultToolsForMachine(machine: MachineType): Record<number, ToolDef> {
  const sample =
    SAMPLE_PROGRAMS.find((s) => s.machine === machine) ?? SAMPLE_PROGRAMS[0];
  return Object.fromEntries(
    Object.entries(sample.tools).map(([k, v]) => [Number(k), { ...v }])
  ) as Record<number, ToolDef>;
}

function loadPersistedState(): Partial<PersistedState> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.machine !== "mill" && parsed.machine !== "lathe") return null;
    if (typeof parsed.code !== "string") return null;
    if (!parsed.stock || !parsed.workholding || !parsed.workOffsets || !parsed.tools) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function createInitialState(): SimulatorState {
  const baseSample = SAMPLE_PROGRAMS[0];
  const base = cloneSampleConfig(baseSample);
  const saved = loadPersistedState();

  const machine = saved?.machine ?? base.machine;
  const rawDialect = saved?.dialect ?? base.dialect;
  const dialect =
    machine === "lathe" && rawDialect === "grbl" ? "fanuc" : rawDialect;

  return {
    activeSampleId: saved?.activeSampleId ?? base.activeSampleId,
    machine,
    dialect,
    code: saved?.code ?? base.code,
    stock: saved?.stock ?? base.stock,
    workholding: saved?.workholding ?? base.workholding,
    workOffsets: saved?.workOffsets ?? base.workOffsets,
    tools: saved?.tools ?? base.tools,
    cutterCompMode: saved?.cutterCompMode ?? base.cutterCompMode,
    resolution: saved?.resolution === 384 ? 384 : 256,

    simulating: true,
    parseResult: null,
    diagnostics: [],
    currentMesh: null,
    simError: null,

    playing: false,
    speed: 2,
    currentSegmentIndex: -1,

    showStock: saved?.showStock ?? true,
    showRawWireframe: saved?.showRawWireframe ?? true,
    showToolpath: saved?.showToolpath ?? true,
    showRapids: saved?.showRapids ?? true,
    showTool: saved?.showTool ?? true,
    showWorkholding: saved?.showWorkholding ?? true,
    colorByTool: saved?.colorByTool ?? false,
    latheCutaway: saved?.latheCutaway ?? "none",

    activeLeftTab: "code",
    mobileView: "viewport",
    selectedLine: null,
    selectedLineSeq: 0,
    selectedDiagnosticId: null,
    focusRequest: null,
    cameraPresetRequest: { preset: "iso", seq: 1 },

    simTrigger: 1,
    simDebounceMs: 0,
  };
}

type LayerKey =
  | "showStock"
  | "showRawWireframe"
  | "showToolpath"
  | "showRapids"
  | "showTool"
  | "showWorkholding"
  | "colorByTool";

type Action =
  | { type: "SELECT_SAMPLE"; sampleId: string }
  | { type: "LOAD_UPLOADED_CODE"; code: string; fileName?: string }
  | { type: "RESET_DEFAULTS" }
  | { type: "SET_CODE"; code: string }
  | { type: "SET_MACHINE"; machine: MachineType }
  | { type: "SET_DIALECT"; dialect: DialectId }
  | { type: "UPDATE_STOCK"; patch: Partial<StockConfig>; immediate?: boolean }
  | { type: "UPDATE_WORKHOLDING"; patch: Partial<WorkholdingConfig> }
  | {
      type: "SET_WORK_OFFSET";
      key: WorkOffsetKey;
      axis: "x" | "y" | "z";
      valueMm: number;
    }
  | { type: "ZERO_WORK_OFFSETS" }
  | { type: "UPSERT_TOOL"; tool: ToolDef }
  | { type: "DELETE_TOOL"; id: number }
  | { type: "RESET_TOOLS" }
  | { type: "SET_CUTTER_COMP_MODE"; mode: CutterCompMode }
  | { type: "SET_RESOLUTION"; resolution: 256 | 384 }
  | { type: "SIM_START" }
  | {
      type: "SIM_SUCCESS";
      parseResult: ParseResult;
      diagnostics: Diagnostic[];
      initialMesh: StockMeshBuffers;
    }
  | { type: "SIM_ERROR"; message: string }
  | { type: "FRAME_SUCCESS"; mesh: StockMeshBuffers }
  | { type: "SET_SEGMENT_INDEX"; index: number }
  | { type: "SET_PLAYING"; playing: boolean }
  | { type: "TOGGLE_PLAYING" }
  | { type: "SET_SPEED"; speed: PlaybackSpeed }
  | { type: "TOGGLE_LAYER"; layer: LayerKey }
  | { type: "SET_LATHE_CUTAWAY"; cutaway: LatheCutaway }
  | { type: "SET_LEFT_TAB"; tab: LeftTab }
  | { type: "SET_MOBILE_VIEW"; view: MobileView }
  | { type: "JUMP_TO_LINE"; lineNumber: number }
  | {
      type: "SELECT_DIAGNOSTIC";
      diagnostic: Diagnostic;
      targetMobileView?: MobileView;
    }
  | { type: "REQUEST_CAMERA_PRESET"; preset: CameraPreset };

function reducer(state: SimulatorState, action: Action): SimulatorState {
  switch (action.type) {
    case "SELECT_SAMPLE": {
      const sample = SAMPLE_PROGRAMS.find((s) => s.id === action.sampleId);
      if (!sample) return state;
      const next = cloneSampleConfig(sample);
      return {
        ...state,
        ...next,
        playing: false,
        simulating: true,
        simError: null,
        selectedDiagnosticId: null,
        selectedLine: null,
        cameraPresetRequest: {
          preset: "iso",
          seq: (state.cameraPresetRequest?.seq ?? 0) + 1,
        },
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "LOAD_UPLOADED_CODE": {
      return {
        ...state,
        activeSampleId: "custom",
        code: action.code,
        playing: false,
        simulating: true,
        simError: null,
        selectedDiagnosticId: null,
        selectedLine: 1,
        selectedLineSeq: state.selectedLineSeq + 1,
        activeLeftTab: "code",
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "RESET_DEFAULTS": {
      if (typeof window !== "undefined") {
        try {
          window.localStorage.removeItem(STORAGE_KEY);
        } catch {
          // ignore storage errors
        }
      }
      const base = cloneSampleConfig(SAMPLE_PROGRAMS[0]);
      return {
        ...state,
        ...base,
        resolution: 256,
        playing: false,
        speed: 2,
        showStock: true,
        showRawWireframe: true,
        showToolpath: true,
        showRapids: true,
        showTool: true,
        showWorkholding: true,
        colorByTool: false,
        latheCutaway: "none",
        selectedDiagnosticId: null,
        selectedLine: null,
        simulating: true,
        simError: null,
        cameraPresetRequest: {
          preset: "iso",
          seq: (state.cameraPresetRequest?.seq ?? 0) + 1,
        },
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "SET_CODE": {
      if (action.code === state.code) return state;
      return {
        ...state,
        activeSampleId:
          state.activeSampleId === "custom" ? "custom" : "custom",
        code: action.code,
        playing: false,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 250,
      };
    }

    case "SET_MACHINE": {
      if (action.machine === state.machine) return state;
      const nextDialect: DialectId =
        action.machine === "lathe" && state.dialect === "grbl"
          ? "fanuc"
          : state.dialect;
      const hasMatchingTools = Object.values(state.tools).some((t) =>
        action.machine === "lathe"
          ? t.type.startsWith("lathe_")
          : !t.type.startsWith("lathe_")
      );
      const nextStock: StockConfig =
        action.machine === "lathe"
          ? {
              ...state.stock,
              shape: "cylinder",
              datumPreset: "lathe_front_face",
            }
          : {
              ...state.stock,
              datumPreset:
                state.stock.datumPreset === "lathe_front_face"
                  ? "top_center"
                  : state.stock.datumPreset,
            };
      const nextWorkholding: WorkholdingConfig =
        action.machine === "lathe"
          ? {
              ...state.workholding,
              millViseEnabled: false,
              latheChuckEnabled: true,
            }
          : {
              ...state.workholding,
              millViseEnabled: true,
              latheChuckEnabled: false,
            };
      return {
        ...state,
        machine: action.machine,
        dialect: nextDialect,
        stock: nextStock,
        workholding: nextWorkholding,
        tools: hasMatchingTools
          ? state.tools
          : defaultToolsForMachine(action.machine),
        playing: false,
        simulating: true,
        simError: null,
        cameraPresetRequest: {
          preset: "iso",
          seq: (state.cameraPresetRequest?.seq ?? 0) + 1,
        },
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "SET_DIALECT": {
      const cfg = getDialect(action.dialect);
      const nextMachine = cfg.supportedMachines.includes(state.machine)
        ? state.machine
        : cfg.supportedMachines[0];
      const machineChanged = nextMachine !== state.machine;
      return {
        ...state,
        dialect: action.dialect,
        machine: nextMachine,
        stock: machineChanged
          ? {
              ...state.stock,
              datumPreset:
                nextMachine === "mill" &&
                state.stock.datumPreset === "lathe_front_face"
                  ? "top_center"
                  : state.stock.datumPreset,
            }
          : state.stock,
        workholding: machineChanged
          ? {
              ...state.workholding,
              millViseEnabled: nextMachine === "mill",
              latheChuckEnabled: nextMachine === "lathe",
            }
          : state.workholding,
        playing: false,
        simulating: true,
        simError: null,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "UPDATE_STOCK": {
      const nextStock = { ...state.stock, ...action.patch };
      const unitsOnly =
        Object.keys(action.patch).length === 1 &&
        action.patch.displayUnits !== undefined;
      if (unitsOnly) {
        return {
          ...state,
          stock: nextStock,
        };
      }
      return {
        ...state,
        stock: nextStock,
        playing: false,
        simulating: true,
        simError: null,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: action.immediate === false ? 250 : 0,
      };
    }

    case "UPDATE_WORKHOLDING": {
      return {
        ...state,
        workholding: { ...state.workholding, ...action.patch },
        playing: false,
        simulating: true,
        simError: null,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "SET_WORK_OFFSET": {
      const cur = state.workOffsets[action.key];
      if (!cur || cur[action.axis] === action.valueMm) return state;
      return {
        ...state,
        workOffsets: {
          ...state.workOffsets,
          [action.key]: {
            ...cur,
            [action.axis]: action.valueMm,
          },
        },
        playing: false,
        simulating: true,
        simError: null,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "ZERO_WORK_OFFSETS": {
      return {
        ...state,
        workOffsets: {
          G54: { x: 0, y: 0, z: 0 },
          G55: { x: 0, y: 0, z: 0 },
          G56: { x: 0, y: 0, z: 0 },
          G57: { x: 0, y: 0, z: 0 },
          G58: { x: 0, y: 0, z: 0 },
          G59: { x: 0, y: 0, z: 0 },
        },
        playing: false,
        simulating: true,
        simError: null,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "UPSERT_TOOL": {
      return {
        ...state,
        tools: {
          ...state.tools,
          [action.tool.id]: action.tool,
        },
        playing: false,
        simulating: true,
        simError: null,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "DELETE_TOOL": {
      if (Object.keys(state.tools).length <= 1) return state;
      const next = { ...state.tools };
      delete next[action.id];
      return {
        ...state,
        tools: next,
        playing: false,
        simulating: true,
        simError: null,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "RESET_TOOLS": {
      const sampleMatch = SAMPLE_PROGRAMS.find(
        (s) => s.id === state.activeSampleId
      );
      const nextTools = sampleMatch
        ? cloneSampleConfig(sampleMatch).tools
        : defaultToolsForMachine(state.machine);
      return {
        ...state,
        tools: nextTools,
        playing: false,
        simulating: true,
        simError: null,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "SET_CUTTER_COMP_MODE": {
      if (action.mode === state.cutterCompMode) return state;
      return {
        ...state,
        cutterCompMode: action.mode,
        playing: false,
        simulating: true,
        simError: null,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "SET_RESOLUTION": {
      if (action.resolution === state.resolution) return state;
      return {
        ...state,
        resolution: action.resolution,
        playing: false,
        simulating: true,
        simError: null,
        simTrigger: state.simTrigger + 1,
        simDebounceMs: 0,
      };
    }

    case "SIM_START":
      return {
        ...state,
        simulating: true,
        simError: null,
      };

    case "SIM_SUCCESS": {
      const segCount = action.parseResult.segments.length;
      return {
        ...state,
        simulating: false,
        simError: null,
        parseResult: action.parseResult,
        diagnostics: action.diagnostics,
        currentMesh: action.initialMesh,
        currentSegmentIndex: segCount > 0 ? segCount - 1 : -1,
      };
    }

    case "SIM_ERROR":
      return {
        ...state,
        simulating: false,
        playing: false,
        simError: action.message,
      };

    case "FRAME_SUCCESS":
      return {
        ...state,
        currentMesh: action.mesh,
      };

    case "SET_SEGMENT_INDEX": {
      const maxIdx = (state.parseResult?.segments.length ?? 0) - 1;
      const clamped = Math.max(-1, Math.min(maxIdx, action.index));
      return {
        ...state,
        currentSegmentIndex: clamped,
      };
    }

    case "SET_PLAYING": {
      const maxIdx = (state.parseResult?.segments.length ?? 0) - 1;
      if (maxIdx < 0) return { ...state, playing: false };
      if (action.playing && state.currentSegmentIndex >= maxIdx) {
        return {
          ...state,
          playing: true,
          currentSegmentIndex: -1,
        };
      }
      return {
        ...state,
        playing: action.playing,
      };
    }

    case "TOGGLE_PLAYING": {
      const maxIdx = (state.parseResult?.segments.length ?? 0) - 1;
      if (maxIdx < 0) return { ...state, playing: false };
      if (!state.playing && state.currentSegmentIndex >= maxIdx) {
        return {
          ...state,
          playing: true,
          currentSegmentIndex: -1,
        };
      }
      return {
        ...state,
        playing: !state.playing,
      };
    }

    case "SET_SPEED":
      return { ...state, speed: action.speed };

    case "TOGGLE_LAYER":
      return {
        ...state,
        [action.layer]: !state[action.layer],
      };

    case "SET_LATHE_CUTAWAY":
      return {
        ...state,
        latheCutaway: action.cutaway,
      };

    case "SET_LEFT_TAB":
      return { ...state, activeLeftTab: action.tab };

    case "SET_MOBILE_VIEW":
      return { ...state, mobileView: action.view };

    case "JUMP_TO_LINE":
      return {
        ...state,
        selectedLine: action.lineNumber,
        selectedLineSeq: state.selectedLineSeq + 1,
      };

    case "SELECT_DIAGNOSTIC": {
      const diag = action.diagnostic;
      const maxIdx = (state.parseResult?.segments.length ?? 0) - 1;
      const nextSeg =
        diag.segmentIndex !== undefined
          ? Math.max(-1, Math.min(maxIdx, diag.segmentIndex))
          : state.currentSegmentIndex;
      return {
        ...state,
        playing: false,
        selectedDiagnosticId: diag.id,
        selectedLine: diag.lineNumber,
        selectedLineSeq: state.selectedLineSeq + 1,
        currentSegmentIndex: nextSeg,
        activeLeftTab: "code",
        mobileView: action.targetMobileView ?? state.mobileView,
        focusRequest: diag.position
          ? {
              pos: diag.position,
              seq: (state.focusRequest?.seq ?? 0) + 1,
            }
          : state.focusRequest,
      };
    }

    case "REQUEST_CAMERA_PRESET":
      return {
        ...state,
        cameraPresetRequest: {
          preset: action.preset,
          seq: (state.cameraPresetRequest?.seq ?? 0) + 1,
        },
      };

    default:
      return state;
  }
}

export interface SimulatorContextValue {
  state: SimulatorState;
  selectSample: (sampleId: string) => void;
  loadUploadedCode: (code: string, fileName?: string) => void;
  resetDefaults: () => void;
  setCode: (code: string) => void;
  setMachine: (machine: MachineType) => void;
  setDialect: (dialect: DialectId) => void;
  updateStock: (patch: Partial<StockConfig>, immediate?: boolean) => void;
  updateWorkholding: (patch: Partial<WorkholdingConfig>) => void;
  setWorkOffset: (
    key: WorkOffsetKey,
    axis: "x" | "y" | "z",
    valueMm: number
  ) => void;
  zeroWorkOffsets: () => void;
  upsertTool: (tool: ToolDef) => void;
  deleteTool: (id: number) => void;
  resetTools: () => void;
  setCutterCompMode: (mode: CutterCompMode) => void;
  setResolution: (resolution: 256 | 384) => void;
  setSegmentIndex: (index: number) => void;
  setPlaying: (playing: boolean) => void;
  togglePlaying: () => void;
  stepForward: () => void;
  stepBackward: () => void;
  resetPlayback: () => void;
  jumpToEnd: () => void;
  setSpeed: (speed: PlaybackSpeed) => void;
  toggleLayer: (layer: LayerKey) => void;
  setLatheCutaway: (cutaway: LatheCutaway) => void;
  setLeftTab: (tab: LeftTab) => void;
  setMobileView: (view: MobileView) => void;
  jumpToLine: (lineNumber: number) => void;
  selectDiagnostic: (
    diagnostic: Diagnostic,
    targetMobileView?: MobileView
  ) => void;
  stepIssue: (dir: -1 | 1) => void;
  requestCameraPreset: (preset: CameraPreset) => void;
}

const SimulatorContext = createContext<SimulatorContextValue | null>(null);

export function SimulatorProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, createInitialState);

  const workerRef = useRef<SimulationWorkerClient | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  // Initialize worker client cleanly across React StrictMode mounts
  useEffect(() => {
    const client = new SimulationWorkerClient();
    workerRef.current = client;
    return () => {
      client.dispose();
      if (workerRef.current === client) {
        workerRef.current = null;
      }
    };
  }, []);

  // Persist user configuration (debounced lightly)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const timer = window.setTimeout(() => {
      try {
        const persisted: PersistedState = {
          activeSampleId: state.activeSampleId,
          machine: state.machine,
          dialect: state.dialect,
          code: state.code,
          stock: state.stock,
          workholding: state.workholding,
          workOffsets: state.workOffsets,
          tools: state.tools,
          cutterCompMode: state.cutterCompMode,
          resolution: state.resolution,
          showStock: state.showStock,
          showRawWireframe: state.showRawWireframe,
          showToolpath: state.showToolpath,
          showRapids: state.showRapids,
          showTool: state.showTool,
          showWorkholding: state.showWorkholding,
          colorByTool: state.colorByTool,
          latheCutaway: state.latheCutaway,
        };
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
      } catch {
        // Ignore quota / privacy mode storage errors
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    state.activeSampleId,
    state.machine,
    state.dialect,
    state.code,
    state.stock,
    state.workholding,
    state.workOffsets,
    state.tools,
    state.cutterCompMode,
    state.resolution,
    state.showStock,
    state.showRawWireframe,
    state.showToolpath,
    state.showRapids,
    state.showTool,
    state.showWorkholding,
    state.colorByTool,
    state.latheCutaway,
  ]);

  // Run full simulation when simTrigger changes (debounced 250ms for code edits)
  const simVersionRef = useRef(0);
  const hasActiveSessionRef = useRef(false);

  useEffect(() => {
    const delay = state.simDebounceMs;
    const version = ++simVersionRef.current;

    const timer = window.setTimeout(() => {
      const client = workerRef.current;
      if (!client) return;
      const cur = stateRef.current;
      dispatch({ type: "SIM_START" });
      hasActiveSessionRef.current = false;

      client
        .simulate(
          cur.code,
          {
            machine: cur.machine,
            dialect: cur.dialect,
            stock: cur.stock,
            workholding: cur.workholding,
            workOffsets: cur.workOffsets,
            tools: cur.tools,
            cutterCompMode: cur.cutterCompMode,
            resolution: cur.resolution,
          },
          {
            colorByTool: cur.colorByTool,
            cutaway: cur.latheCutaway,
          }
        )
        .then((res) => {
          if (version !== simVersionRef.current) return;
          hasActiveSessionRef.current = true;
          lastRequestedFrameKeyRef.current = `${
            res.totalSegments > 0 ? res.totalSegments - 1 : -1
          }:${cur.colorByTool}:${cur.latheCutaway}`;
          dispatch({
            type: "SIM_SUCCESS",
            parseResult: res.parseResult,
            diagnostics: res.diagnostics,
            initialMesh: res.initialMesh,
          });
        })
        .catch((err) => {
          if (err instanceof StaleRequestError) return;
          if (version !== simVersionRef.current) return;
          dispatch({
            type: "SIM_ERROR",
            message: err instanceof Error ? err.message : "Simulation failed",
          });
        });
    }, delay);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.simTrigger]);

  // Request updated frame when scrubbing, stepping, or toggling colorByTool/cutaway
  const lastRequestedFrameKeyRef = useRef("");
  useEffect(() => {
    if (state.simulating || !hasActiveSessionRef.current) return;
    const client = workerRef.current;
    if (!client) return;

    const key = `${state.currentSegmentIndex}:${state.colorByTool}:${state.latheCutaway}`;
    if (key === lastRequestedFrameKeyRef.current) return;
    lastRequestedFrameKeyRef.current = key;

    client
      .getFrame(state.currentSegmentIndex, {
        colorByTool: state.colorByTool,
        cutaway: state.latheCutaway,
      })
      .then((res) => {
        dispatch({ type: "FRAME_SUCCESS", mesh: res.mesh });
      })
      .catch((err) => {
        if (err instanceof StaleRequestError) return;
      });
  }, [
    state.simulating,
    state.currentSegmentIndex,
    state.colorByTool,
    state.latheCutaway,
  ]);

  // Playback RAF loop advancing smoothly by segment durationSec / speed
  useEffect(() => {
    if (!state.playing) return;
    const segments: MotionSegment[] = state.parseResult?.segments ?? [];
    if (segments.length === 0) {
      dispatch({ type: "SET_PLAYING", playing: false });
      return;
    }

    let rafId = 0;
    let lastMs = performance.now();
    let simTimeAccum = 0;
    let cursor = stateRef.current.currentSegmentIndex;

    const tick = (nowMs: number) => {
      const dtSec = Math.min(0.1, Math.max(0, (nowMs - lastMs) / 1000));
      lastMs = nowMs;

      const curSpeed = stateRef.current.speed;
      simTimeAccum += dtSec * curSpeed;

      let stepped = false;
      while (cursor < segments.length - 1) {
        const nextSeg = segments[cursor + 1];
        // Floor micro-segments to 12ms sim time so 1000-block rapid arcs still animate smoothly
        const segSimDur = Math.max(0.012, nextSeg.durationSec);
        if (simTimeAccum >= segSimDur) {
          simTimeAccum -= segSimDur;
          cursor += 1;
          stepped = true;
        } else {
          break;
        }
      }

      if (stepped) {
        dispatch({ type: "SET_SEGMENT_INDEX", index: cursor });
      }

      if (cursor >= segments.length - 1) {
        dispatch({ type: "SET_PLAYING", playing: false });
        return;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [state.playing, state.parseResult]);

  const selectSample = useCallback((sampleId: string) => {
    dispatch({ type: "SELECT_SAMPLE", sampleId });
  }, []);

  const loadUploadedCode = useCallback((code: string, fileName?: string) => {
    dispatch({ type: "LOAD_UPLOADED_CODE", code, fileName });
  }, []);

  const resetDefaults = useCallback(() => {
    dispatch({ type: "RESET_DEFAULTS" });
  }, []);

  const setCode = useCallback((code: string) => {
    dispatch({ type: "SET_CODE", code });
  }, []);

  const setMachine = useCallback((machine: MachineType) => {
    dispatch({ type: "SET_MACHINE", machine });
  }, []);

  const setDialect = useCallback((dialect: DialectId) => {
    dispatch({ type: "SET_DIALECT", dialect });
  }, []);

  const updateStock = useCallback(
    (patch: Partial<StockConfig>, immediate = true) => {
      dispatch({ type: "UPDATE_STOCK", patch, immediate });
    },
    []
  );

  const updateWorkholding = useCallback((patch: Partial<WorkholdingConfig>) => {
    dispatch({ type: "UPDATE_WORKHOLDING", patch });
  }, []);

  const setWorkOffset = useCallback(
    (key: WorkOffsetKey, axis: "x" | "y" | "z", valueMm: number) => {
      dispatch({ type: "SET_WORK_OFFSET", key, axis, valueMm });
    },
    []
  );

  const zeroWorkOffsets = useCallback(() => {
    dispatch({ type: "ZERO_WORK_OFFSETS" });
  }, []);

  const upsertTool = useCallback((tool: ToolDef) => {
    dispatch({ type: "UPSERT_TOOL", tool });
  }, []);

  const deleteTool = useCallback((id: number) => {
    dispatch({ type: "DELETE_TOOL", id });
  }, []);

  const resetTools = useCallback(() => {
    dispatch({ type: "RESET_TOOLS" });
  }, []);

  const setCutterCompMode = useCallback((mode: CutterCompMode) => {
    dispatch({ type: "SET_CUTTER_COMP_MODE", mode });
  }, []);

  const setResolution = useCallback((resolution: 256 | 384) => {
    dispatch({ type: "SET_RESOLUTION", resolution });
  }, []);

  const setSegmentIndex = useCallback((index: number) => {
    dispatch({ type: "SET_PLAYING", playing: false });
    dispatch({ type: "SET_SEGMENT_INDEX", index });
  }, []);

  const setPlaying = useCallback((playing: boolean) => {
    dispatch({ type: "SET_PLAYING", playing });
  }, []);

  const togglePlaying = useCallback(() => {
    dispatch({ type: "TOGGLE_PLAYING" });
  }, []);

  const stepForward = useCallback(() => {
    const cur = stateRef.current;
    dispatch({ type: "SET_PLAYING", playing: false });
    dispatch({
      type: "SET_SEGMENT_INDEX",
      index: cur.currentSegmentIndex + 1,
    });
  }, []);

  const stepBackward = useCallback(() => {
    const cur = stateRef.current;
    dispatch({ type: "SET_PLAYING", playing: false });
    dispatch({
      type: "SET_SEGMENT_INDEX",
      index: cur.currentSegmentIndex - 1,
    });
  }, []);

  const resetPlayback = useCallback(() => {
    dispatch({ type: "SET_PLAYING", playing: false });
    dispatch({ type: "SET_SEGMENT_INDEX", index: -1 });
  }, []);

  const jumpToEnd = useCallback(() => {
    const segLen = stateRef.current.parseResult?.segments.length ?? 0;
    dispatch({ type: "SET_PLAYING", playing: false });
    dispatch({ type: "SET_SEGMENT_INDEX", index: segLen - 1 });
  }, []);

  const setSpeed = useCallback((speed: PlaybackSpeed) => {
    dispatch({ type: "SET_SPEED", speed });
  }, []);

  const toggleLayer = useCallback((layer: LayerKey) => {
    dispatch({ type: "TOGGLE_LAYER", layer });
  }, []);

  const setLatheCutaway = useCallback((cutaway: LatheCutaway) => {
    dispatch({ type: "SET_LATHE_CUTAWAY", cutaway });
  }, []);

  const setLeftTab = useCallback((tab: LeftTab) => {
    dispatch({ type: "SET_LEFT_TAB", tab });
  }, []);

  const setMobileView = useCallback((view: MobileView) => {
    dispatch({ type: "SET_MOBILE_VIEW", view });
  }, []);

  const jumpToLine = useCallback((lineNumber: number) => {
    dispatch({ type: "JUMP_TO_LINE", lineNumber });
  }, []);

  const selectDiagnostic = useCallback(
    (diagnostic: Diagnostic, targetMobileView?: MobileView) => {
      dispatch({ type: "SELECT_DIAGNOSTIC", diagnostic, targetMobileView });
    },
    []
  );

  const stepIssue = useCallback((dir: -1 | 1) => {
    const cur = stateRef.current;
    const issues = cur.diagnostics.filter(
      (d) => d.severity === "error" || d.severity === "warning"
    );
    if (issues.length === 0) return;

    const currentIdx = cur.selectedDiagnosticId
      ? issues.findIndex((d) => d.id === cur.selectedDiagnosticId)
      : -1;

    let nextIdx: number;
    if (currentIdx >= 0) {
      nextIdx = (currentIdx + dir + issues.length) % issues.length;
    } else if (dir > 0) {
      const after = issues.findIndex(
        (d) =>
          (d.segmentIndex ?? Number.MAX_SAFE_INTEGER) >
          cur.currentSegmentIndex
      );
      nextIdx = after >= 0 ? after : 0;
    } else {
      const before = [...issues]
        .reverse()
        .findIndex(
          (d) => (d.segmentIndex ?? -1) < cur.currentSegmentIndex
        );
      nextIdx = before >= 0 ? issues.length - 1 - before : issues.length - 1;
    }

    dispatch({ type: "SELECT_DIAGNOSTIC", diagnostic: issues[nextIdx] });
  }, []);

  const requestCameraPreset = useCallback((preset: CameraPreset) => {
    dispatch({ type: "REQUEST_CAMERA_PRESET", preset });
  }, []);

  const value = useMemo<SimulatorContextValue>(
    () => ({
      state,
      selectSample,
      loadUploadedCode,
      resetDefaults,
      setCode,
      setMachine,
      setDialect,
      updateStock,
      updateWorkholding,
      setWorkOffset,
      zeroWorkOffsets,
      upsertTool,
      deleteTool,
      resetTools,
      setCutterCompMode,
      setResolution,
      setSegmentIndex,
      setPlaying,
      togglePlaying,
      stepForward,
      stepBackward,
      resetPlayback,
      jumpToEnd,
      setSpeed,
      toggleLayer,
      setLatheCutaway,
      setLeftTab,
      setMobileView,
      jumpToLine,
      selectDiagnostic,
      stepIssue,
      requestCameraPreset,
    }),
    [
      state,
      selectSample,
      loadUploadedCode,
      resetDefaults,
      setCode,
      setMachine,
      setDialect,
      updateStock,
      updateWorkholding,
      setWorkOffset,
      zeroWorkOffsets,
      upsertTool,
      deleteTool,
      resetTools,
      setCutterCompMode,
      setResolution,
      setSegmentIndex,
      setPlaying,
      togglePlaying,
      stepForward,
      stepBackward,
      resetPlayback,
      jumpToEnd,
      setSpeed,
      toggleLayer,
      setLatheCutaway,
      setLeftTab,
      setMobileView,
      jumpToLine,
      selectDiagnostic,
      stepIssue,
      requestCameraPreset,
    ]
  );

  return createElement(SimulatorContext.Provider, { value }, children);
}

export function useSimulatorStore(): SimulatorContextValue {
  const ctx = useContext(SimulatorContext);
  if (!ctx) {
    throw new Error("useSimulatorStore must be used inside SimulatorProvider");
  }
  return ctx;
}
