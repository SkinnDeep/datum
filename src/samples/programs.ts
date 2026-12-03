import type {
  CutterCompMode,
  DialectId,
  MachineType,
  StockConfig,
  ToolDef,
  WorkOffsetTable,
  WorkholdingConfig,
} from "../engine/types";

export interface SampleProgram {
  id: string;
  title: string;
  subtitle: string;
  machine: MachineType;
  dialect: DialectId;
  stock: StockConfig;
  workholding: WorkholdingConfig;
  workOffsets: WorkOffsetTable;
  tools: Record<number, ToolDef>;
  cutterCompMode: CutterCompMode;
  expectedClean: boolean;
  code: string;
}

function defaultWorkOffsets(): WorkOffsetTable {
  return {
    G54: { x: 0, y: 0, z: 0 },
    G55: { x: 0, y: 0, z: 0 },
    G56: { x: 0, y: 0, z: 0 },
    G57: { x: 0, y: 0, z: 0 },
    G58: { x: 0, y: 0, z: 0 },
    G59: { x: 0, y: 0, z: 0 },
  };
}

export const SAMPLE_PROGRAMS: SampleProgram[] = [
  {
    id: "haas-mill-bracket",
    title: "Haas Mill — L-Pocket Bracket",
    subtitle: "Face mill, G150 L-pocket, G83 peck drill & G41 chamfer (6061-T6, in)",
    machine: "mill",
    dialect: "haas",
    stock: {
      shape: "block",
      width: 127,
      depth: 88.9,
      height: 25.4,
      diameter: 127,
      length: 88.9,
      innerDiameter: 0,
      material: "al6061",
      datumPreset: "top_center",
      displayUnits: "in",
    },
    workholding: {
      millViseEnabled: true,
      millViseJawHeight: 10.16,
      millViseJawDepth: 15.24,
      latheChuckZ: -60.96,
      latheChuckEnabled: false,
      latheTurret: "rear",
      dryCutAllowed: false,
    },
    workOffsets: defaultWorkOffsets(),
    tools: {
      1: {
        id: 1,
        name: "FACE_MILL_2.0",
        type: "face_mill",
        diameter: 50.8,
        cornerRadius: 0,
        fluteLength: 12.7,
        stickout: 44.45,
        holderDiameter: 50.8,
        wearRadius: 0,
        wearLength: 0,
      },
      2: {
        id: 2,
        name: "ENDMILL_0.375",
        type: "flat_endmill",
        diameter: 9.525,
        cornerRadius: 0,
        fluteLength: 25.4,
        stickout: 44.45,
        holderDiameter: 31.75,
        wearRadius: 0,
        wearLength: 0,
      },
      3: {
        id: 3,
        name: "DRILL_0.3125",
        type: "drill",
        diameter: 7.9375,
        cornerRadius: 0,
        fluteLength: 38.1,
        stickout: 57.15,
        holderDiameter: 25.4,
        taperAngleDeg: 118,
        wearRadius: 0,
        wearLength: 0,
      },
      4: {
        id: 4,
        name: "CHAMFER_0.375_90",
        type: "chamfer",
        diameter: 9.525,
        cornerRadius: 0,
        fluteLength: 15.875,
        stickout: 38.1,
        holderDiameter: 25.4,
        taperAngleDeg: 90,
        wearRadius: 0,
        wearLength: 0,
      },
    },
    cutterCompMode: "control",
    expectedClean: true,
    code: `%
O1001 (HAAS MILL BRACKET - 6061-T6 INCH)
G90 G20 G17 G40 G80 G54

(OP1: FACE TOP TO Z-0.040)
T1 M6
G43 H1
S4500 M3
M8
G0 X-3.6 Y1.0 Z0.4
G1 Z-0.040 F15.
G1 X3.6 F55.
G0 Y0.
G1 X-3.6
G0 Y-1.0
G1 X3.6
G0 Z1.0
M9

(OP2: G150 CONCAVE L-POCKET TO Z-0.400)
T2 M6
G43 H2
S8500 M3
M8
G0 X-0.6 Y-0.4 Z0.2
G150 P2000 X-0.6 Y-0.4 Z-0.400 Q0.200 R0.100 I0.150 K0.010 F35.
G0 Z1.0
M9

(OP3: G83 PECK DRILL BOLT PATTERN)
T3 M6
G43 H3
S3200 M3
M8
G0 X0.8 Y0.65 Z0.4
G98 G83 X0.8 Y0.65 Z-0.700 Q0.200 R0.100 F10.
X1.75 Y0.65
X1.75 Y1.30
X0.8 Y1.30
G80
G0 Z1.0
M9

(OP4: G41 CONTROL CHAMFER AROUND L-POCKET)
T4 M6
G43 H4
S6000 M3
M8
G0 X-0.8 Y-0.6 Z0.2
G1 Z-0.2525 F14.
G41 D4 G1 X-1.9 Y-0.6 F26.
G1 Y-1.25
G1 X1.9
G1 Y0.15
G1 X0.25
G1 Y1.25
G1 X-1.9
G1 Y-0.6
G40 G1 X-0.8 Y-0.6
G0 Z1.0
M9
M30

N2000 (L-POCKET CONTOUR)
G1 X-1.9 Y-1.25
G1 X1.9 Y-1.25
G1 X1.9 Y0.15
G1 X0.25 Y0.15
G1 X0.25 Y1.25
G1 X-1.9 Y1.25
G1 X-1.9 Y-1.25
M99
%`,
  },
  {
    id: "haas-mill-crashes",
    title: "Haas Mill — Crash & Setup Errors",
    subtitle: "Intentional H mismatch, dry cut, rapid-in-stock & flute depth exceedance",
    machine: "mill",
    dialect: "haas",
    stock: {
      shape: "block",
      width: 101.6,
      depth: 76.2,
      height: 25.4,
      diameter: 101.6,
      length: 76.2,
      innerDiameter: 0,
      material: "steel4140",
      datumPreset: "top_center",
      displayUnits: "in",
    },
    workholding: {
      millViseEnabled: true,
      millViseJawHeight: 10.16,
      millViseJawDepth: 15.24,
      latheChuckZ: -60.96,
      latheChuckEnabled: false,
      latheTurret: "rear",
      dryCutAllowed: false,
    },
    workOffsets: defaultWorkOffsets(),
    tools: {
      1: {
        id: 1,
        name: "ENDMILL_0.5_SHORT",
        type: "flat_endmill",
        diameter: 12.7,
        cornerRadius: 0,
        fluteLength: 10.16,
        stickout: 38.1,
        holderDiameter: 31.75,
        wearRadius: 0,
        wearLength: 0,
      },
      2: {
        id: 2,
        name: "ENDMILL_0.375",
        type: "flat_endmill",
        diameter: 9.525,
        cornerRadius: 0,
        fluteLength: 20.32,
        stickout: 38.1,
        holderDiameter: 31.75,
        wearRadius: 0,
        wearLength: 0,
      },
    },
    cutterCompMode: "control",
    expectedClean: false,
    code: `%
O1002 (HAAS MILL CRASH DEMO - 4140 STEEL INCH)
G90 G20 G17 G40 G80 G54

T1 M6
G43 H2 (INTENTIONAL H OFFSET MISMATCH ON HAAS)
S3500 M3
M9 (COOLANT OFF ON 4140 STEEL)

(INTENTIONAL G0 RAPID PLUNGE INTO STOCK)
G0 X-0.8 Y0. Z-0.15

(INTENTIONAL OVER-FLUTE PLUNGE AND DRY CUTTING)
G1 Z-0.65 F9.
G1 X1.0 F18.
G0 Z1.0
M30
%`,
  },
  {
    id: "fanuc-lathe-shaft",
    title: "Fanuc Lathe — Stepped & Threaded Shaft",
    subtitle: "G71 Type II pocket, G70 finish, G75 groove, G74 drill, ID bore & G76 1.00-12 UNF",
    machine: "lathe",
    dialect: "fanuc",
    stock: {
      shape: "cylinder",
      width: 50.8,
      depth: 50.8,
      height: 88.9,
      diameter: 50.8,
      length: 88.9,
      innerDiameter: 0,
      material: "brass360",
      datumPreset: "lathe_front_face",
      displayUnits: "in",
    },
    workholding: {
      millViseEnabled: false,
      millViseJawHeight: 10.16,
      millViseJawDepth: 15.24,
      latheChuckZ: -71.12,
      latheChuckEnabled: true,
      latheTurret: "rear",
      dryCutAllowed: false,
    },
    workOffsets: defaultWorkOffsets(),
    tools: {
      1: {
        id: 1,
        name: "OD_TURN_CNMG",
        type: "lathe_od_turn",
        diameter: 12.7,
        cornerRadius: 0.397,
        fluteLength: 20.32,
        stickout: 38.1,
        holderDiameter: 25.4,
        wearRadius: 0,
        wearLength: 0,
        isoQuadrant: 3,
      },
      2: {
        id: 2,
        name: "OD_GROOVE_0.125",
        type: "lathe_groove",
        diameter: 12.7,
        cornerRadius: 0.2,
        fluteLength: 19.05,
        stickout: 38.1,
        holderDiameter: 25.4,
        grooveWidth: 3.175,
        wearRadius: 0,
        wearLength: 0,
        isoQuadrant: 8,
      },
      3: {
        id: 3,
        name: "DRILL_0.500",
        type: "lathe_drill",
        diameter: 12.7,
        cornerRadius: 0,
        fluteLength: 44.45,
        stickout: 60.96,
        holderDiameter: 25.4,
        taperAngleDeg: 118,
        wearRadius: 0,
        wearLength: 0,
      },
      4: {
        id: 4,
        name: "ID_BORE_0.375",
        type: "lathe_id_bore",
        diameter: 9.525,
        cornerRadius: 0.397,
        fluteLength: 35.56,
        stickout: 44.45,
        holderDiameter: 15.875,
        wearRadius: 0,
        wearLength: 0,
        isoQuadrant: 2,
      },
      5: {
        id: 5,
        name: "OD_THREAD_60",
        type: "lathe_thread",
        diameter: 12.7,
        cornerRadius: 0.1,
        fluteLength: 20.32,
        stickout: 38.1,
        holderDiameter: 25.4,
        wearRadius: 0,
        wearLength: 0,
        isoQuadrant: 3,
      },
    },
    cutterCompMode: "wear",
    expectedClean: true,
    code: `%
O2001 (FANUC LATHE BRASS SHAFT INCH)
G99 G20 G18 G40
G50 S2800

(OP1: OD ROUGH G71 TYPE II + G70 FINISH)
T0101
G96 S700 M03
M08
G0 X2.1 Z0.08
G71 U0.080 R0.040
G71 P100 Q200 U0.020 W0.008 F0.010
N100 G0 X0.95 Z0.02
G1 Z0. F0.005
G1 Z-0.65
G1 X1.35 Z-0.80
G1 Z-1.20
G1 X1.10 Z-1.35
G1 Z-1.65
G1 X1.60 Z-1.80
G1 Z-2.20
N200 G1 X2.00 Z-2.45
G70 P100 Q200
G0 X3.0 Z1.2
M09

(OP2: G75 0.125 OD GROOVE)
T0202
G97 S900 M03
M08
G0 X1.65 Z-1.90
G75 R0.020
G75 X1.20 Z-2.02 P0.050 Q0.080 F0.003
G0 X3.0 Z1.2
M09

(OP3: G74 PECK DRILL 0.500)
T0303
G97 S1400 M03
M08
G0 X0. Z0.08
G74 R0.040
G74 Z-1.25 Q0.200 F0.005
G0 Z1.2
M09

(OP4: ID BORE TO 0.750)
T0404
G50 S2400
G96 S500 M03
M08
G0 X0.42 Z0.08
G1 X0.75 Z0. F0.005
G1 Z-1.10
G1 X0.42
G0 Z1.2
M09

(OP5: G76 1.00-12 UNF EXTERNAL THREAD)
T0505
G97 S800 M03
M08
G0 X1.05 Z0.12
G76 P010060 Q0.004 R0.002
G76 X0.892 Z-0.55 P0.054 Q0.015 F0.0833
G0 X3.0 Z1.2
M09
M30
%`,
  },
  {
    id: "fanuc-lathe-crashes",
    title: "Fanuc Lathe — Chuck & Rapid Crashes",
    subtitle: "Intentional unclamped CSS, rapid OD crash, chuck collision & spindle-off cut",
    machine: "lathe",
    dialect: "fanuc",
    stock: {
      shape: "cylinder",
      width: 50.8,
      depth: 50.8,
      height: 76.2,
      diameter: 50.8,
      length: 76.2,
      innerDiameter: 0,
      material: "al6061",
      datumPreset: "lathe_front_face",
      displayUnits: "in",
    },
    workholding: {
      millViseEnabled: false,
      millViseJawHeight: 10.16,
      millViseJawDepth: 15.24,
      latheChuckZ: -58.42,
      latheChuckEnabled: true,
      latheTurret: "rear",
      dryCutAllowed: false,
    },
    workOffsets: defaultWorkOffsets(),
    tools: {
      1: {
        id: 1,
        name: "OD_TURN_CNMG",
        type: "lathe_od_turn",
        diameter: 12.7,
        cornerRadius: 0.397,
        fluteLength: 20.32,
        stickout: 38.1,
        holderDiameter: 25.4,
        wearRadius: 0,
        wearLength: 0,
        isoQuadrant: 3,
      },
    },
    cutterCompMode: "wear",
    expectedClean: false,
    code: `%
O2002 (FANUC LATHE CRASH DEMO INCH)
G99 G20 G18 G40
T0101
(INTENTIONAL G96 CSS WITHOUT G50 SPINDLE CLAMP)
G96 S600 M03
M08

(INTENTIONAL G0 RAPID PLUNGE INTO BAR OD)
G0 X1.25 Z-0.60

(INTENTIONAL CUT PAST CHUCK JAW Z-2.30)
G1 Z-2.65 F0.010

(INTENTIONAL CUT WITH SPINDLE OFF)
M05
G1 X0.95 Z-1.0 F0.008
G0 X2.8 Z1.0
M09
M30
%`,
  },
  {
    id: "siemens-mill-plate",
    title: "Siemens 840D — Mounting Plate",
    subtitle: "Siemens ; comments, T1 D1 G41 pocket contour & MCALL CYCLE83 peck drilling",
    machine: "mill",
    dialect: "siemens",
    stock: {
      shape: "block",
      width: 100,
      depth: 80,
      height: 20,
      diameter: 100,
      length: 80,
      innerDiameter: 0,
      material: "al6061",
      datumPreset: "top_center",
      displayUnits: "mm",
    },
    workholding: {
      millViseEnabled: true,
      millViseJawHeight: 8,
      millViseJawDepth: 15,
      latheChuckZ: -60,
      latheChuckEnabled: false,
      latheTurret: "rear",
      dryCutAllowed: false,
    },
    workOffsets: defaultWorkOffsets(),
    tools: {
      1: {
        id: 1,
        name: "ENDMILL_10",
        type: "flat_endmill",
        diameter: 10,
        cornerRadius: 0,
        fluteLength: 25,
        stickout: 45,
        holderDiameter: 32,
        wearRadius: 0,
        wearLength: 0,
      },
      2: {
        id: 2,
        name: "DRILL_8",
        type: "drill",
        diameter: 8,
        cornerRadius: 0,
        fluteLength: 35,
        stickout: 55,
        holderDiameter: 25,
        taperAngleDeg: 118,
        wearRadius: 0,
        wearLength: 0,
      },
    },
    cutterCompMode: "control",
    expectedClean: true,
    code: `; SIEMENS SINUMERIK 840D MOUNTING PLATE
G90 G21 G17 G40 G54

; OP1: CENTER RECESS AND PERIMETER CONTOUR
T1 D1
S7500 M3
M8
G0 X-10. Y0. Z5.
G1 Z-4. F350.
G41 G1 X-25. Y0. F800.
G1 Y-16.
G1 X25.
G1 Y16.
G1 X-25.
G1 Y0.
G40 G1 X-10. Y0.
G0 Z5.

; OUTER STEP SHOULDER AT Z-2.5
G0 X-60. Y-52. Z5.
G1 Z-2.5 F400.
G41 G1 X-42. Y-32. F900.
G1 Y32.
G1 X42.
G1 Y-32.
G1 X-42.
G40 G1 X-60. Y-52.
G0 Z25.
M9

; OP2: CYCLE83 PECK DRILL 4 MOUNTING HOLES
T2 D1
S3000 M3
M8
G0 X-32. Y-22. Z15.
MCALL CYCLE83(15, 0, 2, -16, , 4, , 0, 0)
X-32. Y-22.
X32. Y-22.
X32. Y22.
X-32. Y22.
MCALL
G0 Z30.
M9
M30`,
  },
];
