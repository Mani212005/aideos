/**
 * File Description: Says what a chat message changed, by comparing the film before it with the film on disk now. The panel shows this and never the agent's own claim, so "changed" always means the change is in the film.
 * Inputs and outputs: the film before and after, with their drawings -> what changed in plain words and where in the film to look, or null when nothing did.
 * Used by: backend/studioChat/chat.ts, backend/studioChat/chat.test.ts.
 */

import { parseFilm, type Film, type Soundtrack } from "../../src/dl/schema";
import { buildTimeline } from "../../src/dl/camera";
import { effectDuckGain, isLibrarySource, soundtrackItem } from "../../src/dl/audio/sectionMixer";
import { buildVoiceTimeline } from "../../src/dl/audio/voiceActivity";
import { parseVtt } from "../../src/dl/captionsParser";
import { clockOf, hasOwnTimes, sameValue, timeMap } from "../../src/dl/scene/followCut";
import { splitOrigin } from "../../src/dl/validateLayeredFilm";
import { DERIVED_MIX_FIELDS, DERIVED_SOUND_FIELDS } from "../filmEdits";
import { changedPictures, redrawn, type Drawings, type Span } from "./pictureChange";
import type { ChatChange } from "./types";

type AudioClips = NonNullable<Film["audioClips"]>;
/** Whether a sound clip plays the voice. */
const isVoice = ({ channel }: AudioClips[number]) => (channel ?? "voiceover") === "voiceover";

/** Fields that only say when something plays. */
const TIMES = new Set(["timeSec", "startSec", "endSec", "position", "speech", "quiet", "from", "to"]);
/** Fields that hold seconds. */
const SECONDS = new Set([...TIMES, "start", "end", "dur"]);

// Whether two values are the same to somebody who watches: every edit rounds the times anew, by less than half a picture.
const same = (a: unknown, b: unknown): boolean => sameValue(a, b, (field) => (SECONDS.has(field) ? 0.01 : 1e-6));

// What the voice plays of its recording: a split where it goes straight on is no change. A film without voice clips plays all of it.
function spoken({ audioClips, voiceover }: Film): object[] {
  const clips = audioClips?.filter(isVoice).map(({ id: _id, channel: _channel, ...clip }) => clip) ?? [];
  if (clips.length === 0) return voiceover ? [{ src: voiceover.src, position: 0, start: 0, end: voiceover.durationSec, volume: 1, speed: 1 }] : [];
  return clips.reduce<typeof clips>((joined, clip) => {
    const last = joined[joined.length - 1];
    if (last && same({ ...last, position: 0, start: last.end, end: 0 }, { ...clip, position: 0, end: 0 })) joined[joined.length - 1] = { ...last, end: clip.end };
    else joined.push(clip);
    return joined;
  }, []);
}

const SOUNDS = "The music and sounds";
const soundsOf = (film: Film): unknown[] => [film.soundtrack, film.music, film.sfx, film.audioClips?.filter((clip) => !isVoice(clip)) ?? []];
/** What of a film is not a scene: what the owner calls it, and what it is made of. */
const PARTS: Array<[name: string, of: (film: Film) => unknown[]]> = [
  [SOUNDS, soundsOf],
  ["The voice", (film) => [film.voiceover, spoken(film)]],
  ["The colours", (film) => [film.accent, film.theme]],
  ["The captions", (film) => [film.captions, film.captionSize, film.captionPlacement]],
  ["The title", (film) => [film.title]],
  ["The end card", (film) => [film.endCard]],
];

// The members of one list that the other does not hold, by value.
function onlyIn<T>(mine: readonly T[], theirs: readonly T[]): T[] {
  return mine.filter((one) => !theirs.some((other) => same(one, other)));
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
    const gap = Math.abs(at - reached) < 0.005 ? 0 : at - reached; // Each edit rounds the places anew.
    reached = at + shot.dur;
    return { ...shot, position: gap, startSec: undefined, start: shot.start ?? 0, end: shot.end ?? shot.dur };
  });
}

