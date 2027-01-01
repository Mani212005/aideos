/**
 * File Description: Changes one spoken line of a finished film. It says beforehand what would happen, and then only that line is spoken again: by the film's own computer voice, or by the owner when the film plays their recording, which no computer voice ever replaces. The rest of the narration stays as it was, and captions, pictures and cuts move along with every edit kept.
 * Inputs and outputs: a film id, the line as it is and the new words -> what will change; and on the owner's word the new narration, script, captions and film, or the script line that waits for their recording.
 * Used by: backend/mcp/wordTools.ts, backend/team/scriptStop.ts, backend/studioChat/chat.ts, backend/preview/voiceBoothRoutes.ts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isVoiceoverClip, type Film } from "../src/dl/schema";
import { timedWordsToVtt } from "../src/dl/captionsParser";
import { filmCaptionsOff } from "../src/dl/productionControls";
import { stripSpokenMarkup } from "../src/dl/spokenMarkup";
import { produceAudioPipeline, publishOwnNarration, writeNarrationTimings, type ProduceAudioResult } from "./audio";
import { buildDesign, buildFaults } from "./designSpec/build";
import { filmNarrationVoice, pacedVoice, voiceOptions, type LineSynthesizer, type NarrationVoice } from "./endCard/voice";
import { respeakFilm, RespeakError, respokenSpan, type Respoken, type SpokenTrack } from "./filmRespeak";
import { writeJsonAtomic } from "./fsAtomic";
import { readScriptText, writeScriptWithLog } from "./narrationLog";
import { linesToRecord, ownNarration, ownVoiceState } from "./ownVoice";
import { decodeWav, distributeWordTimings, type SegmentAudioInfo, type TimedWord } from "./pcm";
import { isHandEdited, packageDir, readBaseFilm, readPackageFilm, readStoredFilm, readUneditedFilm, undoFilm, writeFilm, type StoredFilm } from "./pipeline/filmStore";
import { heardLines } from "./pipeline/recordedNarration";
import { readReelFilm } from "./reelCut/store";
import { changeScriptLine, oneLine, scriptLines } from "./storyScript";
import type { SpokenLinePlan } from "./studioChat/types";
import { resolvePackageDir } from "./videoPackageLoader";
import { resampleLinear } from "./voiceLines";
import { floatToPcm16, pcm16ToWav, wavDataChunk } from "./voiceSynthesis";
import { changeVoice, followDesign } from "./voiceVersions";

/** Where the changed line is in the film. */
export interface SpokenAt {
  scene: number;
  fromSec: number;
  toSec: number;
}

const tokensOf = (text: string): string[] => oneLine(text).split(" ").filter(Boolean);
const wordText = (word: TimedWord): string => word.punctuated_word ?? word.word;

/** Whether a film has a voice already (wide or Short), made or recorded, so that its words can no longer change without it. */
export function hasVoice(filmId: string): boolean {
  const pkgDir = packageDir(filmId);
  return Boolean(readPackageFilm(filmId)?.voiceover)
    || fs.existsSync(path.join(pkgDir, "voiceover.wav"))
    || ownVoiceState(pkgDir) !== null
    || fs.existsSync(path.join(pkgDir, "reel", "voiceover.wav"))
    || ownVoiceState(pkgDir, "short") !== null;
}

/** Whether the Short itself has a voice, so that its words can no longer change without it. */
export function hasShortVoice(filmId: string): boolean {
  const pkgDir = packageDir(filmId);
  return Boolean(readReelFilm(filmId)?.voiceover)
    || fs.existsSync(path.join(pkgDir, "reel", "voiceover.wav"))
    || ownVoiceState(pkgDir, "short") !== null;
}

/** The lines of the script that the voice of a film does not say. */
export function unspokenLines(filmId: string): string[] {
  const pkgDir = packageDir(filmId), lines = scriptLines(readScriptText(pkgDir)), heard = heardLines(pkgDir, lines);
  return lines.filter((_, i) => !heard[i]).map((line) => oneLine(stripSpokenMarkup(line)));
}

