/**
 * File Description: Puts a finished film's cuts on the beat of its library music when the film asks for it (production control `cutOnBeat`), and takes that back exactly. Only the picture moves, only inside the silences between words, so the voice and the captions stay where they are. Every changed value is recorded with what it was, so switching the option off returns the film it started from.
 * Inputs and outputs: a scored film and its delivery format -> the film with its cuts on the beat and a record of what moved; that film -> the film before.
 * Used by: backend/defaultSoundtrack.ts, backend/designSpec/soundtrackStudio.ts, backend/reelCut/build.ts, backend/beatTiming/{cli,reel}.ts.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildTimeline } from "../../src/dl/camera";
import { captionWordsToVtt, generateWordsFromFilm } from "../../src/dl/captionsParser";
import { deliveryTimeline, type DeliveryFormat } from "../../src/dl/delivery";
import { isLibrarySource, lastSectionHeadroomFrames, lastSectionTrackFrames, mixSections } from "../../src/dl/audio/sectionMixer";
import { filmDirection } from "../../src/dl/productionControls";
import type { BeatTiming, Film } from "../../src/dl/schema";
import { trackBeat, type TrackBeat } from "../audioLibrary/beats";
import { loadAudioLibrary } from "../audioLibrary/library";
import { resolveAudioSourcePath } from "../audio";
import { checkFilmDesign, narratorContext } from "../designCheck/designCheck";
import { speechWindows } from "../soundtrack";
import { resolvePackageDir } from "../videoPackageLoader";
import { beatHeard, mapFrames, ON_BEAT_SEC, planBeats, type BeatPlanInput, type MusicSpan, type Span } from "./plan";

/** Whether a film asks for its cuts on the beat. */
export function wantsBeatCuts(film: Film): boolean {
  return film.production?.cutOnBeat === "on";
}

/** Switches the option on a film, leaving no trace of it when it goes off. The cuts themselves move when the soundtrack is next prepared. */
export function setBeatCuts(film: Film, on: boolean): Film {
  if (wantsBeatCuts(film) === on) return film;
  const { cutOnBeat: _was, ...others } = film.production ?? {};
  const production = on ? { ...others, cutOnBeat: "on" as const } : others;
  const { production: _controls, ...rest } = film;
  return Object.keys(production).length ? { ...film, production } : rest;
}

type Bag = Record<string, unknown>;

// Follows a recorded address to the object that holds the value; list entries are found by their own id, so an edit elsewhere in the list does not mislead it.
function holderOf(film: Film, address: string[]): Bag | null {
  let at: unknown = film;
  for (const step of address.slice(0, -1)) {
    if (Array.isArray(at)) at = step.startsWith("#") ? at.find((entry: Bag) => [entry.id, entry.assetId, entry.clipId].includes(step.slice(1))) : at[Number(step)];
    else at = (at as Bag | null | undefined)?.[step];
    if (at === undefined || at === null) return null;
  }
  return typeof at === "object" ? at as Bag : null;
}

/** Returns the film as it was before its cuts moved. A value somebody edited since stays as edited. */
export function withoutBeatTiming(film: Film): Film {
  if (!film.beatTiming) return film;
  const { beatTiming: _record, ...rest } = structuredClone(film);
  // The Studio stores times to a thousandth of a second.
  const same = (value: unknown, now: number) => typeof value === "number" && Math.abs(value - now) < 0.0011;
  for (const { at, was, now } of film.beatTiming.changed) {
    const address = at.split("/"), holder = holderOf(rest, address), key = address[address.length - 1];
    if (!holder || !same(holder[key], now)) continue;
    if (was === null) delete holder[key];
    else holder[key] = was;
  }
  const captions = film.beatTiming.captions;
  if (captions && rest.captions !== undefined && sha256(rest.captions) === captions.wrote) {
    if (captions.was === null) delete rest.captions;
    else rest.captions = captions.was;
  }
  return rest;
}

// Fingerprints a text.
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

interface MeasuredWord { word: string; punctuated_word?: string; start: number; end: number }

// Reads the measured words that lie beside a narration file.
function measuredWords(file: string): MeasuredWord[] {
  const measured = path.join(path.dirname(file), "voiceover_words.json");
  return fs.existsSync(measured) ? (JSON.parse(fs.readFileSync(measured, "utf8")) as { words?: MeasuredWord[] }).words ?? [] : [];
}

// Whether the film plays its narration file as it was recorded, so times measured in the file are times in the film.
function playsWholeNarration(film: Film): boolean {
  return !film.audioClips?.some((clip) => (clip.channel ?? "voiceover") === "voiceover") && (film.voiceover?.speed ?? 1) === 1;
}

