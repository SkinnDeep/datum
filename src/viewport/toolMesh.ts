import * as THREE from "three";
import type { MachineType, ToolDef, Vec3 } from "../engine/types";

interface ToolMaterials {
  carbide: THREE.MeshStandardMaterial;
  fluteAccent: THREE.MeshStandardMaterial;
  shank: THREE.MeshStandardMaterial;
  holder: THREE.MeshStandardMaterial;
  collet: THREE.MeshStandardMaterial;
  insertGold: THREE.MeshStandardMaterial;
}

function createToolMaterials(): ToolMaterials {
  return {
    carbide: new THREE.MeshStandardMaterial({
      color: 0x9aa4b2,
      roughness: 0.24,
      metalness: 0.9,
    }),
    fluteAccent: new THREE.MeshStandardMaterial({
      color: 0x3b4454,
      roughness: 0.42,
      metalness: 0.78,
    }),
    shank: new THREE.MeshStandardMaterial({
      color: 0xc2cad6,
      roughness: 0.2,
      metalness: 0.92,
    }),
    holder: new THREE.MeshStandardMaterial({
      color: 0x262c36,
      roughness: 0.48,
      metalness: 0.75,
    }),
    collet: new THREE.MeshStandardMaterial({
      color: 0x1a1f27,
      roughness: 0.52,
      metalness: 0.7,
    }),
    insertGold: new THREE.MeshStandardMaterial({
      color: 0xe6b545,
      roughness: 0.22,
      metalness: 0.92,
    }),
  };
}

function addZCylinder(
  parent: THREE.Object3D,
  rTop: number,
  rBottom: number,
  height: number,
  zStart: number,
  material: THREE.Material,
  geometries: THREE.BufferGeometry[],
  radialSegs = 28
): THREE.Mesh | null {
  if (height <= 1e-4) return null;
  const geo = new THREE.CylinderGeometry(
    Math.max(0.05, rTop),
    Math.max(0.05, rBottom),
    height,
    radialSegs
  );
  geometries.push(geo);
  const mesh = new THREE.Mesh(geo, material);
  mesh.rotation.x = Math.PI / 2;
  mesh.position.z = zStart + height * 0.5;
  parent.add(mesh);
  return mesh;
}

function addZTipCone(
  parent: THREE.Object3D,
  radius: number,
  height: number,
  zApex: number,
  material: THREE.Material,
  geometries: THREE.BufferGeometry[],
  radialSegs = 28
): void {
  if (height <= 1e-4) return;
  const geo = new THREE.ConeGeometry(Math.max(0.05, radius), height, radialSegs);
  geometries.push(geo);
  const mesh = new THREE.Mesh(geo, material);
  // Cone apex is at +Y; rotating -PI/2 puts apex at -Z, then shifting by zApex + height/2 puts apex at zApex.
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.z = zApex + height * 0.5;
  parent.add(mesh);
}

export class ToolMeshController {
  readonly group = new THREE.Group();
  private readonly spinGroup = new THREE.Group();
  private readonly materials: ToolMaterials;
  private geometries: THREE.BufferGeometry[] = [];
  private activeKey = "";
  private activeMachine: MachineType = "mill";
  private spinning = false;
  private disposed = false;

  constructor() {
    this.materials = createToolMaterials();
    this.group.name = "datum-active-tool";
    this.group.add(this.spinGroup);
  }

  private clearGeometry(): void {
    this.spinGroup.clear();
    this.spinGroup.rotation.set(0, 0, 0);
    for (const g of this.geometries) {
      g.dispose();
    }
    this.geometries = [];
  }

