/**
 * File Description: The one rule for what a cut does to the artwork: a drawing stays with the words it was timed to, and so do captions with times of their own. Words taken out take their time with them, a pause lets the artwork wait, and a scene border that moves while the words stay moves nothing. Works on the uncut artwork every time, so many cuts never add up to drift and a cut that is put back gives the first artwork again.
 * Inputs and outputs: a film before and after an edit of its timeline -> the film with its artwork, camera and treatments at the new times, and the uncut artwork beside it.
 * Used by: src/dl/convertFilm.ts, backend/filmEdits.ts, backend/studioChat/changes.ts, backend/studioChat/pictureChange.ts.
 */

import { buildTimeline } from "../camera";
import { cuesToVtt, parseVtt, type VttCue } from "../captionsParser";
import { isVoiceoverClip, type ArtworkBeforeCut, type Film } from "../schema";
import { computeShotStartTimes, getShotDuration } from "../shotTiming";
import { CAMERA_PAN_ACCEL_CEILING, CAMERA_PAN_CEILING, CAMERA_ZOOM_STEP_CEILING } from "./cameraTrack";
import { propertySlots, type SvgAnimationClip } from "./svgAnimation";
import type { CameraKeyframe, EnvironmentAsset, Keyframe, Scene, StageObject, StageObjectMotionClip } from "./types";
import { splitOrigin } from "../validateLayeredFilm";

/** Says which part of a recording or of a scene plays at which time of the film. */
export type Clock = ArtworkBeforeCut["clock"];
type Piece = Clock[number];
/** A motion that starts at a moment belongs to what follows it, one that ends there to what came before. */
type Side = "start" | "end";
/** Says where the times of a film went in an edit, in seconds. */
export interface TimeMap {
  /** Moves a time of the film before to the film after. */
  to: (sec: number, side: Side) => number;
  /** Whether that moment is still in the film. */
  plays: (sec: number) => boolean;
}

/** Times closer than this are the same moment: the Studio stores thousandths of a second. */
const SAME_SEC = 0.005;
/** Longest motion that keeps its own length when it moves, in seconds. A longer one keeps the word it ends on. */
const ACCENT_SEC = 0.6;
/** Room above the camera limits of the design check, for a move that has to be made faster. */
const CAMERA_MARGIN = 1.1;

/** Reads the clock of a film: where its voice plays, and where its scenes play for the time without a voice. */
export function clockOf(film: Film): Clock {
  const starts = computeShotStartTimes(film.shots);
  const scenes = film.shots.map((shot, i): Piece => ({
    // The halves of a split scene keep their place inside the scene they were split from.
    line: "scene", key: splitOrigin(shot.id), at: starts[i], length: getShotDuration(shot), from: shot.start ?? 0, speed: 1,
  }));
  if (film.production?.voice === "off") return scenes;
  const clips = (film.audioClips ?? []).filter(isVoiceoverClip);
  const voice = clips.map((clip): Piece => ({ line: "voice", key: clip.src, at: clip.position, length: clip.end - (clip.start ?? 0), from: (clip.start ?? 0) * (clip.speed ?? 1), speed: clip.speed ?? 1 }));
  if (clips.length === 0 && film.voiceover?.src) {
    const length = film.voiceover.durationSec || scenes.reduce((sum, scene) => sum + scene.length, 0);
    voice.push({ line: "voice", key: film.voiceover.src, at: 0, length, from: 0, speed: 1 });
  }
  return [...voice, ...scenes];
}

// Finds when the sound or scene that plays at a time in one film plays in the other; null when it is no longer there.
function find(line: Piece["line"], sec: number, before: Clock, after: Clock): number | null {
  const was = before.find((one) => one.line === line && sec > one.at && sec < one.at + one.length);
  if (!was) return null;
  const moment = was.from + (sec - was.at) * was.speed;
  const places = after.filter((one) => one.line === line && one.key === was.key && moment > one.from && moment < one.from + one.length * one.speed)
    .map((one) => one.at + (moment - one.from) / one.speed);
  return places.length === 0 ? null : places.reduce((a, b) => (Math.abs(b - sec) < Math.abs(a - sec) ? b : a));
}