/**
 * Ties the captions to the voice before the cuts move. A film without caption times of its own spreads each scene's words
 * over the scene, so its captions would follow a moved cut; here they get the measured time of every word, or, when the
 * measured words do not match the caption text, the time they had.
 */
function captionsOnVoice(plain: Film): string | null {
  if (plain.subtitles === false || plain.captions === "off" || plain.captions?.includes("-->")) return null;
  const words = generateWordsFromFilm(plain);
  if (words.length === 0) return null;
  const src = plain.voiceover?.src;
  const measured = src && playsWholeNarration(plain) ? measuredWords(resolveAudioSourcePath(src)) : [];
  // Compares words by their letters and digits only.
  const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const match = measured.length === words.length && words.every((word, i) => bare(word.text) === bare(measured[i].word));
  return captionWordsToVtt(match ? words.map((word, i) => ({ ...word, startFrame: measured[i].start * plain.fps, endFrame: measured[i].end * plain.fps })) : words, plain.fps, 1);
}

// Reads the words of the film's narration in frames, each stretched over the sound that touches it, so a cut cannot clip a soft ending or an early breath into a word.
function spokenSpans(film: Film): Span[] {
  if (film.production?.voice === "off") return [];
  let words: Span[] = [];
  let sound: Array<{ startSec: number; endSec: number }> = [];
  const src = film.voiceover?.src;
  // Edited narration clips no longer match the measured word file; their captions do.
  if (src && playsWholeNarration(film)) {
    const file = resolveAudioSourcePath(src);
    words = measuredWords(file).map((word) => ({ from: Math.floor(word.start * film.fps + 0.5), to: Math.ceil(word.end * film.fps - 0.05) }));
    sound = speechWindows(file);
  }
  if (words.length === 0) words = generateWordsFromFilm(film).map((word) => ({ from: word.startFrame, to: word.endFrame }));
  return words.map((word) => {
    const touching = sound.filter((one) => one.startSec * film.fps <= word.to && one.endSec * film.fps >= word.from);
    return touching.length === 0 ? word : {
      from: Math.min(word.from, Math.max(word.from - 3, Math.floor(touching[0].startSec * film.fps))),
      to: Math.max(word.to, Math.min(word.to + 6, Math.ceil(touching[touching.length - 1].endSec * film.fps))),
    };
  });
}

// Lists the first frame of every shot after the first, and the frame the story ends.
function cutsOf(film: Film): { cuts: number[]; end: number } {
  const timeline = buildTimeline(film, film.voiceover?.durationSec);
  return { cuts: timeline.slice(1).map((shot) => shot.from), end: Math.max(...timeline.map((shot) => shot.to)) };
}

interface Beat { index: number; beat: TrackBeat }

// Says where the beats of each music section fall in the film as it is mixed now.
function musicSpans(film: Film, format: DeliveryFormat, beats: Beat[]): MusicSpan[] {
  const soundtrack = film.soundtrack!;
  const mixed = mixSections(soundtrack, deliveryTimeline(film, format));
  const library = loadAudioLibrary();
  const ordered = [...soundtrack.sections].sort((a, b) => a.from - b.from);
  const fps = film.fps;
  return beats.map(({ index, beat }) => {
    const section = mixed[index], item = library.items.find((one) => one.id === ordered[index].item)!;
    const last = index === mixed.length - 1;
    // The last track ends with its music, not with its file: a silent tail is no room to move into.
    const usable = last ? lastSectionTrackFrames(item, section.durationInFrames, fps, ordered[index].src) - lastSectionHeadroomFrames(fps, section.src) : Math.floor(item.durationSec * fps);
    const spare = usable - section.trimBefore - section.durationInFrames;
    // Moving a chapter cut moves the start of its music as well, so both ends keep room for the longest move.
    const slack = Math.round(0.25 * fps);
    return {
      from: index === 0 ? 0 : Math.round(ordered[index].from * fps),
      to: Math.round(ordered[index].to * fps),
      beatFrame: section.from - section.trimBefore + beat.firstBeatSec * fps,
      framesPerBeat: (60 / beat.bpm) * fps,
      heard: beat.heard.map(([from, to]) => ({ from: section.from - section.trimBefore + from * fps, to: section.from - section.trimBefore + to * fps })),
      shift: { min: Math.min(0, -section.trimBefore + slack), max: Math.max(0, spare - slack) },
    };
  });
}

