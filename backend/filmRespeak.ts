/**
 * File Description: Moves a film along when some of its spoken words were spoken again and the rest of the narration stayed as it was: the scene of those words gets longer or shorter, everything after it shifts by the difference, and every time and edit the owner chose stays. Nothing is worked out anew, unlike retimeFilm, which times all scenes to a narration.
 * Inputs and outputs: a film, the words and length of its narration before and after, and the changed lines -> the same film timed to the new words.
 * Used by: backend/spokenLine.ts.
 */

import { buildTimeline, MIN_SHOT_FRAMES } from "../src/dl/camera";
import { captionWordsToVtt, parseVtt } from "../src/dl/captionsParser";
import type { Film } from "../src/dl/schema";
import { placeClips } from "./beatTiming/apply";
import { withoutBeatTiming } from "./beatTiming/record";
import type { TimedWord } from "./pcm";

/** A narration's words and its length. */
export interface SpokenTrack {
  words: readonly TimedWord[];
  totalSec: number;
}

/** What was spoken again. */
export interface Respoken {
  before: SpokenTrack;
  after: SpokenTrack;
  /** The lines whose words changed, as they were and as they are now. */
  lines: ReadonlyArray<{ before: string; after: string }>;
  /** Names the new state of the voice file, so nothing plays the old one from memory. */
  version: string;
}

/** The film cannot follow the new words; the message is meant for the owner. */
export class RespeakError extends Error {}

/** Times closer than this are the same moment: words are stored to a thousandth of a second. */
const SAME_SEC = 0.003;

const textOf = (word: TimedWord): string => word.punctuated_word ?? word.word;
const round3 = (sec: number): number => Math.round(sec * 1000) / 1000;
/** Text with single spaces, to compare a line with a scene's words. */
const plain = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Where the narration changed, and where each of its moments is now. */
interface Change {
  /** The changed words: from this index, up to the end index before and after. */
  first: number;
  endBefore: number;
  endAfter: number;
  /** From the first changed word to the last one, in the old and the new narration. */
  old: { from: number; to: number };
  now: { from: number; to: number };
  /** The new time of a time in the old narration. */
  at: (sec: number) => number;
}

// Pairs the words that two versions of a line share, in order.
function sharedWords(a: readonly TimedWord[], b: readonly TimedWord[]): Array<[number, number]> {
  const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) common[i][j] = textOf(a[i]) === textOf(b[j]) ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (textOf(a[i]) === textOf(b[j])) pairs.push([i++, j++]);
    else if (common[i + 1][j] >= common[i][j + 1]) i += 1;
    else j += 1;
  }
  return pairs;
}

// Finds the words that changed, and follows every other moment: the same before them, shifted after them, and on the same words in between.
function changeOf(before: SpokenTrack, after: SpokenTrack): Change | null {
  const [a, b] = [before.words, after.words];
  if (a.length === 0 || b.length === 0) throw new RespeakError("The words of this film are not timed, so the film cannot follow a new line.");
  const shift = round3(b[b.length - 1].end - a[a.length - 1].end);
  const near = (x: number, y: number) => Math.abs(x - y) < SAME_SEC;
  const same = (i: number, j: number, by: number) => textOf(a[i]) === textOf(b[j]) && near(a[i].start + by, b[j].start) && near(a[i].end + by, b[j].end);
  const most = Math.min(a.length, b.length);
  let head = 0, tail = 0;
  while (head < most && same(head, head, 0)) head += 1;
  while (tail < most - head && same(a.length - 1 - tail, b.length - 1 - tail, shift)) tail += 1;
  if (head === a.length && head === b.length) return null;
  const endBefore = a.length - tail, endAfter = b.length - tail;
  const old = { from: a[head]?.start ?? before.totalSec, to: a[endBefore - 1]?.end ?? 0 };
  const now = { from: b[head]?.start ?? after.totalSec, to: b[endAfter - 1]?.end ?? 0 };
  if (endBefore <= head || endAfter <= head) throw new RespeakError("The new line has no words of its own.");
  const knots: Array<[number, number]> = [[0, 0], ...(head > 0 ? [[a[head - 1].end, a[head - 1].end] as [number, number]] : []), [old.from, now.from]];
  const add = (x: number, y: number) => {
    const last = knots[knots.length - 1];
    if (x > last[0] && y >= last[1]) knots.push([x, y]);
  };
  for (const [i, j] of sharedWords(a.slice(head, endBefore), b.slice(head, endAfter))) {
    if (b[head + j].end > now.to) break;
    add(a[head + i].start, b[head + j].start);
    add(a[head + i].end, b[head + j].end);
  }
  add(old.to, now.to);
  // After the last changed word everything is moved by one amount, so no gap in the rest of the film changes by a frame.
  const at = (sec: number): number => {
    if (sec >= old.to - 1e-9) return sec + now.to - old.to;
    let k = 0;
    while (k + 1 < knots.length - 1 && sec >= knots[k + 1][0]) k += 1;
    const [[x0, y0], [x1, y1]] = [knots[k], knots[k + 1]];
    return x1 > x0 ? y0 + ((sec - x0) * (y1 - y0)) / (x1 - x0) : y0;
  };
  return { first: head, endBefore, endAfter, old, now, at };
}

