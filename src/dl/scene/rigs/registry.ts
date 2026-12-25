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

export const DOT_RESOURCE_HASH = "cbb918c71f9e27ca0f60f701abed418da775a3c934ffe4eaf8795f9bdd5f226f";
export const DOT_RESOURCES = {
  "src/dl/scene/materials/dotSamples.ts": "71966f6b767f6f8d0044028b5ec13f7a6135d1f48e01d6908151d9d69a185ba8",
  "src/dl/scene/materials/dots.ts": "b2b638fed37244a884e5efe951df4cbf52cad04e783381a3673ddb755ecfa9c3",
  "src/dl/scene/materials/treatment.ts": "0612d773b6195eb11900a51f73b7ad3a89000790a03e99580fd20e4d81660161"
} as const;