// Lists the animation clips of every object on the stage with the address each is written at.
function clipsOf(film: Film) {
  return [...(film.scene?.background ? [{ key: "scene/background", asset: film.scene.background }] : []),
    ...(film.scene?.props ?? []).map((asset) => ({ key: `scene/props/#${asset.assetId}`, asset }))]
    .map(({ key, asset }) => ({ key, clips: asset.animation?.clips ?? [] }));
}

/** Longest animation that keeps its own length when its start moves, in seconds. A longer one keeps its end, which the script may have aimed at a word. */
const ACCENT_SEC = 0.6;

// Places the clips of one object after a move. A quick accent keeps its snap, together with the accents chained onto it; null when one would vanish.
function placeClips(clips: ReturnType<typeof clipsOf>[number]["clips"], map: Map<number, number>, fps: number): Array<{ id: string; start: number; length: number }> | null {
  const starts = new Map(clips.map((clip) => [clip, map.get(clip.startFrame)!]));
  const placed = [...clips].sort((a, b) => a.startFrame - b.startFrame).map((clip) => {
    const end = clip.startFrame + clip.durationFrames, start = starts.get(clip)!;
    const later = clips.filter((other) => other !== clip && other.startFrame >= end && other.property === clip.property && other.targets.some((target) => clip.targets.includes(target)));
    const chained = later.filter((other) => other.startFrame === end && other.durationFrames <= ACCENT_SEC * fps);
    const kept = start + clip.durationFrames;
    if (start !== clip.startFrame && clip.durationFrames <= ACCENT_SEC * fps && later.every((other) => chained.includes(other) || starts.get(other)! >= kept)) {
      for (const other of chained) starts.set(other, kept);
      return { id: clip.clipId, start, length: clip.durationFrames };
    }
    return { id: clip.clipId, start, length: map.get(end)! - start };
  });
  return placed.some((clip) => clip.length < 1) ? null : placed;
}

/** One picture time in the film: where it is written, its frame, and how to write a new one. */
interface Moment { at: string; frame: number; write: (frame: number) => number }

// Collects every picture time that has to follow when time moves inside a silence. Voice, captions and measured speech are left out on purpose.
function momentsOf(film: Film): { moments: Moment[]; changes: number[] } {
  const fps = film.fps;
  const moments: Moment[] = [], changes: number[] = [];
  const whole = (at: string, frame: number) => moments.push({ at, frame, write: (to) => to });
  const seconds = (at: string, sec: number) => moments.push({ at, frame: Math.round(sec * fps), write: (to) => Number((to / fps).toFixed(3)) });
  for (const { clips } of clipsOf(film)) changes.push(...clips.map((clip) => clip.startFrame));
  film.scene?.camera?.keyframes.forEach((pose, i) => { whole(`scene/camera/keyframes/${i}/frame`, pose.frame); changes.push(pose.frame); });
  film.scene?.treatments?.forEach((span, i) => { whole(`scene/treatments/${i}/startFrame`, span.startFrame); whole(`scene/treatments/${i}/endFrame`, span.endFrame); });
  film.soundtrack?.sfx.forEach((effect, i) => seconds(`soundtrack/sfx/${i}/timeSec`, effect.timeSec));
  for (const clip of film.videoClips ?? []) {
    // Footage with its own sound stays with that sound.
    if (clip.linkedClipId) continue;
    seconds(`videoClips/#${clip.id}/position`, clip.position);
    changes.push(Math.round(clip.position * fps));
  }
  for (const clip of film.overlayClips ?? []) if (clip.kind !== "subtitle") seconds(`overlayClips/#${clip.id}/position`, clip.position);
  return { moments, changes };
}

