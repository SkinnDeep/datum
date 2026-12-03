import type { ToolCommentDraft } from "./parser/toolComments";

export type MachineType = "mill" | "lathe";

export type DialectId =
  | "fanuc"
  | "haas"
  | "siemens"
  | "mazak"
  | "linuxcnc"
  | "grbl";

export type MaterialId =
  | "al6061"
  | "steel4140"
  | "ss304"
  | "brass360"
  | "delrin";

export type CutterCompMode = "control" | "wear";

export type ToolType =
  | "flat_endmill"
  | "ball_endmill"
  | "bull_endmill"
  | "drill"
  | "spot_drill"
  | "chamfer"
  | "face_mill"
  | "lathe_od_turn"
  | "lathe_id_bore"
  | "lathe_groove"
  | "lathe_thread"
  | "lathe_drill";

export interface ToolDef {
  id: number;
  name: string;
  type: ToolType;
  diameter: number;
  cornerRadius: number;
  fluteLength: number;
  stickout: number;
  holderDiameter: number;
  taperAngleDeg?: number;
  wearRadius: number;
  wearLength: number;
  isoQuadrant?: number;
  grooveWidth?: number;
  color?: string;
}

export interface StockConfig {
  shape: "block" | "cylinder";
  width: number;
  depth: number;
  height: number;
  diameter: number;
  length: number;
  innerDiameter: number;
  material: MaterialId;
  datumPreset: "top_center" | "top_front_left" | "lathe_front_face";
  displayUnits: "mm" | "in";
}

export type HaasBoringShiftDirection = "X+" | "X-" | "Y+" | "Y-";

export interface WorkholdingConfig {
  haasCycleWithoutAxes?: boolean;
  haasTapRetractMultiple?: number;
  haasBoringShiftDirection?: HaasBoringShiftDirection;
  haasCycleDeltaMm?: number;
  haasRetractAboveRMm?: number;
  millViseEnabled: boolean;
  millViseJawHeight: number;
  millViseJawDepth: number;
  latheChuckZ: number;
  latheChuckEnabled: boolean;
  latheTurret: "rear" | "front";
  dryCutAllowed: boolean;
}

export type WorkOffsetKey = "G54" | "G55" | "G56" | "G57" | "G58" | "G59";

export type WorkOffsetTable = Record<
  WorkOffsetKey,
  { x: number; y: number; z: number }
>;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type MotionType = "rapid" | "linear" | "cw_arc" | "ccw_arc";

export interface ModalState {
  motion: MotionType;
  plane: "G17" | "G18" | "G19";
  distanceMode: "abs" | "inc";
  arcDistanceMode: "inc" | "abs";
  units: "mm" | "in";
  latheDiameterMode: boolean;
  feedMode: "per_min" | "per_rev";
  spindleSpeedMode: "rpm" | "css";
  spindleMaxRpm: number | null;
  workOffset: WorkOffsetKey;
  cutterComp: "off" | "left" | "right";
  toolLengthComp: "off" | "pos" | "neg";
  toolNumber: number;
  hOffset: number;
  dOffset: number;
  feedRate: number;
  rawFeedWord: number;
  spindleRpm: number;
  spindleState: "cw" | "ccw" | "off";
  spindleDirectionCommanded?: boolean;
  coolant: "off" | "flood" | "mist" | "tsc";
  cannedCycle: string | null;
  retractMode: "initial" | "r_plane";
}

export interface MotionSegment {
  index: number;
  lineNumber: number;
  type: MotionType | "dwell";
  start: Vec3;
  end: Vec3;
  arcCenter?: { x: number; y: number; z: number };
  arcRadius?: number;
  plane: "G17" | "G18" | "G19";
  toolNumber: number;
  hOffset: number;
  dOffset: number;
  cutterComp: "off" | "left" | "right";
  feedMmPerMin: number;
  spindleRpm: number;
  spindleState: "cw" | "ccw" | "off";
  coolant: "off" | "flood" | "mist" | "tsc";
  workOffset: string;
  coordinateShift?: Vec3;
  durationSec: number;
  isMachineCoord?: boolean;
  threadPitchMm?: number;
  cycleTag?: string;
  sourceCutterComp?: "off" | "left" | "right";
}

export type DiagnosticSeverity = "error" | "warning" | "info";

export type DiagnosticCategory = "crash" | "offset" | "coolant" | "syntax";

export interface Diagnostic {
  id: string;
  severity: DiagnosticSeverity;
  category: DiagnosticCategory;
  code: string;
  lineNumber: number;
  segmentIndex?: number;
  position?: Vec3;
  message: string;
}

export interface ParseOptions {
  haasCycleWithoutAxes?: boolean;
  haasTapRetractMultiple?: number;
  haasBoringShiftDirection?: HaasBoringShiftDirection;
  haasCycleDeltaMm?: number;
  haasRetractAboveRMm?: number;
  machine: MachineType;
  dialect: DialectId;
  stock: StockConfig;
  workOffsets: WorkOffsetTable;
  tools: Record<number, ToolDef>;
  cutterCompMode: CutterCompMode;
  latheTurret: "rear" | "front";
}

export interface ParseResult {
  segments: MotionSegment[];
  diagnostics: Diagnostic[];
  totalDurationSec: number;
  bounds: { min: Vec3; max: Vec3 };
  detectedUnits: "mm" | "in" | null;
  lineCount: number;
  commentTools?: Record<number, ToolDef>;
  toolCommentDrafts?: ToolCommentDraft[];
}

export interface StockMeshBuffers {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  machinedAttr: Float32Array;
  threadAttr?: Float32Array;
  indices: Uint32Array;
  removedVolumeRatio: number;
}
