/**
 * File Description: Imported video clips (`film.videoClips`) and footage sound in the Render IR emitter.
 * On a scene film each visible video clip is drawn in frame space above the stage and under shot cards, titles, overlays and
 * chrome, clipped to its destination box with aspect-preserving cover/contain framing and optional source crop, stepping
 * through source frames by its trim and playback speed and following the scene's frame scale and camera roll (so 2D motion
 * blur and shot cuts compose cleanly across the clip and the drawn scenes). Its unmuted sound track and each full-screen
 * footage hero's sound become IR audio clips in lockstep with the picture. Under a node-graph canvas, card backdrop-filter
 * blur over live footage is refused. Pure functions; each clip's probe comes from the caller.
 * Inputs and outputs: a film, its timeline, the delivery numbers, camera scale/roll callbacks and a footage prober -> the
 * `video-clips` overlay group, its video assets and package files, the footage sound clips, and any refusal reasons.
 * Used by: backend/renderIr/emit.ts (build), backend/renderIr/emitSupport.ts (nativeSupport), backend/renderIr/emitAudio.ts (resolveAudio).
 */

import type { Film, VideoClip } from "../../src/dl/schema";
import { CONVERTED_LAYER_IDS, filmLaneState } from "../../src/dl/convertFilm";
import type { TimedShot } from "../../src/dl/camera";
import { getRetimedAudioRelPath } from "../../src/dl/audio/retime";
import { footageAsset, footagePackagePath, heroBlockOf, isFootageHeroShot, sourceFrameAtSeconds, type FootageProber } from "./emitFootage";
import { linearKeyframes } from "./irValues";
import type { Asset, Node } from "./schema";

/** A span of film frames, `to` exclusive. */
export interface MountedSpan {
  from: number;
  to: number;
}

/** A pixel rectangle in render space. */
interface PixelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The delivery numbers footage sound and picture read: the frame rate, the story's length (the end card, if any, starts there) and the whole video's. */
export interface ClipLaneTiming {
  fps: number;
  storyFrames: number;
  totalFrames: number;
}

/**
 * The frames an imported clip's picture shows on: from its timeline position for its trimmed length, holding its last story
 * frame under the end card when the clip reaches the end of the story. Null when it starts past the story.
 */
function videoClipSpan(clip: VideoClip, timing: ClipLaneTiming): MountedSpan | null {
  const from = Math.round(clip.position * timing.fps);
  const end = from + Math.max(1, Math.round((clip.end - clip.start) * timing.fps));
  const storyLast = Math.max(0, timing.storyFrames - 1);
  if (from > storyLast || from >= timing.totalFrames) return null;
  return { from, to: end > storyLast ? timing.totalFrames : Math.min(end, timing.totalFrames) };
}

/**
 * The frames an imported clip's sound plays on: from its position for its trimmed length (at least one frame), cut at the
 * end of the story so footage sound stops cleanly where the end card freezes the picture. Null when nothing plays.
 */
export function videoClipSoundSpan(clip: VideoClip, timing: ClipLaneTiming): MountedSpan | null {
  const from = Math.round(clip.position * timing.fps);
  const to = Math.min(from + Math.max(1, Math.round((clip.end - clip.start) * timing.fps)), timing.storyFrames, timing.totalFrames);
  return to > from ? { from, to } : null;
}

/**
 * Computes the destination clip box and the full-source video placement box for one imported clip in render pixels.
 * Preserves aspect ratio under `fit` (`cover` by default, `contain` optional), applies any normalized source `crop` and
 * optional normalized `frame` destination box, and returns `clipBox` whenever the video must be clipped to its box.
 */