  private buildMillTool(tool: ToolDef): void {
    const r = Math.max(0.25, tool.diameter * 0.5);
    const fluteLen = Math.max(1, tool.fluteLength);
    const stickout = Math.max(fluteLen + 2, tool.stickout);
    const holderR = Math.max(r + 2, tool.holderDiameter * 0.5);

    switch (tool.type) {
      case "ball_endmill": {
        const ballR = Math.min(r, fluteLen);
        const sphereGeo = new THREE.SphereGeometry(
          ballR,
          24,
          16,
          0,
          Math.PI * 2,
          Math.PI * 0.5,
          Math.PI * 0.5
        );
        this.geometries.push(sphereGeo);
        const ball = new THREE.Mesh(sphereGeo, this.materials.carbide);
        ball.rotation.x = Math.PI / 2;
        ball.position.z = ballR;
        this.spinGroup.add(ball);

        if (fluteLen > ballR) {
          addZCylinder(
            this.spinGroup,
            r,
            r,
            fluteLen - ballR,
            ballR,
            this.materials.carbide,
            this.geometries
          );
        }
        break;
      }

      case "bull_endmill": {
        const cr = Math.min(Math.max(0.1, tool.cornerRadius), r * 0.9, fluteLen * 0.5);
        const flatR = Math.max(0.05, r - cr);
        const discGeo = new THREE.CylinderGeometry(flatR, flatR, 0.2, 24);
        this.geometries.push(discGeo);
        const disc = new THREE.Mesh(discGeo, this.materials.carbide);
        disc.rotation.x = Math.PI / 2;
        disc.position.z = 0.1;
        this.spinGroup.add(disc);

        const torusGeo = new THREE.TorusGeometry(flatR, cr, 12, 28);
        this.geometries.push(torusGeo);
        const torus = new THREE.Mesh(torusGeo, this.materials.carbide);
        torus.position.z = cr;
        this.spinGroup.add(torus);

        if (fluteLen > cr) {
          addZCylinder(
            this.spinGroup,
            r,
            r,
            fluteLen - cr,
            cr,
            this.materials.carbide,
            this.geometries
          );
        }
        break;
      }

      case "drill":
      case "spot_drill":
      case "chamfer": {
        const defaultAngle = tool.type === "drill" ? 118 : 90;
        const halfRad = ((tool.taperAngleDeg ?? defaultAngle) * Math.PI) / 360;
        const tanHalf = Math.max(0.05, Math.tan(halfRad));
        const coneH = Math.min(fluteLen, r / tanHalf);
        const coneR = coneH * tanHalf;
        addZTipCone(
          this.spinGroup,
          coneR,
          coneH,
          0,
          this.materials.carbide,
          this.geometries
        );
        if (fluteLen > coneH) {
          addZCylinder(
            this.spinGroup,
            r,
            r,
            fluteLen - coneH,
            coneH,
            this.materials.carbide,
            this.geometries
          );
        }
        break;
      }

      case "face_mill": {
        addZCylinder(
          this.spinGroup,
          r,
          r,
          fluteLen,
          0,
          this.materials.holder,
          this.geometries,
          36
        );
        // Visible TiN carbide inserts around the face mill perimeter
        const insertCount = Math.max(4, Math.min(8, Math.round(r / 4)));
        const insertW = Math.max(2.5, r * 0.22);
        const insertH = Math.min(fluteLen * 0.75, 6);
        const insertGeo = new THREE.BoxGeometry(insertW * 0.55, insertW, insertH);
        this.geometries.push(insertGeo);
        for (let i = 0; i < insertCount; i++) {
          const theta = (i / insertCount) * Math.PI * 2;
          const ins = new THREE.Mesh(insertGeo, this.materials.insertGold);
          ins.position.set(
            Math.cos(theta) * (r - insertW * 0.15),
            Math.sin(theta) * (r - insertW * 0.15),
            insertH * 0.5
          );
          ins.rotation.z = theta;
          this.spinGroup.add(ins);
        }
        break;
      }

      case "flat_endmill":
      default: {
        addZCylinder(
          this.spinGroup,
          r,
          r,
          fluteLen,
          0,
          this.materials.carbide,
          this.geometries
        );
        break;
      }
    }

    // Visual flute grooves on cylindrical mill cutters so rotation is readable
    if (tool.type !== "face_mill" && fluteLen > 4) {
      const bandCount = 2;
      const bandGeo = new THREE.BoxGeometry(r * 2.04, Math.max(0.35, r * 0.18), fluteLen * 0.75);
      this.geometries.push(bandGeo);
      for (let b = 0; b < bandCount; b++) {
        const band = new THREE.Mesh(bandGeo, this.materials.fluteAccent);
        band.position.z = fluteLen * 0.52;
        band.rotation.z = (b * Math.PI) / bandCount;
        this.spinGroup.add(band);
      }
    }

    // Shank from fluteLen to stickout
    const shankR = tool.type === "face_mill" ? Math.min(r * 0.65, holderR * 0.75) : r;
    addZCylinder(
      this.spinGroup,
      shankR,
      shankR,
      stickout - fluteLen,
      fluteLen,
      this.materials.shank,
      this.geometries
    );

    // ER Collet nut + stepped CAT40/BT40 holder
    addZCylinder(
      this.spinGroup,
      holderR * 0.85,
      Math.max(shankR * 1.15, holderR * 0.72),
      16,
      stickout,
      this.materials.collet,
      this.geometries,
      12
    );
    addZCylinder(
      this.spinGroup,
      holderR,
      holderR,
      14,
      stickout + 16,
      this.materials.holder,
      this.geometries,
      32
    );
    addZCylinder(
      this.spinGroup,
      holderR * 0.82,
      holderR * 0.82,
      8,
      stickout + 30,
      this.materials.holder,
      this.geometries,
      32
    );
  }

