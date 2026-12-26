/**
 * File Description: Shared Three.js stage cel-shading helpers: the three-band toon ramp texture, the normal-extruded backface ink outline material, and the fixed directional + ambient cel lights.
 * Inputs and outputs: Three.js groups and material parameters -> cel gradient textures, ink ShaderMaterials and stage lights.
 * Used by: backend/renderIr/emitStage3d.ts and stage3d tests.
 */
import {
  AmbientLight,
  BackSide,
  Color,
  DataTexture,
  DirectionalLight,
  Group,
  NearestFilter,
  RGBAFormat,
  ShaderMaterial,
} from "three";
import { CEL_TREATMENT } from "./rigs/registry";

// Creates the treatment's restrained three-band toon gradient texture.
export function celRamp(): DataTexture {
  const [a, b, c] = CEL_TREATMENT.ramp;
  const t = new DataTexture(new Uint8Array([a, a, a, 255, b, b, b, 255, c, c, c, 255]), 3, 1, RGBAFormat);
  t.minFilter = t.magFilter = NearestFilter;
  t.needsUpdate = true;
  return t;
}

// Builds the normal-extruded backface ink outline material.
export function inkMaterial(width: number, color: number): ShaderMaterial {
  return new ShaderMaterial({
    side: BackSide,
    uniforms: { w: { value: width }, c: { value: new Color(color) } },
    vertexShader: "uniform float w; void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position + normal * w, 1.0); }",
    fragmentShader: "uniform vec3 c;\nvoid main(){\n gl_FragColor = vec4(c, 1.0);\n#include <colorspace_fragment>\n}",
  });
}

// Adds the treatment's fixed key and fill lights to a host group.
export function addCelLights(host: Group): void {
  const sun = new DirectionalLight(0xffffff, CEL_TREATMENT.directionalIntensity);
  sun.position.set(3, 6, 5);
  host.add(sun, new AmbientLight(0xffffff, CEL_TREATMENT.ambientIntensity));
}
