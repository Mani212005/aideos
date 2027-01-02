/**
 * File Description: Uses a Voice Booth take in a film: attaches a processed take as the film's narration (keeping the earlier narration and its timings), saves word timings and captions for it, says what the owner said in other words than the script, and keeps a copy of the owner's recording before another voice replaces it.
 * Inputs and outputs: a film id, a take id and the recogniser or aligner to hear it with -> the film's narration, timings and script changed, and the result the routes answer with; attaches of one film run in turn.
 * Used by: backend/preview/voiceBoothRoutes.ts, backend/server/routes/voiceover.ts and the tests and journeys of the Voice Booth.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { publishOwnNarration, writeNarrationTimings } from "../../audio";
import { prepareDefaultSoundtrack } from "../../defaultSoundtrack";
import { buildDesign } from "../../designSpec/build";
import { giveShortVoice, giveVoice, type NarrationSpine } from "../../filmRetime";
import { describeLines, hearWithBooth, learnTake, linesToRecord, moveOwnLinesTo, ownVoiceState, type LineToRecord, type SaidLine } from "../../ownVoice";
import { readStoredFilm, writeFilm } from "../../pipeline/filmStore";
import { hasShortScriptFile, readScriptText, readShortScriptText, writeScriptWithLog, writeShortScriptWithLog } from "../../narrationLog";
import { recordReelStatus } from "../../reelCut/build";
import { snapshotShort } from "../../reelCut/shortUndo";
import { readReelFilm, reelSourceFingerprint, writeReelFilm } from "../../reelCut/store";
import { plainTextToTaggedScript } from "../../scriptIntake";
import { buildFilmPartsFromScript, isDesigned, withBuiltScenes } from "../../scriptToFilm";
import { scriptSaying } from "../../storyScript";
import { deliveryTimeline } from "../../../src/dl/delivery";
import { timedWordsToVtt } from "../../../src/dl/captionsParser";
import { HOUSE_PACE } from "../../../src/dl/pacingProfile";
import { filmCaptionsOff } from "../../../src/dl/productionControls";
import { filmSchema, filmUnderFloorMessage, MIN_SCENE_DURATION_SEC, type Film } from "../../../src/dl/schema";
import type { TimedWord } from "../../pcm";
import { readTimedWords } from "../../timedWords";
import { sameBytes, voiceBoothTakesDir } from "./attachedTake";
import { probeAudioDurationSecAsync, type BoothChild } from "./childRun";
import { recogniseInBackground, wordsOfTake } from "./takeWords";
import { spokenLines, filmLines, shortLines, shortLinesToRecord, spineOf, refusedRecording } from "./filmLines";
import { takeFolder, takeWithoutFalseStarts } from "./cleanTake";
import { TAKE_ID, VoiceBoothTakeNotFoundError, type VoiceBoothAligner, type VoiceBoothAttachResult, type VoiceBoothCaptionStatus, type VoiceBoothProcessResult } from "./boothTypes";
import { isSafeId } from "../../studioRequest";
import type { TranscribedWord } from "../../transcribe";
import { RespeakError } from "../../filmRespeak";
import { respeakFromRecording } from "../../spokenLine";
import { awaitedLine } from "../../studioChat/chat";
import { teamRunner } from "../../team/studioTeam";
import { resolvePackageDir } from "../../videoPackageLoader";
import { autoCheckpointFilm } from "../../filmVersions/store";
import { holdVoice } from "../../voiceVersions";
import { sha256File } from "../../sha256";

/** Re-exported from boothTypes so existing callers keep one error type for missing takes. */
export { VoiceBoothTakeNotFoundError };

/** Thrown when rebuilding Short scenes would remove drawings/design from an already-designed Short without confirmation. */
export class ShortDesignedError extends Error {
  readonly code = "short_designed";
}

/**
 * Checks before publishing any Short narration whether an existing drawn Short (reel/film.json with scene/design)
 * has a different number of scenes than the incoming lines. Returns null when the Short may take the new voice;
 * returns a plain one-sentence refusal so every file under reel/ stays byte-for-byte untouched until new scenes exist.
 */
export function drawnShortMismatch(
  filmId: string,
  incomingLineCount: number,
  source: "recording" | "voice" = "recording",
): { existingScenes: number; incomingLines: number; message: string } | null {
  const existingReel = readReelFilm(filmId);
  if (!existingReel || !isDesigned(existingReel)) return null;
  if (incomingLineCount === existingReel.shots.length) return null;
  const scenesWord = existingReel.shots.length === 1 ? "scene" : "scenes";
  const linesWord = incomingLineCount === 1 ? "line" : "lines";
  const message = source === "voice"
    ? `The Short still plays with its old voice, because it has ${existingReel.shots.length} ${scenesWord} and the script has ${incomingLineCount} ${linesWord}. Ask your team for new scenes for the changed lines.`
    : `Your recording is saved. The Short still plays with its old voice, because it has ${existingReel.shots.length} ${scenesWord} and you read ${incomingLineCount} ${linesWord}. Ask your team for new scenes for the changed lines.`;
  return { existingScenes: existingReel.shots.length, incomingLines: incomingLineCount, message };
}

/** Result of updating or materializing a Short manifest for a new Short voice. */
export interface MaterializeShortResult {
  outcome: "retimed" | "built" | "kept" | "none";
  needsScenes?: boolean;
  plainTemplateNotice?: boolean;
  message?: string;
}