function videoClipRects(
  clip: VideoClip,
  width: number,
  height: number,
  probeWidth: number,
  probeHeight: number,
): { placement: PixelBox; clipBox?: PixelBox } {
  const box: PixelBox = clip.frame
    ? { x: clip.frame.x * width, y: clip.frame.y * height, w: clip.frame.w * width, h: clip.frame.h * height }
    : { x: 0, y: 0, w: width, h: height };
  const crop = clip.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const srcW = probeWidth * crop.w;
  const srcH = probeHeight * crop.h;
  const fit = clip.fit ?? "cover";
  const scale = fit === "contain" ? Math.min(box.w / srcW, box.h / srcH) : Math.max(box.w / srcW, box.h / srcH);
  const fw = srcW * scale;
  const fh = srcH * scale;
  const fx = box.x + (box.w - fw) / 2;
  const fy = box.y + (box.h - fh) / 2;
  const fullW = fw / crop.w;
  const fullH = fh / crop.h;
  const placement: PixelBox = { x: fx - crop.x * fullW, y: fy - crop.y * fullH, w: fullW, h: fullH };
  const overflows =
    placement.x < box.x - 1e-6 ||
    placement.y < box.y - 1e-6 ||
    placement.x + placement.w > box.x + box.w + 1e-6 ||
    placement.y + placement.h > box.y + box.h + 1e-6;
  const needsClip = Boolean(clip.frame || clip.crop || overflows);
  return needsClip ? { placement, clipBox: box } : { placement };
}

/**
 * Emits the `video-clips` overlay group for a scene film's `film.videoClips`: each visible clip in order, clipped to its
 * destination box, stepping through source frames by trim and speed, at its opacity, under the film's frame scale and camera
 * roll about the frame centre. Returns null when no clip is visible.
 */
export function videoClipLayer(input: {
  film: Film;
  format: "long" | "reel";
  width: number;
  height: number;
  fps: number;
  storyFrames: number;
  totalFrames: number;
  frameScale: (frame: number) => number;
  rotationAt: (frame: number) => number;
  probe: FootageProber;
  resolvePath: (repoRelative: string) => string;
}): { node: Node; assets: Asset[]; files: Array<{ path: string; from: string }> } | null {
  const { film, format, width, height, fps, storyFrames, totalFrames } = input;
  const clips = film.videoClips ?? [];
  if (!clips.length) return null;
  const assets: Asset[] = [];
  const files: Array<{ path: string; from: string }> = [];
  const children: Node[] = [];
  const storyLast = Math.max(0, storyFrames - 1);
  const timing: ClipLaneTiming = { fps, storyFrames, totalFrames };
  const lanes = filmLaneState(film);

  clips.forEach((clip, i) => {
    if (lanes.isHidden(clip.layerId ?? CONVERTED_LAYER_IDS.video)) return;
    const opacity = clip.opacity ?? 1;
    if (opacity <= 0) return;
    const span = videoClipSpan(clip, timing);
    if (!span) return;
    const probe = input.probe(clip.src);
    const assetId = `video-${probe.sha256.slice(0, 16)}`;
    if (!assets.some((a) => a.id === assetId)) {
      assets.push(footageAsset(assetId, probe, clip.src));
      files.push({ path: footagePackagePath(probe.sha256, clip.src), from: input.resolvePath(clip.src) });
    }
    const rate = clip.speed ?? 1;
    const trimSec = Math.round(clip.start * fps) / fps;
    const frames = linearKeyframes(
      (f) => sourceFrameAtSeconds(probe, trimSec + ((Math.min(f, storyLast) - span.from) / fps) * rate),
      span.from,
      span.to - 1,
    );
    const { placement, clipBox } = videoClipRects(clip, width, height, probe.width, probe.height);
    children.push({
      kind: "group",
      id: `video-clip-${i}`,
      visible: { fromFrame: span.from, toFrame: span.to },
      ...(opacity < 1 ? { opacity } : {}),
      x: 0,
      y: 0,
      scale: 1,
      rotation: 0,
      tracks: [],
      ...(clipBox ? { clip: { [format]: clipBox } } : {}),
      children: [{
        kind: "video",
        id: `video-clip-${i}-video`,
        asset: assetId,
        frames,
        tracks: [],
        placement: { [format]: placement },
      }],
    });
  });

  if (!children.length) return null;
  const last = totalFrames - 1;
  const cx = width / 2;
  const cy = height / 2;
  const s = input.frameScale;
  const rot = input.rotationAt;
  const hasRoll = Array.from({ length: totalFrames }, (_, f) => rot(f)).some((deg) => Math.abs(deg) > 1e-6);
  const tx = (f: number) => {
    const rad = (rot(f) * Math.PI) / 180;
    const sc = s(f);
    return cx - sc * (cx * Math.cos(rad) - cy * Math.sin(rad));
  };
  const ty = (f: number) => {
    const rad = (rot(f) * Math.PI) / 180;
    const sc = s(f);
    return cy - sc * (cx * Math.sin(rad) + cy * Math.cos(rad));
  };
  const tracks: Extract<Node, { kind: "group" }>["tracks"] = [
    { property: "scale", keyframes: linearKeyframes(s, 0, last) },
    { property: "x", keyframes: linearKeyframes(tx, 0, last) },
    { property: "y", keyframes: linearKeyframes(ty, 0, last) },
    ...(hasRoll ? [{ property: "rotation" as const, keyframes: linearKeyframes(rot, 0, last) }] : []),
  ];
  return {
    node: { kind: "group", id: "video-clips", x: 0, y: 0, scale: 1, rotation: 0, tracks, children },
    assets,
    files,
  };
}

