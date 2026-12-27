/**
 * File Description: The owner's own recording as the voice of a film. Finds each written line in a Voice Booth take, remembers which part of which take speaks it, and puts the narration together from those parts, so a changed line needs only that line recorded again and the rest stays exactly as it was spoken.
 * Inputs and outputs: a package folder, the script's lines, a take and the words recognised in it -> voice-booth/own-voice.json, the lines still to record, and the joined samples with the timing of every line and word.
 * Used by: backend/audio.ts, backend/reelCut/build.ts, backend/endCard/voice.ts, backend/preview/voiceBoothRoutes.ts, backend/pipeline/recordedNarration.ts, backend/server/routes/voiceover.ts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sha256File, wordsOfTake } from "./audio/voiceBooth/takeWords";
import type { BoothChild } from "./audio/voiceBooth/childRun";
import { writeJsonAtomic } from "./fsAtomic";
import { falseStarts } from "./audio/voiceBooth/falseStarts";
import { hearLines, saidInstead, transcriptWords, whyLineIsNotJudged } from "./narrationLines";
import { DEFAULT_PRONUNCIATION_LEXICON, type NarrationLineReport } from "./narrationPronunciation";
import { decodeWav, distributeWordTimings, encodeWav, type PunctuatedWord, type SegmentAudioInfo, type TimedWord } from "./pcm";
import { OWN_RECORDING } from "./voiceOfChoice";

/** The part of a take that speaks one line, in samples, with the line's words timed from the start of that part. */
interface OwnLine {
  text: string;
  takeId: string;
  sampleRate: number;
  from: number;
  to: number;
  words: PunctuatedWord[];
  /** Why the line could not be compared with what was said, when it could not. */
  notJudged?: string;
  /** Words that were heard differently; they do not block. */
  differences?: Array<{ written: string; heard: string }>;
}

/** A line that needs recording, and why. */
export interface LineToRecord {
  line: number;
  text: string;
  why: string;
  /** Set when it is a line of the Short's own cut, not of the film's script. */
  short?: true;
}

/** A line the owner said in other words than the written ones. */
export interface SaidLine {
  line: number;
  written: string;
  /** What they said; empty when they left the line out. */
  said: string;
}

/** Which narration of a film is meant: the film's own, or that of its Short when the Short is cut from it. */
export type OwnVoicePart = "film" | "short";

/** A narration put together from the owner's recording. */
export interface OwnNarration {
  segments: SegmentAudioInfo[];
  shotDurations: number[];
  totalSec: number;
  words: PunctuatedWord[];
  lines: NarrationLineReport;
  /** The take that already is this narration, sample for sample, or null when parts of several takes were joined. */
  wholeTake: string | null;
  /** Joins the parts; only needed when no take is the whole narration. */
  wav: () => Buffer;
}

/** Hears a WAV file again; undefined when this computer has no recogniser. */
export type HearAgain = (wavPath: string, durationSec: number) => TimedWord[] | undefined | Promise<TimedWord[] | undefined>;

/** Raised when the film's voice is the owner's recording and a line of the script is not in it. */
export class OwnVoiceLinesError extends Error {
  readonly lines: LineToRecord[];

  // Names every line to record and says that nothing was replaced.
  constructor(lines: LineToRecord[], part: OwnVoicePart = "film") {
    super(`This ${part} is spoken by your own recording, and it does not say ${lines.length === 1 ? "one line" : `${lines.length} lines`} of the script as written: ${describeLines(lines)}. `
      + "Your recording was kept and no other voice was used. Open the Voice Booth, record only "
      + `${lines.length === 1 ? "that line" : "those lines"} and press "Use for this film"; or generate another voice in the Studio if you want one.`);
    this.name = "OwnVoiceLinesError";
    this.lines = lines;
  }
}

/** Speech slower than this many letters a second is normal; a stretch with far fewer seconds than its letters need does not hold the line. */
const LETTERS_PER_SEC = 14;
/** The share of that time a line needs at least before it counts as spoken. */
const SPOKEN_SHARE = 0.4;
/** How far before the first word of a line the cut to it may be made. */
const LEAD_SEC = 0.3;
/** Fade at a join between two takes, inside the pause. */
const JOIN_FADE_SEC = 0.01;
/** This many words said in the place of a line that was not heard are another way to say it; fewer are stray sounds. */
const REPHRASED_WORDS = 3;
/** Shortest line that may be a scene of its own; a shorter one joins its neighbour. */
const MIN_SCENE_SEC = 0.5;