/** The pipeline writes a narration and its timings in one run, so they are at most this far apart. */
const TIMING_WRITE_TOLERANCE_MS = 60_000;

/** Timing files a film carries beside one narration; the earlier ones are kept with it before they are replaced. */
const NARRATION_COMPANIONS = ["voiceover_words.json", "captions.vtt"] as const;

// True when the take was cleaned without cuts from exactly the narration now at dest and is just as long, so timings made for dest still fit it.
async function cleanedFromCurrentNarration(takeDir: string, dest: string, master: string): Promise<boolean> {
  if (!fs.existsSync(dest)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(takeDir, "take.json"), "utf8")) as {
      source?: unknown; sourceSha256?: unknown; metrics?: { cleanup?: { keptTiming?: unknown } };
    };
    if (meta.source !== "film-narration" || meta.metrics?.cleanup?.keptTiming !== true) return false;
    if (typeof meta.sourceSha256 !== "string" || meta.sourceSha256 !== sha256File(dest)) return false;
    return Math.abs(await probeAudioDurationSecAsync(dest) - await probeAudioDurationSecAsync(master)) <= 0.01;
  } catch {
    return false;
  }
}

// True when no timing file is clearly older than the narration. Earlier Booth versions replaced voiceover.wav without a log entry and left the old timings behind, which shows as a narration newer than its timings.
function timingsNotOlderThanNarration(destDir: string, narration: string): boolean {
  if (!fs.existsSync(narration)) return false;
  const written = fs.statSync(narration).mtimeMs;
  return NARRATION_COMPANIONS.every((name) => {
    const file = path.join(destDir, name);
    return fs.existsSync(file) && fs.statSync(file).mtimeMs >= written - TIMING_WRITE_TOLERANCE_MS;
  });
}

// Number of words in a saved voiceover_words.json, or undefined when it cannot be read.
function countSavedWords(file: string): number | undefined {
  try {
    const words = (JSON.parse(fs.readFileSync(file, "utf8")) as { words?: unknown }).words;
    return Array.isArray(words) ? words.length : undefined;
  } catch {
    return undefined;
  }
}

// Message for timings saved beside the narration: film.json is not re-timed, so the film's own captions and length still follow the earlier narration.
function savedTimingsMessage(wordCount: number, earlier: boolean): string {
  return `Word timings (${wordCount} words) and captions.vtt ${earlier ? "were already saved" : "were saved"} for this audio. `
    + "The film itself has not been re-timed: re-time or rebuild it before its captions and length match the new narration.";
}

// Reads the most recent attach-log entry for one narration path, or undefined when there is none.
function lastAttachFor(logPath: string, attachedPath: string): VoiceBoothAttachResult | undefined {
  if (!fs.existsSync(logPath)) return undefined;
  let last: VoiceBoothAttachResult | undefined;
  for (const line of fs.readFileSync(logPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as VoiceBoothAttachResult;
      if (entry && entry.attachedPath === attachedPath) last = entry;
    } catch {
      // A torn or foreign line says nothing about the current narration.
    }
  }
  return last;
}

interface AttachRequest {
  filmId: string;
  takeId: string;
  align?: VoiceBoothAligner;
  recogniser?: BoothChild;
  /** The script the take was read from, when the Booth knows it: only its lines are looked for. */
  readScript?: string;
  /** The owner takes the recording as it was spoken: where they said a line in other words, the script follows them. */
  asSpoken?: boolean;
  /** The take must say lines of the script, also when there is no voice yet to replace: it becomes the voice by one press, or the Studio picked it. */
  onlyScript?: boolean;
}

// The status of the timings already beside the narration when they fit the take, so it needs no recognition; undefined when they do not.
async function timingsThatFit(takeId: string, takeDir: string, destDir: string, last: VoiceBoothAttachResult | undefined): Promise<VoiceBoothCaptionStatus | undefined> {
  const dest = path.join(destDir, "voiceover.wav");
  const master = path.join(takeDir, "master.wav");
  if (!NARRATION_COMPANIONS.every((name) => fs.existsSync(path.join(destDir, name)))) return undefined;
  const lastFits = last !== undefined && ["saved", "kept", "retimed"].includes(last.captions?.status);
  if (fs.existsSync(dest) && sameBytes(dest, master)) {
    // A repeat attach whose timings this take already saved keeps them instead of aligning again.
    if (!last || last.takeId !== takeId || !lastFits) return undefined;
    if (last.captions.status !== "saved") return last.captions;
    // A film with a script can be timed to a recording that an earlier version only saved the words of.
    if (filmLines(path.dirname(path.dirname(path.dirname(takeDir)))).length > 0) return undefined;
    const wordCount = last.captions.wordCount ?? 0;
    return { status: "saved", wordCount, message: savedTimingsMessage(wordCount, true) };
  }
  // A take cleaned from exactly this narration without any cut keeps its timing, so the timings beside it still fit,
  // but only when those timing files belong to that narration: an earlier attach that left them out of date means they do not.
  if (!(last ? lastFits : timingsNotOlderThanNarration(destDir, dest))) return undefined;
  if (!await cleanedFromCurrentNarration(takeDir, dest, master)) return undefined;
  const wordCount = countSavedWords(path.join(destDir, "voiceover_words.json"));
  // Timings saved for a new recording fit this copy too, but the film was not re-timed to that recording.
  return last?.captions.status === "saved" ? {
    status: "saved",
    ...(wordCount !== undefined ? { wordCount } : {}),
    message: savedTimingsMessage(wordCount ?? 0, true),
  } : {
    status: "kept",
    ...(wordCount !== undefined ? { wordCount } : {}),
    message: "This cleaned narration keeps the exact timing of the narration it replaces, so its word timings and captions.vtt were kept and still match. "
      + "The film does not need re-timing.",
  };
}