/**
 * Why the film's imported video clips cannot be drawn natively, or none. Scene films draw `film.videoClips` natively above
 * their stage; node-graph films use CSS backdrop-filter over their canvas backdrop and are refused.
 */
export function videoClipReasons(film: Film): string[] {
  if (!film.videoClips?.length) return [];
  if (!film.scene) return ["imported video clips under a node-graph canvas require backdrop blur over live footage; use a scene film to place video clips"];
  return [];
}

/** One footage sound clip for the IR audio list: its id, source file and placement, with a constant gain. */
export interface FootageSound {
  id: string;
  src: string;
  startFrame: number;
  durationFrames: number;
  sourceStartMs: number;
  gain: number;
}

/**
 * The sound mixed from footage pictures: each unmuted imported video clip at its volume, from its trim (a sped up or slowed
 * clip plays the pitch-kept retimed copy `ensureRetimedAudio` writes, from the trim's place in it), and each full-screen
 * footage hero at full volume from the start of its shot to its end or the story's. Nothing plays under the end card
 * (`videoClipSoundSpan`), and a file with no sound track adds nothing.
 */
export function footageSounds(film: Film, timeline: TimedShot[], timing: ClipLaneTiming, probe: FootageProber): FootageSound[] {
  const out: FootageSound[] = [];
  const lanes = filmLaneState(film);
  (film.videoClips ?? []).forEach((clip, i) => {
    if (lanes.isMuted(clip.layerId ?? CONVERTED_LAYER_IDS.video)) return;
    const volume = clip.muted ? 0 : clip.volume ?? 1;
    const span = videoClipSoundSpan(clip, timing);
    if (!span || volume <= 0 || !probe(clip.src).sound) return;
    const rate = clip.speed ?? 1;
    const retimed = Math.abs(rate - 1) > 0.001;
    const trimSec = Math.round(clip.start * timing.fps) / timing.fps;
    out.push({
      id: `footage-clip-${i}`,
      src: retimed ? getRetimedAudioRelPath(clip.src, rate) : clip.src,
      startFrame: span.from,
      durationFrames: span.to - span.from,
      sourceStartMs: (retimed ? trimSec / rate : trimSec) * 1000,
      gain: volume,
    });
  });
  for (const t of timeline) {
    if (!isFootageHeroShot(t.shot)) continue;
    if (lanes.isMuted(t.shot.layerId ?? CONVERTED_LAYER_IDS.animation)) continue;
    const src = heroBlockOf(t.shot)!.src!;
    const to = Math.min(t.to, timing.storyFrames, timing.totalFrames);
    if (to <= t.from || !probe(src).sound) continue;
    out.push({ id: `footage-hero-${t.index}`, src, startFrame: t.from, durationFrames: to - t.from, sourceStartMs: 0, gain: 1 });
  }
  return out;
}
