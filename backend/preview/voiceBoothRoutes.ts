/**
 * File Description: Studio HTTP route handlers for the Guided Voice Booth (/lines, /follow, /progress, /process, /clean-narration, /said, /attach, /audio/:filmId/:takeId/:file). /said tells before the attach which lines the owner said in other words. /follow hears a few seconds of speech on this machine for the teleprompter and keeps nothing. Recording a take only writes under voice-booth/takes/<takeId>/ and never touches a film's narration; /attach is the one explicit action that makes a take the film's narration. Every take is cleaned by the shared voice cleanup (autoTrim with Studio Polish): room tone over digital gaps, lowered breaths, crossfaded cuts and the best local denoise engine, and the report says only what really ran.
 * Inputs and outputs: HTTP requests with script text, base64 audio takes, a film narration to clean or a take to attach -> cue-tagged teleprompter decks, per-take raw/master WAV files with loudness, trim, cleanup and measured before/after metrics, and an attach result (kept earlier narration, saved, kept or out-of-date word timings). A cleaned take is recognised in the background (takeWords.ts), so /attach finds its words ready and never blocks the server.
 * Used by: backend/server/studioServer.ts, backend/server/routes/voiceover.ts and backend/voiceBoothRoutes.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { publishOwnNarration, writeNarrationTimings } from "../audio";
import { buildDesign } from "../designSpec/build";
import { giveVoice } from "../filmRetime";
import { describeLines, hearWithBooth, learnTake, linesToRecord, moveOwnLinesTo, ownVoiceState, type LineToRecord, type SaidLine } from "../ownVoice";
import { readStoredFilm, writeFilm } from "../pipeline/filmStore";
import { readScriptText, writeScriptWithLog } from "../narrationLog";
import { plainTextToTaggedScript } from "../scriptIntake";
import { buildFilmPartsFromScript, isDesigned, withBuiltScenes } from "../scriptToFilm";
import { scriptSaying } from "../storyScript";
import type { Film } from "../../src/dl/schema";
import { sameBytes, voiceBoothTakesDir } from "../audio/voiceBooth/attachedTake";
import { probeAudioDurationSecAsync, type BoothChild } from "../audio/voiceBooth/childRun";
import { followVoiceStatus, getReadyToFollow, hearVoice, stopFollowing } from "../audio/voiceBooth/followVoice";
import { recogniseInBackground, setRecognitionAside, wordsOfTake } from "../audio/voiceBooth/takeWords";
import { spokenLines, filmLines, shortLines, shortLinesToRecord, allLinesToRecord, spineOf, refusedRecording } from "../audio/voiceBooth/filmLines";
import { VoiceBoothNarrationNotFoundError, cleanFilmNarration, cleaningNow, processVoiceBoothTake, restoreRestart, takeFolder, takeWithoutFalseStarts } from "../audio/voiceBooth/cleanTake";
import { TAKE_ID, type VoiceBoothAligner, type VoiceBoothAttachResult, type VoiceBoothCaptionStatus, type VoiceBoothProcessResult } from "../audio/voiceBooth/boothTypes";
import { isSafeId, readJsonBody, resolveInside, safeDecodeURIComponent } from "../studioRequest";
import type { TranscribedWord } from "../transcribe";
import { RespeakError } from "../filmRespeak";
import { respeakFromRecording } from "../spokenLine";
import { awaitedLine } from "../studioChat/chat";
import { teamRunner } from "../team/studioTeam";
import { resolvePackageDir } from "../videoPackageLoader";
import { holdVoice } from "../voiceVersions";
import { sha256File } from "../sha256";

/** Shared Studio route helper callbacks injected from editor/vite.config.ts. */
export interface VoiceBoothRouteDeps {
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  serveFile: (req: IncomingMessage, res: ServerResponse, filePath: string, contentType: string) => void;
  /** Replaces the local recogniser child; tests inject a stand-in. */
  recogniser?: BoothChild;
}

const MAX_AUDIO_JSON_BYTES = 48 * 1024 * 1024;
/** Room for about 15 s of 16 kHz speech as base64; the teleprompter sends about 4 s. */
const MAX_FOLLOW_JSON_BYTES = 640 * 1024;
const TAKE_FILES = new Set(["raw.wav", "master.wav"]);
/** Flat file names written by earlier Booth versions; still served so old sessions keep playing. */
const LEGACY_AUDIO_FILES = new Set([
  "long-raw.wav",
  "long-master.wav",
  "short-raw.wav",
  "short-master.wav",
]);


/** Thrown when the take to attach does not exist, so the route answers 404 instead of 400. */
export class VoiceBoothTakeNotFoundError extends Error {}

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
export function keepOwnRecording(pkgDir: string): void {
  if (ownVoiceState(pkgDir)) keepEarlierNarration(pkgDir, pkgDir, "long");
}

