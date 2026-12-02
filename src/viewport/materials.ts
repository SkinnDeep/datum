import * as THREE from "three";
import type { MaterialId } from "../engine/types";

export interface MaterialPresetSpec {
  id: MaterialId;
  label: string;
  rawRoughness: number;
  machinedRoughness: number;
  rawMetalness: number;
  machinedMetalness: number;
  rawTint: [number, number, number];
  machinedTint: [number, number, number];
  bumpScale: number;
}

export const MATERIAL_PRESETS: Record<MaterialId, MaterialPresetSpec> = {
  al6061: {
    id: "al6061",
    label: "6061-T6 Aluminum",
    rawRoughness: 0.54,
    machinedRoughness: 0.24,
    rawMetalness: 0.72,
    machinedMetalness: 0.89,
    rawTint: [0.95, 0.96, 0.98],
    machinedTint: [1.0, 1.0, 1.0],
    bumpScale: 0.035,
  },
  steel4140: {
    id: "steel4140",
    label: "4140 Alloy Steel",
    rawRoughness: 0.76,
    machinedRoughness: 0.26,
    rawMetalness: 0.44,
    machinedMetalness: 0.87,
    rawTint: [0.68, 0.69, 0.72],
    machinedTint: [0.96, 0.97, 1.0],
    bumpScale: 0.055,
  },
  ss304: {
    id: "ss304",
    label: "304 Stainless Steel",
    rawRoughness: 0.5,
    machinedRoughness: 0.17,
    rawMetalness: 0.76,
    machinedMetalness: 0.93,
    rawTint: [0.92, 0.94, 0.97],
    machinedTint: [1.0, 1.01, 1.03],
    bumpScale: 0.028,
  },
  brass360: {
    id: "brass360",
    label: "C360 Free-Machining Brass",
    rawRoughness: 0.62,
    machinedRoughness: 0.21,
    rawMetalness: 0.64,
    machinedMetalness: 0.91,
    rawTint: [0.84, 0.78, 0.7],
    machinedTint: [1.04, 1.0, 0.9],
    bumpScale: 0.032,
  },
  delrin: {
    id: "delrin",
    label: "Delrin (Acetal Copolymer)",
    rawRoughness: 0.82,
    machinedRoughness: 0.46,
    rawMetalness: 0.0,
    machinedMetalness: 0.0,
    rawTint: [0.18, 0.19, 0.21],
    machinedTint: [0.24, 0.25, 0.28],
    bumpScale: 0.025,
  },
};

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Generates paired 512x512 procedural brushed-metal roughness and bump maps
 * using an offscreen HTML5 canvas (zero external assets).
 */
export function createBrushedMetalTextures(size = 512): {
  roughnessMap: THREE.CanvasTexture | null;
  bumpMap: THREE.CanvasTexture | null;
} {
  if (typeof document === "undefined") {
    return { roughnessMap: null, bumpMap: null };
  }

  const rng = createSeededRng(0x6d616368);

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext("2d");

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext("2d");

  if (!rCtx || !bCtx) {
    return { roughnessMap: null, bumpMap: null };
  }

  // Base mid-tone background
  rCtx.fillStyle = "rgb(218, 218, 218)";
  rCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = "rgb(128, 128, 128)";
  bCtx.fillRect(0, 0, size, size);

  // Subtle multi-octave mottled grain for cast/extruded variation
  for (let i = 0; i < 2400; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rad = 2 + rng() * 10;
    const vR = Math.floor(195 + rng() * 48);
    const vB = Math.floor(110 + rng() * 36);
    rCtx.fillStyle = `rgba(${vR},${vR},${vR},0.08)`;
    rCtx.fillRect(x, y, rad, rad * 0.5);
    bCtx.fillStyle = `rgba(${vB},${vB},${vB},0.08)`;
    bCtx.fillRect(x, y, rad, rad * 0.5);
  }

  // Crisp anisotropic horizontal brushing streaks (tiled cleanly horizontally)
  for (let i = 0; i < 3600; i++) {
    const y = Math.floor(rng() * size);
    const x = rng() * size;
    const len = 28 + rng() * 160;
    const thickness = rng() < 0.78 ? 1 : 2;
    const dark = rng() < 0.5;
    const roughLum = dark
      ? Math.floor(175 + rng() * 32)
      : Math.floor(225 + rng() * 30);
    const bumpLum = dark
      ? Math.floor(82 + rng() * 36)
      : Math.floor(142 + rng() * 44);
    const alpha = 0.12 + rng() * 0.24;

    rCtx.fillStyle = `rgba(${roughLum},${roughLum},${roughLum},${alpha.toFixed(3)})`;
    rCtx.fillRect(x, y, len, thickness);
    if (x + len > size) {
      rCtx.fillRect(x - size, y, len, thickness);
    }

    bCtx.fillStyle = `rgba(${bumpLum},${bumpLum},${bumpLum},${(alpha * 1.15).toFixed(3)})`;
    bCtx.fillRect(x, y, len, thickness);
    if (x + len > size) {
      bCtx.fillRect(x - size, y, len, thickness);
    }
  }

  // Fine cross-micro-scratches for realistic milled/turned specular breakup
  for (let i = 0; i < 420; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const dx = (rng() - 0.5) * 44;
    const dy = (rng() - 0.5) * 6;
    const lum = Math.floor(105 + rng() * 55);
    bCtx.strokeStyle = `rgba(${lum},${lum},${lum},0.16)`;
    bCtx.lineWidth = 0.8;
    bCtx.beginPath();
    bCtx.moveTo(x, y);
    bCtx.lineTo(x + dx, y + dy);
    bCtx.stroke();
  }

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = 4;
  roughnessMap.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.anisotropy = 4;
  bumpMap.needsUpdate = true;

  return { roughnessMap, bumpMap };
}