// Copies the narration and its timings to a folder of their own before they are replaced; null when the film had none.
function keepEarlierNarration(pkgDir: string, destDir: string, takeKind: "long" | "short"): string | null {
  const files = ["voiceover.wav", ...NARRATION_COMPANIONS].filter((name) => fs.existsSync(path.join(destDir, name)));
  if (!files.length) return null;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const keepDir = path.join(pkgDir, "voice-booth", "replaced", `${stamp}-${takeKind}-${crypto.randomBytes(3).toString("hex")}`);
  fs.mkdirSync(keepDir, { recursive: true });
  for (const name of files) fs.copyFileSync(path.join(destDir, name), path.join(keepDir, name));
  return keepDir;
}

// Keeps a copy of the owner's recording before another voice, chosen in the Studio, replaces it.
export function keepOwnRecording(pkgDir: string, takeKind: "long" | "short" = "long"): void {
  const part = takeKind === "short" ? "short" : "film";
  const destDir = takeKind === "short" ? path.join(pkgDir, "reel") : pkgDir;
  if (ownVoiceState(pkgDir, part)) keepEarlierNarration(pkgDir, destDir, takeKind);
}

// Times the film to its new narration and builds its design again, so the artwork, effects and cuts land on the spoken words. Says what the owner should know, or nothing.
function followNarration(filmId: string, narration: ReturnType<typeof publishOwnNarration>): string {
  const spine = spineOf(narration.segments, narration.shotDurations, narration.totalAudioDuration);
  const captions = timedWordsToVtt(narration.words) || undefined;
  const written = giveVoice(
    filmId,
    spine,
    { src: `videos/${filmId}/voiceover.wav`, volume: readStoredFilm(filmId)?.film.voiceover?.volume ?? 1, speed: 1 },
    { captions },
  );
  if (!written) return "";
  const { film } = written;
  if (film.shots.length !== spine.shotDurations.length) return " The film has other scenes than the script has lines, so they were stretched evenly: check the cuts.";
  if (!film.design || film.design.source === "templates" || !fs.existsSync(path.join(resolvePackageDir(filmId), "design", "design.json"))) return "";
  const built = buildDesign(filmId, film.design.source);
  return built.state === "passed" ? "" : ` The artwork could not be timed to it yet: ${built.errors[0] ?? built.findings.find((finding) => finding.severity === "error")?.message ?? "the design check failed"}`;
}

// The film with the scenes of the words that are spoken now, or as it is when somebody designed it or its scenes match the lines already.
function scenesOf(film: Film, script: string, changed: boolean): Film {
  if (isDesigned(film) || (film.voiceover?.src && !changed)) return film;
  return withBuiltScenes(film, buildFilmPartsFromScript(plainTextToTaggedScript(script)));
}

// The words heard in the finished recording of a take.
async function wordsHeard({ filmId, align, recogniser }: Pick<AttachRequest, "filmId" | "align" | "recogniser">, takeId: string): Promise<TranscribedWord[] | undefined> {
  const takeDir = voiceBoothTakesDir(resolvePackageDir(filmId), takeId), master = path.join(takeDir, "master.wav");
  if (!fs.existsSync(master)) throw new VoiceBoothTakeNotFoundError(`Take ${takeId} was not found for ${filmId}.`);
  return align ? align(master, await probeAudioDurationSecAsync(master)) : (await wordsOfTake(takeDir, recogniser))?.words;
}

/** What a take would change in the script: the lines the owner said in other words, and the ones it does not say at all. The film and its script stay as they are; a take with false starts is cleaned again first. */
export async function whatWasSaid(opts: Pick<AttachRequest, "filmId" | "takeId" | "align" | "recogniser">): Promise<{ said: SaidLine[]; linesToRecord: LineToRecord[] }> {
  const pkgDir = resolvePackageDir(opts.filmId), texts = filmLines(pkgDir);
  const first = await wordsHeard(opts, opts.takeId), takeId = await takeWithoutFalseStarts(opts.filmId, opts.takeId, first);
  const words = takeId === opts.takeId ? first : await wordsHeard(opts, takeId);
  if (!words?.length || texts.length === 0) return { said: [], linesToRecord: [] };
  const { said, refused } = await learnTake({ pkgDir, takeId, texts, words, hearAgain: opts.align ?? hearWithBooth(opts.recogniser), asSpoken: true, keep: false });
  return { said, linesToRecord: refused };
}

// Scales a film's shot durations proportionally to match a target recording length.
function scaleShotsToDuration(shots: Film["shots"], durationSec: number): Film["shots"] {
  const total = Math.max(MIN_SCENE_DURATION_SEC, durationSec);
  const currentTotal = shots.reduce((sum, s) => sum + s.dur, 0) || total;
  let assigned = 0;
  return shots.map((shot, i) => {
    const isLast = i === shots.length - 1;
    const raw = isLast ? Math.max(MIN_SCENE_DURATION_SEC, total - assigned) : Math.max(MIN_SCENE_DURATION_SEC, (shot.dur / currentTotal) * total);
    const dur = Number(raw.toFixed(3));
    assigned += dur;
    return { ...shot, dur, start: undefined, end: undefined, position: undefined, startSec: undefined };
  });
}

