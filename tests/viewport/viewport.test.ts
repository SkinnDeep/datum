import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  Diagnostic,
  MaterialId,
  MotionSegment,
  StockConfig,
  ToolDef,
  WorkholdingConfig,
} from "../../src/engine/types";
import {
  MATERIAL_PRESETS,
  StockMaterialManager,
} from "../../src/viewport/materials";
import {
  applyMachineRootTransform,
  cncToThree,
  SceneController,
} from "../../src/viewport/SceneController";
import { ToolMeshController } from "../../src/viewport/toolMesh";
import { ToolpathLinesController } from "../../src/viewport/toolpathLines";
import { WorkholdingMeshController } from "../../src/viewport/workholdingMesh";

const MILL_STOCK: StockConfig = {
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
};

const LATHE_STOCK: StockConfig = {
  shape: "cylinder",
  width: 50,
  depth: 50,
  height: 90,
  diameter: 50,
  length: 90,
  innerDiameter: 10,
  material: "brass360",
  datumPreset: "lathe_front_face",
  displayUnits: "mm",
};

const WORKHOLDING: WorkholdingConfig = {
  millViseEnabled: true,
  millViseJawHeight: 10,
  millViseJawDepth: 15,
  latheChuckZ: -72,
  latheChuckEnabled: true,
  latheTurret: "rear",
  dryCutAllowed: false,
};

describe("Viewport coordinate mapping", () => {
  it("matches applyMachineRootTransform localToWorld for mill and lathe", () => {
    const pt = { x: 14, y: -7, z: 22 };

    const millGroup = new THREE.Group();
    applyMachineRootTransform(millGroup, "mill");
    millGroup.updateMatrixWorld(true);
    const millLocal = new THREE.Vector3(pt.x, pt.y, pt.z);
    const millWorld = millGroup.localToWorld(millLocal.clone());
    const millHelper = cncToThree(pt, "mill");
    expect(millWorld.distanceTo(millHelper)).toBeLessThan(1e-6);
    expect(millHelper.x).toBeCloseTo(14);
    expect(millHelper.y).toBeCloseTo(22);
    expect(millHelper.z).toBeCloseTo(7);

    const latheGroup = new THREE.Group();
    applyMachineRootTransform(latheGroup, "lathe");
    latheGroup.updateMatrixWorld(true);
    const latheLocal = new THREE.Vector3(pt.x, pt.y, pt.z);
    const latheWorld = latheGroup.localToWorld(latheLocal.clone());
    const latheHelper = cncToThree(pt, "lathe");
    expect(latheWorld.distanceTo(latheHelper)).toBeLessThan(1e-6);
    expect(latheHelper.x).toBeCloseTo(22);
    expect(latheHelper.y).toBeCloseTo(14);
    expect(latheHelper.z).toBeCloseTo(-7);
  });
});

describe("Viewport materials", () => {
  it("supports all 5 calibrated materials and disposes cleanly", () => {
    const mgr = new StockMaterialManager("al6061");
    const ids: MaterialId[] = [
      "al6061",
      "steel4140",
      "ss304",
      "brass360",
      "delrin",
    ];
    for (const id of ids) {
      expect(MATERIAL_PRESETS[id]).toBeDefined();
      mgr.apply(id, false);
      mgr.apply(id, true);
    }
    expect(MATERIAL_PRESETS.delrin.machinedMetalness).toBe(0);
    mgr.dispose();
  });

  it("patches Standard shader without referencing normalMatrix in fragment shader", () => {
    const mgr = new StockMaterialManager("al6061");
    const shader = {
      uniforms: {},
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    } as Parameters<THREE.Material["onBeforeCompile"]>[0];

    mgr.material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);

    expect(shader.vertexShader).toContain("varying vec3 vSpindleAxisView;");
    expect(shader.vertexShader).toContain(
      "vSpindleAxisView = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));"
    );
    expect(shader.fragmentShader).toContain("varying vec3 vSpindleAxisView;");
    expect(shader.fragmentShader).toContain("normalize(vSpindleAxisView)");
    expect(shader.fragmentShader).not.toContain("normalMatrix");
    expect(shader.vertexShader).not.toContain("vLocalNormal");
    expect(shader.fragmentShader).not.toContain("vLocalNormal");

    mgr.dispose();
  });
});

