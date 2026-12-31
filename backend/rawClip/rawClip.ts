/**
 * File Description: Raw talking clip intake and reversible Paper Cut engine: streams an uploaded video into a new film package via receiveAssetUpload (enforcing space for media plus a 1 GiB reserve, 2 GB cap and write-once originals), records own-clip rights and face consent, runs the shared acoustic voice cleanup (autoTrim), writes raw-clip/cutlist.json and a schema-valid Film via filmStore.ts, and re-stitches audio instantaneously when a cut is kept or removed.
 * Inputs and outputs: Uploaded video stream or cut toggle request -> schema-valid Film and RawClipCutlist.
 * Used by: backend/server/routes/rawClip.ts, backend/rawClip/rawClip.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { isVoiceoverClip, type Film } from "../../src/dl/schema";
import { NO_CHANNEL, YOU_DECIDE } from "../../src/vision";
import { writeNarrationTimings } from "../audio";
import { REPO_ROOT } from "../paths";
import { retimeFilm } from "../filmRetime";
import { runAsync } from "../audio/voiceBooth/childRun";
import { RATE, type TrimReport } from "../audio/voiceBooth/trimPlan";
import { ASSET_LIMITS, AssetRefusal, type AssetLimits } from "../assets/limits";
import { declareRights, recordFacesConsent } from "../assets/rights";
import { assetFiles } from "../assets/schema";
import { receiveAssetUpload } from "../assets/upload";
import { freeDiskBytes } from "../farm/resources";
import { writeJsonAtomic } from "../fsAtomic";
import { readScriptText, writeScriptWithLog } from "../narrationLog";
import { StaleFilmError, hasFilm, readUneditedFilm, readStoredFilm, setActiveFilm, writeFilm } from "../pipeline/filmStore";
import { scriptLines, scriptSaying } from "../storyScript";
import { plainTextToTaggedScript, slugify } from "../scriptIntake";
import { isSafeId, resolveInside } from "../studioRequest";
import type { TranscribedWord } from "../transcribe";
import { getVideosDir, listVideoPackages, resolvePackageDir } from "../videoPackageLoader";
import { saveVision } from "../vision/store";
import {
  RAW_CLIP_CUTLIST_SCHEMA,
  compileRawClipFilm,
  keptScriptFromWords,
  mapSourceSecToOutput,
  mapWordsThroughKeptSegments,
  rawClipCutlistSchema,
  recomputeCutlistAfterToggle,
  type RawClipCut,
  type RawClipCutlist,
  type RawClipKeptSegment,
} from "./cutlist";

const RAW_CLIP_DIR = "raw-clip";
const CUTLIST_FILE = "cutlist.json";
const VERY_LONG_SEC = 600;
const MAX_SLUG_ATTEMPTS = 24;

export interface StartRawClipOptions {
  signal?: AbortSignal;
  onStep?: (step: "copying" | "listening" | "repeats" | "draft") => void;
  filename: string;
  title?: string;
  consentNote?: string;
  declaredBytes?: number;
  /** Optional pre-supplied transcript or whisper override for deterministic offline tests. */
  transcript?: TranscribedWord[];
  whisper?: boolean;
  polish?: boolean;
  limits?: AssetLimits;
  freeBytes?: (dir: string) => number;
}

export interface RawClipResult {
  film: Film;
  cutlist: RawClipCutlist;
}

/** Picks a fresh safe film slug not used by any existing package. */
function allocateFilmSlug(rawTitle: string): string {
  const base = slugify(rawTitle) || "raw-clip";
  const taken = new Set(listVideoPackages());
  if (!taken.has(base) && !hasFilm(base)) return base;
  for (let n = 2; n < MAX_SLUG_ATTEMPTS + 2; n++) {
    const next = `${base}-${n}`;
    if (!taken.has(next) && !hasFilm(next)) return next;
  }
  throw new Error("Could not allocate a free film id for this clip.");
}