interface StockShaderUniforms {
  uRawRoughness: { value: number };
  uMachinedRoughness: { value: number };
  uRawMetalness: { value: number };
  uMachinedMetalness: { value: number };
  uRawTint: { value: THREE.Color };
  uMachinedTint: { value: THREE.Color };
  uColorByTool: { value: number };
  uThreadBumpStrength: { value: number };
}

export class StockMaterialManager {
  readonly material: THREE.MeshStandardMaterial;
  private readonly roughnessMap: THREE.CanvasTexture | null;
  private readonly bumpMap: THREE.CanvasTexture | null;
  private readonly uniforms: StockShaderUniforms;

  constructor(initialMaterial: MaterialId = "al6061") {
    const { roughnessMap, bumpMap } = createBrushedMetalTextures(512);
    this.roughnessMap = roughnessMap;
    this.bumpMap = bumpMap;

    const spec = MATERIAL_PRESETS[initialMaterial];
    this.uniforms = {
      uRawRoughness: { value: spec.rawRoughness },
      uMachinedRoughness: { value: spec.machinedRoughness },
      uRawMetalness: { value: spec.rawMetalness },
      uMachinedMetalness: { value: spec.machinedMetalness },
      uRawTint: {
        value: new THREE.Color(spec.rawTint[0], spec.rawTint[1], spec.rawTint[2]),
      },
      uMachinedTint: {
        value: new THREE.Color(
          spec.machinedTint[0],
          spec.machinedTint[1],
          spec.machinedTint[2]
        ),
      },
      uColorByTool: { value: 0 },
      uThreadBumpStrength: { value: 0.36 },
    };

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1.0,
      metalness: 1.0,
      vertexColors: true,
      roughnessMap: this.roughnessMap,
      bumpMap: this.bumpMap,
      bumpScale: spec.bumpScale,
      envMapIntensity: 1.05,
    });

    mat.customProgramCacheKey = () => "datum-stock-pbr-v2";
    const uniforms = this.uniforms;

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uRawRoughness = uniforms.uRawRoughness;
      shader.uniforms.uMachinedRoughness = uniforms.uMachinedRoughness;
      shader.uniforms.uRawMetalness = uniforms.uRawMetalness;
      shader.uniforms.uMachinedMetalness = uniforms.uMachinedMetalness;
      shader.uniforms.uRawTint = uniforms.uRawTint;
      shader.uniforms.uMachinedTint = uniforms.uMachinedTint;
      shader.uniforms.uColorByTool = uniforms.uColorByTool;
      shader.uniforms.uThreadBumpStrength = uniforms.uThreadBumpStrength;

      shader.vertexShader =
        `
attribute float aMachined;
attribute float aThread;
varying float vMachined;
varying float vThread;
varying vec3 vLocalPos;
varying vec3 vSpindleAxisView;
` +
        shader.vertexShader.replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
vMachined = aMachined;
vThread = aThread;
vLocalPos = position;
vSpindleAxisView = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));`
        );

      shader.fragmentShader =
        `