// The film with its folder, its spoken lines and its timed words; a film that has none of them cannot change one line.
function open(filmId: string) {
  const stored = readStoredFilm(filmId);
  if (stored?.source !== "package") throw new RespeakError("This film cannot be changed here.");
  const pkgDir = resolvePackageDir(filmId), { film } = stored;
  if (film.cinema?.manifest || fs.existsSync(path.join(pkgDir, "cinema", "manifest.json"))) throw new RespeakError("The pictures of this 3D film are drawn to its narration, so one line cannot be changed by itself yet.");
  if (!film.voiceover || film.production?.voice === "off") throw new RespeakError("This film has no voice.");
  if (film.voiceover.src !== `videos/${filmId}/voiceover.wav` || !fs.existsSync(path.join(pkgDir, "voiceover.wav"))) throw new RespeakError("The voice of this film is a file from outside, so one line cannot be changed in it.");
  let lines: string[];
  let words: TimedWord[];
  try {
    lines = scriptLines(readScriptText(pkgDir));
    words = (JSON.parse(fs.readFileSync(path.join(pkgDir, "voiceover_words.json"), "utf8")) as { words: TimedWord[] }).words;
  } catch {
    throw new RespeakError("The script or the timed words of this film are missing, so one line cannot be changed by itself.");
  }
  return { stored, film, pkgDir, lines, words, totalSec: film.voiceover.durationSec ?? words[words.length - 1]?.end ?? 0 };
}

type OpenFilm = ReturnType<typeof open>;

// The place of a line in the script.
function indexOfLine({ lines }: OpenFilm, said: string): number {
  const same = (line: string) => [line, stripSpokenMarkup(line)].some((text) => oneLine(text) === oneLine(said));
  const at = lines.flatMap((line, i) => (same(line) ? [i] : []));
  if (at.length === 1) return at[0];
  if (at.length > 1) throw new RespeakError("The film says this line more than once, so it is not clear which one to change.");
  const part = lines.filter((line) => oneLine(stripSpokenMarkup(line)).toLowerCase().includes(oneLine(said).toLowerCase()));
  throw new RespeakError(part.length > 0
    ? `Give the whole line. ${part.slice(0, 3).map((line) => `The film says: "${oneLine(stripSpokenMarkup(line))}"`).join(" ")}`
    : "No line of the film says exactly that. Read script.md and give the line as it is there.");
}

// The words of a line in the timed narration: from the first index up to the end index.
function wordsOfLine({ lines, words }: OpenFilm, index: number): { first: number; end: number } {
  for (const read of [stripSpokenMarkup, (text: string) => text]) {
    const counts = lines.map((line) => tokensOf(read(line)));
    if (counts.reduce((sum, tokens) => sum + tokens.length, 0) !== words.length) continue;
    const first = counts.slice(0, index).reduce((sum, tokens) => sum + tokens.length, 0);
    if (counts[index].every((token, i) => token === wordText(words[first + i]))) return { first, end: first + counts[index].length };
  }
  throw new RespeakError("The script and the voice of this film no longer say the same, so one line cannot be changed by itself. Generate the voice again first.");
}

// The changed line as the scenes of the film write it, with or without its pronunciation marks.
function linePair(film: Film, before: string, after: string): { before: string; after: string } | null {
  const holds = (text: string) => film.shots.some((shot) => oneLine(shot.scriptText ?? "").includes(oneLine(text)));
  if (holds(before)) return { before, after };
  const shown = stripSpokenMarkup(before);
  return holds(shown) ? { before: shown, after: stripSpokenMarkup(after) } : null;
}

// The script with one line changed, or a refusal.
function scriptWith(pkgDir: string, index: number, text: string): string {
  const next = changeScriptLine(readScriptText(pkgDir), index, text);
  if (next === null) throw new RespeakError("The new line cannot be written into the script as one line. Use plain sentences without line breaks.");
  return next;
}

