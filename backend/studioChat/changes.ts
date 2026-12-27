/**
 * File Description: Says what a chat message changed, by comparing the film before it with the film on disk now. The panel shows this and never the agent's own claim, so "changed" always means the change is in the film.
 * Inputs and outputs: the film before and after, and the drawings that differ -> what changed in plain words and where in the film to look, or null when nothing did.
 * Used by: backend/studioChat/chat.ts, backend/studioChat/chat.test.ts.
 */

import { isDeepStrictEqual } from "node:util";
import { parseFilm, type Film, type Soundtrack } from "../../src/dl/schema";
import { buildTimeline } from "../../src/dl/camera";
import { effectDuckGain, isLibrarySource, soundtrackItem } from "../../src/dl/audio/sectionMixer";
import { buildVoiceTimeline } from "../../src/dl/audio/voiceActivity";
import { DERIVED_MIX_FIELDS, DERIVED_SOUND_FIELDS } from "../filmEdits";
import type { ChatChange } from "./types";

/** A stretch of the film in frames. */
interface Span {
  from: number;
  to: number;
}

/** A film part that is not a scene, and what the owner calls it. */
const PART_NAMES: Array<[key: keyof Film, name: string]> = [
  ["soundtrack", "The music and sounds"],
  ["music", "The music and sounds"],
  ["audioClips", "The music and sounds"],
  ["sfx", "The music and sounds"],
  ["voiceover", "The voice"],
  ["accent", "The colours"],
  ["theme", "The colours"],
  ["captions", "The captions"],
  ["captionPlacement", "The captions"],
  ["title", "The title"],
  ["endCard", "The end card"],
];

type SceneProp = NonNullable<Film["scene"]>["props"][number];

// The members of one list that the other does not hold, by value.
function onlyIn<T>(mine: readonly T[], theirs: readonly T[]): T[] {
  const known = new Set(theirs.map((one) => JSON.stringify(one)));
  return mine.filter((one) => !known.has(JSON.stringify(one)));
}

// The stretches of the film in which the pictures of a scene film differ.
function sceneSpans(before: Film["scene"], after: Film["scene"], drawings: string[], end: number): Span[] {
  if (!after || !before) return isDeepStrictEqual(before, after) && drawings.length === 0 ? [] : [{ from: 0, to: end }];
  const spans: Span[] = [];
  const props = (scene: NonNullable<Film["scene"]>) => new Map<string, SceneProp>([...scene.props, ...(scene.actors as SceneProp[])].map((prop) => [prop.assetId, prop]));
  const [old, now] = [props(before), props(after)];
  for (const id of new Set([...old.keys(), ...now.keys()])) {
    const [a, b] = [old.get(id), now.get(id)];
    const clips = (prop: SceneProp | undefined) => prop?.animation?.clips ?? [];
    for (const clip of [...onlyIn(clips(b), clips(a)), ...onlyIn(clips(a), clips(b))]) spans.push({ from: clip.startFrame, to: clip.startFrame + clip.durationFrames });
    const still = (prop: SceneProp | undefined) => prop && { ...prop, animation: undefined };
    const redrawn = drawings.some((name) => b?.svgSource?.endsWith(`/${name}`));
    if (redrawn || !isDeepStrictEqual(still(a), still(b))) {
      const frames = clips(b).flatMap((clip) => [clip.startFrame, clip.startFrame + clip.durationFrames]);
      spans.push(frames.length ? { from: Math.min(...frames), to: Math.max(...frames) } : { from: 0, to: end });
    }
  }
  const [cameraOld, cameraNow] = [before.camera?.keyframes ?? [], after.camera?.keyframes ?? []];
  for (const pose of [...onlyIn(cameraNow, cameraOld), ...onlyIn(cameraOld, cameraNow)]) spans.push({ from: pose.frame, to: pose.frame + 1 });
  const ground = after.background && "svgSource" in after.background ? after.background.svgSource : undefined;
  if (!isDeepStrictEqual(before.background, after.background) || drawings.some((name) => ground?.endsWith(`/${name}`))) spans.push({ from: 0, to: end });
  return spans;
}

// Names scenes the way the timeline counts them: "Scene 3", "Scenes 3 to 5", "Scenes 3 and 8", "The whole film".
function nameScenes(numbers: number[], total: number): string {
  if (numbers.length === total && total > 1) return "The whole film";
  if (numbers.length === 1) return `Scene ${numbers[0]}`;
  const last = numbers[numbers.length - 1];
  if (last - numbers[0] === numbers.length - 1) return `Scenes ${numbers[0]} to ${last}`;
  if (numbers.length > 4) return `${numbers.length} scenes, from ${numbers[0]} to ${last}`;
  return `Scenes ${numbers.slice(0, -1).join(", ")} and ${last}`;
}