// Writes the planned moves into a copy of the film and records every value that changed; null when the moves cannot be written without disorder.
function moveCuts(film: Film, plan: ReturnType<typeof planBeats>, input: BeatPlanInput, beats: Beat[]): { film: Film; changed: BeatTiming["changed"] } | null {
  const { moments } = momentsOf(film);
  const objects = clipsOf(film);
  const clipFrames = objects.flatMap(({ clips }) => clips.flatMap((clip) => [clip.startFrame, clip.startFrame + clip.durationFrames]));
  const map = mapFrames([...input.cuts, ...clipFrames, ...moments.map((moment) => moment.frame)], plan.moves, input);
  if (!map) return null;
  const next = structuredClone(film);
  const changed: BeatTiming["changed"] = [];
  const write = (at: string, now: number) => {
    const address = at.split("/"), holder = holderOf(next, address), key = address[address.length - 1];
    if (!holder || holder[key] === now) return;
    const was = holder[key];
    holder[key] = now;
    changed.push({ at, was: typeof was === "number" ? was : null, now });
  };

  const fps = film.fps;
  for (const { key, clips } of objects) {
    const placed = placeClips(clips, map, fps);
    if (!placed) return null;
    for (const { id, start, length } of placed) {
      write(`${key}/animation/clips/#${id}/startFrame`, start);
      write(`${key}/animation/clips/#${id}/durationFrames`, length);
    }
  }
  for (const moment of moments) {
    const to = map.get(moment.frame)!;
    if (to !== moment.frame) write(moment.at, moment.write(to));
  }

  // A shot's length is written in seconds; a moved cut lands exactly on its frame and every other cut keeps its own time to the last digit.
  const timeline = buildTimeline(film, film.voiceover?.durationSec);
  const lengths = film.shots.map((shot) => shot.end !== undefined && shot.start !== undefined && shot.end > shot.start ? shot.end - shot.start : shot.dur);
  const total = lengths.reduce((sum, sec) => sum + sec, 0);
  let clock = 0;
  film.shots.forEach((shot, i) => {
    const placed = shot.position !== undefined || shot.startSec !== undefined;
    const ratio = placed || !film.voiceover?.durationSec ? 1 : film.voiceover.durationSec / total;
    const from = placed ? (shot.position ?? shot.startSec)! : clock;
    const to = placed ? from + lengths[i] : clock + lengths[i] * ratio;
    clock = to;
    const { from: startFrame, to: endFrame } = timeline[i];
    const movedStart = i > 0 ? map.get(startFrame)! : startFrame;
    const movedEnd = i < film.shots.length - 1 && input.cuts.includes(endFrame) ? map.get(endFrame)! : endFrame;
    if (movedStart === startFrame && movedEnd === endFrame) return;
    const newFrom = movedStart === startFrame ? from : movedStart / fps, newTo = movedEnd === endFrame ? to : movedEnd / fps;
    const length = (newTo - newFrom) / ratio;
    if (shot.position !== undefined) write(`shots/#${shot.id}/position`, newFrom);
    if (shot.startSec !== undefined) write(`shots/#${shot.id}/startSec`, newFrom);
    if (shot.start !== undefined && shot.end !== undefined && shot.end > shot.start) write(`shots/#${shot.id}/end`, shot.start + length);
    // A timeline edit in the Studio writes these onto every shot; noting them here lets the way back take them off again.
    if (!placed) for (const [key, now] of [["position", newFrom], ["startSec", newFrom], ["end", length]] as const) {
      if (shot[key] === undefined) changed.push({ at: `shots/#${shot.id}/${key}`, was: null, now });
    }
    write(`shots/#${shot.id}/dur`, length);
  });

  const order = film.soundtrack!.sections.map((section, i) => ({ section, i })).sort((a, b) => a.section.from - b.section.from);
  const startMoves = order.map(({ section, i }, place) => {
    const from = Math.round(section.from * fps), to = place > 0 ? map.get(from) ?? from : from;
    if (to !== from) {
      write(`soundtrack/sections/${i}/from`, to / fps);
      write(`soundtrack/sections/${order[place - 1].i}/to`, to / fps);
    }
    return to - from;
  });
  beats.forEach(({ index }, k) => {
    const last = index === order.length - 1;
    // The last track is timed back from its end, so it follows its own start; any other starts at a fixed point and needs the difference.
    const shift = plan.shifts[k] + (last ? 0 : startMoves[index]);
    if (shift !== 0) write(`soundtrack/sections/${order[index].i}/beatShiftFrames`, shift);
  });
  return { film: next, changed };
}

// Lists the errors the design check finds, as text that can be compared before and after.
function designErrors(film: Film, format: DeliveryFormat): Set<string> {
  const context = film.production?.voice === "off" ? {} : narratorContext(resolvePackageDir(film.id));
  return new Set(checkFilmDesign(film, { ...context, formats: [format] }).findings.filter((finding) => finding.severity === "error").map((finding) => `${finding.rule}|${finding.where}`));
}

/** How far each cut of a film is from the nearest beat of its music as the mixer will play it, in milliseconds (null where the music plays no steady beat). */
export async function beatDistances(film: Film, format: DeliveryFormat): Promise<Array<{ shot: string; frame: number; offMs: number | null }>> {
  const beats = await sectionBeats(film);
  const music = beats.length ? musicSpans(film, format, beats) : [];
  return buildTimeline(film, film.voiceover?.durationSec).slice(1).map(({ shot, from }) => {
    const heard = music.find((one, i) => from >= one.from && (from < one.to || i === music.length - 1));
    if (!heard || !beatHeard(heard, from)) return { shot: shot.id, frame: from, offMs: null };
    const off = (((from - heard.beatFrame) % heard.framesPerBeat) + heard.framesPerBeat) % heard.framesPerBeat;
    return { shot: shot.id, frame: from, offMs: Math.round(((off > heard.framesPerBeat / 2 ? off - heard.framesPerBeat : off) / film.fps) * 1000) };
  });
}