const spoken = (text: string): string => text.replace(/\s+/g, " ").trim();
const boothDir = (pkgDir: string): string => path.join(pkgDir, "voice-booth");
const takeDirOf = (pkgDir: string, takeId: string): string => path.join(boothDir(pkgDir), "takes", takeId);

/** Names lines for a message. */
export function describeLines(lines: LineToRecord[]): string {
  return lines.map(({ line, text, why, short }) => `${short ? "the Short's " : ""}line ${line} ("${text.length > 80 ? `${text.slice(0, 77).trimEnd()}...` : text}") ${why}`).join("; ");
}

// Reads a JSON file, or undefined when it is missing or unreadable.
function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

// The remembered lines whose take is still there.
function readOwnLines(pkgDir: string): OwnLine[] {
  const stored = readJson<{ lines?: OwnLine[] }>(path.join(boothDir(pkgDir), "own-voice.json"))?.lines;
  return Array.isArray(stored) ? stored.filter((line) => fs.existsSync(path.join(takeDirOf(pkgDir, line.takeId), "master.wav"))) : [];
}

// Remembers lines; the file is replaced in one step.
function writeOwnLines(pkgDir: string, lines: OwnLine[]): void {
  writeJsonAtomic(path.join(boothDir(pkgDir), "own-voice.json"), { lines });
}