uniform float uRawRoughness;
uniform float uMachinedRoughness;
uniform float uRawMetalness;
uniform float uMachinedMetalness;
uniform vec3 uRawTint;
uniform vec3 uMachinedTint;
uniform float uColorByTool;
uniform float uThreadBumpStrength;
varying float vMachined;
varying float vThread;
varying vec3 vLocalPos;
varying vec3 vSpindleAxisView;
` +
        shader.fragmentShader
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
float datumThreadWave = 1.0;
float datumThreadDeriv = 0.0;
if (vThread > 0.001) {
  float ang = atan(vLocalPos.y, vLocalPos.x);
  float turns = (vLocalPos.z / vThread) + (ang / 6.28318530718);
  float phase = turns * 6.28318530718;
  // Crisp V-thread groove profile
  datumThreadWave = abs(fract(turns) * 2.0 - 1.0);
  datumThreadDeriv = cos(phase);
}
if (vMachined < -0.5) {
  diffuseColor.rgb = vec3(0.92, 0.20, 0.20);
} else {
  float machT = clamp(vMachined, 0.0, 1.0);
  if (uColorByTool < 0.5) {
    diffuseColor.rgb *= mix(uRawTint, uMachinedTint, machT);
  }
  if (vThread > 0.001) {
    diffuseColor.rgb *= mix(0.58, 1.08, datumThreadWave);
  }
}`
          )
          .replace(
            "#include <roughnessmap_fragment>",
            `#include <roughnessmap_fragment>
#ifdef USE_ROUGHNESSMAP
  float datumBrushSample = texelRoughness.g;
#else
  float datumBrushSample = 0.85;
#endif
if (vMachined < -0.5) {
  roughnessFactor = 0.42;
} else {
  float machT = clamp(vMachined, 0.0, 1.0);
  float baseR = mix(uRawRoughness, uMachinedRoughness, machT);
  float brushMod = mix(0.86, 1.16, datumBrushSample);
  roughnessFactor = clamp(baseR * brushMod, 0.06, 0.98);
  if (vThread > 0.001) {
    roughnessFactor = clamp(roughnessFactor + (1.0 - datumThreadWave) * 0.20, 0.08, 0.98);
  }
}`
          )
          .replace(
            "#include <metalnessmap_fragment>",
            `#include <metalnessmap_fragment>
if (vMachined < -0.5) {
  metalnessFactor = 0.12;
} else {
  float machT = clamp(vMachined, 0.0, 1.0);
  if (uColorByTool > 0.5) {
    float isMetal = step(0.01, uMachinedMetalness);
    metalnessFactor = mix(0.14, 0.34, machT) * isMetal;
  } else {
    metalnessFactor = mix(uRawMetalness, uMachinedMetalness, machT);
  }
}`
          )
          .replace(
            "#include <normal_fragment_maps>",
            `#include <normal_fragment_maps>
if (vThread > 0.001) {
  vec3 spindleAxisView = normalize(vSpindleAxisView);
  normal = normalize(normal + spindleAxisView * (datumThreadDeriv * uThreadBumpStrength));
}`
          )
          .replace(
            "#include <emissivemap_fragment>",
            `#include <emissivemap_fragment>
if (vMachined < -0.5) {
  totalEmissiveRadiance += vec3(0.32, 0.03, 0.03);
}`
          );
    };

    this.material = mat;
    this.apply(initialMaterial, false);
  }

  apply(materialId: MaterialId, colorByTool: boolean): void {
    const spec = MATERIAL_PRESETS[materialId] ?? MATERIAL_PRESETS.al6061;
    this.uniforms.uRawRoughness.value = spec.rawRoughness;
    this.uniforms.uMachinedRoughness.value = spec.machinedRoughness;
    this.uniforms.uRawMetalness.value = spec.rawMetalness;
    this.uniforms.uMachinedMetalness.value = spec.machinedMetalness;
    this.uniforms.uRawTint.value.setRGB(
      spec.rawTint[0],
      spec.rawTint[1],
      spec.rawTint[2]
    );
    this.uniforms.uMachinedTint.value.setRGB(
      spec.machinedTint[0],
      spec.machinedTint[1],
      spec.machinedTint[2]
    );
    this.uniforms.uColorByTool.value = colorByTool ? 1.0 : 0.0;
    this.material.bumpScale = spec.bumpScale;
  }

  dispose(): void {
    this.material.dispose();
    this.roughnessMap?.dispose();
    this.bumpMap?.dispose();
  }
}