// How long a sound effect lasts; one the library no longer has counts as a second.
function effectSec(effect: Soundtrack["sfx"][number]): number {
  try {
    return isLibrarySource(effect) ? soundtrackItem(effect.item, effect.sha256).durationSec : 1;
  } catch {
    return 1;
  }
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

// A part of the film as it is heard or read. Where the scenes and the voice play at other times, what only moved along with them is the same.
function partAs(value: unknown, moved: boolean): unknown {
  return JSON.parse(JSON.stringify(value, (key, one: unknown) => {
    if (!moved) return one;
    if (typeof one === "string" && hasOwnTimes(one)) return parseVtt(one).map(({ text }) => text).join(" ");
    return TIMES.has(key) ? undefined : one;
  }));
}

// What a scene shows and says, without its timing.
const inScene = (shot: Film["shots"][number]) => ({ ...shot, id: undefined, dur: undefined, position: undefined, start: undefined, end: undefined });

/**
 * The stretches that changed, each scene, clip and picture on its own, in seconds of the film before. What cannot be placed is
 * left out: a colour or the music has no moment, and once scenes play at other times a clip that only moved may just have followed.
 */
function changedStretches(before: Film, after: Film, pictures: Span[]): NonNullable<ChatChange["stretches"]> {
  const [was, is] = [before, after].map((film) => buildTimeline(film, film.voiceover?.durationSec));
  const times = (timeline: typeof was) => timeline.map(({ shot, from, to }) => [shot.id, from, to]);
  const sameTimes = same(times(was), times(is));
  const spans: Span[] = [];
  const scenesNow = new Map(withoutPlaces(after.shots).map((shot) => [shot.id, shot]));
  withoutPlaces(before.shots).forEach((shot, i) => { if (!same(shot, scenesNow.get(shot.id))) spans.push(was[i]); });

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
  compare(before.soundtrack?.sfx ?? [], after.soundtrack?.sfx ?? [], "timeSec", (effect) => inFrames(effect.timeSec, effectSec(effect)));

  const back = timeMap(clockOf(after), clockOf(before));
  const inBefore = (frame: number, side: "start" | "end") => (back ? back.to(frame / after.fps, side) : frame / after.fps) * before.fps;
  spans.push(...pictures.map(({ from, to }) => ({ from: inBefore(from, "start"), to: inBefore(to, "end") })));
  return spans.map(({ from, to }) => ({ fromSec: from / before.fps, toSec: to / before.fps }));
}

/** What differs between two versions of a film in plain words, or null when they are the same film. */
export function describeChange(earlier: Film, later: Film, drawings: readonly [Drawings, Drawings] = [new Map(), new Map()]): Omit<ChatChange, "afterRev"> | null {
  const [before, after] = [withoutMeasurements(withDefaults(earlier)), withoutMeasurements(withDefaults(later))];
  const [scenesBefore, scenesNow] = [withoutPlaces(before.shots), withoutPlaces(after.shots)];
  const timeline = buildTimeline(after, after.voiceover?.durationSec);
  const end = timeline.length ? Math.max(...timeline.map((shot) => shot.to)) : 0;
  const pictures = changedPictures(before, after, drawings);
  const touched: number[] = [], retimed: number[] = [];
  timeline.forEach(({ shot, from, to }, index) => {
    const now = scenesNow[index], was = scenesBefore.find(({ id }) => id === shot.id) ?? scenesBefore.find(({ id }) => splitOrigin(id) === splitOrigin(shot.id));
    if (!was || !same(inScene(was), inScene(now)) || pictures.some((span) => span.from < to && span.to > from)) touched.push(index);
    else if (!same({ ...was, id: "" }, { ...now, id: "" })) retimed.push(index);
  });
  const removed = before.shots.filter(({ id }) => !after.shots.some((one) => splitOrigin(one.id) === splitOrigin(id))).length;
  const moved = timeMap(clockOf(before), clockOf(after)) !== null;
  const parts = PARTS.filter(([, of]) => !same(partAs(of(before), moved), partAs(of(after), moved))).map(([name]) => name);
  const clips = !same(before.videoClips, after.videoClips) || !same(before.layers, after.layers) || !same(before.overlayClips, after.overlayClips);
  const titles = [
    ...(touched.length ? [nameScenes(touched.map((index) => index + 1), timeline.length)] : []),
    ...(retimed.length ? [`${nameScenes(retimed.map((index) => index + 1), timeline.length)}: ${retimed.length === 1 || retimed.length === timeline.length ? "its" : "their"} timing`] : []),
    ...(removed ? [`${removed} ${removed === 1 ? "scene" : "scenes"} taken out`] : []),
    ...parts,
  ];
  if (!same(before.overlayClips, after.overlayClips)) titles.unshift("The titles over the film");
  if (titles.length === 0 && (clips || pictures.length > 0)) titles.push("The timeline");
  if (titles.length === 0 && redrawn(drawings).some((name) => after.scene?.props.some(({ svgSource }) => svgSource?.endsWith(`/${name}`)))) titles.push("A drawing");
  if (titles.length === 0) return same(partAs({ ...before, shots: scenesBefore }, false), partAs({ ...after, shots: scenesNow }, false)) ? null : { title: "The film", fromSec: 0, toSec: end / after.fps };
  const stretches = changedStretches(before, after, pictures);
  const shown = [...touched, ...retimed].sort((a, b) => a - b);
  const [first, last] = shown.length ? [timeline[shown[0]], timeline[shown[shown.length - 1]]] : [null, null];
  // Titles, other clips and single sounds changed in no scene: the way there leads to them, not to the start of the film.
  const withoutEffects = (film: Film) => partAs(soundsOf({ ...film, soundtrack: film.soundtrack && { ...film.soundtrack, sfx: [] } }), moved);
  const onlyEffects = parts.length === 1 && parts[0] === SOUNDS && same(withoutEffects(before), withoutEffects(after));
  const span = !first && (clips || onlyEffects) && stretches.length ? { fromSec: Math.min(...stretches.map(({ fromSec }) => fromSec)), toSec: Math.max(...stretches.map(({ toSec }) => toSec)) } : null;
  return {
    title: titles.map((title, index) => (index === 0 ? title : title.charAt(0).toLowerCase() + title.slice(1))).join(", "),
    fromSec: span?.fromSec ?? (first?.from ?? 0) / after.fps,
    toSec: span?.toSec ?? (last?.to ?? end) / after.fps,
    stretches,
  };
}