// Times the film to its new narration and builds its design again, so the artwork, effects and cuts land on the spoken words. Says what the owner should know, or nothing.
function followNarration(filmId: string, narration: ReturnType<typeof publishOwnNarration>): string {
  const spine = spineOf(narration.segments, narration.shotDurations, narration.totalAudioDuration);
  const written = giveVoice(filmId, spine, { src: `videos/${filmId}/voiceover.wav`, volume: readStoredFilm(filmId)?.film.voiceover?.volume ?? 1, speed: 1 });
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

/**
 * Makes a take part of the film's own voice when it speaks lines of the film's script. Returns what happened, or undefined when it
 * speaks none of them. The film's voice changes only when every line of the script is recorded.
 */
async function attachOwnLines(opts: AttachRequest, pkgDir: string, takeDir: string, words: TranscribedWord[]): Promise<{ captions: VoiceBoothCaptionStatus; keptDir: string | null; linesToRecord?: LineToRecord[]; said?: SaidLine[] } | undefined> {
  const written = filmLines(pkgDir), forShort = shortLines(pkgDir);
  const isShort = opts.takeId.startsWith("short-");
  // The Short's lines are looked for in its own takes, and in any take that was read from them.
  const readFrom = spokenLines(opts.readScript);
  const lookFor = isShort ? forShort : [...written, ...forShort.filter((text) => !written.includes(text) && readFrom.includes(text))];
  if (lookFor.length === 0) return undefined;
  const { learned, refused, said } = await learnTake({
    pkgDir, takeId: path.basename(takeDir), texts: lookFor, words, readFrom, hearAgain: opts.align ?? hearWithBooth(opts.recogniser),
    asSpoken: opts.asSpoken === true && lookFor.length === written.length && !isShort,
  });
  if (learned === 0) return undefined;
  if (isShort) {
    const missing = shortLinesToRecord(pkgDir, forShort);
    if (missing.length > 0) {
      return {
        captions: { status: "waiting", message: `${learned} line(s) of this take are kept for the Short, which still has its earlier voice. Record only ${describeLines(missing)}.` },
        keptDir: null, linesToRecord: missing,
      };
    }
    let keptShort: string | null = null;
    const narration = publishOwnNarration(pkgDir, forShort, () => { keptShort = keepEarlierNarration(pkgDir, path.join(pkgDir, "reel"), "short"); }, "short");
    return {
      captions: { status: "saved", wordCount: narration.words.length, message: "The Short's narration is your recording now. The Short has not been re-timed yet: make it again and its captions, cuts and effects follow your words." },
      keptDir: keptShort,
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
  const keep = (): void => { keptDir = keepEarlierNarration(pkgDir, pkgDir, "long"); };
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
      const result = { ...base, keptPreviousPath: own.keptDir ? rel(own.keptDir) : null, captions: own.captions, ...(own.linesToRecord ? { linesToRecord: own.linesToRecord } : {}), ...(own.said ? { said: own.said } : {}) };
      // Nothing was attached while lines are missing, so the log keeps naming the voice the film has.
      return own.linesToRecord ? result : log(result);
    }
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
  const reason = failure
    ?? "No local speech recognizer (whisper-cli with a model) was found, so word timings were not made.";
  captions ??= {
    status: "out-of-date",
    message: `Captions are out of date. ${reason} The film still has to be re-timed or rebuilt before its captions match the new narration.`,
  };

  return log({ ...base, keptPreviousPath: keepDir ? rel(keepDir) : null, captions });
}

/** The last attach asked for on each film, so a film is only ever changed by one attach at a time. */
const attaching = new Map<string, Promise<VoiceBoothAttachResult>>();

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
function hearTake(take: VoiceBoothProcessResult, recogniser: BoothChild | undefined): void {
  const show = () => teamRunner().reconsider(take.filmId);
  recogniseInBackground(takeFolder(take), recogniser, show);
  show();
}

// Handles /lines, /follow, /progress, /process, /clean-narration, /said, /attach, and /audio/:filmId/:takeId/:file routes.
export function handleVoiceBoothRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: VoiceBoothRouteDeps,
): boolean {
  const pathname = url.split("?")[0];

  // The lines of a film's script that the owner's own voice does not have yet; none for a film another voice speaks. And whether the film has a narration at all, which a take could replace.
  if (pathname === "/api/voice-booth/lines" && req.method === "GET") {
    const filmId = new URL(req.url ?? url, "http://localhost").searchParams.get("filmId") ?? "";
    if (!isSafeId(filmId)) {
      deps.sendJson(res, 400, { error: "Expected a valid filmId." });
      return true;
    }
    const pkgDir = resolvePackageDir(filmId);
    deps.sendJson(res, 200, { linesToRecord: ownVoiceState(pkgDir)?.state === "timed" ? allLinesToRecord(pkgDir) : [], voiced: fs.existsSync(path.join(pkgDir, "voiceover.wav")) });
    return true;
  }

  // What the clean-up of a film's new take does now; null before it begins and once it is over.
  if (pathname === "/api/voice-booth/progress" && req.method === "GET") {
    deps.sendJson(res, 200, { step: cleaningNow.get(new URL(req.url ?? url, "http://localhost").searchParams.get("filmId") ?? "") ?? null });
    return true;
  }

  // Which lines of the script a take says in other words, before the owner takes it.
  if (pathname === "/api/voice-booth/said" && req.method === "GET") {
    const asked = new URL(req.url ?? url, "http://localhost").searchParams, filmId = asked.get("filmId") ?? "", takeId = asked.get("takeId") ?? "";
    if (!isSafeId(filmId) || !TAKE_ID.test(takeId)) {
      deps.sendJson(res, 400, { error: "Expected a valid filmId and takeId." });
      return true;
    }
    void whatWasSaid({ filmId, takeId, recogniser: deps.recogniser }).then(
      (said) => deps.sendJson(res, 200, said),
      (err: unknown) => deps.sendJson(res, err instanceof VoiceBoothTakeNotFoundError ? 404 : 500, { error: err instanceof Error ? err.message : String(err) }),
    );
    return true;
  }

  if (pathname === "/api/voice-booth/follow") {
    if (req.method === "GET") {
      deps.sendJson(res, 200, followVoiceStatus());
      return true;
    }
    if (req.method === "DELETE") {
      stopFollowing();
      deps.sendJson(res, 200, { stopped: true });
      return true;
    }
    if (req.method === "POST") {
      void readJsonBody(req, MAX_FOLLOW_JSON_BYTES)
        .then(async (body: unknown) => {
          const { audioBase64, getReady } = (body ?? {}) as { audioBase64?: unknown; getReady?: unknown };
          if (getReady === true) {
            setRecognitionAside();
            await getReadyToFollow();
            deps.sendJson(res, 200, { ready: true });
            return;
          }
          const wav = Buffer.from(typeof audioBase64 === "string" ? audioBase64 : "", "base64");
          if (wav.length <= 44 || wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE") {
            deps.sendJson(res, 400, { error: "Expected a few seconds of WAV audio." });
            return;
          }
          deps.sendJson(res, 200, { text: await hearVoice(wav) });
        })
        .catch((err: unknown) => {
          deps.sendJson(res, 503, { error: err instanceof Error ? err.message : String(err) });
        });
      return true;
    }
  }

  if (pathname === "/api/voice-booth/process" && req.method === "POST") {
    void readJsonBody(req, MAX_AUDIO_JSON_BYTES)
      .then(async (body: unknown) => {
        const payload = body as {
          filmId?: unknown;
          takeKind?: unknown;
          audioBase64?: unknown;
          expectedLines?: unknown;
          restore?: { takeId?: unknown; start?: unknown };
          mimeType?: unknown;
          roomNoiseMode?: unknown;
          useWhisper?: unknown;
        };
        if (typeof payload.filmId !== "string" || !isSafeId(payload.filmId)) {
          deps.sendJson(res, 400, { error: "Expected a valid filmId." });
          return;
        }
        if (payload.takeKind !== "long" && payload.takeKind !== "short") {
          deps.sendJson(res, 400, { error: "Expected takeKind to be 'long' or 'short'." });
          return;
        }
        if (payload.restore) {
          const { takeId, start } = payload.restore;
          if (typeof takeId !== "string" || !TAKE_ID.test(takeId) || typeof start !== "number") throw new Error("Invalid restart.");
          const result = await restoreRestart(payload.filmId, payload.takeKind, takeId, start);
          deps.sendJson(res, 200, result);
          hearTake(result, deps.recogniser);
          return;
        }
        if (typeof payload.audioBase64 !== "string" || !payload.audioBase64.trim()) {
          deps.sendJson(res, 400, { error: "Expected non-empty audioBase64 payload." });
          return;
        }
        const stripped = payload.audioBase64.includes(",")
          ? payload.audioBase64.slice(payload.audioBase64.indexOf(",") + 1)
          : payload.audioBase64;
        const audioBuffer = Buffer.from(stripped, "base64");
        setRecognitionAside();
        const result = await processVoiceBoothTake({
          filmId: payload.filmId,
          takeKind: payload.takeKind,
          audioBuffer,
          expectedLines: Array.isArray(payload.expectedLines) && payload.expectedLines.every((line) => typeof line === "string")
            ? payload.expectedLines : undefined,
          mimeType: typeof payload.mimeType === "string" ? payload.mimeType : undefined,
          roomNoiseMode: payload.roomNoiseMode === "busy" ? "busy" : "quiet",
          useWhisper: payload.useWhisper !== false,
        });
        deps.sendJson(res, 200, result);
        hearTake(result, deps.recogniser);
      })
      .catch((err: unknown) => {
        deps.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      });
    return true;
  }

  if (pathname === "/api/voice-booth/clean-narration" && req.method === "POST") {
    void readJsonBody(req, 64 * 1024)
      .then(async (body: unknown) => {
        const payload = body as { filmId?: unknown; takeKind?: unknown; roomNoiseMode?: unknown };
        if (typeof payload.filmId !== "string" || !isSafeId(payload.filmId)) {
          deps.sendJson(res, 400, { error: "Expected a valid filmId." });
          return;
        }
        if (payload.takeKind !== "long" && payload.takeKind !== "short") {
          deps.sendJson(res, 400, { error: "Expected takeKind to be 'long' or 'short'." });
          return;
        }
        setRecognitionAside();
        const result = await cleanFilmNarration({
          filmId: payload.filmId,
          takeKind: payload.takeKind,
          roomNoiseMode: payload.roomNoiseMode === "busy" ? "busy" : "quiet",
        });
        deps.sendJson(res, 200, result);
        // A copy that kept its timing normally keeps the film's words, so nothing has to be heard.
        if (!result.metrics.cleanup.keptTiming) recogniseInBackground(takeFolder(result), deps.recogniser);
      })
      .catch((err: unknown) => {
        deps.sendJson(res, err instanceof VoiceBoothNarrationNotFoundError ? 404 : 400, {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return true;
  }

  if (pathname === "/api/voice-booth/attach" && req.method === "POST") {
    void readJsonBody(req, 2 * 1024 * 1024)
      .then(async (body: unknown) => {
        const payload = body as { filmId?: unknown; takeId?: unknown; script?: unknown; asSpoken?: unknown };
        if (typeof payload.filmId !== "string" || !isSafeId(payload.filmId)) {
          deps.sendJson(res, 400, { error: "Expected a valid filmId." });
          return;
        }
        if (typeof payload.takeId !== "string" || !TAKE_ID.test(payload.takeId)) {
          deps.sendJson(res, 400, { error: "Expected a valid takeId." });
          return;
        }
        const attached = await attachVoiceBoothTake({ filmId: payload.filmId, takeId: payload.takeId, recogniser: deps.recogniser, ...(typeof payload.script === "string" ? { readScript: payload.script } : {}), asSpoken: payload.asSpoken === true });
        const goesOn = payload.asSpoken === true && teamRunner().recorded(payload.filmId);
        if (!goesOn) teamRunner().reconsider(payload.filmId);
        deps.sendJson(res, 200, { ...attached, ...(goesOn ? { teamGoesOn: true } : {}) });
      })
      .catch((err: unknown) => {
        deps.sendJson(res, err instanceof VoiceBoothTakeNotFoundError ? 404 : 400, {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return true;
  }

  if (pathname.startsWith("/api/voice-booth/audio/") && (req.method === "GET" || req.method === "HEAD")) {
    const rest = pathname.slice("/api/voice-booth/audio/".length).split("/");
    if (rest.length !== 2 && rest.length !== 3) {
      deps.sendJson(res, 400, { error: "Invalid voice booth audio path." });
      return true;
    }
    const filmId = safeDecodeURIComponent(rest[0]);
    const fileName = safeDecodeURIComponent(rest[rest.length - 1]);
    const takeId = rest.length === 3 ? safeDecodeURIComponent(rest[1]) : null;
    const validName = fileName !== null && (takeId !== null ? TAKE_FILES.has(fileName) : LEGACY_AUDIO_FILES.has(fileName));
    if (!filmId || !fileName || !isSafeId(filmId) || !validName || (rest.length === 3 && (!takeId || !TAKE_ID.test(takeId)))) {
      deps.sendJson(res, 400, { error: "Invalid voice booth audio identifier." });
      return true;
    }
    const boothDir = takeId ? voiceBoothTakesDir(resolvePackageDir(filmId), takeId) : path.join(resolvePackageDir(filmId), "voice-booth");
    const target = resolveInside(boothDir, fileName);
    if (!target || !fs.existsSync(target)) {
      deps.sendJson(res, 404, { error: "Voice booth audio file not found." });
      return true;
    }
    deps.serveFile(req, res, target, "audio/wav");
    return true;
  }

  return false;
}