  private buildLatheTool(tool: ToolDef): void {
    const stickout = Math.max(20, tool.stickout);

    if (tool.type === "lathe_drill") {
      const r = Math.max(0.5, tool.diameter * 0.5);
      const fluteLen = Math.max(8, tool.fluteLength);
      const halfRad = ((tool.taperAngleDeg ?? 118) * Math.PI) / 360;
      const tanHalf = Math.max(0.05, Math.tan(halfRad));
      const coneH = Math.min(fluteLen, r / tanHalf);

      addZTipCone(
        this.spinGroup,
        coneH * tanHalf,
        coneH,
        0,
        this.materials.carbide,
        this.geometries
      );
      addZCylinder(
        this.spinGroup,
        r,
        r,
        fluteLen - coneH,
        coneH,
        this.materials.carbide,
        this.geometries
      );

      // Visual flute stripe on drill
      const fluteGeo = new THREE.BoxGeometry(r * 2.04, Math.max(0.4, r * 0.2), fluteLen * 0.78);
      this.geometries.push(fluteGeo);
      const flute = new THREE.Mesh(fluteGeo, this.materials.fluteAccent);
      flute.position.z = coneH + (fluteLen - coneH) * 0.5;
      this.spinGroup.add(flute);

      addZCylinder(
        this.spinGroup,
        r,
        r,
        Math.max(4, stickout - fluteLen),
        fluteLen,
        this.materials.shank,
        this.geometries
      );
      const holderR = Math.max(r + 3, tool.holderDiameter * 0.5);
      addZCylinder(
        this.spinGroup,
        holderR,
        holderR,
        24,
        stickout,
        this.materials.holder,
        this.geometries
      );
      return;
    }

    if (tool.type === "lathe_id_bore") {
      const barR = Math.max(2, Math.min(8, tool.diameter * 0.42));
      const barLen = Math.max(24, stickout);

      // Carbide diamond insert with nose at (0, 0, 0)
      const insGeo = new THREE.ConeGeometry(2.6, 5.2, 4);
      this.geometries.push(insGeo);
      const ins = new THREE.Mesh(insGeo, this.materials.insertGold);
      ins.rotation.z = -Math.PI / 2;
      ins.scale.set(0.4, 1.0, 0.85);
      ins.position.set(-2.6, 0, 0);
      this.spinGroup.add(ins);

      // Boring bar extending along +Z (out of the bore front face)
      addZCylinder(
        this.spinGroup,
        barR,
        barR,
        barLen,
        1.2,
        this.materials.holder,
        this.geometries,
        20
      );
      const bar = this.spinGroup.children[this.spinGroup.children.length - 1];
      bar.position.x = -barR - 1.2;

      addZCylinder(
        this.spinGroup,
        barR * 1.45,
        barR * 1.45,
        18,
        barLen + 1.2,
        this.materials.collet,
        this.geometries,
        20
      );
      const collar = this.spinGroup.children[this.spinGroup.children.length - 1];
      collar.position.x = -barR - 1.2;
      return;
    }

    // OD turning, grooving, or threading tool: cutting nose at (0,0,0), holder extends outward along +X
    const shankSize = Math.max(10, Math.min(24, tool.holderDiameter * 0.65));
    const holderLen = Math.max(28, stickout);

    if (tool.type === "lathe_groove") {
      const gw = Math.max(1.2, tool.grooveWidth ?? 3);
      const tipGeo = new THREE.BoxGeometry(5.5, 2.2, gw);
      this.geometries.push(tipGeo);
      const tip = new THREE.Mesh(tipGeo, this.materials.insertGold);
      tip.position.set(2.75, 0, -gw * 0.5);
      this.spinGroup.add(tip);

      const bladeGeo = new THREE.BoxGeometry(16, 2.4, Math.max(gw * 0.9, 2.2));
      this.geometries.push(bladeGeo);
      const blade = new THREE.Mesh(bladeGeo, this.materials.carbide);
      blade.position.set(10, 0, -gw * 0.5);
      this.spinGroup.add(blade);
    } else if (tool.type === "lathe_thread") {
      const insGeo = new THREE.ConeGeometry(3.2, 6.5, 4);
      this.geometries.push(insGeo);
      const ins = new THREE.Mesh(insGeo, this.materials.insertGold);
      // Point tip toward -X (radial center)
      ins.rotation.z = Math.PI / 2;
      ins.scale.set(0.38, 1.0, 0.72);
      ins.position.set(3.25, 0, 0);
      this.spinGroup.add(ins);
    } else {
      // lathe_od_turn CNMG/DNMG diamond insert
      const insGeo = new THREE.CylinderGeometry(4.4, 4.4, 2.4, 4);
      this.geometries.push(insGeo);
      const ins = new THREE.Mesh(insGeo, this.materials.insertGold);
      ins.rotation.x = Math.PI / 2;
      ins.rotation.y = Math.PI / 4;
      ins.scale.set(0.85, 1.0, 1.15);
      ins.position.set(3.4, 0, -1.2);
      this.spinGroup.add(ins);
    }

    // Steel toolholder shank extending radially outward (+X)
    const shankGeo = new THREE.BoxGeometry(holderLen, shankSize, shankSize);
    this.geometries.push(shankGeo);
    const shank = new THREE.Mesh(shankGeo, this.materials.holder);
    shank.position.set(5 + holderLen * 0.5, 0, -shankSize * 0.45);
    this.spinGroup.add(shank);
  }

