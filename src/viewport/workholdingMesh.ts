import * as THREE from "three";
import type { MachineType, StockConfig, WorkholdingConfig } from "../engine/types";

export class WorkholdingMeshController {
  readonly group = new THREE.Group();
  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];
  private activeKey = "";
  private disposed = false;

  constructor() {
    this.group.name = "datum-workholding";
  }

  private clear(): void {
    this.group.clear();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries = [];
    this.materials = [];
  }

  private addOutlinedBox(
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    fillMat: THREE.Material,
    edgeMat: THREE.LineBasicMaterial
  ): void {
    if (sx <= 1e-3 || sy <= 1e-3 || sz <= 1e-3) return;
    const boxGeo = new THREE.BoxGeometry(sx, sy, sz);
    const edgesGeo = new THREE.EdgesGeometry(boxGeo);
    this.geometries.push(boxGeo, edgesGeo);

    const mesh = new THREE.Mesh(boxGeo, fillMat);
    mesh.position.set(cx, cy, cz);
    this.group.add(mesh);

    const edges = new THREE.LineSegments(edgesGeo, edgeMat);
    edges.position.set(cx, cy, cz);
    this.group.add(edges);
  }

  private addDatumTriad(length = 12): void {
    const positions = new Float32Array([
      0, 0, 0, length, 0, 0,
      0, 0, 0, 0, length, 0,
      0, 0, 0, 0, 0, length,
    ]);
    const colors = new Float32Array([
      0.92, 0.35, 0.35, 0.92, 0.35, 0.35,
      0.35, 0.85, 0.48, 0.35, 0.85, 0.48,
      0.35, 0.68, 0.96, 0.35, 0.68, 0.96,
    ]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      depthTest: true,
    });
    this.geometries.push(geo);
    this.materials.push(mat);
    this.group.add(new THREE.LineSegments(geo, mat));
  }

  private buildMillWorkholding(stock: StockConfig, wh: WorkholdingConfig): void {
    const spanX = Math.max(
      1,
      stock.shape === "cylinder" ? stock.diameter : stock.width
    );
    const spanY = Math.max(
      1,
      stock.shape === "cylinder" ? stock.diameter : stock.depth
    );
    const xMin = stock.datumPreset === "top_front_left" ? 0 : -spanX * 0.5;
    const xMax = xMin + spanX;
    const yMin = stock.datumPreset === "top_front_left" ? 0 : -spanY * 0.5;
    const yMax = yMin + spanY;
    const cx = (xMin + xMax) * 0.5;
    const cy = (yMin + yMax) * 0.5;
    const zBottom = -Math.max(1, stock.height);

    const jawMat = new THREE.MeshStandardMaterial({
      color: 0x2a313d,
      roughness: 0.55,
      metalness: 0.65,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x1b212b,
      roughness: 0.68,
      metalness: 0.55,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const edgeMat = new THREE.LineBasicMaterial({
      color: 0x62738c,
      transparent: true,
      opacity: 0.55,
    });
    this.materials.push(jawMat, baseMat, edgeMat);

    const jawHeight = Math.max(0, wh.millViseJawHeight);
    const jawDepth = Math.max(0, wh.millViseJawDepth);

    if (wh.millViseEnabled && jawHeight > 0 && jawDepth > 0) {
      // Front jaw (-Y): [xMin, xMax] x [yMin - jawDepth, yMin] x [zBottom, zBottom + jawHeight]
      this.addOutlinedBox(
        cx,
        yMin - jawDepth * 0.5,
        zBottom + jawHeight * 0.5,
        spanX,
        jawDepth,
        jawHeight,
        jawMat,
        edgeMat
      );
      // Back jaw (+Y): [xMin, xMax] x [yMax, yMax + jawDepth] x [zBottom, zBottom + jawHeight]
      this.addOutlinedBox(
        cx,
        yMax + jawDepth * 0.5,
        zBottom + jawHeight * 0.5,
        spanX,
        jawDepth,
        jawHeight,
        jawMat,
        edgeMat
      );
      // Vise bed beneath stock
      this.addOutlinedBox(
        cx,
        cy,
        zBottom - 5,
        spanX + 12,
        spanY + jawDepth * 2 + 12,
        10,
        baseMat,
        edgeMat
      );
    }

    // Precision table grid under stock
    const gridSpan = Math.max(160, Math.ceil(Math.max(spanX, spanY) * 1.8 / 20) * 20);
    const divisions = Math.max(8, Math.round(gridSpan / 20));
    const grid = new THREE.GridHelper(gridSpan, divisions, 0x3a4659, 0x252d3b);
    grid.rotation.x = Math.PI / 2;
    grid.position.set(cx, cy, zBottom - (wh.millViseEnabled ? 10.2 : 0.2));
    this.geometries.push(grid.geometry);
    if (Array.isArray(grid.material)) {
      grid.material.forEach((m) => this.materials.push(m));
    } else {
      this.materials.push(grid.material);
    }
    this.group.add(grid);

    // Work zero (G54) triad
    this.addDatumTriad(14);
  }

  private buildLatheWorkholding(stock: StockConfig, wh: WorkholdingConfig): void {
    const stockLength = Math.max(1, stock.length);
    const outerR = Math.max(1, stock.diameter * 0.5);
    const chuckZ = wh.latheChuckZ;
    const chuckOuterR = outerR + 30;

    if (wh.latheChuckEnabled) {
      const chuckBodyMat = new THREE.MeshStandardMaterial({
        color: 0x232934,
        roughness: 0.52,
        metalness: 0.72,
        transparent: true,
        opacity: 0.58,
        depthWrite: false,
      });
      const jawMat = new THREE.MeshStandardMaterial({
        color: 0x353f4f,
        roughness: 0.45,
        metalness: 0.76,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      const edgeMat = new THREE.LineBasicMaterial({
        color: 0x6c7f99,
        transparent: true,
        opacity: 0.55,
      });
      const keepoutMat = new THREE.LineBasicMaterial({
        color: 0xe5a93c,
        transparent: true,
        opacity: 0.48,
      });
      this.materials.push(chuckBodyMat, jawMat, edgeMat, keepoutMat);

      // Chuck body behind jaws (extending toward -Z)
      const bodyLen = 36;
      const bodyGeo = new THREE.CylinderGeometry(chuckOuterR, chuckOuterR, bodyLen, 48);
      const bodyEdges = new THREE.EdgesGeometry(bodyGeo, 24);
      this.geometries.push(bodyGeo, bodyEdges);

      const bodyZ = chuckZ - 14 - bodyLen * 0.5;
      const bodyMesh = new THREE.Mesh(bodyGeo, chuckBodyMat);
      bodyMesh.rotation.x = Math.PI / 2;
      bodyMesh.position.z = bodyZ;
      this.group.add(bodyMesh);

      const bodyWire = new THREE.LineSegments(bodyEdges, edgeMat);
      bodyWire.rotation.x = Math.PI / 2;
      bodyWire.position.z = bodyZ;
      this.group.add(bodyWire);

      // 3 stepped radial jaws whose front plane sits right at Z = chuckZ
      const jawWidth = Math.max(8, outerR * 0.42);
      const jawRadialLen = Math.max(14, chuckOuterR - outerR + 2);
      const jawAxialFront = 14;
      const jawGeo = new THREE.BoxGeometry(jawRadialLen, jawWidth, jawAxialFront);
      const jawEdges = new THREE.EdgesGeometry(jawGeo);
      this.geometries.push(jawGeo, jawEdges);

      const stepRadialLen = jawRadialLen * 0.58;
      const stepAxial = 10;
      const stepGeo = new THREE.BoxGeometry(stepRadialLen, jawWidth, stepAxial);
      const stepEdges = new THREE.EdgesGeometry(stepGeo);
      this.geometries.push(stepGeo, stepEdges);

      for (let i = 0; i < 3; i++) {
        const theta = (i * Math.PI * 2) / 3 + Math.PI / 6;
        const jawGroup = new THREE.Group();
        jawGroup.rotation.z = theta;

        const rCenter = outerR + jawRadialLen * 0.5 - 0.5;
        const mainJaw = new THREE.Mesh(jawGeo, jawMat);
        mainJaw.position.set(rCenter, 0, chuckZ - jawAxialFront * 0.5);
        jawGroup.add(mainJaw);

        const mainWire = new THREE.LineSegments(jawEdges, edgeMat);
        mainWire.position.copy(mainJaw.position);
        jawGroup.add(mainWire);

        const stepJaw = new THREE.Mesh(stepGeo, jawMat);
        stepJaw.position.set(
          outerR + stepRadialLen * 0.5 + 4,
          0,
          chuckZ - jawAxialFront - stepAxial * 0.5
        );
        jawGroup.add(stepJaw);

        const stepWire = new THREE.LineSegments(stepEdges, edgeMat);
        stepWire.position.copy(stepJaw.position);
        jawGroup.add(stepWire);

        this.group.add(jawGroup);
      }

      // Subtle keep-out ring right at Z = chuckZ
      const ringPts = new THREE.BufferGeometry().setFromPoints(
        Array.from({ length: 65 }, (_, k) => {
          const a = (k / 64) * Math.PI * 2;
          return new THREE.Vector3(
            Math.cos(a) * chuckOuterR,
            Math.sin(a) * chuckOuterR,
            chuckZ
          );
        })
      );
      this.geometries.push(ringPts);
      this.group.add(new THREE.Line(ringPts, keepoutMat));
    }

    // Spindle centerline axis along Z
    const axisGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, Math.min(-stockLength - 35, chuckZ - 55)),
      new THREE.Vector3(0, 0, 28),
    ]);
    const axisMat = new THREE.LineDashedMaterial({
      color: 0x5c6d85,
      dashSize: 4,
      gapSize: 3,
      transparent: true,
      opacity: 0.65,
    });
    this.geometries.push(axisGeo);
    this.materials.push(axisMat);
    const axisLine = new THREE.Line(axisGeo, axisMat);
    axisLine.computeLineDistances();
    this.group.add(axisLine);

    // Front face Z = 0 datum triad
    this.addDatumTriad(12);
  }

  update(
    machine: MachineType,
    stock: StockConfig,
    wh: WorkholdingConfig,
    visible: boolean
  ): void {
    if (this.disposed) return;

    this.group.visible = visible;
    const key = [
      machine,
      stock.shape,
      stock.width,
      stock.depth,
      stock.height,
      stock.diameter,
      stock.length,
      stock.datumPreset,
      wh.millViseEnabled,
      wh.millViseJawHeight,
      wh.millViseJawDepth,
      wh.latheChuckEnabled,
      wh.latheChuckZ,
    ].join(":");

    if (key === this.activeKey) return;
    this.activeKey = key;

    this.clear();
    if (machine === "mill") {
      this.buildMillWorkholding(stock, wh);
    } else {
      this.buildLatheWorkholding(stock, wh);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
  }
}