// The film with its defaults filled in, as every write stores it, with undefined keys dropped so absent and undefined compare equal.
function withDefaults(film: Film): Film {
  let filled: Film;
  try {
    filled = parseFilm(film);
  } catch {
    filled = film; // An older film that no longer passes the check is compared as it is.
  }
  return JSON.parse(JSON.stringify(filled)) as Film;
}

// The scenes with their place told by the gap before them. A cut writes each scene's place out, and shortening one scene moves all later ones; neither is a change of those scenes.
function withoutPlaces(shots: Film["shots"]): Film["shots"] {
  let reached = 0;
  return shots.map((shot) => {
    const at = shot.position ?? reached;
    const gap = Math.round((at - reached) * 1000) / 1000;
    reached = at + shot.dur;
    return { ...shot, position: gap, startSec: undefined, start: shot.start ?? 0, end: shot.end ?? shot.dur };
  });
}

// How far the transition sounds step back under the voice, or undefined when none plays while somebody speaks, so nobody hears the setting. A film without the setting follows the music (effectDuckGain).
function heardTransitionDuck(film: Film, { sfx, speech, mix }: Soundtrack): number | undefined {
  // The end card may be spoken too, some time after the last scene.
  const scenesEnd = Math.max(0, ...buildTimeline(film, film.voiceover?.durationSec).map(({ to }) => to)) / film.fps;
  const voice = buildVoiceTimeline(film.endCardVoice ? [...speech, { startSec: scenesEnd, endSec: scenesEnd + 60 }] : speech);
  const stepsBack = { ...mix, transitionDuckDb: -1 };
  const heard = sfx.some((effect) => {
    if (!isLibrarySource(effect)) return false;
    try {
      const frames = Math.ceil(soundtrackItem(effect.item, effect.sha256).durationSec * film.fps);
      return Array.from({ length: frames }, (_, i) => effect.timeSec + i / film.fps).some((sec) => effectDuckGain(effect, sec, voice, stepsBack) < 1);
    } catch {
      return true; // A sound the library no longer has cannot be judged, so the setting counts.
    }
  });
  return heard ? mix.transitionDuckDb ?? mix.duckDb : undefined;
}

// A film without the measurements and rules AIDeos writes itself (shared with filmEdits.ts): they are not a change anyone made.
function withoutMeasurements(film: Film): Film {
  if (!film.soundtrack) return film;
  const soundtrack = { ...film.soundtrack };
  for (const key of DERIVED_SOUND_FIELDS) delete soundtrack[key];
  if (soundtrack.mix) {
    const mix = { ...soundtrack.mix };
    for (const key of DERIVED_MIX_FIELDS) delete mix[key];
    mix.transitionDuckDb = heardTransitionDuck(film, film.soundtrack);
    soundtrack.mix = mix;
  }
  // Labels that say what a piece of music or a sound belongs to, and who placed it, are not heard; a build writes them anew.
  const sections = soundtrack.sections.map(({ sourceChannels: _channels, role: _role, ...section }) => section);
  const sfx = soundtrack.sfx.map(({ event: _event, generated: _generated, ...effect }) => effect);
  return { ...film, soundtrack: { ...soundtrack, sections, sfx, defaultScore: undefined } as Film["soundtrack"], design: undefined };
}

/**
 * The stretches that changed, each scene, clip and drawing on its own, in seconds of the film before. What cannot be placed is
 * left out: a colour or the music has no moment, and once scenes play at other times a clip that only moved may just have followed.
 */