  update(
    tool: ToolDef | null,
    machine: MachineType,
    pos: Vec3,
    spinning: boolean,
    visible: boolean
  ): void {
    if (this.disposed) return;

    this.group.visible = visible && tool !== null;
    if (!tool) {
      this.spinning = false;
      return;
    }

    this.activeMachine = machine;
    this.spinning = spinning && visible;
    this.group.position.set(pos.x, pos.y, pos.z);

    const key = [
      machine,
      tool.id,
      tool.type,
      tool.diameter,
      tool.cornerRadius,
      tool.fluteLength,
      tool.stickout,
      tool.holderDiameter,
      tool.taperAngleDeg ?? "",
      tool.grooveWidth ?? "",
    ].join(":");

    if (key !== this.activeKey) {
      this.activeKey = key;
      this.clearGeometry();
      if (machine === "mill") {
        this.buildMillTool(tool);
      } else {
        this.buildLatheTool(tool);
      }
    }
  }

  tick(dtSec: number): void {
    if (!this.spinning || !this.group.visible) return;
    if (this.activeMachine === "mill") {
      this.spinGroup.rotation.z =
        (this.spinGroup.rotation.z + dtSec * 18) % (Math.PI * 2);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearGeometry();
    Object.values(this.materials).forEach((m) => m.dispose());
  }
}
