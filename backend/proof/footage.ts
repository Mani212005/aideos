/**
 * File Description: Exercise a colour-range tag, a rolling camera and the transition over imported footage.
 * Inputs and outputs: Two copies of the same synthetic clip -> named changes in the video asset and its groups.
 * Used by: backend/proof/pictures.ts.
 */
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import { packageDir } from "../pipeline/filmStore";
import { execFileSyncBounded } from "../proc";
import type { RenderIr } from "../renderIr/schema";

function prepare(film: Film) {
  const first = film.videoClips![0];
  film.audioClips = [];
  const clip = { ...first, muted: true, speed: 1, linkedClipId: undefined };
  film.videoClips = [clip];
  return clip;
}

const common = { slug: "imported-footage", frame: () => 30 };
export const footage = [
  {
    ...common, key: "film.videoClips[].src",
    change(film: Film, on: boolean) {
      const clip = prepare(film);
      if (!on) return;
      const folder = path.join(packageDir(film.id), "footage");
      const name = "full-range.mp4";
      // Rewrite just the H.264 range flag. The decoded sample planes stay the same.
      execFileSyncBounded("ffmpeg", ["-v", "error", "-i", path.join(folder, path.basename(clip.src)),
        "-c", "copy", "-bsf:v", "h264_metadata=video_full_range_flag=1", path.join(folder, name)]);
      clip.src = path.posix.join(path.posix.dirname(clip.src), name);
    },
    present: (ir: RenderIr) => ir.assets.some(a => a.kind === "video" && a.color.range === "full"),
  },
  {
    ...common, key: "film.scene.camera.keyframes[].rotation",
    change(film: Film, on: boolean) {
      prepare(film);
      film.scene!.camera = { keyframes: [{ frame: 0, center: { x: 960, y: 960 }, zoom: 1, rotation: on ? 12 : 0 }] };
    },
    present: (ir: RenderIr) => ir.overlay.some(n => n.kind === "group" && n.id === "video-clips" &&
      n.tracks.some(t => t.property === "rotation" && t.keyframes[0].value === 12)),
  },
  {
    ...common, key: "film.effects",
    change(film: Film, on: boolean) {
      prepare(film);
      if (on) film.effects = { transition: { kind: "fade", direction: "in", startFrame: 20, durationFrames: 40, color: "#FF0077" } };
    },
    present: (ir: RenderIr) => ir.overlay.some(n => n.kind === "rect" && n.id === "effect-transition" &&
      n.visible?.toFrame === 60 && n.tracks[0].keyframes[0].ease === "hold"),
  },
];