/** One stretch of the film before that plays in one go after: it starts at `from` and ends at `to`. */
interface Stretch { start: number; end: number; from: number; to: number; line: Piece["line"] }

// Lists the stretches of a film that are still there after an edit, in playing order.
function stretches(before: Clock, after: Clock): Stretch[] {
  const edges = before.flatMap((was) => [was.at, was.at + was.length, ...after.filter((now) => now.line === was.line && now.key === was.key)
    .flatMap((now) => [now.from, now.from + now.length * now.speed]).map((moment) => was.at + (moment - was.from) / was.speed)
    .filter((sec) => sec > was.at && sec < was.at + was.length)]).sort((a, b) => a - b);
  const found = edges.slice(1).flatMap((end, i): Stretch[] => {
    const start = edges[i], length = end - start;
    if (length < SAME_SEC) return [];
    // A pause and the time after the voice have no words to follow, so there the scenes say where the time went.
    const [a, b] = [start + length / 4, end - length / 4];
    for (const line of ["voice", "scene"] as const) {
      const [x, y] = [find(line, a, before, after), find(line, b, before, after)];
      if (x !== null && y !== null) return [{ start, end, from: x - (y - x) / 2, to: y + (y - x) / 2, line }];
    }
    return [];
  });
  // Time without words stays between the words around it.
  found.forEach((one, i) => {
    if (one.line === "voice") return;
    const least = found.slice(0, i).reverse().find((other) => other.line === "voice")?.to ?? 0;
    const most = found.slice(i + 1).find((other) => other.line === "voice")?.from ?? Infinity;
    if (least > most) return;
    one.from = Math.min(most, Math.max(least, one.from));
    one.to = Math.min(most, Math.max(least, one.to));
  });
  return found;
}

/** Compares two clocks and says where every moment went, or null when nothing the artwork follows has moved. */
export function timeMap(before: Clock, after: Clock): TimeMap | null {
  const kept = stretches(before, after);
  const covered = (parts: Stretch[]) => parts.reduce((sum, one) => sum + one.end - one.start, 0);
  const whole = covered(kept) > covered(stretches(before, before)) - SAME_SEC;
  if (kept.length === 0 || (whole && kept.every((one) => Math.abs(one.from - one.start) < SAME_SEC && Math.abs(one.to - one.end) < SAME_SEC))) return null;
  const endAfter = Math.max(...after.map((one) => one.at + one.length));
  // Finds the kept stretch a moment belongs to.
  const around = (sec: number, side: Side) => kept.find((one) => (side === "start" ? sec >= one.start - SAME_SEC / 2 && sec < one.end - SAME_SEC / 2 : sec > one.start + SAME_SEC / 2 && sec <= one.end + SAME_SEC / 2));
  // Moves one time.
  const to = (sec: number, side: Side): number => {
    const inside = around(sec, side);
    if (inside) return inside.from + ((sec - inside.start) * (inside.to - inside.from)) / (inside.end - inside.start);
    // What was taken out falls together where the rest closes up; where a gap was left, it keeps its place in the gap.
    const last = kept.filter((one) => one.end <= sec + SAME_SEC / 2).pop(), next = kept.find((one) => one.start >= sec - SAME_SEC / 2);
    const from = last?.to ?? 0;
    return Math.min(from + sec - (last?.end ?? 0), Math.max(from, next?.from ?? endAfter));
  };
  return { to, plays: (sec) => around(sec, "start") !== undefined };
}

/** One object's motion while it is being placed. */
interface Placed { clip: SvgAnimationClip; start: number; length: number; stagger: number; targets: string[]; still: boolean; from: Map<string, number> }

