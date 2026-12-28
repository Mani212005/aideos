/**
 * File Description: A minimal valid Render IR document around one stage3d node and its mesh asset, for the tests of the 3D stage.
 * Inputs and outputs: a stage3d node, its mesh asset, a length in frames and whether the stage is lit -> a Render IR document for both formats.
 * Used by: backend/renderIr/stage3d.test.ts, backend/renderIr/dots.test.ts.
 */

import { RENDER_IR_VERSION_13, RENDER_IR_VERSION_2, type MeshAsset, type Stage3dNode } from "../renderIr/schema";

/** Wraps a stage3d node and its mesh asset in a minimal valid Render IR document; a lit stage needs the newer version and an underlay. */
export function stageIr(node: Stage3dNode, mesh: MeshAsset, durationFrames = 120, lit = false) {
  return {
    schema: lit ? RENDER_IR_VERSION_13 : RENDER_IR_VERSION_2,
    film: { id: "stage-test", fps: 30, durationFrames },
    scene: { width: 1920, height: 1920 },
    formats: { long: { width: 1920, height: 1080 }, reel: { width: 1080, height: 1920 } },
    background: "#0B0D10",
    assets: [mesh],
    camera: {
      centerX: [{ frame: 0, value: 960 }],
      centerY: [{ frame: 0, value: 960 }],
      zoom: [{ frame: 0, value: 1 }],
      rotation: [{ frame: 0, value: 0 }],
    },
    ...(lit ? { underlay: [] } : {}),
    stage: [node],
    overlay: [],
    audio: [],
  };
}