// Builds a proportional narration spine for an existing Short when only a raw recording duration is known (no per-line transcript).
function proportionalSpineForShort(existingReel: Film, durationSec: number, linesOverride?: readonly string[]): NarrationSpine {
  const totalSec = Math.max(MIN_SCENE_DURATION_SEC, durationSec);
  const shots = existingReel.shots;
  const before = shots.reduce((sum, s) => sum + (s.dur || 0), 0) || totalSec;
  let clock = 0;
  const startOffsets: number[] = [];
  const shotDurations: number[] = [];
  for (let i = 0; i < shots.length; i++) {
    startOffsets.push(clock);
    const dur = i === shots.length - 1 ? Math.max(0.05, totalSec - clock) : Math.max(0.05, (shots[i].dur / before) * totalSec);
    shotDurations.push(dur);
    clock += dur;
  }
  const lines = linesOverride && linesOverride.length === shots.length
    ? linesOverride
    : shots.map((shot) => shot.scriptText ?? "");
  return { lines, startOffsets, shotDurations, totalSec };
}

// Writes reel/film.json from a Short script alone (even before the wide film has a voice or scenes).
// Refuses without confirmRebuild when an already-designed Short exists, and snapshots the previous Short for Undo before writing.
export function buildShortScenesFromScript(
  filmId: string,
  script: string,
  targetDurationSec?: number,
  options: { confirmRebuild?: boolean } = {},
): { film: Film; parts: ReturnType<typeof buildFilmPartsFromScript>; hadBackup: boolean } {
  const stored = readStoredFilm(filmId);
  if (!stored) throw new Error(`Film "${filmId}" not found.`);
  const pkgDir = resolvePackageDir(filmId);
  const existingReel = readReelFilm(filmId);
  if (existingReel && isDesigned(existingReel) && options.confirmRebuild !== true) {
    throw new ShortDesignedError("This Short is already designed. Building scenes again removes its drawings and design from the Short.");
  }
  const base = existingReel ?? stored.film;
  const tagged = plainTextToTaggedScript(script);
  const parts = buildFilmPartsFromScript(tagged, targetDurationSec);
  if (parts.shots.length === 0) {
    throw new Error("No scenes could be created from this Short script.");
  }
  const hadBackup = Boolean(existingReel && snapshotShort(pkgDir, { alsoBeforeRebuild: true }));
  const built = withBuiltScenes(base, parts);
  const ownReelVoice = existingReel?.voiceover?.src === `videos/${filmId}/reel/voiceover.wav`
    ? existingReel.voiceover
    : undefined;
  let shortFilm: Film = {
    ...built,
    scene: undefined,
    voiceover: ownReelVoice,
    captions: ownReelVoice ? existingReel?.captions : undefined,
  };
  if (shortFilm.canvas && shortFilm.canvas.nodes.length < 2) {
    shortFilm = {
      ...shortFilm,
      canvas: {
        ...shortFilm.canvas,
        nodes: [...shortFilm.canvas.nodes, { id: "end", label: "End", x: 160, y: -100, w: 230, h: 70 }],
      },
    };
  }
  const checked = filmSchema.safeParse(shortFilm);
  if (!checked.success && checked.error.issues.every((issue) => issue.message === filmUnderFloorMessage(HOUSE_PACE.minFilmSec))) {
    shortFilm = { ...shortFilm, production: { ...shortFilm.production, tempo: "free" } };
  }
  const written = writeReelFilm(filmId, shortFilm);
  if (ownReelVoice) {
    recordReelStatus(filmId, {
      state: "passed",
      mode: "cut",
      fingerprint: reelSourceFingerprint(filmId),
      at: new Date().toISOString(),
      measuredSec: deliveryTimeline(written, "reel").totalFrames / written.fps,
      errors: [],
      findings: [],
    });
  }
  return { film: written, parts, hadBackup };
}