/** Builds an FFmpeg filter_complex graph that stitches kept segments with 25 ms triangular crossfades. */
function buildStitchGraph(segments: readonly RawClipKeptSegment[]): string {
  const filters: string[] = [];
  if (segments.length > 1) {
    filters.push(`[0:a]asplit=${segments.length}${segments.map((_, i) => `[s${i}]`).join("")}`);
  }
  for (const [i, seg] of segments.entries()) {
    const src = segments.length === 1 ? "[0:a]" : `[s${i}]`;
    const startSample = Math.round(seg.start * RATE);
    const endSample = Math.max(startSample + 1, Math.round(seg.end * RATE));
    filters.push(`${src}atrim=start_sample=${startSample}:end_sample=${endSample},asetpts=PTS-STARTPTS[${i ? "part" : "mix"}${i}]`);
    if (i > 0) {
      const fadeSamples = Math.round(seg.crossfadeSec * RATE);
      const join = fadeSamples > 0 ? `acrossfade=ns=${fadeSamples}:c1=tri:c2=tri` : "concat=n=2:v=0:a=1";
      filters.push(`[mix${i - 1}][part${i}]${join}[mix${i}]`);
    }
  }
  return filters.join(";");
}

/** Re-stitches master.wav from raw.wav according to `keptSegments` in under a second (no re-transcription). */
async function stitchMasterAudio(rawWavPath: string, outWavPath: string, keptSegments: readonly RawClipKeptSegment[]): Promise<void> {
  const graph = buildStitchGraph(keptSegments);
  const tmpOut = `${outWavPath}.stitch.tmp.wav`;
  try {
    await runAsync(
      "ffmpeg",
      ["-v", "error", "-y", "-i", rawWavPath, "-filter_complex", graph, "-map", `[mix${keptSegments.length - 1}]`, "-ar", String(RATE), "-ac", "1", "-c:a", "pcm_s16le", tmpOut],
      { timeoutMs: 120_000 },
      "Re-stitching cleaned clip audio",
    );
    fs.renameSync(tmpOut, outWavPath);
  } finally {
    fs.rmSync(tmpOut, { force: true });
  }
}

/** Converts a TrimReport into reversible RawClipCut entries. */
function cutsFromReport(report: TrimReport): RawClipCut[] {
  const decisions = report.cuts ?? [];
  return decisions.map((decision, idx): RawClipCut => ({
    id: `cut-${idx + 1}`,
    kind: decision.kind,
    start: Number(decision.start.toFixed(4)),
    end: Number(decision.end.toFixed(4)),
    outputSec: mapSourceSecToOutput(decision.start, report.keptSegments),
    text: decision.text,
    ...(decision.keptText ? { keptText: decision.keptText } : {}),
    reason: decision.reason,
    flagged: decision.flagged === true,
    status: decision.flagged === true ? "kept" : "cut",
  }));
}