// Places the motions of one object. An entrance keeps its length where there is room, never overlaps the next motion of the same part, and one that was undone inside the removed time is not shown at all.
function placeMotions(clips: readonly SvgAnimationClip[], frameAt: (frame: number, side: Side) => number, end: number, fps: number): SvgAnimationClip[] {
  const accent = Math.round(ACCENT_SEC * fps);
  const next = new Map<string, { start: number; motion: Placed }>();
  const placed = new Map<SvgAnimationClip, Placed>();
  // From the last motion to the first, so each one knows how much room the one after it leaves.
  for (const clip of [...clips].sort((a, b) => b.startFrame - a.startFrame)) {
    const start = Math.max(0, frameAt(clip.startFrame, "start")), stagger = clip.staggerFrames ?? 0;
    const spoken = frameAt(clip.startFrame + clip.durationFrames, "end") - start;
    const motion: Placed = { clip, start, stagger, length: clip.durationFrames <= accent ? clip.durationFrames : Math.max(accent, spoken), targets: [], still: false, from: new Map() };
    // A motion after the last frame is never seen: its part keeps the look it had before it.
    if (start >= end) Object.assign(motion, { start: end - 1, length: 1, stagger: 0, still: true });
    const slots = propertySlots(clip.property);
    const rooms: number[] = [];
    for (const target of clip.targets) {
      const after = slots.map((slot) => next.get(`${target} ${slot}`)).filter((one) => one !== undefined).sort((a, b) => a.start - b.start)[0];
      const room = Math.min(end, after?.start ?? end) - motion.start;
      if (room < 1) {
        if (after && after.motion.clip.property === clip.property) after.motion.from.set(target, clip.from);
        continue;
      }
      motion.targets.push(target);
      rooms.push(room);
    }
    const fit = Math.min(1, ...rooms.map((room, i) => room / (i * motion.stagger + motion.length)));
    if (fit < 1) {
      motion.stagger = Math.floor(motion.stagger * fit);
      motion.length = Math.max(1, Math.min(motion.length, ...rooms.map((room, i) => room - i * motion.stagger)));
    }
    motion.targets.forEach((target, i) => slots.forEach((slot) => next.set(`${target} ${slot}`, { start: motion.start + i * motion.stagger, motion })));
    placed.set(clip, motion);
  }
  return clips.flatMap((clip) => {
    const { start, length, stagger, targets, still, from } = placed.get(clip)!;
    const values = [...new Set(targets.map((target) => from.get(target) ?? clip.from))];
    return values.map((value, i) => ({
      ...clip,
      ...(i === 0 ? {} : { clipId: `${clip.clipId}-${i + 1}` }),
      targets: values.length === 1 ? targets : targets.filter((target) => (from.get(target) ?? clip.from) === value),
      from: value, to: still ? value : clip.to, startFrame: start, durationFrames: length,
      ...(clip.staggerFrames === undefined ? {} : { staggerFrames: stagger }),
    }));
  });
}

/** How to place one kind of key: when two show the same, how short the move between them may become, and what lies between them. */
interface KeyRule<K> { same: (a: K, b: K) => boolean; shortest: (a: K, b: K, frames: number) => number; between: (a: K, b: K, part: number) => K }

