/**
 * File Description: Raw talking clip intake and reversible Paper Cut engine: streams an uploaded video into a new film package via receiveAssetUpload (enforcing 5 GiB free disk, 2 GB cap and write-once originals), records own-clip rights and face consent, runs the shared acoustic voice cleanup (autoTrim), writes raw-clip/cutlist.json and a schema-valid Film via filmStore.ts, and re-stitches audio instantaneously when a cut is kept or removed.
 * Inputs and outputs: Uploaded video stream or cut toggle request -> schema-valid Film and RawClipCutlist.
 * Used by: backend/server/routes/rawClip.ts, backend/rawClip/rawClip.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { parseFilm, type Film } from "../../src/dl/schema";
import { NO_CHANNEL, YOU_DECIDE } from "../../src/vision";
import { writeNarrationTimings } from "../audio";
import { analyzeRoom } from "../audio/voiceBooth/analyzeRoom";
import { autoTrim } from "../audio/voiceBooth/autoTrim";
import { runAsync } from "../audio/voiceBooth/childRun";
import { RATE, type TrimReport } from "../audio/voiceBooth/trimPlan";
import { ASSET_LIMITS, AssetRefusal, formatBytes, type AssetLimits } from "../assets/limits";
import { declareRights, recordFacesConsent } from "../assets/rights";
import { assetFiles } from "../assets/schema";
import { receiveAssetUpload } from "../assets/upload";
import { freeDiskBytes } from "../farm/resources";
import { writeJsonAtomic } from "../fsAtomic";
import { writeScriptWithLog } from "../narrationLog";
import { hasFilm, readStoredFilm, setActiveFilm, writeFilm } from "../pipeline/filmStore";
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

  // Upfront 5 GiB free-disk guard before creating any folder or copying bytes.
  const free = freeBytes(videosDir);
  const announced = options.declaredBytes ?? 0;
  if (free < announced + limits.diskReserveBytes) {
    throw new AssetRefusal(
      "disk-full",
      `not enough free disk for this clip: ${formatBytes(announced)} plus ${formatBytes(limits.diskReserveBytes)} kept free are needed and ${formatBytes(free)} is free`,
    );
  }

  const baseName = path.basename(options.filename, path.extname(options.filename)).replace(/[_-]+/g, " ").trim();
  const title = (options.title?.trim() || baseName || "My clip").slice(0, 60);
  const filmId = allocateFilmSlug(title);
  const pkgDir = path.join(videosDir, filmId);
  fs.mkdirSync(pkgDir, { recursive: true });

  try {
    // 1. Stream upload via the single asset door (enforces 2 GB cap, 5 GiB free disk, write-once original, normalized master.mp4).
    const uploaded = await receiveAssetUpload(body, {
      pkg: pkgDir,
      filename: options.filename,
      declaredBytes: options.declaredBytes,
      limits,
      freeBytes,
    });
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
      await runAsync(
        "ffmpeg",
        ["-v", "error", "-y", "-i", soundSourcePath, "-map", "0:a:0", "-ar", String(RATE), "-ac", "1", "-c:a", "pcm_s16le", rawWavPath],
        { timeoutMs: 120_000 },
        "Extracting clip audio",
      );
      try {
        const room = analyzeRoom(rawWavPath);
        if (room.noiseFloorDb > -32) badSound = true;
      } catch {
        // Silent or very short audio falls through cleanly below.
      }
      try {
        report = autoTrim(rawWavPath, masterWavPath, {
          narration: true,
          polish: options.polish ?? false,
          whisper: options.whisper,
          transcript: options.transcript,
          onTranscript: (heard) => {
            if (Array.isArray(heard)) words = heard.filter((w): w is TranscribedWord => "word" in w);
          },
        });
        if (report.polishStrength === "noisy-room") badSound = true;
        if (words.length === 0) noSpeech = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/Recording is silent|no audio samples|No audio remains/i.test(msg)) {
          noSpeech = true;
          fs.copyFileSync(rawWavPath, masterWavPath);
        } else {
          throw err;
        }
      }
    }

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
      fs.copyFileSync(masterWavPath, path.join(pkgDir, "voiceover.wav"));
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
      shape: `Both wide and tall (${Math.max(10, Math.round(cleanedDurationSec))}s)`,
      extra: YOU_DECIDE,
    }, "the owner in the Studio");

    const film = compileRawClipFilm(cutlist, keptWords);
    const savedFilm = writeFilm(filmId, film, { baseRev: null, owner: true });
    writeJsonAtomic(path.join(rawClipDir, CUTLIST_FILE), cutlist);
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

/** Flips one cut between "cut" and "kept", re-stitches audio without re-transcribing, and returns the updated Film and CutList. */
export async function toggleRawClipCut(filmId: string, cutId: string): Promise<RawClipResult> {
  if (!isSafeId(filmId)) throw new Error("Invalid filmId.");
  const current = readRawClipCutlist(filmId);
  if (!current) throw new Error(`Film "${filmId}" has no raw clip cut list.`);

  const nextCutlist = recomputeCutlistAfterToggle(current, cutId);
  const pkgDir = resolvePackageDir(filmId);
  const rawClipDir = path.join(pkgDir, RAW_CLIP_DIR);
  const rawWavPath = path.join(rawClipDir, "raw.wav");
  const masterWavPath = path.join(rawClipDir, "master.wav");

  if (!nextCutlist.noSpeech && fs.existsSync(rawWavPath)) {
    await stitchMasterAudio(rawWavPath, masterWavPath, nextCutlist.keptSegments);
    fs.copyFileSync(masterWavPath, path.join(pkgDir, "voiceover.wav"));
  }

  const keptWords = nextCutlist.noSpeech ? [] : mapWordsThroughKeptSegments(nextCutlist.words, nextCutlist.keptSegments);
  if (!nextCutlist.noSpeech) writeNarrationTimings(pkgDir, keptWords);
  writeScriptWithLog(pkgDir, plainTextToTaggedScript(keptScriptFromWords(keptWords) || nextCutlist.title), "user");

  // Preserve any existing overlays/drawings the owner or team added on top of the Film while ensuring every shot's look node and chapter exist.
  const existingStored = readStoredFilm(filmId);
  const compiled = compileRawClipFilm(nextCutlist, keptWords);
  const existingNodeIds = new Set((existingStored?.film.canvas.nodes ?? []).map((n) => n.id));
  const mergedFilm: Film = parseFilm(
    existingStored
      ? {
          ...existingStored.film,
          chapters: Array.from(new Set([...(existingStored.film.chapters ?? []), ...compiled.chapters])),
          canvas: {
            ...existingStored.film.canvas,
            nodes: [
              ...existingStored.film.canvas.nodes,
              ...compiled.canvas.nodes.filter((n) => !existingNodeIds.has(n.id)),
            ],
          },
          shots: compiled.shots,
          videoClips: compiled.videoClips,
          ...(compiled.voiceover ? { voiceover: compiled.voiceover } : {}),
          captions: compiled.captions,
        }
      : compiled,
  );

  writeJsonAtomic(path.join(rawClipDir, CUTLIST_FILE), nextCutlist);
  return { film: mergedFilm, cutlist: nextCutlist };
}

/** Resolves a safe raw-clip audio file path (raw.wav or master.wav) inside the film package. */
export function rawClipAudioPath(filmId: string, fileName: string): string | null {
  if (!isSafeId(filmId)) return null;
  if (fileName !== "raw.wav" && fileName !== "master.wav") return null;
  const dir = path.join(resolvePackageDir(filmId), RAW_CLIP_DIR);
  const resolved = resolveInside(dir, fileName);
  return resolved && fs.existsSync(resolved) ? resolved : null;
}