/** The voice that speaks a film with a computer voice, or the reason why it cannot say one more line. */
function computerVoice({ film, pkgDir }: OpenFilm): NarrationVoice {
  const voice = filmNarrationVoice(film, pkgDir);
  if (!voice) throw new RespeakError("The voice of this film cannot speak a single line. Change the words in the script and generate the whole voice again.");
  const paced = pacedVoice(voice, film.production);
  const language = film.voiceover?.language;
  return language && language !== "auto" && paced.backend === "vcd" ? { ...paced, language } : paced;
}

// The timed words with one line's words replaced, everything after them shifted, and where the new ones go.
function trackWith({ words, totalSec }: OpenFilm, { first, end }: { first: number; end: number }, spoken: readonly TimedWord[]): SpokenTrack {
  const startSec = words[first].start, by = spoken[spoken.length - 1].end - spoken[0].start - (words[end - 1].end - startSec);
  const moved = (word: TimedWord, sec: number): TimedWord => ({ ...word, start: Number((word.start + sec).toFixed(3)), end: Number((word.end + sec).toFixed(3)) });
  return {
    words: [...words.slice(0, first), ...spoken.map((word) => moved(word, startSec - spoken[0].start)), ...words.slice(end).map((word) => moved(word, by))],
    totalSec: totalSec + by,
  };
}

// The film and the films its design is kept in, all moved onto the new words.
function moveAlong(film: Film, respoken: Respoken): { film: Film; uneditedFilm?: Film; baseFilm?: Film } {
  const [unedited, base] = [readUneditedFilm(film.id), readBaseFilm(film.id)];
  // One that is on an older narration is left alone: a build brings it along from there.
  const along = (other: Film | null): Film | undefined => {
    if (!other || other.voiceover?.src !== film.voiceover?.src || other.voiceover?.version !== film.voiceover?.version) return undefined;
    try {
      return respeakFilm(other, respoken);
    } catch (error) {
      if (error instanceof RespeakError) return undefined;
      throw error;
    }
  };
  const [uneditedFilm, baseFilm] = [along(unedited), along(base)];
  return { film: respeakFilm(film, respoken), ...(uneditedFilm ? { uneditedFilm } : {}), ...(baseFilm ? { baseFilm } : {}) };
}

// Whether the design of a film builds; a film without one has nothing that could break.
function designProblem(filmId: string, pkgDir: string): string | null {
  if (!fs.existsSync(path.join(pkgDir, "design/design.json"))) return null;
  const status = buildDesign(filmId, "agent", { checkOnly: true });
  return status.state === "passed" || status.clashes?.length ? null : buildFaults(status).join("\n");
}

/** Writes a film that follows a new line, with its design on the new words. A design that built before and does not build with them any more would stop every later change, so then the film goes back and the line is refused. */
function writeAlong(stored: StoredFilm, { film, ...others }: ReturnType<typeof moveAlong>, pkgDir: string, builtBefore: boolean): Film {
  followDesign(pkgDir, stored.film, film);
  const handEdited = isHandEdited(film.id);
  const written = writeFilm(film.id, film, { owner: false, baseRev: stored.rev, ...others });
  const problem = builtBefore ? designProblem(film.id, pkgDir) : null;
  if (problem === null) return written;
  undoFilm(film.id, { text: stored.text!, handEdited }, readStoredFilm(film.id)!.rev);
  console.error(`[spoken line] The design of ${film.id} does not build with the new line:\n${problem}`);
  throw new RespeakError("The pictures of this film cannot follow the new line, so nothing in the film was changed. Words closer to the old ones may work.");
}