// Cuts whole sentences out of a longer recorded line, so leaving a sentence out needs no new recording.
function sentencesOf(pkgDir: string, line: OwnLine, text: string): OwnLine | undefined {
  const wanted = text.split(" "), written = line.words.map((word) => word.punctuated_word);
  if (wanted.length === 0 || wanted.length >= written.length || line.notJudged) return undefined;
  const ends = (word: string | undefined): boolean => word === undefined || /[.!?]["')\]]*$/.test(word);
  const at = written.findIndex((_, i) => ends(written[i - 1]) && wanted.every((word, k) => written[i + k] === word));
  const end = at + wanted.length;
  if (at < 0 || !ends(written[end - 1])) return undefined;
  const { samples } = decodeWav(fs.readFileSync(path.join(takeDirOf(pkgDir, line.takeId), "master.wav")));
  const cut = (i: number): number => quietest(samples, line.sampleRate, line.from / line.sampleRate + line.words[i - 1].end - 0.05, line.from / line.sampleRate + line.words[i].start);
  const from = at === 0 ? line.from : cut(at), to = end === written.length ? line.to : cut(end);
  const moved = (from - line.from) / line.sampleRate;
  return {
    ...line, text, from, to, differences: undefined,
    words: line.words.slice(at, end).map((word) => ({ ...word, start: Number((word.start - moved).toFixed(3)), end: Number((word.end - moved).toFixed(3)) })),
  };
}

// The remembered part for every line of the script. A line written twice takes its two recordings in turn.
function partsFor(pkgDir: string, texts: readonly string[]): Array<OwnLine | undefined> {
  const stored = readOwnLines(pkgDir);
  const used = new Map<string, number>();
  return texts.map((text) => {
    const key = spoken(text);
    const same = stored.filter((line) => line.text === key);
    const n = used.get(key) ?? 0;
    used.set(key, n + 1);
    if (same.length > 0) return same[Math.min(n, same.length - 1)];
    for (const line of stored) {
      const part = sentencesOf(pkgDir, line, key);
      if (part) return part;
    }
    return undefined;
  });
}

/** The takes that speak lines of the film's own voice already. */
export function usedTakes(pkgDir: string): Set<string> {
  return new Set(readOwnLines(pkgDir).map(({ takeId }) => takeId));
}

/** The lines of the script that no recording of the owner speaks yet. */
export function linesToRecord(pkgDir: string, texts: readonly string[]): LineToRecord[] {
  return partsFor(pkgDir, texts).flatMap((part, i) => (part ? [] : [{ line: i + 1, text: spoken(texts[i]), why: "is not recorded" }]));
}

// The folder that holds a narration of the film.
const voiceDirOf = (pkgDir: string, part: OwnVoicePart): string => (part === "short" ? path.join(pkgDir, "reel") : pkgDir);

// The take a narration's voiceover.wav is a copy of, when it is one the owner recorded (or a cleaned copy of one).
function attachedOwnTake(pkgDir: string, part: OwnVoicePart): string | undefined {
  const voice = path.join(voiceDirOf(pkgDir, part), "voiceover.wav");
  const takes = path.join(boothDir(pkgDir), "takes");
  if (!fs.existsSync(voice) || !fs.existsSync(takes)) return undefined;
  const { size } = fs.statSync(voice);
  const masters = fs.readdirSync(takes).map((takeId) => ({ takeId, file: path.join(takes, takeId, "master.wav") })).filter(({ file }) => fs.existsSync(file));
  const sameSize = masters.filter(({ file }) => fs.statSync(file).size === size);
  if (sameSize.length === 0) return undefined;
  const voiceSha = sha256File(voice);
  const isOwn = (takeId: string, seen: string[] = []): boolean => {
    const meta = readJson<{ source?: string; sourceSha256?: string }>(path.join(takes, takeId, "take.json"));
    if (meta?.source !== "film-narration") return true;
    const from = masters.find((other) => other.takeId !== takeId && !seen.includes(other.takeId) && sha256File(other.file) === meta.sourceSha256);
    return from !== undefined && isOwn(from.takeId, [...seen, takeId]);
  };
  return sameSize.find(({ takeId, file }) => sha256File(file) === voiceSha && isOwn(takeId))?.takeId;
}

/** How the film's voice relates to the owner's recordings: "timed" when narration.json was made from them, "untimed" when a take was attached without it, null when another voice speaks. */
export function ownVoiceState(pkgDir: string, part: OwnVoicePart = "film"): { state: "timed" } | { state: "untimed"; takeId: string } | null {
  if (!fs.existsSync(boothDir(pkgDir))) return null;
  if (readJson<{ ttsBackend?: unknown }>(path.join(voiceDirOf(pkgDir, part), "narration.json"))?.ttsBackend === OWN_RECORDING) return { state: "timed" };
  const takeId = attachedOwnTake(pkgDir, part);
  return takeId ? { state: "untimed", takeId } : null;
}

// Finds the quietest moment between two times, as a sample index, so a cut never falls into a word.
function quietest(samples: Float32Array, rate: number, fromSec: number, toSec: number): number {
  const size = Math.max(1, Math.round(rate * 0.02));
  const first = Math.max(0, Math.round(fromSec * rate));
  const last = Math.min(samples.length, Math.round(toSec * rate));
  let best = Math.max(first, Math.min(last, samples.length));
  let least = Infinity;
  for (let at = first; at + size <= last; at += Math.max(1, size >> 1)) {
    let energy = 0;
    for (let i = at; i < at + size; i += 1) energy += samples[i] * samples[i];
    if (energy <= least) {
      least = energy;
      best = at + (size >> 1);
    }
  }
  return best;
}

/** Times the written words of a line by the words heard for it: a word heard as written keeps its time, and the others share the time between their neighbours. */
function timeWrittenWords(text: string, heard: readonly TimedWord[], startSec: number, endSec: number): PunctuatedWord[] {
  const written = spoken(text).split(" ").filter(Boolean);
  const plain = (word: string) => transcriptWords(word).join("");
  const a = written.map(plain), b = heard.map((word) => plain(word.punctuated_word ?? word.word));
  const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) common[i][j] = a[i] && a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] && a[i] === b[j]) pairs.push([i++, j++]);
    else if (common[i + 1][j] >= common[i][j + 1]) i += 1;
    else j += 1;
  }
  const out: PunctuatedWord[] = [];
  let i = 0, j = 0, clock = startSec;
  for (const [nextI, nextJ] of [...pairs, [a.length, b.length] as [number, number]]) {
    const limit = nextJ < b.length ? heard[nextJ].start : endSec;
    if (nextI > i) {
      const from = Math.max(clock, j < nextJ ? heard[j].start : clock);
      const to = Math.max(from + 0.01 * (nextI - i), Math.min(limit, j < nextJ ? heard[nextJ - 1].end : limit));
      out.push(...distributeWordTimings(written.slice(i, nextI).join(" "), to - from, from));
      clock = to;
    }
    if (nextI < a.length) {
      const start = Math.max(clock, heard[nextJ].start), end = Math.max(start + 0.01, heard[nextJ].end);
      out.push(...distributeWordTimings(written[nextI], end - start, start));
      clock = end;
    }
    i = nextI + 1;
    j = nextJ + 1;
  }
  return out;
}