function changedStretches(before: Film, after: Film, drawings: string[]): NonNullable<ChatChange["stretches"]> {
  const [was, is] = [before, after].map((film) => buildTimeline(film, film.voiceover?.durationSec));
  const times = (timeline: typeof was) => timeline.map(({ shot, from, to }) => [shot.id, from, to]);
  const sameTimes = isDeepStrictEqual(times(was), times(is));
  const spans: Span[] = [];
  const scenesNow = new Map(withoutPlaces(after.shots).map((shot) => [shot.id, shot]));
  withoutPlaces(before.shots).forEach((shot, i) => { if (!isDeepStrictEqual(shot, scenesNow.get(shot.id))) spans.push(was[i]); });

  // Adds the clips of one list that are not in the other film as they were.
  const compare = <T extends object>(old: readonly T[], now: readonly T[], place: keyof T, span: (clip: T) => Span) => {
    const bare = (clips: readonly T[]) => clips.map((clip) => (sameTimes ? clip : { ...clip, [place]: 0 }));
    const [a, b] = [bare(old), bare(now)];
    old.forEach((clip, i) => { if (onlyIn([a[i]], b).length) spans.push(span(clip)); });
    if (sameTimes) now.forEach((clip, i) => { if (onlyIn([b[i]], a).length) spans.push(span(clip)); });
  };
  const inFrames = (from: number, sec: number): Span => ({ from: from * before.fps, to: (from + sec) * before.fps });
  compare(before.overlayClips ?? [], after.overlayClips ?? [], "position", ({ position, start, end }) => inFrames(position, end - start));
  compare(before.videoClips ?? [], after.videoClips ?? [], "position", ({ position, start, end, speed }) => inFrames(position, (end - start) / (speed ?? 1)));

  const now = new Map((after.scene?.props ?? []).map((prop) => [prop.assetId, prop]));
  for (const prop of before.scene?.props ?? []) {
    const next = now.get(prop.assetId), clips = prop.animation?.clips ?? [];
    compare(clips, next?.animation?.clips ?? [], "startFrame", ({ startFrame, durationFrames }) => ({ from: startFrame, to: startFrame + durationFrames }));
    const redrawn = drawings.some((name) => prop.svgSource?.endsWith(`/${name}`)) || !next || !isDeepStrictEqual({ ...prop, animation: undefined }, { ...next, animation: undefined });
    // Another look of a drawing shows in every scene it moves in.
    if (redrawn) spans.push(...was.filter(({ from, to }) => clips.some(({ startFrame, durationFrames }) => startFrame < to && startFrame + durationFrames > from)));
  }
  const [camOld, camNow] = [before.scene?.camera?.keyframes ?? [], after.scene?.camera?.keyframes ?? []];
  for (const pose of [...onlyIn(camNow, camOld), ...onlyIn(camOld, camNow)]) {
    spans.push(...was.filter(({ from, to }) => pose.frame >= from && pose.frame < to));
  }
  if (!isDeepStrictEqual(before.scene?.background, after.scene?.background) && was.length) {
    spans.push({ from: was[0].from, to: was[was.length - 1].to });
  }
  return spans.map(({ from, to }) => ({ fromSec: from / before.fps, toSec: to / before.fps }));
}

/** What differs between two versions of a film in plain words, or null when they are the same film. */
export function describeChange(earlier: Film, later: Film, drawings: string[]): Omit<ChatChange, "afterRev"> | null {
  const [before, after] = [withoutMeasurements(withDefaults(earlier)), withoutMeasurements(withDefaults(later))];
  const [scenesBefore, scenesNow] = [withoutPlaces(before.shots), withoutPlaces(after.shots)];
  const timeline = buildTimeline(after, after.voiceover?.durationSec);
  const end = timeline.length ? Math.max(...timeline.map((shot) => shot.to)) : 0;
  const spans = sceneSpans(before.scene, after.scene, drawings, end);
  const old = new Map(scenesBefore.map((shot) => [shot.id, shot]));
  const touched = timeline.flatMap((timed, index) => {
    const moved = !isDeepStrictEqual(old.get(timed.shot.id), scenesNow[index]);
    return moved || spans.some((span) => span.from < timed.to && span.to > timed.from) ? [index] : [];
  });
  const removed = before.shots.filter((shot) => !after.shots.some((one) => one.id === shot.id)).length;
  const parts = [...new Set(PART_NAMES.filter(([key]) => !isDeepStrictEqual(before[key], after[key])).map(([, name]) => name))];
  const clips = !isDeepStrictEqual(before.videoClips, after.videoClips) || !isDeepStrictEqual(before.layers, after.layers) || !isDeepStrictEqual(before.overlayClips, after.overlayClips);
  const titles = [
    ...(touched.length ? [nameScenes(touched.map((index) => index + 1), timeline.length)] : []),
    ...(removed ? [`${removed} ${removed === 1 ? "scene" : "scenes"} taken out`] : []),
    ...parts,
  ];
  if (!isDeepStrictEqual(before.overlayClips, after.overlayClips)) titles.unshift("The titles over the film");
  if (titles.length === 0 && (clips || spans.length > 0)) titles.push("The timeline");
  if (titles.length === 0) return isDeepStrictEqual(JSON.parse(JSON.stringify(before)), JSON.parse(JSON.stringify(after))) ? null : { title: "The film", fromSec: 0, toSec: end / after.fps };
  const stretches = changedStretches(before, after, drawings);
  const [first, last] = touched.length ? [timeline[touched[0]], timeline[touched[touched.length - 1]]] : [null, null];
  // Titles and other clips changed in no scene: the way there leads to them, not to the start of the film.
  const span = !first && clips && stretches.length ? { fromSec: Math.min(...stretches.map(({ fromSec }) => fromSec)), toSec: Math.max(...stretches.map(({ toSec }) => toSec)) } : null;
  return {
    title: titles.map((title, index) => (index === 0 ? title : title.charAt(0).toLowerCase() + title.slice(1))).join(", "),
    fromSec: span?.fromSec ?? (first?.from ?? 0) / after.fps,
    toSec: span?.toSec ?? (last?.to ?? end) / after.fps,
    stretches,
  };
}
