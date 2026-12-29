/**
 * File Description: The editor's imported video clips and footage sound in the Render IR emitter (native Phase 2 step P2.7b).
 * Imported video clips (`film.videoClips`, Film.tsx `ImportedVideoLayer`: the base plate behind the canvas, each clip an
 * `<OffthreadVideo>` in its own Sequence, trimmed and played at its speed) never show in a 2D scene
 * film, whose SceneView paints its opaque canvas over the whole frame, nor under a Three stage, whose ground plane does the same; under a node-graph canvas they do show, and a card's
 * `backdrop-filter` blurs them, which the canvas emitter cannot draw, so those films are refused. The sound Remotion mixed
 * from footage becomes IR audio clips: each unmuted imported clip's own sound track (its `<OffthreadVideo>` at its volume and
 * playback rate) and each full-screen footage hero's (its `<OffthreadVideo>` at full volume). Pure functions; each clip's probe
 * comes from the caller.
 * Inputs and outputs: a film, its timeline, the delivery numbers and a footage prober -> the footage sound clips, and the
 * reasons a film's imported video clips are not drawn natively yet.
 * Used by: backend/renderIr/emitSupport.ts (nativeSupport), backend/renderIr/emitAudio.ts (resolveAudio).
 */

import type { Film } from "../../src/dl/schema";
import { CONVERTED_LAYER_IDS, filmLaneState } from "../../src/dl/convertFilm";
import type { TimedShot } from "../../src/dl/camera";
import { getRetimedAudioRelPath } from "../../src/dl/audio/retime";
import { heroBlockOf, isFootageHeroShot, type FootageProber } from "./emitFootage";

/** A span of film frames, `to` exclusive. */
export interface MountedSpan {
  from: number;
  to: number;
}

/** The delivery numbers footage sound reads: the frame rate, the story's length (the end card, if any, starts there) and the whole video's. */
export interface ClipLaneTiming {
  fps: number;
  storyFrames: number;
  totalFrames: number;
}

/**
 * The frames an imported clip's sound plays on: from its position for its trimmed length (Film.tsx `ImportedVideoLayer`, at
 * least one frame), cut at the end of the story. Under the end card Film.tsx freezes the story at its last frame (`<Freeze>`),
 * so every `<OffthreadVideo>` there registers its sound for that frozen frame, never the frame being rendered, and Remotion's
 * renderer drops it: footage sound stops where the end card starts (measured, both formats). Null when nothing plays.
 */
export function videoClipSoundSpan(clip: NonNullable<Film["videoClips"]>[number], timing: ClipLaneTiming): MountedSpan | null {
  const from = Math.round(clip.position * timing.fps);
  const to = Math.min(from + Math.max(1, Math.round((clip.end - clip.start) * timing.fps)), timing.storyFrames, timing.totalFrames);
  return to > from ? { from, to } : null;
}

/**
 * Why the film's imported video clips are not drawn natively, or none. A 2D scene film hides them under its canvas; so does a
 * Three stage (P2.7c): `SceneStage` draws its ground plane, the scene SVG with its opaque canvas fill covering the whole frame,
 * under the Three canvas, so the clips never show there either, in either renderer, and only their sound is mixed.
 */
export function videoClipReasons(film: Film): string[] {
  if (!film.videoClips?.length) return [];
  // A node-graph card blurs what lies behind it (`backdrop-filter`), which the canvas emitter draws as its opaque canvas colour
  // and edges; over footage that backdrop is the footage itself, which the canvas cannot see.
  if (!film.scene) return ["imported video clips under a node-graph canvas are not drawn natively yet: the footage shows through the canvas and each card's backdrop-filter blurs it, which needs native backdrop blur (the node-graph blur slice)"];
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
 * The sound Remotion mixes from footage pictures. An `<OffthreadVideo>` registers its sound track on every frame it is mounted,
 * unless it is muted or silent, whether or not its picture shows; the renderer plays it from its first media time for that many
 * frames at its constant volume, through `atempo` at its playback rate, and stops at the end of the source. Nothing plays under
 * the end card (`videoClipSoundSpan`). So: each imported clip that is not muted, at its volume, from its trim (a sped up or
 * slowed clip plays the pitch-kept retimed copy `ensureRetimedAudio` writes, from the trim's place in it), and each full-screen
 * footage hero at full volume from the start of its shot to its end or the story's. A file with no sound track adds nothing.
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