// Splits a stretch of speech among lines that recognition cannot judge, by their length, at the quietest moment near each boundary.
function shareOut(lines: readonly string[], samples: Float32Array, rate: number, fromSec: number, toSec: number): Array<{ from: number; to: number }> {
  const letters = lines.map((line) => Math.max(1, spoken(line).length));
  const total = letters.reduce((sum, n) => sum + n, 0);
  const cuts = [fromSec];
  let sum = 0;
  for (const n of letters.slice(0, -1)) {
    sum += n;
    const at = fromSec + (toSec - fromSec) * (sum / total);
    const reach = Math.min(0.8, (toSec - fromSec) / lines.length / 3);
    cuts.push(quietest(samples, rate, Math.max(cuts[cuts.length - 1], at - reach), at + reach) / rate);
  }
  return lines.map((_, i) => ({ from: cuts[i], to: cuts[i + 1] ?? toSec }));
}

/**
 * Finds the lines a take speaks and remembers them. `readFrom` is the script the take was read from, when it is known: then
 * only its lines are looked for. A line that sounds missing, cut off or repeated is heard once more on its own, and is only
 * refused when both listens agree. With `asSpoken` such a line is no fault: the owner said it that way, so it is remembered with
 * the words they said, and `said` names it; a word or a line they started twice never becomes the script. That needs most of the lines in the take; a take of a few lines is judged as written.
 * With `keep: false` nothing is remembered: the answer only tells what would be.
 */
