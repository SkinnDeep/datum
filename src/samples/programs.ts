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
    subtitle: "Face mill, G150 L-pocket, G83 peck drill & G41 chamfer (6061-T6)",
    machine: "mill",
    dialect: "haas",
    stock: {
      shape: "block",
      width: 120,
      depth: 90,
      height: 25,
      diameter: 120,
      length: 90,
      innerDiameter: 0,
      material: "al6061",
      datumPreset: "top_center",
      displayUnits: "mm",
    },
    workholding: {
      millViseEnabled: true,
      millViseJawHeight: 10,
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
        name: "FACE_MILL_50",
        type: "face_mill",
        diameter: 50,
        cornerRadius: 0,
        fluteLength: 10,
        stickout: 40,
        holderDiameter: 50,
        wearRadius: 0,
        wearLength: 0,
      },
      2: {
        id: 2,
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
      3: {
        id: 3,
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
      4: {
        id: 4,
        name: "CHAMFER_10_90",
        type: "chamfer",
        diameter: 10,
        cornerRadius: 0,
        fluteLength: 15,
        stickout: 40,
        holderDiameter: 25,
        taperAngleDeg: 90,
        wearRadius: 0,
        wearLength: 0,
      },
    },
    cutterCompMode: "control",
    expectedClean: true,
    code: `%
O1001 (HAAS MILL BRACKET - 6061-T6)
G90 G21 G17 G40 G80 G54

(OP1: FACE TOP TO Z-1.0)
T1 M6
G43 H1
S4500 M3
M8
G0 X-88. Y25. Z10.
G1 Z-1.0 F400.
G1 X88. F1400.
G0 Y0.
G1 X-88.
G0 Y-25.
G1 X88.
G0 Z25.
M9

(OP2: G150 CONCAVE L-POCKET TO Z-10.0)
T2 M6
G43 H2
S8500 M3
M8
G0 X-15. Y-10. Z5.
G150 P2000 X-15. Y-10. Z-10. Q5. R2. I4. K0.2 F900.
G0 Z25.
M9

(OP3: G83 PECK DRILL BOLT PATTERN)
T3 M6
G43 H3
S3200 M3
M8
G0 X20. Y16. Z10.
G98 G83 X20. Y16. Z-18. Q5. R2. F260.
X44. Y16.
X44. Y33.
X20. Y33.
G80
G0 Z25.
M9

(OP4: G41 CONTROL CHAMFER AROUND L-POCKET)
T4 M6
G43 H4
S6000 M3
M8
G0 X-20. Y-15. Z5.
G1 Z-6.6 F350.
G41 D4 G1 X-48. Y-15. F650.
G1 Y-32.
G1 X48.
G1 Y4.
G1 X6.
G1 Y32.
G1 X-48.
G1 Y-15.
G40 G1 X-20. Y-15.
G0 Z25.
M9
M30

N2000 (L-POCKET CONTOUR)
G1 X-48. Y-32.
G1 X48. Y-32.
G1 X48. Y4.
G1 X6. Y4.
G1 X6. Y32.
G1 X-48. Y32.
G1 X-48. Y-32.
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
      width: 100,
      depth: 80,
      height: 25,
      diameter: 100,
      length: 80,
      innerDiameter: 0,
      material: "steel4140",
      datumPreset: "top_center",
      displayUnits: "mm",
    },
    workholding: {
      millViseEnabled: true,
      millViseJawHeight: 10,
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
        name: "ENDMILL_12_SHORT",
        type: "flat_endmill",
        diameter: 12,
        cornerRadius: 0,
        fluteLength: 10,
        stickout: 40,
        holderDiameter: 32,
        wearRadius: 0,
        wearLength: 0,
      },
      2: {
        id: 2,
        name: "ENDMILL_10",
        type: "flat_endmill",
        diameter: 10,
        cornerRadius: 0,
        fluteLength: 20,
        stickout: 40,
        holderDiameter: 32,
        wearRadius: 0,
        wearLength: 0,
      },
    },
    cutterCompMode: "control",
    expectedClean: false,
    code: `%
O1002 (HAAS MILL CRASH DEMO - 4140 STEEL)
G90 G21 G17 G40 G80 G54

T1 M6
G43 H2 (INTENTIONAL H OFFSET MISMATCH ON HAAS)
S3500 M3
M9 (COOLANT OFF ON 4140 STEEL)

(INTENTIONAL G0 RAPID PLUNGE INTO STOCK)
G0 X-20. Y0. Z-4.

(INTENTIONAL OVER-FLUTE PLUNGE AND DRY CUTTING)
G1 Z-16. F220.
G1 X25. F450.
G0 Z25.
M30
%`,
  },
  {
    id: "fanuc-lathe-shaft",
    title: "Fanuc Lathe — Stepped & Threaded Shaft",
    subtitle: "G71 Type II pocket, G70 finish, G75 groove, G74 drill, ID bore & G76 M24x1.5",
    machine: "lathe",
    dialect: "fanuc",
    stock: {
      shape: "cylinder",
      width: 50,
      depth: 50,
      height: 90,
      diameter: 50,
      length: 90,
      innerDiameter: 0,
      material: "brass360",
      datumPreset: "lathe_front_face",
      displayUnits: "mm",
    },
    workholding: {
      millViseEnabled: false,
      millViseJawHeight: 10,
      millViseJawDepth: 15,
      latheChuckZ: -72,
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
        diameter: 12,
        cornerRadius: 0.4,
        fluteLength: 20,
        stickout: 40,
        holderDiameter: 25,
        wearRadius: 0,
        wearLength: 0,
        isoQuadrant: 3,
      },
      2: {
        id: 2,
        name: "OD_GROOVE_3MM",
        type: "lathe_groove",
        diameter: 12,
        cornerRadius: 0.2,
        fluteLength: 18,
        stickout: 38,
        holderDiameter: 25,
        grooveWidth: 3,
        wearRadius: 0,
        wearLength: 0,
        isoQuadrant: 8,
      },
      3: {
        id: 3,
        name: "DRILL_12",
        type: "lathe_drill",
        diameter: 12,
        cornerRadius: 0,
        fluteLength: 45,
        stickout: 60,
        holderDiameter: 25,
        taperAngleDeg: 118,
        wearRadius: 0,
        wearLength: 0,
      },
      4: {
        id: 4,
        name: "ID_BORE_10",
        type: "lathe_id_bore",
        diameter: 10,
        cornerRadius: 0.4,
        fluteLength: 35,
        stickout: 45,
        holderDiameter: 16,
        wearRadius: 0,
        wearLength: 0,
        isoQuadrant: 2,
      },
      5: {
        id: 5,
        name: "OD_THREAD_60",
        type: "lathe_thread",
        diameter: 12,
        cornerRadius: 0.1,
        fluteLength: 20,
        stickout: 40,
        holderDiameter: 25,
        wearRadius: 0,
        wearLength: 0,
        isoQuadrant: 3,
      },
    },
    cutterCompMode: "wear",
    expectedClean: true,
    code: `%
O2001 (FANUC LATHE BRASS SHAFT)
G99 G21 G18 G40
G50 S2800

(OP1: OD ROUGH G71 TYPE II + G70 FINISH)
T0101
G96 S220 M03
M08
G0 X52. Z2.
G71 U2.0 R1.0
G71 P100 Q200 U0.5 W0.2 F0.25
N100 G0 X24. Z0.5
G1 Z0. F0.12
G1 Z-16.
G1 X34. Z-20.
G1 Z-30.
G1 X28. Z-34.
G1 Z-42.
G1 X40. Z-45.
G1 Z-56.
N200 G1 X50. Z-62.
G70 P100 Q200
G0 X80. Z30.
M09

(OP2: G75 3MM OD GROOVE)
T0202
G97 S900 M03
M08
G0 X42. Z-48.
G75 R0.5
G75 X30. Z-51. P1500 Q2500 F0.08
G0 X80. Z30.
M09

(OP3: G74 PECK DRILL 12MM)
T0303
G97 S1400 M03
M08
G0 X0. Z2.
G74 R1.0
G74 Z-32. Q5000 F0.12
G0 Z30.
M09

(OP4: ID BORE TO 18MM)
T0404
G50 S2400
G96 S160 M03
M08
G0 X10. Z2.
G1 X18. Z0. F0.12
G1 Z-28.
G1 X10.
G0 Z30.
M09

(OP5: G76 M24X1.5 EXTERNAL THREAD)
T0505
G97 S800 M03
M08
G0 X26. Z3.
G76 P010060 Q100 R0.05
G76 X22.16 Z-14. P920 Q300 F1.5
G0 X80. Z30.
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
      width: 50,
      depth: 50,
      height: 80,
      diameter: 50,
      length: 80,
      innerDiameter: 0,
      material: "al6061",
      datumPreset: "lathe_front_face",
      displayUnits: "mm",
    },
    workholding: {
      millViseEnabled: false,
      millViseJawHeight: 10,
      millViseJawDepth: 15,
      latheChuckZ: -60,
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
        diameter: 12,
        cornerRadius: 0.4,
        fluteLength: 20,
        stickout: 40,
        holderDiameter: 25,
        wearRadius: 0,
        wearLength: 0,
        isoQuadrant: 3,
      },
    },
    cutterCompMode: "wear",
    expectedClean: false,
    code: `%
O2002 (FANUC LATHE CRASH DEMO)
G99 G21 G18 G40
T0101
(INTENTIONAL G96 CSS WITHOUT G50 SPINDLE CLAMP)
G96 S180 M03
M08

(INTENTIONAL G0 RAPID PLUNGE INTO BAR OD)
G0 X32. Z-15.

(INTENTIONAL CUT PAST CHUCK JAW Z-60)
G1 Z-68. F0.25

(INTENTIONAL CUT WITH SPINDLE OFF)
M05
G1 X24. Z-25. F0.20
G0 X70. Z25.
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