/** Streams a dropped raw video into a new film package, runs acoustic voice clean-up, and saves Film + reversible CutList. */
export async function startFilmFromRawClip(
  body: AsyncIterable<Buffer | string>,
  options: StartRawClipOptions,
): Promise<RawClipResult> {
  const limits = options.limits ?? ASSET_LIMITS;
  const freeBytes = options.freeBytes ?? freeDiskBytes;
  const videosDir = getVideosDir();
  fs.mkdirSync(videosDir, { recursive: true });

  options.signal?.throwIfAborted();
  options.onStep?.("copying");
  // The upload is moved into place. Budget for the original, master and viewing proxy.
  const free = freeBytes(videosDir);
  const announced = options.declaredBytes ?? 0;
  const needed = 3 * announced + limits.diskReserveBytes;
  if (free < needed) {
    throw new AssetRefusal(
      "disk-full",
      `Free at least ${Math.ceil((needed - free) / 1048576)} MB to add this video and keep 1 GB free.`,
    );
  }

  const baseName = path.basename(options.filename, path.extname(options.filename)).replace(/[_-]+/g, " ").trim();
  const title = (options.title?.trim() || baseName || "My clip").slice(0, 60);
  const filmId = allocateFilmSlug(title);
  const pkgDir = resolvePackageDir(filmId);
  fs.mkdirSync(pkgDir);

  try {
    // 1. Stream upload via the single asset door (enforces 2 GB cap, space for media plus a 1 GiB reserve, write-once original, normalized master.mp4).
    const uploaded = await receiveAssetUpload(body, {
      pkg: pkgDir,
      filename: options.filename,
      declaredBytes: options.declaredBytes,
      limits,
      signal: options.signal,
      videoCopies: 2,
      freeBytes,
    });
    options.signal?.throwIfAborted();
    const asset = uploaded.record;
    if (asset.kind !== "video") {
      throw new AssetRefusal("unsupported-type", "Drop a video file (MP4, MOV, or WebM) to start from a raw clip.");
    }

    // 2. Record own-clip rights and face consent in the append-only rights log.
    const consentReason = options.consentNote?.trim() || "Owner dropped their own talking clip in Studio.";
    declareRights(pkgDir, asset.id, { class: "own", reason: consentReason, via: "studio" });
    recordFacesConsent(pkgDir, asset.id, consentReason, undefined);

    const files = assetFiles(asset.id, asset.extension, asset.kind);
    const soundSourcePath = fs.existsSync(path.join(pkgDir, files.sound))
      ? path.join(pkgDir, files.sound)
      : path.join(pkgDir, files.original);
    const rawClipDir = path.join(pkgDir, RAW_CLIP_DIR);
    fs.mkdirSync(rawClipDir, { recursive: true });
    const rawWavPath = path.join(rawClipDir, "raw.wav");
    const masterWavPath = path.join(rawClipDir, "master.wav");
    const rawDurationSec = asset.master.durationSec;

    let words: TranscribedWord[] = [];
    let report: TrimReport | null = null;
    let noSpeech = !asset.audio.present;
    let badSound = false;

    if (!noSpeech) {
      options.onStep?.("listening");
      await runAsync(
        "ffmpeg",
        ["-v", "error", "-y", "-i", soundSourcePath, "-map", "0:a:0", "-ar", String(RATE), "-ac", "1", "-c:a", "pcm_s16le", rawWavPath],
        { timeoutMs: 120_000, signal: options.signal },
        "Extracting clip audio",
      );
      const input = path.join(rawClipDir, "options.json");
      const output = path.join(rawClipDir, "result.json");
      writeJsonAtomic(input, { rawDurationSec, polish: options.polish ?? false, whisper: options.whisper, transcript: options.transcript });
      await runAsync(path.join(REPO_ROOT, "node_modules/.bin/tsx"), [
        path.join(REPO_ROOT, "backend/rawClip/cleanWorker.ts"), rawClipDir,
      ], {
        timeoutMs: 30 * 60_000,
        signal: options.signal,
        onOutput: (text) => { if (text.includes("repeats")) options.onStep?.("repeats"); },
      }, "Listening to your video");
      ({ words, report, badSound } = JSON.parse(fs.readFileSync(output, "utf8")) as {
        words: TranscribedWord[]; report: TrimReport | null; badSound: boolean;
      });
      fs.unlinkSync(input);
      fs.unlinkSync(output);
      badSound ||= report?.polishStrength === "noisy-room";
      noSpeech = words.length === 0;
      if (report && !fs.existsSync(masterWavPath)) {
        await stitchMasterAudio(rawWavPath, masterWavPath, report.keptSegments);
      }
      if (noSpeech) report = null;
    }

    options.signal?.throwIfAborted();
    options.onStep?.("draft");
    await new Promise<void>(resolve => setImmediate(resolve));
    options.signal?.throwIfAborted();
    const keptSegments: RawClipKeptSegment[] = report?.keptSegments.length
      ? report.keptSegments.map((s) => ({
          start: Number(s.start.toFixed(4)),
          end: Number(s.end.toFixed(4)),
          outputStart: Number(s.outputStart.toFixed(4)),
          outputEnd: Number(s.outputEnd.toFixed(4)),
          crossfadeSec: Number(s.crossfadeSec.toFixed(4)),
        }))
      : [{ start: 0, end: Number(rawDurationSec.toFixed(4)), outputStart: 0, outputEnd: Number(rawDurationSec.toFixed(4)), crossfadeSec: 0 }];

    const cleanedDurationSec = Number((report?.cleanedDurationSec ?? rawDurationSec).toFixed(3));
    const cuts = report ? cutsFromReport(report) : [];
    const baseAudio = `/api/raw-clip/audio/${encodeURIComponent(filmId)}`;
    const cutlist: RawClipCutlist = rawClipCutlistSchema.parse({
      schema: RAW_CLIP_CUTLIST_SCHEMA,
      filmId,
      title,
      assetId: asset.id,
      assetMasterRel: files.master,
      originalName: asset.originalName,
      width: asset.master.width,
      height: asset.master.height,
      rawDurationSec: Number(rawDurationSec.toFixed(3)),
      cleanedDurationSec,
      noSpeech,
      badSound,
      veryLong: rawDurationSec > VERY_LONG_SEC,
      words: words.map((w) => ({ word: w.word, start: Number(w.start.toFixed(3)), end: Number(w.end.toFixed(3)) })),
      cuts,
      keptSegments,
      rawAudioUrl: `${baseAudio}/raw.wav`,
      masterAudioUrl: `${baseAudio}/master.wav`,
      updatedAt: new Date().toISOString(),
    });

    const keptWords = noSpeech ? [] : mapWordsThroughKeptSegments(cutlist.words, cutlist.keptSegments);
    if (!noSpeech && fs.existsSync(masterWavPath)) {
      await fs.promises.copyFile(masterWavPath, path.join(pkgDir, "voiceover.wav"));
      options.signal?.throwIfAborted();
      writeNarrationTimings(pkgDir, keptWords);
    }

    const scriptBody = keptScriptFromWords(keptWords) || title;
    writeScriptWithLog(pkgDir, plainTextToTaggedScript(scriptBody), "user");
    saveVision(filmId, {
      channel: NO_CHANNEL,
      voice: noSpeech ? "no-voice" : "own-recording",
      feeling: YOU_DECIDE,
      audience: YOU_DECIDE,
      style: YOU_DECIDE,
      music: YOU_DECIDE,
      shape: `Both wide and tall (${cleanedDurationSec}s)`,
      extra: YOU_DECIDE,
    }, "the owner in the Studio");

    const film = compileRawClipFilm(cutlist, keptWords);
    writeJsonAtomic(path.join(rawClipDir, CUTLIST_FILE), cutlist);
    const savedFilm = writeFilm(filmId, film, { baseRev: null, owner: true });
    setActiveFilm(filmId);

    return { film: savedFilm, cutlist };
  } catch (err) {
    fs.rmSync(pkgDir, { recursive: true, force: true });
    throw err;
  }
}

