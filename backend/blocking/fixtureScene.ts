/**
 * File Description: The small fixed blocking scene the blocking tests render: two shots (a dolly push and a held close-up), three blocks, two mannequins, at a tiny frame size so a render stays cheap.
 * Inputs and outputs: nothing -> a fresh raw scene object each call, so a test can change one field without touching another test's scene.
 * Used by: backend/blocking/blocking.test.ts, backend/blocking/blockingMcp.test.ts.
 */

/** Returns a fresh copy of the fixed test scene (raw JSON shape, as an agent would write it). */
export function fixtureScene(): Record<string, unknown> {
  return {
    schema: "aideos.blocking/1",
    name: "test-hall",
    size: { width: 96, height: 160 },
    fps: 4,
    background: "#8a7f90",
    fog: { color: "#8a7f90", near: 14, far: 40 },
    ground: { color: "#b8a79a", size: 30 },
    light: { direction: [-8, 12, 4], color: "#ffe2b0", intensity: 2.4 },
    blocks: [
      { id: "carpet", kind: "box", position: [0, 0.02, 2], size: [2, 0.04, 12], color: "#a01830", castShadow: false },
      { id: "pool", kind: "cylinder", position: [0, 0.15, -2], radius: 2, height: 0.3, color: "#4aa7a8" },
      { id: "pillar", kind: "box", position: [-3, 3, 0], size: [1, 6, 1], color: "#c9674a" },
    ],
    mannequins: [
      { id: "king", label: "the king", position: [-0.6, 0, -4], facingDeg: 10, color: "#2c8a4f" },
      { id: "archer", label: "the archer", position: [0.6, 0, -4], facingDeg: -10, color: "#d9a21b" },
    ],
    shots: [
      {
        id: "push",
        durationSec: 0.5,
        camera: {
          fov: 50,
          keyframes: [
            { t: 0, position: [0.8, 1.6, 12], lookAt: [0, 1.3, -4] },
            { t: 0.5, position: [0, 1.1, 6], lookAt: [0, 1.3, -4] },
          ],
        },
      },
      {
        id: "close",
        durationSec: 0.25,
        camera: { fov: 35, keyframes: [{ t: 0, position: [1.5, 1.5, -1.5], lookAt: [0.6, 1.4, -4] }] },
      },
    ],
  };
}