// Finds the beat of every library section of a film, in playing order; sections without a steady beat are left out.
async function sectionBeats(film: Film): Promise<Beat[]> {
  const library = loadAudioLibrary();
  const ordered = [...(film.soundtrack?.sections ?? [])].sort((a, b) => a.from - b.from);
  const beats: Beat[] = [];
  for (const [index, section] of ordered.entries()) {
    const item = isLibrarySource(section) ? library.items.find((one) => one.id === section.item) : undefined;
    const beat = item ? await trackBeat(item) : null;
    if (beat) beats.push({ index, beat });
  }
  return beats;
}

/** Moves the cuts of a film onto the beat of its music. A film that cannot be helped is returned unchanged, with the reason. */
export async function applyBeatTiming(film: Film, format: DeliveryFormat, onNote: (message: string) => void = () => {}): Promise<Film> {
  const plain = withoutBeatTiming(film);
  if (filmDirection(plain) === "cinema") {
    onNote("Cut on the beat does not work for Cinema films yet; the cuts stay where they are.");
    return plain;
  }
  if (!plain.soundtrack?.sections.length) {
    onNote("Cut on the beat needs music from the audio library; the cuts stay where they are.");
    return plain;
  }
  const beats = await sectionBeats(plain);
  if (beats.length === 0) {
    onNote("This film's music has no steady beat to cut on; the cuts stay where they are. Choose another track to use it.");
    return plain;
  }
  const { cuts, end } = cutsOf(plain);
  const music = musicSpans(plain, format, beats);
  if (!cuts.some((cut) => music.some((span) => cut >= span.from && cut < span.to && beatHeard(span, cut)))) {
    onNote("The part of the music under this film's cuts plays no steady beat; the cuts stay where they are. Choose another track to use it.");
    return plain;
  }
  const input: BeatPlanInput = { fps: plain.fps, cuts, end, changes: momentsOf(plain).changes, speech: spokenSpans(plain), music };

  // The film's own faults are not the beat's; only a move that adds one is taken back, by halving the suspects until each is found.
  const allowed = designErrors(plain, format);
  const keep = new Set<number>();
  const attempt = (refused: ReadonlySet<number>) => {
    const plan = planBeats({ ...input, keep: refused });
    const moved = moveCuts(plain, plan, input, beats);
    return { plan, moved, sound: moved !== null && [...designErrors(moved.film, format)].every((error) => allowed.has(error)) };
  };
  let result = attempt(keep);
  if (!result.sound) {
    const moving = result.plan.moves.map((move) => move.from);
    const settle = (suspects: number[], refused: Set<number>): void => {
      if (suspects.length === 0 || attempt(new Set([...refused, ...keep])).sound) return;
      if (suspects.length === 1) { keep.add(suspects[0]); return; }
      const half = Math.ceil(suspects.length / 2);
      settle(suspects.slice(0, half), new Set([...refused, ...suspects.slice(half)]));
      settle(suspects.slice(half), refused);
    };
    settle(moving, new Set());
    result = attempt(keep);
    if (!result.sound) result = attempt(new Set([...moving, ...cuts]));
  }
  if (!result.moved || !result.sound) {
    onNote("Moving the cuts would break this film's design, so they stay where they are.");
    return plain;
  }

  const { film: moved, changed } = result.moved;
  const captions = captionsOnVoice(plain);
  const distances = await beatDistances(moved, format);
  const limit = ON_BEAT_SEC * 1000;
  const record: BeatTiming = {
    format,
    cuts: distances.map(({ shot, offMs }, i) => {
      const { reason } = result.plan.cuts[i], onBeat = offMs !== null && Math.abs(offMs) <= limit;
      return { shot, offMs, ...(onBeat ? {} : { why: reason ?? "no-beat" }) };
    }),
    changed,
    ...(captions === null ? {} : { captions: { was: plain.captions ?? null, wrote: sha256(captions) } }),
  };
  const landed = record.cuts.filter((cut) => cut.why === undefined).length;
  onNote(`Cut on the beat: ${landed} of ${record.cuts.length} cuts are on a beat${landed < record.cuts.length ? "; the others stay with the voice" : ""}.`);
  return { ...moved, ...(captions === null ? {} : { captions }), beatTiming: record };
}