type AudioClip = NonNullable<Film["audioClips"]>[number];

/** One stretch of the narration as the film plays it, before and after. */
interface Stretch {
  clip?: AudioClip;
  speed: number;
  before: { at: number; from: number; to: number };
  now: { at: number; from: number; to: number };
}

// The pieces of the narration a film plays, in playing order: the whole file, or the clips the owner cut it into.
function stretchesOf(film: Film, change: Change, before: SpokenTrack, after: SpokenTrack): Stretch[] {
  const cut = (film.audioClips ?? []).filter((clip) => (clip.channel ?? "voiceover") === "voiceover");
  if (cut.length === 0) {
    if ((film.voiceover?.speed ?? 1) !== 1) throw new RespeakError("The voice of this film plays at another speed. Set it back to normal speed first, then change the line.");
    return [{ speed: 1, before: { at: 0, from: 0, to: before.totalSec }, now: { at: 0, from: 0, to: after.totalSec } }];
  }
  if (cut.some((clip) => clip.src !== film.voiceover?.src)) throw new RespeakError("This film plays more than one voice recording, so one line cannot be changed in it.");
  const played = [...cut].sort((a, b) => a.position - b.position);
  const speaks = (clip: AudioClip) => clip.start < change.old.to - SAME_SEC && clip.end > change.old.from + SAME_SEC;
  const hit = played.flatMap((clip, i) => (speaks(clip) ? [i] : []));
  if (hit.length === 0) throw new RespeakError("That line was cut out of the film, so it is not heard. Bring it back first, then change it.");
  const [first, last] = [hit[0], hit[hit.length - 1]];
  for (let i = first + 1; i <= last; i += 1) {
    const [a, b] = [played[i - 1], played[i]];
    if (!speaks(b) || b.start < a.end - SAME_SEC || (a.speed ?? 1) !== (b.speed ?? 1)) throw new RespeakError("That line was cut into pieces that were moved apart, so it cannot be changed as one line.");
  }
  const stretches: Stretch[] = [];
  for (const [i, clip] of played.entries()) {
    const speed = clip.speed ?? 1, held = stretches[stretches.length - 1];
    // Inside the line the pieces play on without a gap: what was cut out there belonged to the old words.
    const inside = i > first && i <= last;
    const from = inside ? held.now.to : i === first && clip.start > change.old.from ? change.now.from : change.at(clip.start);
    const to = i === last && clip.end < change.old.to ? change.now.to : Math.max(from, change.at(clip.end));
    const was = { at: clip.position, from: clip.start, to: clip.end };
    const heldEnd = held && { was: held.before.at + (held.before.to - held.before.from) / held.speed, now: held.now.at + (held.now.to - held.now.from) / held.speed };
    const at = !heldEnd ? clip.position : inside ? heldEnd.now : clip.position + heldEnd.now - heldEnd.was;
    stretches.push({ clip, speed, before: was, now: { at, from, to } });
  }
  return stretches;
}

