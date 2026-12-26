/**
 * File Description: Frozen cel treatment constants and dots-v1 material source hashes for the 3D stage.
 * Inputs and outputs: registry constants -> cel treatment settings and frozen dots resource fingerprints.
 * Used by: src/dl/scene/validateStage.ts, backend/renderIr/emitStage3d.ts, backend/scene/validateSceneNode.ts, scripts/freeze_stage_resources.ts.
 */
export const CEL_TREATMENT = {
  id: "cel-v1", three: "0.180.0", dpr: 1, antialias: true,
  colorSpace: "srgb", toneMapping: "none", exposure: 1,
  outlineUnits: 0.04, ramp: [90, 175, 255], seed: 0,
  directionalIntensity: 2, ambientIntensity: Math.PI * 0.3,
} as const;

export const DOT_RESOURCE_HASH = "25deb1b09b8f4e14a312e16b1265c4fbbfe36a998c38f95c0a3dc81831426ebe";
export const DOT_RESOURCES = {
  "src/dl/scene/materials/dotSamples.ts": "71966f6b767f6f8d0044028b5ec13f7a6135d1f48e01d6908151d9d69a185ba8",
  "src/dl/scene/materials/dots.ts": "2e1dba3ce36b39c1d2a34393a0b8acdf38a55ec7e7451eea0c56c3b6a2753325",
  "src/dl/scene/materials/treatment.ts": "0612d773b6195eb11900a51f73b7ad3a89000790a03e99580fd20e4d81660161"
} as const;