// Places the keys of a camera or of a track. A move takes its time, at most as fast as `shortest` allows, and the rest after it gives way, so the camera is back with the words as soon as it can.
function placeKeys<K extends { frame: number }>(keys: readonly K[], frameAt: (frame: number, side: Side) => number, end: number, rule: KeyRule<K>): K[] {
  const ordered = [...keys].sort((a, b) => a.frame - b.frame);
  const moves = (i: number) => i > 0 && !rule.same(ordered[i - 1], ordered[i]);
  const wanted = ordered.map((key, i) => frameAt(key.frame, moves(i) ? "end" : "start"));
  // Of the keys that fall together only the last counts, and the first when a rest ends there.
  const left = ordered.map((_, i) => i).filter((i) => {
    if (i === ordered.length - 1 || wanted[i + 1] > wanted[i]) return true;
    return i > 0 && wanted[i - 1] < wanted[i] && !moves(i);
  }).sort((a, b) => wanted[a] - wanted[b]);
  const placed: K[] = [];
  for (const i of left) {
    const key = ordered[i], last = placed[placed.length - 1] as K | undefined;
    if (!last) {
      placed.push({ ...key, frame: Math.min(end - 1, Math.max(0, wanted[i])) });
      continue;
    }
    if (last.frame >= end - 1) break;
    const rests = rule.same(last, key);
    const took = i > 0 ? key.frame - ordered[i - 1].frame : 1;
    const frame = Math.max(wanted[i], last.frame + (rests ? 0 : Math.max(1, rule.shortest(last, key, took))));
    if (frame >= end) {
      // The film ends during this move, so it goes as far as it gets without speeding up faster.
      placed.push({ ...rule.between(last, key, ((end - 1 - last.frame) / (frame - last.frame)) ** 2), frame: end - 1 });
      break;
    }
    if (frame === last.frame) placed.pop();
    placed.push({ ...key, frame });
  }
  return placed;
}

const mix = (a: number, b: number, part: number) => a + (b - a) * part;

// How the camera is placed: a move never gets faster than the design check allows, unless it was.
function cameraRule(scene: Scene): KeyRule<CameraKeyframe> {
  const turn = (key: CameraKeyframe) => key.rotation ?? 0;
  return {
    same: (a, b) => a.center.x === b.center.x && a.center.y === b.center.y && a.zoom === b.zoom && turn(a) === turn(b),
    shortest: (a, b, frames) => {
      if (a.easing || turn(a) !== turn(b)) return frames;
      const widths = Math.hypot(b.center.x - a.center.x, b.center.y - a.center.y) / scene.sceneSize.w;
      // A move between two rests is half as fast again in its middle as on average, and speeds up by six times its way over its time squared.
      const least = Math.max((widths / CAMERA_PAN_CEILING) * scene.fps, Math.sqrt((6 * widths) / CAMERA_PAN_ACCEL_CEILING) * scene.fps, (1.5 * Math.abs(Math.log(b.zoom / a.zoom))) / CAMERA_ZOOM_STEP_CEILING);
      return Math.min(frames, Math.ceil(least * CAMERA_MARGIN));
    },
    between: (a, b, part) => ({ ...b, center: { x: mix(a.center.x, b.center.x, part), y: mix(a.center.y, b.center.y, part) }, zoom: mix(a.zoom, b.zoom, part), ...(b.rotation === undefined ? {} : { rotation: mix(turn(a), b.rotation, part) }) }),
  };
}

// How a track of one object is placed: a quick change keeps its length.
const trackRule = (fps: number): KeyRule<Keyframe> => ({
  same: (a, b) => a.value === b.value,
  shortest: (_a, _b, frames) => Math.min(frames, Math.round(ACCENT_SEC * fps)),
  between: (a, b, part) => ({ ...b, value: mix(a.value, b.value, part) }),
});

/** One 3D object's motion while it is being placed. */
interface PlacedStageMotion { clip: StageObjectMotionClip; start: number; length: number; still: boolean; from: number; dropped: boolean }