/** Reads the raw-clip cutlist for a film, or returns null for idea-first films. */
export function readRawClipCutlist(filmId: string): RawClipCutlist | null {
  if (!isSafeId(filmId)) return null;
  const pkgDir = resolvePackageDir(filmId);
  const file = path.join(pkgDir, RAW_CLIP_DIR, CUTLIST_FILE);
  if (!fs.existsSync(file)) return null;
  return rawClipCutlistSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

// Only tiny same-volume renames run inside the lock. A failed swap restores all earlier files.
function publishCut(dir: string, stage: string, files: string[]): () => void {
  const undo: Array<() => void> = [];
  const restore = () => { for (const revert of undo.reverse()) revert(); };
  try {
    for (const name of files) {
      const target = path.join(dir, name);
      const old = path.join(stage, name + ".old");
      if (fs.existsSync(target)) {
        fs.linkSync(target, old);
        undo.push(() => fs.renameSync(old, target));
      } else {
        undo.push(() => fs.rmSync(target, { force: true }));
      }
      fs.renameSync(path.join(stage, name), target);
    }
    return restore;
  } catch (error) {
    restore();
    throw error;
  }
}

/** Stage the edit privately, then commit it only if the same idle film is still open. */
export async function toggleRawClipCut(
  filmId: string, cutId: string, baseRev: string, busyReason: (id: string) => string | null,
): Promise<RawClipResult> {
  if (!isSafeId(filmId)) throw new Error("Invalid filmId.");
  const requireIdle = () => {
    const busy = busyReason(filmId);
    if (busy) throw new AssetRefusal("busy", busy.replace("before deleting", "before changing a cut"));
  };
  requireIdle();
  const stored = readStoredFilm(filmId);
  if (!stored || stored.rev !== baseRev) throw new StaleFilmError(filmId);
  const current = readRawClipCutlist(filmId);
  if (!current) throw new Error("This film has no raw clip.");
  const cutlist = recomputeCutlistAfterToggle(current, cutId);
  const dir = resolvePackageDir(filmId);
  const stage = fs.mkdtempSync(path.join(dir, ".paper-cut-"));
  const script = readScriptText(dir);
  const log = "narration_log.json";
  const files = ["voiceover.wav", "voiceover_words.json", "captions.vtt", "script.md", log, "raw-clip/master.wav", "raw-clip/cutlist.json"];
  try {
    fs.mkdirSync(path.join(stage, RAW_CLIP_DIR));
    const wav = path.join(stage, "raw-clip/master.wav");
    await stitchMasterAudio(path.join(dir, "raw-clip/raw.wav"), wav, cutlist.keptSegments);
    await fs.promises.copyFile(wav, path.join(stage, "voiceover.wav"));
    const words = mapWordsThroughKeptSegments(cutlist.words, cutlist.keptSegments);
    writeNarrationTimings(stage, words);
    writeJsonAtomic(path.join(stage, RAW_CLIP_DIR, CUTLIST_FILE), cutlist);
    fs.writeFileSync(path.join(stage, "script.md"), script);
    if (fs.existsSync(path.join(dir, log))) fs.copyFileSync(path.join(dir, log), path.join(stage, log));
    const previous = plainTextToTaggedScript(keptScriptFromWords(mapWordsThroughKeptSegments(current.words, current.keptSegments)) || current.title);
    let next = plainTextToTaggedScript(keptScriptFromWords(words) || cutlist.title);
    if (script !== previous) {
      const lines = scriptLines(next);
      if (next === previous) next = script;
      else if (lines.length === scriptLines(script).length && scriptLines(previous).join(" ") === scriptLines(script).join(" ")) {
        next = scriptSaying(script, lines.map((said, i) => ({ line: i + 1, said })));
      } else throw new Error("This cut would replace edited script notes. Your film is unchanged.");
    }
    writeScriptWithLog(stage, next, "user");

    const old = stored.film;
    const draft = compileRawClipFilm(cutlist, words);
    const totalSec = cutlist.cleanedDurationSec;
    const ratio = totalSec / old.shots.reduce((n, shot) => n + shot.dur, 0);
    let clock = 0;
    const shotDurations = old.shots.map(shot => shot.dur * ratio);
    const startOffsets = shotDurations.map(duration => { const start = clock; clock += duration; return start; });
    const lines = startOffsets.map((start, i) => words.filter(w => {
      const mid = (w.start + w.end) / 2;
      return mid >= start && mid < (startOffsets[i + 1] ?? totalSec);
    }).map(w => w.word).join(" "));
    const retimed = retimeFilm(old, { totalSec, lines, startOffsets, shotDurations },
      { ...old.voiceover, volume: old.voiceover?.volume ?? 1, src: draft.voiceover!.src }, readUneditedFilm(filmId));
    const source = draft.videoClips![0].src;
    const extras = old.videoClips?.filter(c => c.src !== source || !/^vc-\d+$/.test(c.id)) ?? [];
    const film = writeFilm(filmId, {
      ...retimed.film,
      production: { ...old.production, tempo: "free" },
      audioClips: old.audioClips?.filter(c => !isVoiceoverClip(c)),
      videoClips: [...draft.videoClips!, ...extras],
    }, {
      baseRev, owner: true, uneditedFilm: retimed.uneditedFilm,
      publishCompanions: () => {
        requireIdle();
        if (readScriptText(dir) !== script) throw new StaleFilmError(filmId);
        return publishCut(dir, stage, files);
      },
    });
    return { film, cutlist };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** Resolves a safe raw-clip audio file path (raw.wav or master.wav) inside the film package. */
export function rawClipAudioPath(filmId: string, fileName: string): string | null {
  if (!isSafeId(filmId)) return null;
  if (fileName !== "raw.wav" && fileName !== "master.wav") return null;
  const dir = path.join(resolvePackageDir(filmId), RAW_CLIP_DIR);
  const resolved = resolveInside(dir, fileName);
  return resolved && fs.existsSync(resolved) ? resolved : null;
}