/** Says what changing a line would do. Nothing is written; a line that cannot be changed is refused with the reason. */
export function planSpokenLine(filmId: string, said: string, text: string): SpokenLinePlan {
  const now = open(filmId);
  const index = indexOfLine(now, said);
  const [before, after] = [now.lines[index], oneLine(text)];
  if (!after || oneLine(before) === after) throw new RespeakError("The new line says the same as the old one.");
  scriptWith(now.pkgDir, index, after);
  const pair = linePair(now.film, before, after);
  if (!pair) throw new RespeakError("No scene of the film has this line as its words, so it cannot be changed by itself.");
  const own = ownVoiceState(now.pkgDir);
  if (own?.state === "untimed") throw new RespeakError("The words of the owner's recording are not timed yet. They open the Voice Booth and use the recording for this film first.");
  if (own) {
    const others = linesToRecord(now.pkgDir, now.lines);
    if (others.length > 0) throw new RespeakError("Another line of this film still waits for the owner's recording. They record it in the Voice Booth, or leave that change, first.");
  } else computerVoice(now);
  const place = wordsOfLine(now, index);
  // A rough timing of the new words shows whether the film can follow, before anybody speaks them.
  const [from, to] = [now.words[place.first].start, now.words[place.end - 1].end];
  const length = ((to - from) * stripSpokenMarkup(after).length) / Math.max(1, stripSpokenMarkup(before).length);
  const track = trackWith(now, place, distributeWordTimings(stripSpokenMarkup(after), length));
  const moved = respeakFilm(now.film, { before: now, after: track, lines: [pair], version: "plan" });
  const at = respokenSpan(moved, [pair])!;
  return {
    scene: at.scene,
    atSec: at.fromSec,
    before: stripSpokenMarkup(before),
    after: stripSpokenMarkup(after),
    voice: own ? "own" : "computer",
    needsRecording: own !== null && linesToRecord(now.pkgDir, now.lines.map((line, i) => (i === index ? after : line))).length > 0,
    longerSec: Number((length - (to - from)).toFixed(1)),
    shortKeepsOld: fs.existsSync(path.join(now.pkgDir, "reel", "voiceover.wav")),
  };
}

// The loudness of speech, silence left out.
function speechLevel(samples: Float32Array): number {
  let sum = 0, count = 0;
  for (const sample of samples) {
    if (Math.abs(sample) < 0.005) continue;
    sum += sample * sample;
    count += 1;
  }
  return count > 0 ? Math.sqrt(sum / count) : 0;
}

/** Puts new speech in the place of old speech in a narration. Every sample outside the old words stays the one it was. */
function splice(wav: Buffer, fromSec: number, toSec: number, spoken: { samples: Float32Array; sampleRate: number }): Buffer {
  const old = decodeWav(wav), rate = old.sampleRate;
  if (old.channels !== 1) throw new RespeakError("The voice of this film is not a mono recording, so one line cannot be put into it.");
  const [from, to] = [Math.round(fromSec * rate), Math.min(old.samples.length, Math.round(toSec * rate))];
  const fresh = resampleLinear(spoken.samples, spoken.sampleRate, rate);
  // As loud as the line it replaces, without clipping.
  const [was, is] = [speechLevel(old.samples.subarray(from, to)), speechLevel(fresh)];
  let peak = 0;
  for (const sample of fresh) peak = Math.max(peak, Math.abs(sample));
  const gain = was > 0 && is > 0 ? Math.min(was / is, 0.97 / peak) : 1;
  const pcm = wavDataChunk(wav);
  return pcm16ToWav(Buffer.concat([pcm.subarray(0, from * 2), floatToPcm16(fresh.map((sample) => sample * gain)), pcm.subarray(to * 2)]), rate);
}