export async function learnTake(options: {
  pkgDir: string;
  takeId: string;
  texts: readonly string[];
  words: readonly TimedWord[];
  readFrom?: readonly string[];
  hearAgain: HearAgain;
  asSpoken?: boolean;
  keep?: boolean;
}): Promise<{ learned: number; refused: LineToRecord[]; said: SaidLine[] }> {
  const { pkgDir, takeId, texts, hearAgain } = options;
  let { words } = options;
  const read = options.readFrom && new Set(options.readFrom.map(spoken));
  const wanted = texts.map((text, i) => ({ text: spoken(text), line: i + 1 }));
  const known = read ? wanted.filter(({ text }) => read.has(text)) : [];
  const lines = known.length > 0 ? known : wanted;
  const wav = decodeWav(fs.readFileSync(path.join(takeDirOf(pkgDir, takeId), "master.wav")));
  const rate = wav.sampleRate, endSec = wav.samples.length / rate;

  // What was heard of each line.
  const hear = () => hearLines(lines.map(({ text }) => text), words.map((word) => word.word).join(" "), DEFAULT_PRONUNCIATION_LEXICON);
  let hearings = hear();
  const reasons = lines.map(({ text }) => whyLineIsNotJudged(text));
  const asSpoken = options.asSpoken === true && hearings.filter(({ fault }) => fault?.kind !== "missing").length * 2 >= lines.length;
  if (asSpoken) {
    const tries = falseStarts(words, lines.map(({ text }) => text));
    words = words.filter((_, i) => !tries.some(({ from, to }) => i >= from && i < to));
    hearings = hear();
  }
  // The transcript words, each with the recognised word it came from.
  const tokens = words.flatMap((word) => transcriptWords(word.word).map(() => word));
  // A line said in other words holds everything said in its place.
  const spans = hearings.map(({ span: written, reach, fault }, i) => {
    const instead = reach && reach.to - reach.from >= (fault?.kind === "missing" ? REPHRASED_WORDS : 1) ? reach : null;
    const span = asSpoken && fault ? instead : fault?.kind === "missing" ? null : written;
    return span && !reasons[i] ? { from: tokens[span.from].start, to: tokens[span.to - 1].end } : undefined;
  });
  // Lines that cannot be judged lie between the ones that can.
  for (let i = 0; i < lines.length; i += 1) {
    if (!reasons[i]) continue;
    let end = i;
    while (end < lines.length && reasons[end]) end += 1;
    const before = spans.slice(0, i).reverse().find(Boolean)?.to;
    const after = spans.slice(end).find(Boolean)?.from;
    const inside = words.filter((word) => word.start >= (before ?? 0) && word.end <= (after ?? endSec));
    const from = before ?? inside[0]?.start ?? 0, to = after ?? inside[inside.length - 1]?.end ?? endSec;
    shareOut(lines.slice(i, end).map(({ text }) => text), wav.samples, rate, from, to).forEach((share, k) => { spans[i + k] = share; });
    i = end - 1;
  }

  const found = lines.map((_, i) => spans[i]).map((span, i) => ({ span, i })).filter((entry) => entry.span !== undefined);
  const cuts = found.map(({ span }, k) => (k === 0 ? 0 : quietest(wav.samples, rate, Math.max(found[k - 1].span!.to - 0.05, span!.from - LEAD_SEC), span!.from)));
  const learned: OwnLine[] = [], refused: LineToRecord[] = [], said: SaidLine[] = [];
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "own-voice-"));
  try {
    for (const [i, { text: written, line }] of lines.entries()) {
      let text = written;
      const k = found.findIndex((entry) => entry.i === i);
      const span = spans[i];
      if (!span && !reasons[i] && asSpoken) {
        said.push({ line, written, said: "" });
        continue;
      }
      const enough = span && span.to - span.from >= SPOKEN_SHARE * (text.length / LETTERS_PER_SEC) * (reasons[i] ? 1 : 0.5);
      if (!span || (reasons[i] && !enough)) {
        refused.push({ line, text, why: "was not heard in this recording" });
        continue;
      }
      const from = cuts[k], to = cuts[k + 1] ?? wav.samples.length;
      const fault = reasons[i] ? null : hearings[i].fault;
      const mine = words.filter((word) => word.start >= span.from - 0.001 && word.end <= span.to + 0.001);
      if (fault) {
        const file = path.join(scratch, `line-${line}.wav`);
        fs.writeFileSync(file, encodeWav(wav.samples.slice(from, to), rate));
        const again = await hearAgain(file, (to - from) / rate);
        if (!again || hearLines([text], again.map((word) => word.word).join(" "), DEFAULT_PRONUNCIATION_LEXICON)[0].fault) {
          if (!asSpoken) {
            refused.push({ line, text, why: `is ${fault.kind} in this recording` });
            continue;
          }
          text = saidInstead(written, mine.map((word) => word.punctuated_word ?? word.word));
          if (text !== written) said.push({ line, written, said: text });
          if (!text) continue;
        }
      }
      const start = from / rate;
      learned.push({
        text, takeId, sampleRate: rate, from, to,
        words: timeWrittenWords(text, mine, span.from, span.to).map((word) => ({ ...word, start: Number((word.start - start).toFixed(3)), end: Number((word.end - start).toFixed(3)) })),
        ...(reasons[i] ? { notJudged: reasons[i] } : {}),
        ...(hearings[i].differences.length > 0 && !reasons[i] ? { differences: hearings[i].differences } : {}),
      });
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  if (learned.length > 0 && options.keep !== false) {
    // The newest recording of a line replaces the earlier one.
    const now = new Set(learned.map(({ text }) => text));
    writeOwnLines(pkgDir, [...readOwnLines(pkgDir).filter(({ text }) => !now.has(text)), ...learned]);
  }
  return { learned: learned.length, refused, said };
}

/** Moves the remembered lines onto a cleaned copy of the joined narration, which has the same timing. */
export function moveOwnLinesTo(pkgDir: string, takeId: string, texts: readonly string[]): void {
  const parts = partsFor(pkgDir, texts);
  if (parts.some((part) => !part)) return;
  const wav = decodeWav(fs.readFileSync(path.join(takeDirOf(pkgDir, takeId), "master.wav")));
  let at = 0;
  const moved = (parts as OwnLine[]).map((part, i) => {
    const from = at;
    at += Math.round(((part.to - part.from) * wav.sampleRate) / part.sampleRate);
    return { ...part, takeId, sampleRate: wav.sampleRate, from, to: i === parts.length - 1 ? wav.samples.length : at };
  });
  if (Math.abs(at - wav.samples.length) > wav.sampleRate * 0.05) return;
  const now = new Set(moved.map(({ text }) => text));
  writeOwnLines(pkgDir, [...readOwnLines(pkgDir).filter(({ text }) => !now.has(text)), ...moved]);
}

/** Puts the script's narration together from the owner's recordings, or throws naming the lines that are not recorded. */
export function ownNarration(pkgDir: string, texts: readonly string[], part: OwnVoicePart = "film"): OwnNarration {
  const missing = linesToRecord(pkgDir, texts);
  if (missing.length > 0) throw new OwnVoiceLinesError(missing, part);
  const parts = partsFor(pkgDir, texts) as OwnLine[];
  const masters = new Map([...new Set(parts.map(({ takeId }) => takeId))].map((takeId) => [takeId, decodeWav(fs.readFileSync(path.join(takeDirOf(pkgDir, takeId), "master.wav")))]));
  const rate = parts[0].sampleRate;
  if (parts.some((part) => part.sampleRate !== rate)) throw new Error("The recordings of this film have different sample rates, so they cannot be joined. Record the changed lines in the Voice Booth again.");
  const joined = (i: number): boolean => i > 0 && i < parts.length && parts[i - 1].takeId === parts[i].takeId && parts[i - 1].to === parts[i].from;
  const wholeTake = parts[0].from === 0 && parts.every((_, i) => i === 0 || joined(i)) && parts[parts.length - 1].to === masters.get(parts[0].takeId)?.samples.length
    ? parts[0].takeId : null;

  // A line too short to be a scene of its own joins the one before it (the first joins the next).
  const scenes: OwnLine[][] = [];
  const seconds = (scene: OwnLine[]) => scene.reduce((sum, part) => sum + part.to - part.from, 0) / rate;
  for (const part of parts) {
    const last = scenes[scenes.length - 1];
    if (last && (seconds([part]) < MIN_SCENE_SEC || seconds(last) < MIN_SCENE_SEC)) last.push(part);
    else scenes.push([part]);
  }

  const words: PunctuatedWord[] = [], segments: SegmentAudioInfo[] = [], shotDurations: number[] = [];
  let clock = 0;
  for (const scene of scenes) {
    const startOffset = clock / rate;
    const relative = scene.flatMap((part) => {
      const lead = clock / rate - startOffset;
      clock += part.to - part.from;
      return part.words.map((word) => ({ ...word, start: Number((word.start + lead).toFixed(3)), end: Number((word.end + lead).toFixed(3)) }));
    });
    const duration = clock / rate - startOffset;
    const text = scene.map((part) => part.text).join(" ");
    segments.push({ text, duration, startOffset, words: relative, utterances: [{ start: 0, end: duration, transcript: text }] });
    shotDurations.push(duration);
    words.push(...relative.map((word) => ({ ...word, start: Number((word.start + startOffset).toFixed(3)), end: Number((word.end + startOffset).toFixed(3)) })));
  }

  // A listed name heard as another word is shown with its moment, any other word only as heard differently.
  const listed = new Set(DEFAULT_PRONUNCIATION_LEXICON.map((entry) => entry.written));
  let begin = 0;
  const heardOtherwise = parts.flatMap((part, i) => {
    const partStart = begin;
    begin += (part.to - part.from) / rate;
    return (part.differences ?? []).map((difference) => {
      const word = part.words.find((one) => transcriptWords(one.word).join("") === transcriptWords(difference.written).join(""));
      return { line: i + 1, ...difference, atSec: partStart + (word?.start ?? 0) };
    });
  });
  const lines: NarrationLineReport = {
    checked: parts.filter((part) => !part.notJudged).length,
    notJudged: parts.flatMap((part, i) => (part.notJudged ? [{ line: i + 1, reason: part.notJudged }] : [])),
    heardAgain: [],
    differences: heardOtherwise.filter(({ written }) => !listed.has(written)).map(({ line, written, heard }) => ({ line, written, heard })),
    namesToCheck: heardOtherwise.filter(({ written }) => listed.has(written)),
  };
  const wav = (): Buffer => {
    const out = new Float32Array(clock);
    const fade = Math.round(JOIN_FADE_SEC * rate);
    let at = 0;
    parts.forEach((part, i) => {
      const piece = masters.get(part.takeId)!.samples.slice(part.from, part.to);
      for (let n = 0; n < Math.min(fade, piece.length); n += 1) {
        if (i > 0 && !joined(i)) piece[n] *= n / fade;
        if (i < parts.length - 1 && !joined(i + 1)) piece[piece.length - 1 - n] *= n / fade;
      }
      out.set(piece, at);
      at += piece.length;
    });
    return encodeWav(out, rate);
  };
  return { segments, shotDurations, totalSec: clock / rate, words, lines, wholeTake, wav };
}

/** Hears one cut-out line with the Booth's recogniser, outside the take folders. */
export function hearWithBooth(child?: BoothChild): HearAgain {
  return async (wavPath) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-voice-line-"));
    try {
      fs.copyFileSync(wavPath, path.join(dir, "master.wav"));
      return (await wordsOfTake(dir, child))?.words;
    } catch {
      // Nothing recognised in the cut-out line: the first hearing stands.
      return undefined;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}