// The new time of a time in the film.
function followIn(stretches: readonly Stretch[], change: Change): (sec: number) => number {
  return (sec) => {
    let k = -1;
    while (k + 1 < stretches.length && stretches[k + 1].before.at <= sec + 1e-9) k += 1;
    if (k < 0) return sec;
    const { speed, before, now } = stretches[k];
    const source = before.from + (sec - before.at) * speed;
    if (source >= before.to) return now.at + (now.to - now.from) / speed + (source - before.to) / speed;
    return now.at + (Math.min(now.to, Math.max(now.from, change.at(source))) - now.from) / speed;
  };
}

// When a moment of the new narration is heard in the film, or null when the film does not play it.
function heardAt(stretches: readonly Stretch[], sec: number): number | null {
  const one = stretches.find(({ now }) => sec >= now.from - SAME_SEC && sec <= now.to + SAME_SEC && now.to > now.from);
  return one ? one.now.at + (sec - one.now.from) / one.speed : null;
}

// Moves captions that carry times of their own: cues beside the changed words shift, the ones that showed them show the new words.
function followCaptions(vtt: string, film: Film, respoken: Respoken, change: Change, stretches: { before: Stretch[]; now: Stretch[] }, follow: (sec: number) => number): string {
  const { fps } = film;
  const [a, b] = [respoken.before.words, respoken.after.words];
  // When a word of the old narration is heard in the film.
  const wasAt = (sec: number) => heardAt(stretches.before, sec);
  const from = Math.min(...a.slice(change.first, change.endBefore).flatMap((word) => wasAt(word.start) ?? [])), to = Math.max(...a.slice(change.first, change.endBefore).flatMap((word) => wasAt(word.end) ?? []));
  const cues = parseVtt(vtt);
  const shows = (cue: (typeof cues)[number]) => cue.startSec < to - 0.02 && cue.endSec > from + 0.02;
  const replaced = cues.filter(shows);
  const cue = (startSec: number, endSec: number, text: string) => ({ startSec, endSec, text });
  const tokens = (text: string) => text.split(/\s+/).filter(Boolean);
  const heard = (words: readonly TimedWord[]) => words.flatMap((word) => {
    const [start, end] = [heardAt(stretches.now, word.start), heardAt(stretches.now, word.end)];
    return start === null || end === null ? [] : [{ text: textOf(word), start, end }];
  });
  const fresh: typeof cues = [];
  if (replaced.length > 0) {
    // A cue that also holds words of a neighbouring line keeps those.
    const [opening, closing] = [replaced[0], replaced[replaced.length - 1]];
    const lead = a.slice(0, change.first).filter((word) => (wasAt(word.start) ?? -1) >= opening.startSec - 0.02).length;
    const trail = a.slice(change.endBefore).filter((word) => (wasAt(word.end) ?? Infinity) <= closing.endSec + 0.02).length;
    if (lead > 0) fresh.push(cue(follow(opening.startSec), follow(wasAt(a[change.first - 1].end)!), tokens(opening.text).slice(0, lead).join(" ")));
    const size = Math.max(1, ...replaced.map(({ text }) => tokens(text).length));
    let held: ReturnType<typeof heard> = [];
    const flush = () => {
      if (held.length > 0) fresh.push(cue(held[0].start, held[held.length - 1].end, held.map(({ text }) => text).join(" ")));
      held = [];
    };
    for (const word of heard(b.slice(change.first, change.endAfter))) {
      held.push(word);
      if (held.length >= size || /[.!?]["')\]]*$/.test(word.text)) flush();
    }
    flush();
    if (trail > 0) fresh.push(cue(follow(wasAt(a[change.endBefore].start)!), follow(closing.endSec), tokens(closing.text).slice(-trail).join(" ")));
  }
  const moved = cues.filter((one) => !shows(one)).map((one) => cue(follow(one.startSec), follow(one.endSec), one.text));
  const all = [...moved, ...fresh].sort((x, y) => x.startSec - y.startSec);
  // Each cue is written as one entry, so its own words and breaks stay.
  return `WEBVTT\n\n${all.map((one) => captionWordsToVtt([{ text: one.text, startFrame: one.startSec * fps, endFrame: one.endSec * fps }], fps, 1).replace(/^WEBVTT\s+/, "")).join("\n\n")}`;
}

// Moves the artwork: every movement stays on the word it was on, and the camera with it.
function followScene(scene: NonNullable<Film["scene"]>, frameAt: (frame: number) => number, fps: number, totalSec: number): NonNullable<Film["scene"]> {
  const next = structuredClone(scene);
  // Moves a list of key frames without letting two of them meet.
  const inOrder = <T extends { frame: number }>(keys: T[]): T[] => {
    let last = -1;
    return keys.map((key) => {
      last = Math.max(last + 1, frameAt(key.frame));
      return { ...key, frame: last };
    });
  };
  for (const asset of [next.background, ...next.props]) {
    const clips = asset.animation?.clips ?? [];
    const frames = new Map(clips.flatMap((clip) => [clip.startFrame, clip.startFrame + clip.durationFrames]).map((frame) => [frame, frameAt(frame)]));
    const placed = new Map(placeClips(clips, frames, fps)?.map((clip) => [clip.id, clip]));
    for (const clip of clips) {
      const to = placed.get(clip.clipId);
      const [start, end] = [frames.get(clip.startFrame)!, frames.get(clip.startFrame + clip.durationFrames)!];
      clip.startFrame = to?.start ?? start;
      clip.durationFrames = to?.length ?? Math.max(1, end - start);
    }
    for (const track of asset.tracks ?? []) track.keyframes = inOrder(track.keyframes);
  }
  if (next.camera) next.camera.keyframes = inOrder(next.camera.keyframes);
  for (const span of next.treatments ?? []) Object.assign(span, { startFrame: frameAt(span.startFrame), endFrame: frameAt(span.endFrame) });
  next.durationFrames = frameAt(next.durationFrames);
  next.audioDurationMs = Math.round(totalSec * 1000);
  return next;
}

// Moves the scenes, and gives the scenes of the changed lines their new words.
function followShots(film: Film, follow: (sec: number) => number, lines: Respoken["lines"], totalSec: number): Film["shots"] {
  const lengths = film.shots.map((shot) => (shot.end !== undefined && shot.start !== undefined && shot.end > shot.start ? shot.end - shot.start : shot.dur));
  const ratio = film.voiceover?.durationSec ? film.voiceover.durationSec / lengths.reduce((sum, sec) => sum + sec, 0) : 1;
  const says = (text: string | undefined) => lines.reduce((now, { before, after }) => (now && plain(now).includes(plain(before)) ? plain(now).replace(plain(before), () => plain(after)) : now), text);
  let clock = 0;
  const shots = film.shots.map((shot, i) => {
    const place = shot.position ?? shot.startSec;
    const from = place ?? clock, to = from + lengths[i] * (place === undefined ? ratio : 1);
    clock = to;
    // Unplaced scenes are laid end to end, so their sum has to stay exact to the last one.
    const last = place === undefined && i === film.shots.length - 1 && Math.abs(to - (film.voiceover?.durationSec ?? -1)) < 0.05;
    const [start, end] = [round3(follow(from)), last ? round3(totalSec) : round3(follow(to))];
    const length = round3(end - start);
    if (length * film.fps < MIN_SHOT_FRAMES) throw new RespeakError("The new line is too short to be a scene of its own.");
    return {
      ...shot,
      dur: length,
      ...(shot.position === undefined ? {} : { position: start }),
      ...(shot.startSec === undefined ? {} : { startSec: start }),
      ...(shot.start !== undefined && shot.end !== undefined && shot.end > shot.start ? { end: round3(shot.start + length) } : {}),
      ...(shot.scriptText === undefined ? {} : { scriptText: says(shot.scriptText) }),
      blocks: shot.blocks.map((block) => ("text" in block && typeof block.text === "string" && lines.some(({ before }) => plain(before) === plain(block.text as string)) ? { ...block, text: says(block.text) } as typeof block : block)),
    };
  });
  return shots;
}

/** Moves a film onto a narration in which some lines were spoken again. Returns the film itself when no word changed its place. */
export function respeakFilm(current: Film, respoken: Respoken): Film {
  const film = withoutBeatTiming(current);
  const { before, after, version } = respoken;
  const change = changeOf(before, after);
  if (!change || !film.voiceover) return current;
  const { fps } = film;
  const stretches = stretchesOf(film, change, before, after);
  const follow = followIn(stretches, change);
  const second = (sec: number) => round3(follow(sec));
  // A hair is added so that a shift of exactly half a frame rounds the same way for every frame.
  const frameAt = (frame: number) => Math.round(follow(frame / fps) * fps + 1e-6);
  const heldBefore = stretches.map((one) => ({ ...one, now: one.before }));
  const byClip = new Map(stretches.flatMap((one) => (one.clip ? [[one.clip.id, one] as const] : [])));
  const { retimedSrc: _voice, ...voiceover } = film.voiceover;
  const soundtrack = film.soundtrack;
  return {
    ...film,
    shots: followShots(film, follow, respoken.lines, after.totalSec),
    voiceover: { ...voiceover, version, durationSec: round3(after.totalSec) },
    ...(film.scene ? { scene: followScene(film.scene, frameAt, fps, after.totalSec) } : {}),
    ...(film.captions?.includes("-->") ? { captions: followCaptions(film.captions, film, respoken, change, { before: heldBefore, now: stretches }, follow) } : {}),
    ...(soundtrack ? {
      soundtrack: {
        ...soundtrack,
        sections: soundtrack.sections.map((section) => ({ ...section, from: second(section.from), to: second(section.to) })),
        sfx: soundtrack.sfx.map((effect) => ({ ...effect, timeSec: second(effect.timeSec) })),
        ...(soundtrack.quiet ? { quiet: soundtrack.quiet.map((moment) => ({ ...moment, timeSec: second(moment.timeSec) })) } : {}),
      },
    } : {}),
    ...(film.sfx ? { sfx: film.sfx.map((effect) => ({ ...effect, timeSec: second(effect.timeSec) })) } : {}),
    ...(film.declaredEdits ? { declaredEdits: film.declaredEdits.map((edit) => ({ ...edit, timeSec: second(edit.timeSec) })) } : {}),
    ...(film.videoClips ? { videoClips: film.videoClips.map((clip) => ({ ...clip, position: second(clip.position) })) } : {}),
    ...(film.overlayClips ? {
      overlayClips: film.overlayClips.map((clip) => {
        const position = second(clip.position);
        if (clip.kind !== "subtitle") return { ...clip, position };
        const { startFrame, endFrame } = clip.payload;
        return { ...clip, position, payload: { ...clip.payload, ...(startFrame === undefined ? {} : { startFrame: frameAt(startFrame) }), ...(endFrame === undefined ? {} : { endFrame: frameAt(endFrame) }) } };
      }),
    } : {}),
    ...(film.audioClips ? {
      audioClips: film.audioClips.flatMap((clip) => {
        const one = byClip.get(clip.id);
        if (!one) return [{ ...clip, position: second(clip.position) }];
        if (one.now.to - one.now.from < SAME_SEC) return [];
        const { retimedSrc: _clip, ...kept } = clip;
        return [{ ...kept, position: round3(one.now.at), start: round3(one.now.from), end: round3(one.now.to) }];
      }),
    } : {}),
  };
}

/** Where the changed words are in a film that already follows them, in seconds. */
export function respokenSpan(film: Film, lines: Respoken["lines"]): { scene: number; fromSec: number; toSec: number } | null {
  const timeline = buildTimeline(film, film.voiceover?.durationSec);
  const index = film.shots.findIndex((shot) => lines.some(({ after }) => plain(shot.scriptText ?? "").includes(plain(after))));
  return index < 0 ? null : { scene: index + 1, fromSec: timeline[index].from / film.fps, toSec: timeline[index].to / film.fps };
}