// Updates or creates reel/film.json and reel/status.json for an attached or synthesized Short voice without touching the wide film.json.
// Never destroys a drawn Short: matching line counts re-time in place via giveShortVoice (retimeFilm); changed line counts keep reel/film.json untouched and ask for new scenes.
export async function materializeShortFilm(
  filmId: string,
  pkgDir: string,
  options: {
    readScript?: string;
    narration?: Pick<ReturnType<typeof publishOwnNarration>, "segments" | "shotDurations" | "totalAudioDuration"> & { captionsVttContent?: string; words?: readonly TimedWord[] };
    durationSec?: number;
    voice?: string;
    language?: "en" | "hi" | "auto";
  },
): Promise<MaterializeShortResult> {
  const stored = readStoredFilm(filmId);
  if (!stored) return { outcome: "none" };
  const wide = stored.film;
  const existingReel = readReelFilm(filmId);
  const reelVoicePath = path.join(pkgDir, "reel", "voiceover.wav");
  if (!fs.existsSync(reelVoicePath)) return { outcome: "none" };

  const durationSec = options.narration?.totalAudioDuration
    ?? options.durationSec
    ?? Math.max(MIN_SCENE_DURATION_SEC, await probeAudioDurationSecAsync(reelVoicePath));
  const timedWords = options.narration?.words ?? readTimedWords(path.join(pkgDir, "reel", "voiceover_words.json"));
  const exactVtt = timedWords.length > 0 ? timedWordsToVtt(timedWords) : "";
  const vttPath = path.join(pkgDir, "reel", "captions.vtt");
  const captionsText = exactVtt
    || options.narration?.captionsVttContent
    || (fs.existsSync(vttPath) ? fs.readFileSync(vttPath, "utf8") : undefined);
  const savedShortScript = readShortScriptText(pkgDir).trim();
  const shortScriptSource = options.readScript?.trim() || savedShortScript;
  const voiceoverSpec = {
    src: `videos/${filmId}/reel/voiceover.wav`,
    volume: existingReel?.voiceover?.volume ?? wide.voiceover?.volume ?? 1,
    speed: 1,
    ...(options.voice ? { voice: options.voice } : {}),
    ...(options.language ? { language: options.language } : {}),
  };

  // Case 1: An existing Short is already on disk.
  if (existingReel) {
    const drawn = isDesigned(existingReel);
    const hasNarrationSegments = Boolean(options.narration && options.narration.shotDurations.length > 0);
    const scriptLineList = shortScriptSource ? spokenLines(shortScriptSource) : [];
    const incomingLineCount = scriptLineList.length > 0
      ? scriptLineList.length
      : hasNarrationSegments
        ? options.narration!.shotDurations.length
        : existingReel.shots.length;

    // Same number of lines (same words or reworded): re-time the existing Short in place through giveShortVoice / retimeFilm.
    if (incomingLineCount === existingReel.shots.length) {
      const spine = hasNarrationSegments && options.narration!.shotDurations.length === existingReel.shots.length
        ? spineOf(options.narration!.segments, options.narration!.shotDurations, durationSec)
        : proportionalSpineForShort(existingReel, durationSec, scriptLineList.length === existingReel.shots.length ? scriptLineList : undefined);
      const written = giveShortVoice(filmId, spine, voiceoverSpec, { captions: captionsText });
      if (written) {
        recordReelStatus(filmId, {
          state: "passed",
          mode: "cut",
          fingerprint: reelSourceFingerprint(filmId),
          at: new Date().toISOString(),
          measuredSec: deliveryTimeline(written, "reel").totalFrames / written.fps,
          errors: [],
          findings: [],
        });
        return {
          outcome: "retimed",
          message: drawn
            ? "The Short is timed to your new voice, keeping its scenes and drawings."
            : "The Short is timed to your recording and ready to preview and export.",
        };
      }
    }

    // Drawn Short whose line count no longer matches its scenes: save the voice, keep reel/film.json byte-for-byte untouched, and tell the owner plainly.
    if (drawn) {
      return {
        outcome: "kept",
        needsScenes: true,
        message: `Your Short voice is saved, and the drawn Short stays as it is because the script has ${incomingLineCount} ${incomingLineCount === 1 ? "line" : "lines"} instead of ${existingReel.shots.length} scenes. Ask your team for new scenes for the changed lines.`,
      };
    }

    // Undesigned Short with changed line count: snapshot for Undo before rebuilding template scenes.
    snapshotShort(pkgDir);
  }

  // Case 2: No existing Short yet (or an undesigned Short whose line count changed) -> build template scenes from the Short's words.
  const base = existingReel ?? wide;
  let shortFilm: Film;
  if (options.narration && options.narration.shotDurations.length > 0) {
    const segTexts = options.narration.segments.map((s) => s.text);
    const sourceForParts = shortScriptSource && spokenLines(shortScriptSource).length === segTexts.length
      ? plainTextToTaggedScript(shortScriptSource)
      : plainTextToTaggedScript(segTexts.join("\n\n"));
    const parts = buildFilmPartsFromScript(sourceForParts, durationSec);
    const built = withBuiltScenes(base, parts);
    const shots = built.shots.length === options.narration.shotDurations.length
      ? built.shots.map((shot, i) => ({
          ...shot,
          dur: options.narration!.shotDurations[i],
          scriptText: segTexts[i],
          start: undefined,
          end: undefined,
          position: undefined,
          startSec: undefined,
        }))
      : scaleShotsToDuration(built.shots, durationSec);
    shortFilm = { ...built, scene: undefined, shots };
  } else if (shortScriptSource && spokenLines(shortScriptSource).length > 0) {
    const parts = buildFilmPartsFromScript(plainTextToTaggedScript(shortScriptSource), durationSec);
    shortFilm = { ...withBuiltScenes(base, parts), scene: undefined };
  } else {
    shortFilm = { ...base, scene: undefined, design: undefined, shots: scaleShotsToDuration(base.shots, durationSec) };
  }

  shortFilm = {
    ...shortFilm,
    voiceover: {
      ...voiceoverSpec,
      durationSec,
    },
    captions: filmCaptionsOff(base) && base.production?.voice !== "off" ? "off" : (captionsText ?? base.captions),
  };

  if (shortFilm.canvas && shortFilm.canvas.nodes.length < 2) {
    shortFilm = {
      ...shortFilm,
      canvas: {
        ...shortFilm.canvas,
        nodes: [...shortFilm.canvas.nodes, { id: "end", label: "End", x: 160, y: -100, w: 230, h: 70 }],
      },
    };
  }

  // A short recording under the explainer floor (e.g. a quick 4s clip) still plays and exports cleanly.
  const checkedShort = filmSchema.safeParse(shortFilm);
  if (!checkedShort.success && checkedShort.error.issues.every((issue) => issue.message === filmUnderFloorMessage(HOUSE_PACE.minFilmSec))) {
    shortFilm = { ...shortFilm, production: { ...shortFilm.production, tempo: "free" } };
  }

  if (!shortFilm.soundtrack?.sections.length && !shortFilm.audioClips?.some((c) => c.channel === "music") && shortFilm.production?.music !== "off") {
    try {
      shortFilm = await prepareDefaultSoundtrack(shortFilm, "reel");
    } catch {
      // Missing local audio library cache leaves the Short playable in preview; export gate still reports missing music honestly.
    }
  }

  const written = writeReelFilm(filmId, shortFilm);
  recordReelStatus(filmId, {
    state: "passed",
    mode: "cut",
    fingerprint: reelSourceFingerprint(filmId),
    at: new Date().toISOString(),
    measuredSec: deliveryTimeline(written, "reel").totalFrames / written.fps,
    errors: [],
    findings: [],
  });

  if (!existingReel && isDesigned(wide)) {
    return {
      outcome: "built",
      plainTemplateNotice: true,
      needsScenes: true,
      message: "Your Short voice is saved and plays on plain scene cards for now because this film's drawings are only on the full film. Ask your team to design the Short in the film's look.",
    };
  }
  return {
    outcome: "built",
    message: "The Short is timed to your recording and ready to preview and export.",
  };
}

