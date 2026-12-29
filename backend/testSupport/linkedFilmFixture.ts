/**
 * File Description: The small linked film the edit planner tests start from: one video clip and
 * its audio partner on two lanes, 12 seconds long.
 * Inputs and outputs: none -> a fresh LayeredFilm on every call.
 * Used by: backend/editPlanner/interpreter.test.ts, backend/editPlanner/validator.test.ts.
 */

import type { LayeredFilm, Clip } from "../../src/dl/layeredSchema";

/** A standard linked video and audio LayeredFilm. */
export function createLinkedFixture(): LayeredFilm {
  const videoClip: Clip = {
    id: "clip-video-main",
    layerId: "layer-video",
    position: 0,
    start: 0,
    end: 12,
    kind: "video",
    payload: { src: "media/interview.mp4" },
    linkedClipId: "clip-audio-main",
    opacity: 1,
    volume: 1,
  };

  const audioClip: Clip = {
    id: "clip-audio-main",
    layerId: "layer-audio-footage",
    position: 0,
    start: 0,
    end: 12,
    kind: "audio",
    payload: { src: "media/interview.mp4", channel: "external" },
    linkedClipId: "clip-video-main",
    opacity: 1,
    volume: 1,
  };

  return {
    id: "test-interpreter-film",
    title: "Interpreter Test Film",
    fps: 30,
    accent: "#635BFF",
    canvas: { nodes: [{ id: "n1", label: "Scene", x: 0, y: 0, w: 190, h: 62 }], edges: [] },
    chapters: [],
    layers: [
      { id: "layer-video", number: 15, label: "Video Footage", locked: false, hidden: false, muted: false, height: 72 },
      { id: "layer-audio-footage", number: 5, label: "Footage Audio", locked: false, hidden: false, muted: false, height: 48 },
    ],
    clips: [videoClip, audioClip],
  };
}