// Places the motion clips of one 3D stage object with the same rule as SVG motions: an accent keeps its length
// where there is room, two clips on the same property never overlap, a motion past the end stays still inside
// the film, and one undone inside a removed stretch collapses into the motion after it.
function placeStageObjectMotions(
  clips: readonly StageObjectMotionClip[],
  frameAt: (frame: number, side: Side) => number,
  end: number,
  fps: number,
): StageObjectMotionClip[] {
  const accent = Math.round(ACCENT_SEC * fps);
  const nextByProperty = new Map<StageObjectMotionClip["property"], PlacedStageMotion>();
  const placed = new Map<StageObjectMotionClip, PlacedStageMotion>();
  for (const clip of [...clips].sort((a, b) => b.startFrame - a.startFrame)) {
    const start = Math.max(0, frameAt(clip.startFrame, "start"));
    const spoken = frameAt(clip.startFrame + clip.durationFrames, "end") - start;
    const motion: PlacedStageMotion = {
      clip,
      start,
      length: clip.durationFrames <= accent ? clip.durationFrames : Math.max(accent, spoken),
      still: false,
      from: clip.from,
      dropped: false,
    };
    if (start >= end) Object.assign(motion, { start: end - 1, length: 1, still: true });
    const after = nextByProperty.get(clip.property);
    const room = Math.min(end, after?.start ?? end) - motion.start;
    if (room < 1) {
      if (after) after.from = clip.from;
      motion.dropped = true;
    } else {
      motion.length = Math.max(1, Math.min(motion.length, room));
      nextByProperty.set(clip.property, motion);
    }
    placed.set(clip, motion);
  }
  return clips.flatMap((clip) => {
    const motion = placed.get(clip)!;
    if (motion.dropped) return [];
    return [{
      ...clip,
      from: motion.from,
      to: motion.still ? motion.from : clip.to,
      startFrame: motion.start,
      durationFrames: motion.length,
    }];
  });
}

/** Moves the artwork, the camera, 3D stage objects and the treatments of a scene to new times. `end` is the length of the film after, in frames. */
function placeScene(scene: Scene, map: TimeMap, end: number): Scene {
  const frameAt = (frame: number, side: Side) => Math.min(end, Math.round(map.to(frame / scene.fps, side) * scene.fps));
  const asset = (one: EnvironmentAsset): EnvironmentAsset => ({
    ...one,
    ...(one.tracks ? { tracks: one.tracks.map((track) => ({ ...track, keyframes: placeKeys(track.keyframes, frameAt, end, trackRule(scene.fps)) })) } : {}),
    ...(one.animation ? { animation: { ...one.animation, clips: placeMotions(one.animation.clips, frameAt, end, scene.fps) } } : {}),
  });
  const stageObject = (obj: StageObject): StageObject => ({
    ...obj,
    ...(obj.motion ? { motion: placeStageObjectMotions(obj.motion, frameAt, end, scene.fps) } : {}),
  });
  let free = 0;
  const treatments = scene.treatments?.map((span) => ({ ...span, startFrame: frameAt(span.startFrame, "start"), endFrame: frameAt(span.endFrame, "end") }))
    .sort((a, b) => a.startFrame - b.startFrame)
    .flatMap((span) => {
      const startFrame = Math.max(free, span.startFrame);
      if (span.endFrame <= startFrame) return [];
      free = span.endFrame;
      return [{ ...span, startFrame }];
    });
  return {
    ...scene,
    durationFrames: end,
    audioDurationMs: Math.round((end / scene.fps) * 1000),
    ...(scene.camera ? { camera: { ...scene.camera, keyframes: placeKeys(scene.camera.keyframes, frameAt, end, cameraRule(scene)) } } : {}),
    ...(treatments ? { treatments } : {}),
    ...(scene.stageObjects ? { stageObjects: scene.stageObjects.map(stageObject) } : {}),
    background: asset(scene.background),
    props: scene.props.map(asset),
  };
}

/** Compares two values as a file holds them, whatever the order of their fields. `room` says how far apart the numbers of a field may be. */
export function sameValue(a: unknown, b: unknown, room?: (field: string) => number, field = ""): boolean {
  if (Object.is(a, b)) return true;
  if (room && typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= room(field);
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a, b] as Array<Record<string, unknown>>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((key) => sameValue(x[key], y[key], room, key));
}