// narration.json with one line spoken again, or null when it does not tell of the narration the film has.
function recordWith(pkgDir: string, now: OpenFilm, index: number, text: string, track: SpokenTrack, spoken: ProduceAudioResult): ProduceAudioResult | null {
  let record: ProduceAudioResult;
  try {
    record = JSON.parse(fs.readFileSync(path.join(pkgDir, "narration.json"), "utf8")) as ProduceAudioResult;
  } catch {
    return null;
  }
  const shown = now.lines.map((line) => oneLine(stripSpokenMarkup(line)));
  if (!Array.isArray(record.segments) || oneLine(record.segments.map((segment) => segment.text).join(" ")) !== shown.join(" ")) return null;
  const by = track.totalSec - now.totalSec;
  // A line too short for a scene of its own shares a segment with its neighbour.
  let line = 0, word = 0;
  let changed = -1;
  const segments = record.segments.map((segment, i): SegmentAudioInfo => {
    const held: string[] = [];
    let mine = false;
    while (line < shown.length && oneLine(held.join(" ")) !== oneLine(segment.text)) {
      mine ||= line === index;
      held.push(shown[line]);
      line += 1;
    }
    if (mine) changed = i;
    const next = mine ? held.map((one, k) => (line - held.length + k === index ? oneLine(stripSpokenMarkup(text)) : one)).join(" ") : segment.text;
    const startOffset = segment.startOffset + (changed >= 0 && i > changed ? by : 0), duration = segment.duration + (mine ? by : 0);
    const words = track.words.slice(word, word += tokensOf(next).length).map((one) => ({ word: one.word, punctuated_word: wordText(one), start: Number((one.start - startOffset).toFixed(3)), end: Number((one.end - startOffset).toFixed(3)) }));
    return { ...segment, text: next, duration, startOffset, words };
  });
  // The film's check stands only while the new line passed it too.
  const { pronunciationCheck } = spoken;
  return {
    ...record,
    segments,
    shotDurations: record.shotDurations.map((sec, i) => (i === changed ? sec + by : sec)),
    totalAudioDuration: track.totalSec,
    words: [...track.words],
    ...(pronunciationCheck && pronunciationCheck.status !== "passed" ? { pronunciationCheck } : {}),
  };
}

/** Lets the film's computer voice say one line anew and puts it in the place of the old one. `beforeWriting` runs when the new line is spoken and nothing is written yet. */
export async function speakLine(
  filmId: string,
  change: { before: string; after: string },
  { synthesize = produceAudioPipeline, beforeWriting = () => {} }: { synthesize?: LineSynthesizer; beforeWriting?: () => void } = {},
): Promise<SpokenAt> {
  if (ownVoiceState(resolvePackageDir(filmId))) throw new RespeakError("This film is spoken by the owner's own recording. No other voice speaks in it.");
  const voice = computerVoice(open(filmId));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "spoken-line-"));
  try {
    const spoken = await synthesize(change.after, scratch, { ...voiceOptions(voice), ...(voice.language ? { language: voice.language } : {}) });
    const voiced = decodeWav(fs.readFileSync(spoken.voiceoverPath));
    // The film as it is now: the owner may have edited it while the voice was speaking.
    const now = open(filmId);
    const index = indexOfLine(now, change.before);
    const place = wordsOfLine(now, index);
    const [heardFrom, heardTo] = [spoken.words[0].start, spoken.words[spoken.words.length - 1].end];
    const track = trackWith(now, place, spoken.words);
    const wav = splice(fs.readFileSync(path.join(now.pkgDir, "voiceover.wav")), now.words[place.first].start, now.words[place.end - 1].end, {
      samples: voiced.samples.slice(Math.round(heardFrom * voiced.sampleRate), Math.round(heardTo * voiced.sampleRate)), sampleRate: voiced.sampleRate,
    });
    const script = scriptWith(now.pkgDir, index, change.after);
    const pair = linePair(now.film, now.lines[index], change.after) ?? change;
    const respoken: Respoken = { before: now, after: track, lines: [pair], version: Date.now().toString() };
    const along = moveAlong(now.film, respoken), builds = designProblem(filmId, now.pkgDir) === null;
    const record = recordWith(now.pkgDir, now, index, change.after, track, spoken);
    beforeWriting();
    return whereNow(changeVoice(now.pkgDir, now.film, [{ before: now.lines[index], after: oneLine(change.after) }], () => {
      replaceVoice(now.pkgDir, wav);
      writeNarrationTimings(now.pkgDir, [...track.words]);
      if (record) writeJsonAtomic(path.join(now.pkgDir, "narration.json"), record);
      writeScriptWithLog(now.pkgDir, script);
      return writeAlong(now.stored, along, now.pkgDir, builds);
    }), respoken);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// Swaps the narration in one step, so nobody hears half of it.
function replaceVoice(pkgDir: string, wav: Buffer): void {
  const target = path.join(pkgDir, "voiceover.wav"), temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, wav);
  fs.renameSync(temp, target);
}