/**
 * Makes a take part of the film's own voice when it speaks lines of the film's script. Returns what happened, or undefined when it
 * speaks none of them. The film's voice changes only when every line of the script is recorded.
 */
async function attachOwnLines(opts: AttachRequest, pkgDir: string, takeDir: string, words: TranscribedWord[]): Promise<{ captions: VoiceBoothCaptionStatus; keptDir: string | null; linesToRecord?: LineToRecord[]; said?: SaidLine[]; needsScenes?: boolean; plainTemplateNotice?: boolean } | undefined> {
  const written = filmLines(pkgDir), forShort = shortLines(pkgDir);
  const isShort = opts.takeId.startsWith("short-");
  // When a Short take names the script it was read from, match against those lines first; otherwise fall back to reel/script.md or reel/cut.json.
  const readFrom = spokenLines(opts.readScript);
  const shortTarget = isShort && readFrom.length > 0 ? readFrom : forShort.length > 0 ? forShort : readFrom;
  const lookFor = isShort ? shortTarget : [...written, ...forShort.filter((text) => !written.includes(text) && readFrom.includes(text))];
  if (lookFor.length === 0) return undefined;
  const { learned, refused, said } = await learnTake({
    pkgDir, takeId: path.basename(takeDir), texts: lookFor, words, readFrom, hearAgain: opts.align ?? hearWithBooth(opts.recogniser),
    asSpoken: opts.asSpoken === true && (isShort || lookFor.length === written.length),
  });
  if (learned === 0) return undefined;
  if (isShort) {
    const effectiveShort = shortTarget.flatMap((line, i) => {
      const change = said.find((entry) => entry.line === i + 1);
      if (!change) return [line];
      return change.said ? [change.said] : [];
    });
    const missing = shortLinesToRecord(pkgDir, effectiveShort);
    if (missing.length > 0) {
      return {
        captions: { status: "waiting", message: `${learned} line(s) of this take are kept for the Short, which still has its earlier voice. Record only ${describeLines(missing)}.` },
        keptDir: null, linesToRecord: missing,
      };
    }
    // Check before publishing ANY file under reel/ so a drawn Short never plays a new voice out of step with its old scenes.
    const mismatch = drawnShortMismatch(opts.filmId, effectiveShort.length, "recording");
    if (mismatch) {
      return {
        captions: { status: "waiting", message: mismatch.message },
        keptDir: null,
        needsScenes: true,
      };
    }
    let keptShort: string | null = null;
    if (said.length > 0 && hasShortScriptFile(pkgDir)) {
      try {
        writeShortScriptWithLog(pkgDir, scriptSaying(readShortScriptText(pkgDir), said));
      } catch {
        // Keep the owner's reel/script.md as written if spoken substitutions do not map cleanly.
      }
    }
    const narration = publishOwnNarration(pkgDir, effectiveShort, () => {
      autoCheckpointFilm(opts.filmId, "Before new Short voice");
      keptShort = keepEarlierNarration(pkgDir, path.join(pkgDir, "reel"), "short");
    }, "short");
    const mat = await materializeShortFilm(opts.filmId, pkgDir, { readScript: opts.readScript, narration });
    return {
      captions: {
        status: mat.outcome === "retimed" || mat.outcome === "built" ? "retimed" : "saved",
        wordCount: narration.words.length,
        message: mat.message
          ?? (mat.outcome === "retimed" || mat.outcome === "built"
            ? `The Short is timed to your recording: its captions and scenes follow your ${narration.words.length} words.`
            : "The Short's narration is your recording now. The Short has not been re-timed yet: make it again and its captions, cuts and effects follow your words."),
      },
      keptDir: keptShort,
      ...(mat.needsScenes ? { needsScenes: true } : {}),
      ...(mat.plainTemplateNotice ? { plainTemplateNotice: true } : {}),
    };
  }
  const script = said.length > 0 ? scriptSaying(readScriptText(pkgDir), said) : readScriptText(pkgDir), texts = said.length > 0 ? spokenLines(script) : written;
  const toRecord = linesToRecord(pkgDir, texts).map((entry) => refused.find(({ line }) => line === entry.line) ?? entry);
  if (toRecord.length > 0) {
    return {
      captions: { status: "waiting", message: `${learned} line(s) of this take are kept for the film, which still has its earlier voice. Record only ${describeLines(toRecord)}. Then the film changes to your voice.` },
      keptDir: null, linesToRecord: toRecord,
    };
  }
  let keptDir: string | null = null;
  const keep = (): void => {
    autoCheckpointFilm(opts.filmId, "Before new voice");
    keptDir = keepEarlierNarration(pkgDir, pkgDir, "long");
  };
  const stored = readStoredFilm(opts.filmId);
  const film = stored && opts.asSpoken ? scenesOf(stored.film, script, texts.length !== written.length) : stored?.film;
  // The words, the scenes and the voice change together or not at all.
  const putVoiceBack = holdVoice(pkgDir, stored?.film);
  // A film that is the owner's recording already keeps every scene, cut and edit; only the lines spoken anew move it.
  const awaited = awaitedLine(opts.filmId);
  let respoken: ReturnType<typeof respeakFromRecording>;
  try {
    if (said.length > 0) writeScriptWithLog(pkgDir, script);
    respoken = film === stored?.film ? respeakFromRecording(opts.filmId, texts, () => { awaited?.beforeWriting(); keep(); }) : null;
  } catch (error) {
    if (said.length > 0) putVoiceBack();
    if (error instanceof RespeakError) awaited?.refused(error.message);
    throw error;
  }
  if (respoken) awaited?.done(respoken.at);
  const refusal = respoken ? null : refusedRecording(film, pkgDir, texts);
  if (refusal) {
    if (said.length > 0) putVoiceBack();
    return { captions: { status: "waiting", message: refusal }, keptDir: null };
  }
  const left = shortLinesToRecord(pkgDir, forShort);
  const shortNote = left.length > 0 ? ` The Short words some lines differently, so it needs ${describeLines(left)}.` : "";
  let timed = "", narration: ReturnType<typeof publishOwnNarration>;
  try {
    narration = respoken?.narration ?? publishOwnNarration(pkgDir, texts, keep);
    if (stored && film && film !== stored.film) writeFilm(opts.filmId, film, { owner: false, baseRev: stored.rev });
    if (!respoken) timed = followNarration(opts.filmId, narration);
  } catch (error) {
    // A film must never play to a voice it is not timed to.
    if (!respoken) putVoiceBack();
    if (stored && film !== stored.film) writeFilm(opts.filmId, stored.film, { owner: false, baseRev: readStoredFilm(opts.filmId)?.rev ?? null });
    throw error;
  }
  const poor = refused.filter(({ why }) => !/not heard|missing/.test(why));
  const again = poor.length > 0 ? ` The earlier recording was kept for ${describeLines(poor)}.` : "";
  return {
    captions: { status: "retimed", wordCount: narration.words.length, message: `The film is timed to your recording: its captions, cuts and effects follow your ${narration.words.length} words.${again}${timed}${shortNote}` },
    keptDir,
    ...(said.length > 0 ? { said } : {}),
  };
}