/** Moves the moments a design left without a sound; one that was cut out goes with its picture. */
export function placeQuiet(quiet: ArtworkBeforeCut["quiet"], map: TimeMap): ArtworkBeforeCut["quiet"] {
  return quiet?.filter((one) => map.plays(one.timeSec)).map((one) => ({ ...one, timeSec: Number(map.to(one.timeSec, "start").toFixed(3)) }));
}

/** Whether captions have times of their own; any others are worked out from the scenes. */
export const hasOwnTimes = (captions: string | undefined): captions is string => captions?.includes("-->") === true;

// Moves captions with times of their own: words that were cut out go, and a line that a pause falls into is shown in two parts.
function placeCaptions(vtt: string, map: TimeMap): string {
  return cuesToVtt(parseVtt(vtt).flatMap((cue) => {
    const words = cue.text.split(/\s+/), each = (cue.endSec - cue.startSec) / words.length;
    const parts: VttCue[] = [];
    words.forEach((text, i) => {
      const from = cue.startSec + i * each;
      if (!map.plays(from + each / 2)) return;
      const startSec = map.to(from, "start"), endSec = map.to(from + each, "end"), last = parts[parts.length - 1] as VttCue | undefined;
      if (last && Math.abs(startSec - last.endSec) < 0.05) Object.assign(last, { endSec, text: `${last.text} ${text}` });
      else parts.push({ startSec, endSec, text });
    });
    return parts;
  }));
}

/** Puts uncut artwork and captions into a film whose clock differs from the one they were timed to, and keeps the uncut ones beside them. */
export function withPlacedArtwork(film: Film, uncut: ArtworkBeforeCut): Film {
  const { artworkBeforeCut: _old, ...rest } = film;
  const map = timeMap(uncut.clock, clockOf(film));
  const quiet = map ? placeQuiet(uncut.quiet, map) : uncut.quiet;
  const captions = map && uncut.captions !== undefined ? placeCaptions(uncut.captions, map) : uncut.captions;
  const beside = { ...rest, ...(rest.soundtrack && quiet ? { soundtrack: { ...rest.soundtrack, quiet } } : {}), ...(captions === undefined ? {} : { captions }) };
  if (!map) return { ...beside, ...(uncut.scene ? { scene: uncut.scene } : {}) };
  const end = Math.max(1, ...buildTimeline(film).map((shot) => shot.to));
  return { ...beside, ...(uncut.scene ? { scene: placeScene(uncut.scene, map, end) } : {}), artworkBeforeCut: uncut };
}

/** Returns the artwork of a film as it was before its cuts, or null when it was never moved or somebody changed it since: then the artwork stands as it is. Captions somebody changed since are left out. */
export function uncutArtwork(film: Film): ArtworkBeforeCut | null {
  const uncut = film.artworkBeforeCut;
  if (!uncut || !uncut.scene !== !film.scene) return null;
  const placed = withPlacedArtwork(film, uncut);
  if (!sameValue(placed.scene, film.scene)) return null;
  if (placed.captions === film.captions) return uncut;
  const { captions: _changed, ...others } = uncut;
  return others;
}

/** Lets the artwork, and captions with times of their own, follow an edit of the timeline. A film whose times did not change is returned untouched. */
export function followCut(before: Film, after: Film): Film {
  const captions = hasOwnTimes(before.captions) && after.captions === before.captions ? before.captions : undefined;
  if (!before.scene && captions === undefined) return after;
  const [was, now] = [clockOf(before), clockOf(after)], map = timeMap(was, now);
  // Looked at from both sides: time that was put back is only missing from the film before.
  if (!map && !timeMap(now, was)) return after;
  const uncut = uncutArtwork(before) ?? {
    ...(before.scene ? { scene: before.scene } : {}), ...(captions === undefined ? {} : { captions }), ...(before.soundtrack?.quiet ? { quiet: before.soundtrack.quiet } : {}), clock: was,
  };
  const placed = withPlacedArtwork(after, uncut);
  return captions !== undefined && uncut.captions === undefined && map ? { ...placed, captions: placeCaptions(captions, map) } : placed;
}
