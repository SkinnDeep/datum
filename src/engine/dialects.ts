import type { DialectId, MachineType } from "./types";

export interface DialectConfig {
  id: DialectId;
  name: string;
  shortName: string;
  description: string;
  supportedMachines: MachineType[];
  latheSystemA: boolean;
  defaultLatheDiameterMode: boolean;
  latheFourDigitTool: boolean;
  hMismatchSeverity: "error" | "warning";
  requireG43OnMill: boolean;
  usesSiemensDLengthOffset: boolean;
  tscCoolantCode: number | null;
  supportsCutterComp: boolean;
  supportsToolLengthComp: boolean;
  supportsToolChangeM6: boolean;
  supportsCannedCycles: boolean;
  supportsLatheCodes: boolean;
  supportsG53: boolean;
  supportsLocalSubprogramM97: boolean;
  supportsSiemensSyntax: boolean;
  supportsLinuxCncOBlocks: boolean;
  supportsHaasPockets: boolean;
  supportsOneBlockLatheCycles: boolean;
}

export const DIALECTS: Record<DialectId, DialectConfig> = {
  fanuc: {
    id: "fanuc",
    name: "Fanuc 0i / 31i",
    shortName: "Fanuc",
    description:
      "Standard ISO mill & System A lathe (U/W incremental, G98/G99 feed mode, T0101 tool+offset, warning on H != T).",
    supportedMachines: ["mill", "lathe"],
    latheSystemA: true,
    defaultLatheDiameterMode: true,
    latheFourDigitTool: true,
    hMismatchSeverity: "warning",
    requireG43OnMill: true,
    usesSiemensDLengthOffset: false,
    tscCoolantCode: null,
    supportsCutterComp: true,
    supportsToolLengthComp: true,
    supportsToolChangeM6: true,
    supportsCannedCycles: true,
    supportsLatheCodes: true,
    supportsG53: true,
    supportsLocalSubprogramM97: true,
    supportsSiemensSyntax: false,
    supportsLinuxCncOBlocks: false,
    supportsHaasPockets: false,
    supportsOneBlockLatheCycles: false,
  },
  haas: {
    id: "haas",
    name: "Haas NGC",
    shortName: "Haas",
    description:
      "Fanuc-compatible plus strict Setting 15 H == T error, M88 TSC coolant, G150/G12/G13 pockets, M97 local subs, and 1-block & 2-block lathe cycles.",
    supportedMachines: ["mill", "lathe"],
    latheSystemA: true,
    defaultLatheDiameterMode: true,
    latheFourDigitTool: true,
    hMismatchSeverity: "error",
    requireG43OnMill: true,
    usesSiemensDLengthOffset: false,
    tscCoolantCode: 88,
    supportsCutterComp: true,
    supportsToolLengthComp: true,
    supportsToolChangeM6: true,
    supportsCannedCycles: true,
    supportsLatheCodes: true,
    supportsG53: true,
    supportsLocalSubprogramM97: true,
    supportsSiemensSyntax: false,
    supportsLinuxCncOBlocks: false,
    supportsHaasPockets: true,
    supportsOneBlockLatheCycles: true,
  },
  siemens: {
    id: "siemens",
    name: "Siemens Sinumerik 840D / 828D",
    shortName: "Siemens",
    description:
      "ISO mode with ; comments, DIAMON/DIAMOF, LIMS= max RPM, T=\"name\" D#, CR= arcs, CYCLE81/CYCLE83, and ISO G70-G76 lathe cycles.",
    supportedMachines: ["mill", "lathe"],
    latheSystemA: false,
    defaultLatheDiameterMode: false,
    latheFourDigitTool: false,
    hMismatchSeverity: "warning",
    requireG43OnMill: true,
    usesSiemensDLengthOffset: true,
    tscCoolantCode: null,
    supportsCutterComp: true,
    supportsToolLengthComp: true,
    supportsToolChangeM6: true,
    supportsCannedCycles: true,
    supportsLatheCodes: true,
    supportsG53: true,
    supportsLocalSubprogramM97: false,
    supportsSiemensSyntax: true,
    supportsLinuxCncOBlocks: false,
    supportsHaasPockets: false,
    supportsOneBlockLatheCycles: false,
  },
  mazak: {
    id: "mazak",
    name: "Mazak EIA / ISO",
    shortName: "Mazak",
    description:
      "System A lathe (T0101), M51 through-spindle coolant, warning on H != T, and ISO canned cycles.",
    supportedMachines: ["mill", "lathe"],
    latheSystemA: true,
    defaultLatheDiameterMode: true,
    latheFourDigitTool: true,
    hMismatchSeverity: "warning",
    requireG43OnMill: true,
    usesSiemensDLengthOffset: false,
    tscCoolantCode: 51,
    supportsCutterComp: true,
    supportsToolLengthComp: true,
    supportsToolChangeM6: true,
    supportsCannedCycles: true,
    supportsLatheCodes: true,
    supportsG53: true,
    supportsLocalSubprogramM97: false,
    supportsSiemensSyntax: false,
    supportsLinuxCncOBlocks: false,
    supportsHaasPockets: false,
    supportsOneBlockLatheCycles: false,
  },
  linuxcnc: {
    id: "linuxcnc",
    name: "LinuxCNC",
    shortName: "LinuxCNC",
    description:
      "ISO G90/G91 & G94/G95, lathe G7/G8 diameter/radius toggle (default G7), O### sub/endsub/call, and G71 Q# profile cycles.",
    supportedMachines: ["mill", "lathe"],
    latheSystemA: false,
    defaultLatheDiameterMode: true,
    latheFourDigitTool: false,
    hMismatchSeverity: "warning",
    requireG43OnMill: true,
    usesSiemensDLengthOffset: false,
    tscCoolantCode: null,
    supportsCutterComp: true,
    supportsToolLengthComp: true,
    supportsToolChangeM6: true,
    supportsCannedCycles: true,
    supportsLatheCodes: true,
    supportsG53: true,
    supportsLocalSubprogramM97: false,
    supportsSiemensSyntax: false,
    supportsLinuxCncOBlocks: true,
    supportsHaasPockets: false,
    supportsOneBlockLatheCycles: false,
  },
  grbl: {
    id: "grbl",
    name: "GRBL 1.1 (Mill Only)",
    shortName: "GRBL",
    description:
      "Strict 3-axis mill mode; allows G53, rejects M6, G41/G42, G43/G44, G81-G85, and lathe codes.",
    supportedMachines: ["mill"],
    latheSystemA: false,
    defaultLatheDiameterMode: false,
    latheFourDigitTool: false,
    hMismatchSeverity: "warning",
    requireG43OnMill: false,
    usesSiemensDLengthOffset: false,
    tscCoolantCode: null,
    supportsCutterComp: false,
    supportsToolLengthComp: false,
    supportsToolChangeM6: false,
    supportsCannedCycles: false,
    supportsLatheCodes: false,
    supportsG53: true,
    supportsLocalSubprogramM97: false,
    supportsSiemensSyntax: false,
    supportsLinuxCncOBlocks: false,
    supportsHaasPockets: false,
    supportsOneBlockLatheCycles: false,
  },
};

export function getDialect(id: DialectId): DialectConfig {
  return DIALECTS[id];
}

// Haas reuses the same G numbers across different machine types.
export const DEFAULT_HAAS_CYCLE_DELTA_MM = 0.5;
export const HAAS_BORING_CYCLES = new Set([76, 77, 86, 89]);
export const HAAS_BOLT_PATTERNS = new Set([70, 71, 72]);
export const HAAS_AXIAL_LATHE_CYCLES = new Set([81, 82, 83, 84, 85, 86, 89, 184]);

export const HAAS_CYCLES = {
  mill: {
    modeled: new Set([12, 13, 73, 74, 81, 82, 83, 84, 85, 150, ...HAAS_BORING_CYCLES, ...HAAS_BOLT_PATTERNS]),
    unmodeled: new Set([87, 88, 156, 174, 184]),
  },
  lathe: {
    modeled: new Set([70, 71, 72, 73, 74, 75, 76, 90, 92, 94, ...HAAS_AXIAL_LATHE_CYCLES]),
    unmodeled: new Set([14, 77, 87, 88, 95, 156, 186, 195, 196, 241, 242, 243, 245, 246, 249]),
  },
};