// Where the changed line is in the film that was written.
function whereNow(film: Film, { lines }: Respoken): SpokenAt {
  return respokenSpan(film, lines) ?? { scene: 1, fromSec: 0, toSec: film.voiceover?.durationSec ?? 0 };
}

/** Writes the new words into the script, so the Voice Booth asks the owner for that line and only that line. The film keeps the old recording until then. */
export function waitForRecording(filmId: string, change: { before: string; after: string }): void {
  const now = open(filmId);
  writeScriptWithLog(now.pkgDir, scriptWith(now.pkgDir, indexOfLine(now, change.before), change.after));
}

/** Takes a line that was never recorded back out of the script. */
export function stopWaiting(filmId: string, change: { before: string; after: string }): void {
  const pkgDir = resolvePackageDir(filmId);
  const lines = scriptLines(readScriptText(pkgDir));
  const index = lines.findIndex((line) => oneLine(stripSpokenMarkup(line)) === oneLine(change.after));
  // Somebody changed the line again meanwhile: theirs stays.
  if (index >= 0) writeScriptWithLog(pkgDir, scriptWith(pkgDir, index, change.before));
}

/**
 * Puts the owner's newest recording of single lines into a film that their recording already speaks, and moves the film along.
 * Null when the film was spoken by another voice before, or its lines are not the same ones: such a film is timed anew.
 * A line the film cannot take is refused; the recording stays in the Voice Booth.
 */
export function respeakFromRecording(filmId: string, texts: readonly string[] = scriptLines(readScriptText(resolvePackageDir(filmId))), beforeReplacing: () => void = () => {}): { narration: ProduceAudioResult; at: SpokenAt } | null {
  const pkgDir = resolvePackageDir(filmId), stored = readStoredFilm(filmId);
  if (stored?.source !== "package" || !stored.film.voiceover || ownVoiceState(pkgDir)?.state !== "timed") return null;
  let earlier: ProduceAudioResult;
  try {
    earlier = JSON.parse(fs.readFileSync(path.join(pkgDir, "narration.json"), "utf8")) as ProduceAudioResult;
  } catch {
    return null;
  }
  const next = ownNarration(pkgDir, texts);
  if (!Array.isArray(earlier.segments) || !earlier.words?.length || earlier.segments.length !== next.segments.length) return null;
  const respoken: Respoken = {
    before: { words: earlier.words, totalSec: earlier.totalAudioDuration },
    after: { words: next.words, totalSec: next.totalSec },
    lines: next.segments.flatMap(({ text }, i) => (oneLine(text) === oneLine(earlier.segments[i].text) ? [] : [{ before: earlier.segments[i].text, after: text }])),
    version: Date.now().toString(),
  };
  try {
    const moved = moveAlong(stored.film, respoken);
    const wholeNarration = !moved.film.audioClips?.some(isVoiceoverClip) && (moved.film.voiceover?.speed ?? 1) === 1;
    const syncedCaptions = !filmCaptionsOff(moved.film) && !moved.film.captions?.includes("-->") && wholeNarration
      ? timedWordsToVtt(next.words) || undefined
      : undefined;
    const along = syncedCaptions
      ? {
          film: { ...moved.film, captions: syncedCaptions },
          ...(moved.uneditedFilm ? { uneditedFilm: { ...moved.uneditedFilm, captions: syncedCaptions } } : {}),
          ...(moved.baseFilm ? { baseFilm: { ...moved.baseFilm, captions: syncedCaptions } } : {}),
        }
      : moved;
    const builds = designProblem(filmId, pkgDir) === null;
    let narration!: ProduceAudioResult;
    const written = changeVoice(pkgDir, stored.film, respoken.lines, () => {
      narration = publishOwnNarration(pkgDir, texts, beforeReplacing);
      return along.film === stored.film ? along.film : writeAlong(stored, along, pkgDir, builds);
    });
    return { narration, at: whereNow(written, respoken) };
  } catch (error) {
    if (error instanceof RespeakError) throw new RespeakError(`${error.message} Your recording is kept in the Voice Booth.`);
    throw error;
  }
}