describe("ToolMeshController", () => {
  it("builds mill and lathe tools, ticks spin when active, and disposes", () => {
    const ctrl = new ToolMeshController();
    const millTools: ToolDef[] = [
      {
        id: 1,
        name: "FLAT",
        type: "flat_endmill",
        diameter: 10,
        cornerRadius: 0,
        fluteLength: 25,
        stickout: 45,
        holderDiameter: 32,
        wearRadius: 0,
        wearLength: 0,
      },
      {
        id: 2,
        name: "BALL",
        type: "ball_endmill",
        diameter: 8,
        cornerRadius: 4,
        fluteLength: 20,
        stickout: 40,
        holderDiameter: 25,
        wearRadius: 0,
        wearLength: 0,
      },
      {
        id: 3,
        name: "BULL",
        type: "bull_endmill",
        diameter: 12,
        cornerRadius: 2,
        fluteLength: 24,
        stickout: 44,
        holderDiameter: 32,
        wearRadius: 0,
        wearLength: 0,
      },
      {
        id: 4,
        name: "FACE",
        type: "face_mill",
        diameter: 50,
        cornerRadius: 0,
        fluteLength: 10,
        stickout: 40,
        holderDiameter: 50,
        wearRadius: 0,
        wearLength: 0,
      },
      {
        id: 5,
        name: "DRILL",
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
    ];

    for (const t of millTools) {
      ctrl.update(t, "mill", { x: 10, y: 20, z: 5 }, true, true);
      expect(ctrl.group.visible).toBe(true);
      ctrl.tick(0.016);
    }

    const latheTools: ToolDef[] = [
      {
        id: 1,
        name: "OD_TURN",
        type: "lathe_od_turn",
        diameter: 12,
        cornerRadius: 0.4,
        fluteLength: 20,
        stickout: 40,
        holderDiameter: 25,
        wearRadius: 0,
        wearLength: 0,
      },
      {
        id: 2,
        name: "GROOVE",
        type: "lathe_groove",
        diameter: 12,
        cornerRadius: 0.2,
        fluteLength: 18,
        stickout: 38,
        holderDiameter: 25,
        grooveWidth: 3,
        wearRadius: 0,
        wearLength: 0,
      },
      {
        id: 3,
        name: "ID_BORE",
        type: "lathe_id_bore",
        diameter: 10,
        cornerRadius: 0.4,
        fluteLength: 35,
        stickout: 45,
        holderDiameter: 16,
        wearRadius: 0,
        wearLength: 0,
      },
      {
        id: 4,
        name: "THREAD",
        type: "lathe_thread",
        diameter: 12,
        cornerRadius: 0.1,
        fluteLength: 20,
        stickout: 40,
        holderDiameter: 25,
        wearRadius: 0,
        wearLength: 0,
      },
      {
        id: 5,
        name: "LDRILL",
        type: "lathe_drill",
        diameter: 12,
        cornerRadius: 0,
        fluteLength: 45,
        stickout: 60,
        holderDiameter: 25,
        wearRadius: 0,
        wearLength: 0,
      },
    ];

    for (const t of latheTools) {
      ctrl.update(t, "lathe", { x: 20, y: 0, z: -10 }, false, true);
      expect(ctrl.group.visible).toBe(true);
    }

    ctrl.dispose();
  });
});

describe("WorkholdingMeshController & ToolpathLinesController", () => {
  it("builds mill vise & lathe chuck meshes and updates toolpath drawRange", () => {
    const whCtrl = new WorkholdingMeshController();
    whCtrl.update("mill", MILL_STOCK, WORKHOLDING, true);
    expect(whCtrl.group.children.length).toBeGreaterThan(0);
    whCtrl.update("lathe", LATHE_STOCK, WORKHOLDING, true);
    expect(whCtrl.group.children.length).toBeGreaterThan(0);
    whCtrl.dispose();

    const tpCtrl = new ToolpathLinesController();
    const segs: MotionSegment[] = [
      {
        index: 0,
        lineNumber: 1,
        type: "rapid",
        start: { x: 0, y: 0, z: 25 },
        end: { x: 10, y: 0, z: 2 },
        plane: "G17",
        toolNumber: 1,
        hOffset: 1,
        dOffset: 1,
        cutterComp: "off",
        feedMmPerMin: 10000,
        spindleRpm: 3000,
        spindleState: "cw",
        coolant: "flood",
        workOffset: "G54",
        durationSec: 0.2,
      },
      {
        index: 1,
        lineNumber: 2,
        type: "linear",
        start: { x: 10, y: 0, z: 2 },
        end: { x: 10, y: 0, z: -5 },
        plane: "G17",
        toolNumber: 1,
        hOffset: 1,
        dOffset: 1,
        cutterComp: "off",
        feedMmPerMin: 500,
        spindleRpm: 3000,
        spindleState: "cw",
        coolant: "flood",
        workOffset: "G54",
        durationSec: 0.8,
      },
      {
        index: 2,
        lineNumber: 3,
        type: "ccw_arc",
        start: { x: 10, y: 0, z: -5 },
        end: { x: 0, y: 10, z: -5 },
        arcCenter: { x: 0, y: 0, z: -5 },
        arcRadius: 10,
        plane: "G17",
        toolNumber: 1,
        hOffset: 1,
        dOffset: 1,
        cutterComp: "off",
        feedMmPerMin: 500,
        spindleRpm: 3000,
        spindleState: "cw",
        coolant: "flood",
        workOffset: "G54",
        durationSec: 1.8,
      },
    ];

    tpCtrl.update(segs, 1, {
      showToolpath: true,
      showRapids: true,
      colorByTool: false,
      crashSegmentIndices: new Set([1]),
    });
    expect(tpCtrl.group.visible).toBe(true);
    tpCtrl.setProgress(2);
    tpCtrl.dispose();
  });

  it("SceneController handles state updates and disposal without WebGL mount", () => {
    const sc = new SceneController();
    sc.setRawWireframe(MILL_STOCK, "mill", true);
    sc.setWorkholding("mill", MILL_STOCK, WORKHOLDING, true);
    sc.setStockMesh(
      {
        positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        colors: new Float32Array([0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8]),
        machinedAttr: new Float32Array([1, 1, 1]),
        indices: new Uint32Array([0, 1, 2]),
        removedVolumeRatio: 0.1,
      },
      "al6061",
      false
    );
    const diags: Diagnostic[] = [
      {
        id: "c1",
        severity: "error",
        category: "crash",
        code: "CRASH_RAPID_IN_STOCK",
        lineNumber: 10,
        segmentIndex: 0,
        position: { x: 5, y: 5, z: -2 },
        message: "Crash",
      },
    ];
    sc.setCrashMarkers(diags, "mill");
    sc.setCameraPreset("iso");
    sc.setCameraPreset("top");
    sc.setCameraPreset("front");
    sc.setCameraPreset("right");
    sc.setCameraPreset("fit");
    sc.focusPoint({ x: 5, y: 5, z: -2 }, "mill");
    sc.dispose();
  });
});