// Attaches one take. The film is not touched until the words are ready; then everything changes in one go, so its narration never waits beside older timings.
async function attachTake(opts: AttachRequest): Promise<VoiceBoothAttachResult> {
  const takeKind: "long" | "short" = opts.takeId.startsWith("long-") ? "long" : "short";
  const pkgDir = resolvePackageDir(opts.filmId);
  const takeDir = voiceBoothTakesDir(pkgDir, opts.takeId);
  const master = path.join(takeDir, "master.wav");
  const requireTake = (): void => {
    if (!fs.existsSync(master)) throw new VoiceBoothTakeNotFoundError(`Take ${opts.takeId} was not found for ${opts.filmId}.`);
  };
  requireTake();

  const destDir = takeKind === "long" ? pkgDir : path.join(pkgDir, "reel");
  const dest = path.join(destDir, "voiceover.wav");
  const rel = (file: string): string => path.relative(pkgDir, file).split(path.sep).join("/");
  const logPath = path.join(pkgDir, "voice-booth", "attach-log.jsonl");

  let captions = await timingsThatFit(opts.takeId, takeDir, destDir, lastAttachFor(logPath, rel(dest)));
  let words: TranscribedWord[] | undefined;
  let failure: string | undefined;
  if (!captions) {
    try {
      if (opts.align) words = await opts.align(master, await probeAudioDurationSecAsync(master));
      else {
        const heard = await wordsOfTake(takeDir, opts.recogniser);
        if (heard && heard.masterSha256 !== sha256File(master)) throw new Error("The take changed while its words were recognised.");
        words = heard?.words;
      }
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
    // The take may have been deleted during the wait.
    requireTake();
  }

  const alreadyAttached = fs.existsSync(dest) && sameBytes(dest, master);
  const log = (result: VoiceBoothAttachResult): VoiceBoothAttachResult => {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...result })}\n`);
    return result;
  };
  const base = { filmId: opts.filmId, takeId: opts.takeId, takeKind, attachedPath: rel(dest), alreadyAttached };
  if (words && words.length > 0) {
    const own = await attachOwnLines(opts, pkgDir, takeDir, words);
    if (own) {
      const result: VoiceBoothAttachResult = {
        ...base,
        keptPreviousPath: own.keptDir ? rel(own.keptDir) : null,
        captions: own.captions,
        ...(own.linesToRecord ? { linesToRecord: own.linesToRecord } : {}),
        ...(own.said ? { said: own.said } : {}),
        ...(own.needsScenes ? { needsScenes: true } : {}),
        ...(own.plainTemplateNotice ? { plainTemplateNotice: true } : {}),
      };
      // Nothing was attached while lines are missing or a drawn Short waits for new scenes, so the log keeps naming the voice the film has.
      return own.linesToRecord || own.captions.status === "waiting" ? result : log(result);
    }
  }
  // The words were heard and none of the script's lines is among them: a test or another text never takes the place of a voice.
  const scripted = takeKind === "short" ? shortLines(pkgDir) : filmLines(pkgDir);
  if (!captions && words && words.length > 0 && scripted.length > 0 && (fs.existsSync(dest) || opts.onlyScript) && !alreadyAttached) {
    const stays = !fs.existsSync(dest) ? "" : takeKind === "short" ? " The Short keeps its earlier voice." : " The film keeps its earlier voice.";
    return { ...base, keptPreviousPath: null, captions: { status: "waiting", message: `This recording does not say the lines of the script, so it was not used.${stays}` } };
  }
  // Old-style take without line matching: check drawn Short scene count BEFORE copying anything into reel/.
  if (takeKind === "short") {
    const readCount = spokenLines(opts.readScript).length;
    const savedCount = shortLines(pkgDir).length;
    const incomingCount = readCount > 0 ? readCount : savedCount;
    if (incomingCount > 0) {
      const mismatch = drawnShortMismatch(opts.filmId, incomingCount, "recording");
      if (mismatch) {
        return {
          ...base,
          keptPreviousPath: null,
          captions: { status: "waiting", message: mismatch.message },
          needsScenes: true,
        };
      }
    }
  }
  if (!alreadyAttached) {
    autoCheckpointFilm(opts.filmId, takeKind === "short" ? "Before new Short voice" : "Before new voice");
  }
  const keepDir = alreadyAttached ? null : keepEarlierNarration(pkgDir, destDir, takeKind);
  if (!alreadyAttached) {
    fs.mkdirSync(destDir, { recursive: true });
    const staging = `${dest}.attach-${process.pid}.tmp`;
    try {
      fs.copyFileSync(master, staging);
      fs.renameSync(staging, dest);
    } finally {
      fs.rmSync(staging, { force: true });
    }
  }
  if (captions?.status === "kept" && takeKind === "long" && ownVoiceState(pkgDir)?.state === "timed") moveOwnLinesTo(pkgDir, opts.takeId, filmLines(pkgDir));
  if (words && words.length > 0) {
    writeNarrationTimings(destDir, words);
    captions = { status: "saved", wordCount: words.length, message: savedTimingsMessage(words.length, false) };
  }
  let extraShort: Pick<VoiceBoothAttachResult, "needsScenes" | "plainTemplateNotice"> = {};
  if (takeKind === "short") {
    const mat = await materializeShortFilm(opts.filmId, pkgDir, { readScript: opts.readScript });
    if (mat.needsScenes) extraShort = { ...extraShort, needsScenes: true };
    if (mat.plainTemplateNotice) extraShort = { ...extraShort, plainTemplateNotice: true };
    if (mat.outcome === "kept" && mat.message) {
      captions = { status: "saved", ...(words?.length ? { wordCount: words.length } : {}), message: mat.message };
    } else if ((mat.outcome === "retimed" || mat.outcome === "built") && words && words.length > 0) {
      captions = { status: "retimed", wordCount: words.length, message: mat.message ?? `The Short is timed to your recording (${words.length} words) and ready to preview and export.` };
    }
  }
  const reason = failure
    ?? "No local speech recognizer (whisper-cli with a model) was found, so word timings were not made.";
  captions ??= {
    status: "out-of-date",
    message: `Captions are out of date. ${reason} The film still has to be re-timed or rebuilt before its captions match the new narration.`,
  };

  return log({ ...base, keptPreviousPath: keepDir ? rel(keepDir) : null, captions, ...extraShort });
}

/** The last attach asked for on each film, so a film is only ever changed by one attach at a time. */
const attaching = new Map<string, Promise<VoiceBoothAttachResult>>();

/** True while a processed Voice Booth take is being attached to `filmId`. */
export function isAttachingTake(filmId: string): boolean {
  return attaching.has(filmId);
}

/** Makes a processed take the film's narration: keeps whatever narration was there, saves word timings and captions.vtt for the new audio when a local recognizer exists, and says so when it does not. Attaches of one film run in turn. */
export async function attachVoiceBoothTake(opts: AttachRequest): Promise<VoiceBoothAttachResult> {
  if (!isSafeId(opts.filmId)) throw new Error("Invalid filmId");
  if (typeof opts.takeId !== "string" || !TAKE_ID.test(opts.takeId)) throw new Error("Invalid takeId");
  const run = async (): Promise<VoiceBoothAttachResult> => attachTake(opts.asSpoken
    ? { ...opts, takeId: await takeWithoutFalseStarts(opts.filmId, opts.takeId, await wordsHeard(opts, opts.takeId).catch(() => undefined)) } : opts);
  const mine = attaching.get(opts.filmId)?.then(run, run) ?? run();
  attaching.set(opts.filmId, mine);
  try {
    return await mine;
  } finally {
    if (attaching.get(opts.filmId) === mine) attaching.delete(opts.filmId);
  }
}

// Shows a new recording to a team that waits for it, now and once its words are heard.
export function hearTake(take: VoiceBoothProcessResult, recogniser: BoothChild | undefined): void {
  const show = () => teamRunner().reconsider(take.filmId);
  recogniseInBackground(takeFolder(take), recogniser, show);
  show();
}
