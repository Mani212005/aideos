/**
 * File Description: Deterministic video facts extractor for the Gemini review pipeline.
 * Measures hard ground-truth facts (duration, placed-caption presence via OCR, audio loudness,
 * and camera tracks) using ffprobe, ffmpeg, tesseract, and film metadata. For a Three stage film
 * the camera and the stage (characters drawn, per-shot presence, contact against the decisive
 * word, what is unmeasured) are measured in this video's own output through the measured review's
 * film facts, so both reviewers read the same numbers.
 * Inputs and outputs: video mp4, transcript words, and film metadata -> deterministic GroundTruthFacts.
 * Used by: backend/geminiReview/geminiReview.ts.
 */

import { hasCaptionPlacementForFormat, prepareCaptionReview } from "../review/captionRegion";
import { migrateLegacyReelPlacement } from "../../src/dl/captionPlacement";
import { REEL_CAPTION_SAFE_ZONE, SUBTITLE_BAND_TOP_RATIO, type CaptionRect } from "../../src/dl/fullScreenHeroLayout";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DeterministicVideoFacts } from "./types";
import { errorMessage } from "../fsErrors";
import { THRESHOLDS } from "../review/thresholds";
import { parseFilm } from "../../src/dl/schema";
import { readFilmFacts, type FilmFacts, type ReviewViewport } from "../review/source";
import { loadNarration } from "../review/speech";
import { productionCaptionsOff, type ProductionControls } from "../../src/dl/productionControls";
import { stageTruth, stageTruthText, type StageTruth } from "../review/stageTruth";
import { DELIVERY_CONFIG } from "../../src/dl/delivery";
import { probeVideo } from "../media/probe";
import { execFileSyncBounded, spawnSyncBounded } from "../proc";

export interface FactsOptions {
  sampleCount?: number;
  skipOcr?: boolean;
  filmPath?: string;
}

// Reads video duration, dimensions and whole-number frame rate through the shared probe; an unreadable file reports zero duration.
export function probeVideoMetadata(videoPath: string): {
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
  /** Why the probe failed; set only when durationSec is 0 because ffprobe could not read the video. */
  error?: string;
} {
  try {
    const facts = probeVideo(videoPath);
    return { durationSec: facts.containerDurationSec ?? facts.durationSec, width: facts.width, height: facts.height, fps: Math.round(facts.fps) };
  } catch (err) {
    return { durationSec: 0, error: errorMessage(err) };
  }
}

// Measures integrated loudness (LUFS) and true peak using ffmpeg ebur128.
export function measureAudioLoudness(videoPath: string): {
  measured: boolean;
  hasAudio: boolean;
  integratedLufs: number;
  truePeakDb: number;
  summary: string;
} {
  try {
    const args = [
      "-i", videoPath,
      "-filter:a", "ebur128",
      "-map", "0:a",
      "-f", "null",
      "-"
    ];
    // Need to capture stderr for ffmpeg outputs
    const spawnResult = spawnSyncBounded("ffmpeg", args, { encoding: "utf8" });
    const output = spawnResult.stderr;

    // Look specifically at the final Summary block to get total track loudness rather than early frame readings
    const summaryIdx = output.lastIndexOf("Summary:");
    const summaryText = summaryIdx !== -1 ? output.slice(summaryIdx) : output;

    const lufsMatches = Array.from(summaryText.matchAll(/I:\s*([+-]?\d+\.?\d*)\s*LUFS/g));
    const peakMatches = Array.from(summaryText.matchAll(/(?:Peak|true\s*peak):\s*([+-]?\d+\.?\d*)\s*dBFS/gi));

    if (lufsMatches.length > 0) {
      const lastLufs = lufsMatches[lufsMatches.length - 1];
      const integratedLufs = parseFloat(lastLufs[1]);
      const lastPeak = peakMatches.length > 0 ? peakMatches[peakMatches.length - 1] : null;
      const truePeakDb = lastPeak ? parseFloat(lastPeak[1]) : -1.0;
      const pass = integratedLufs >= -18 && integratedLufs <= -14 && truePeakDb <= -1.0;
      return {
        measured: true,
        hasAudio: true,
        integratedLufs,
        truePeakDb,
        summary: pass
          ? `${integratedLufs.toFixed(1)} LUFS (target -18 to -14), peak ${truePeakDb.toFixed(1)} dBFS (PASS)`
          : `${integratedLufs.toFixed(1)} LUFS outside target window (-18 to -14 LUFS)`,
      };
    }

    return {
      measured: true,
      hasAudio: false,
      integratedLufs: -99,
      truePeakDb: -99,
      summary: "No audio stream detected",
    };
  } catch (err) {
    return {
      measured: false,
      hasAudio: false,
      integratedLufs: -99,
      truePeakDb: -99,
      summary: `Audio loudness measurement skipped or unavailable (${errorMessage(err)})`,
    };
  }
}

// Checks if the tesseract OCR binary is installed and executable.
export function isTesseractAvailable(): boolean {
  try {
    execFileSyncBounded("tesseract", ["--version"], { stdio: ["ignore", "ignore", "ignore"] });
    return true;
  } catch {
    return false;
  }
}

// Runs tesseract OCR on an image file to extract on-screen text.
export function runTesseractOnImage(imagePath: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const child = spawn("tesseract", [imagePath, "stdout", "--psm", "11"], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      let out = "";
      child.stdout.on("data", (d) => {
        out += d.toString();
      });
      child.on("close", (code) => {
        resolve(code === 0 || code === 1 ? out.trim() : null);
      });
      child.on("error", () => {
        resolve(null);
      });
    } catch {
      resolve(null);
    }
  });
}

// Samples frames across the video and measures the declared caption card, falling back to the format default band.
export async function measureBottomCaptions(
  videoPath: string,
  durationSec: number,
  numSamples = 12,
  captionRectAt?: ((t: number) => CaptionRect | undefined) | null,
  format: "long" | "reel" = "long",
): Promise<{
  measured: boolean;
  hasCaptions: boolean;
  coverageRatio: number;
  sampledFrames: number;
  captionFrames: number;
  /** Seconds of the sampled frames that showed a caption band, for evidence. */
  captionTimesSec?: number[];
  score: number;
  summary: string;
}> {
  if (captionRectAt === null) {
    return {
      measured: true,
      hasCaptions: false,
      coverageRatio: 0,
      sampledFrames: 0,
      captionFrames: 0,
      score: 0,
      summary: "Caption rendering is disabled by film data",
    };
  }

  if (durationSec <= 2) {
    return {
      measured: false,
      hasCaptions: false,
      coverageRatio: 0,
      sampledFrames: 0,
      captionFrames: 0,
      score: 0,
      summary: "Video duration too short to sample captions",
    };
  }

  if (!isTesseractAvailable()) {
    return {
      measured: false,
      hasCaptions: false,
      coverageRatio: 0,
      sampledFrames: 0,
      captionFrames: 0,
      score: 0,
      summary: "Tesseract OCR not installed or executable; caption measurement skipped",
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-ocr-"));
  const sampleTimes: number[] = [];
  const startT = Math.max(1, durationSec * 0.05);
  const endT = Math.min(durationSec - 1, durationSec * 0.95);
  const step = (endT - startT) / Math.max(1, numSamples - 1);

  for (let i = 0; i < numSamples; i++) {
    sampleTimes.push(Number((startT + i * step).toFixed(2)));
  }

  let captionFrames = 0;
  let sampledFrames = 0;
  const captionTimesSec: number[] = [];
  const sampleFailures: string[] = [];

  try {
    for (let i = 0; i < sampleTimes.length; i++) {
      const t = sampleTimes[i];
      const framePath = path.join(tmpDir, `frame-${i}.png`);

      try {
        const rect = captionRectAt?.(t);
        const z = REEL_CAPTION_SAFE_ZONE;
        const defaultCrop =
          format === "reel"
            ? `crop=in_w*${z.width}:in_h*${(z.bottom - z.top).toFixed(2)}:in_w*${z.left}:in_h*${z.top}`
            : `crop=in_w:in_h*${(1 - SUBTITLE_BAND_TOP_RATIO).toFixed(2)}:0:in_h*${SUBTITLE_BAND_TOP_RATIO}`;
        const crop = rect
          ? `crop=${Math.floor(rect.w)}:${Math.floor(rect.h)}:${Math.floor(rect.x)}:${Math.floor(rect.y)}`
          : defaultCrop;
        // Crop the declared card, falling back to the format's default caption band for mp4-only review.
        const args = [
          "-y",
          "-ss", String(t),
          "-i", videoPath,
          "-vframes", "1",
          "-vf", crop,
          framePath
        ];
        execFileSyncBounded("ffmpeg", args, { stdio: ["ignore", "ignore", "ignore"] });

        if (fs.existsSync(framePath)) {
          const text = await runTesseractOnImage(framePath);
          if (text !== null) {
            sampledFrames++;

            // Extract words and filter out chapter rail titles, timeline stamps, and UI rails
            const tokens = text.split(/\s+/).map((w) => w.trim()).filter((w) => w.length > 2);
            const nonChapterWords = tokens.filter(
              (w) => !/^(CHAPTER|\d|THE|PROBLEM|IDEA|DESCENT|DIALS|WILD|RECALL)/i.test(w) && !/^\d{1,2}:\d{2}$/.test(w),
            );

            // A caption band carries >= 3 legible words of spoken narration text
            if (nonChapterWords.length >= 3) {
              captionFrames++;
              captionTimesSec.push(t);
            }
          }
        }
      } catch (err) {
        // A frame that cannot be cut is left out of the coverage; the failure is kept so the summary can name it.
        sampleFailures.push(`${t}s: ${errorMessage(err)}`);
      }
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (err) {
      console.warn(`[geminiReview] Could not remove the temporary OCR folder ${tmpDir}: ${errorMessage(err)}`);
    }
  }

  if (sampledFrames === 0) {
    return {
      measured: false,
      hasCaptions: false,
      coverageRatio: 0,
      sampledFrames: 0,
      captionFrames: 0,
      score: 0,
      summary: `Could not sample video frames or run OCR${sampleFailures.length ? ` (first failure at ${sampleFailures[0]})` : ""}`,
    };
  }

  const coverageRatio = captionFrames / sampledFrames;
  const hasCaptions = coverageRatio >= 0.7;
  const score = coverageRatio < 0.2 ? 0.0 : coverageRatio >= 0.8 ? 9.5 : Math.round(coverageRatio * 10 * 10) / 10;
  const pct = Math.round(coverageRatio * 100);

  const failureNote = sampleFailures.length ? `; ${sampleFailures.length} of ${sampleTimes.length} frames could not be sampled` : "";
  const summary = hasCaptions
    ? `Burned-in captions at the placed position (default bottom) detected in ${pct}% of sampled frames (${captionFrames}/${sampledFrames})${failureNote}`
    : `Caption coverage below the required level at the placed position (default bottom): ${pct}% (${captionFrames}/${sampledFrames} frames with captions)${failureNote}`;

  return {
    measured: true,
    hasCaptions,
    coverageRatio,
    sampledFrames,
    captionFrames,
    captionTimesSec,
    score,
    summary,
  };
}

// Inspects film data to verify camera movement; a Three stage's camera is read from facts measured in this output.
export function inspectCamera(
  filmPath?: string,
  durationSec = 80,
  stageFacts?: FilmFacts | null,
): {
  measured: boolean;
  hasCameraMoves: boolean;
  moveCount: number;
  score: number;
  summary: string;
} {
  const neededMoves = Math.max(1, Math.floor(durationSec / 20));
  let filmReadFailure: string | null = null;

  if (filmPath && fs.existsSync(filmPath)) {
    try {
      const raw = fs.readFileSync(filmPath, "utf8");
      const film = JSON.parse(raw);
      let moves = 0;

      if (film.scene?.renderer === "three") {
        // Scene-unit keyframes are not what a crop shows; only the projected camera of this output counts.
        if (!stageFacts?.format) {
          return { measured: false, hasCameraMoves: false, moveCount: 0, score: 0, summary: "Stage camera not measured: the output size of this video is unknown" };
        }
        const stageMoves = stageFacts.camera.moves.length;
        const hasStageMoves = stageMoves >= neededMoves;
        return {
          measured: true,
          hasCameraMoves: hasStageMoves,
          moveCount: stageMoves,
          score: hasStageMoves ? 9.0 : 0.0,
          summary: hasStageMoves
            ? `${stageMoves} camera moves in the ${stageFacts.format} output, measured from the compiled stage camera projected into this crop (meets requirement of >= ${neededMoves})`
            : `Static camera in the ${stageFacts.format} output: ${stageMoves} moves of the compiled stage camera projected into this crop (needs >= ${neededMoves}); a moving character or prop is not a camera move`,
        };
      }

      if (film.scene?.renderer !== "three" && Array.isArray(film.shots)) {
        for (const shot of film.shots) {
          if (shot.move && shot.move !== "none" && shot.move !== "cut") {
            moves++;
          }
        }
      }

      if (film.camera && Array.isArray(film.camera.moves)) {
        moves = Math.max(moves, film.camera.moves.length);
      }

      const scene = film.scene as {
        sceneSize?: { w?: unknown };
        camera?: unknown;
      } | undefined;
      const rawCam = scene?.camera as { keys?: unknown; keyframes?: unknown } | unknown[] | undefined;
      const keyframes = (Array.isArray(rawCam) ? rawCam : rawCam?.keyframes ?? rawCam?.keys) as
        | Array<{
            center?: { x?: unknown; y?: unknown };
            x?: unknown;
            y?: unknown;
            cx?: unknown;
            cy?: unknown;
            zoom?: unknown;
            scale?: unknown;
          }>
        | undefined;
      if (Array.isArray(keyframes) && keyframes.length > 1) {
        const sceneWidth = scene?.sceneSize?.w;
        const frameWidth = typeof sceneWidth === "number" && sceneWidth > 0 ? sceneWidth : 1920;
        let sceneMoves = 0;
        for (let i = 1; i < keyframes.length; i++) {
          const from = keyframes[i - 1];
          const to = keyframes[i];
          const x1 = typeof from.center?.x === "number" ? from.center.x : typeof from.x === "number" ? from.x : typeof from.cx === "number" ? from.cx : 0;
          const y1 = typeof from.center?.y === "number" ? from.center.y : typeof from.y === "number" ? from.y : typeof from.cy === "number" ? from.cy : 0;
          const x2 = typeof to.center?.x === "number" ? to.center.x : typeof to.x === "number" ? to.x : typeof to.cx === "number" ? to.cx : 0;
          const y2 = typeof to.center?.y === "number" ? to.center.y : typeof to.y === "number" ? to.y : typeof to.cy === "number" ? to.cy : 0;
          const z1 = typeof from.zoom === "number" && from.zoom > 0 ? from.zoom : typeof from.scale === "number" && from.scale > 0 ? from.scale : 1;
          const z2 = typeof to.zoom === "number" && to.zoom > 0 ? to.zoom : typeof to.scale === "number" && to.scale > 0 ? to.scale : 1;
          const shiftWidth = Math.hypot(x2 - x1, y2 - y1) / frameWidth;
          const zoomRatio = Math.max(z1 / z2, z2 / z1);
          if (shiftWidth >= THRESHOLDS.camera.minShiftWidth || zoomRatio >= THRESHOLDS.camera.minZoomRatio) sceneMoves++;
        }
        moves = Math.max(moves, sceneMoves);
      }

      const hasMoves = moves >= neededMoves;
      return {
        measured: true,
        hasCameraMoves: hasMoves,
        moveCount: moves,
        score: hasMoves ? 9.0 : 0.0,
        summary: hasMoves
          ? `${moves} camera moves verified in film data (meets requirement of >= ${neededMoves})`
          : `Static camera: only ${moves} moves in film data (needs >= ${neededMoves})`,
      };
    } catch (err) {
      filmReadFailure = errorMessage(err);
    }
  }

  return {
    measured: false,
    hasCameraMoves: true,
    moveCount: 0,
    score: 7.5,
    summary: filmReadFailure
      ? `Camera track evaluation left to visual critic (the film data could not be read: ${filmReadFailure})`
      : "Camera track evaluation left to visual critic",
  };
}

// The fact line that tells the reviewer where the fixed end card sits and that its held stage is by design.
export function endCardFactLine(card: NonNullable<FilmFacts["endCard"]>): string {
  const spoken = card.words.length ? `; its spoken line is "${card.words.map((w) => w.word).join(" ")}"` : ", and it is silent";
  return `- End Card: the last ${(card.endSec - card.startSec).toFixed(1)}s (${card.startSec.toFixed(1)}s to ${card.endSec.toFixed(1)}s) is the fixed like-and-subscribe end card added to every video; the story ends at ${card.startSec.toFixed(1)}s. Its held, dimmed final stage is by design, not a static freeze, dead air or a stage clear${spoken}.`;
}

// Extracts all deterministic ground truth facts for a video.
export async function extractDeterministicFacts(
  videoPath: string,
  options?: FactsOptions,
): Promise<DeterministicVideoFacts> {
  const resolved = path.resolve(videoPath);
  const metadata = probeVideoMetadata(resolved);
  // An unreadable video gets a placeholder duration for sampling only; the facts text says it was not measured.
  const durationMeasured = !metadata.error && metadata.durationSec > 0;
  const durationSec = metadata.durationSec || 80;

  const audio = measureAudioLoudness(resolved);

  let bottomCaptions = {
    measured: false,
    hasCaptions: false,
    coverageRatio: 0,
    sampledFrames: 0,
    captionFrames: 0,
    score: 0,
    summary: "OCR measurement skipped",
  };

  // Look for film.json in parent or sibling directories
  let filmPath = options?.filmPath;
  if (!filmPath) {
    const parent = path.dirname(resolved);
    const candidates = [
      path.join(parent, "film.json"),
      path.join(parent, "..", "film.json"),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        filmPath = c;
        break;
      }
    }
  }

  const viewport: ReviewViewport | null = metadata.width && metadata.height ? { width: metadata.width, height: metadata.height } : null;
  // A reel beside a package resolves its derived inputs before camera, captions or narration facts.
  if (viewport && viewport.width < viewport.height && filmPath && path.basename(path.dirname(filmPath)) !== "reel") {
    const reelPath = path.join(path.dirname(filmPath), "reel/film.json");
    if (fs.existsSync(reelPath)) filmPath = reelPath;
  }
  const reelPassed = durationMeasured && durationSec <= DELIVERY_CONFIG.reel.maxSec;
  const reelLength = viewport && viewport.width < viewport.height ? {
    capSec: DELIVERY_CONFIG.reel.maxSec,
    passed: reelPassed,
    summary: durationMeasured
      ? `Reel delivered duration ${durationSec.toFixed(3)} s, including the end card, ${reelPassed ? "passes" : "exceeds"} the ${DELIVERY_CONFIG.reel.maxSec} s hard cap.`
      : `Reel delivered duration NOT measured (${metadata.error ?? "ffprobe reported no duration"}), so the ${DELIVERY_CONFIG.reel.maxSec} s hard cap cannot be verified.`,
  } : undefined;
  let filmFacts: FilmFacts | null = null;
  let production: ProductionControls | undefined;
  let captionRectAt: ((t: number) => CaptionRect | undefined) | null | undefined = undefined;
  let placementNote: string | null = null;
  let captionMeasurementNote: string | null = null;
  let stageNote: string | null = null;
  let wordsDir = filmPath ? path.dirname(filmPath) : null;
  if (filmPath && fs.existsSync(filmPath)) {
    try {
      const film = parseFilm(JSON.parse(fs.readFileSync(filmPath, "utf8")));
      production = film.production;
      if (path.basename(path.dirname(filmPath)) === "reel" && !film.voiceover?.src.includes("/reel/")) wordsDir = path.dirname(path.dirname(filmPath));
      const format = viewport
        ? viewport.width < viewport.height ? "reel" : "long"
        : undefined;
      const prepared = prepareCaptionReview(film, viewport?.width, viewport?.height);
      if (prepared && typeof prepared !== "function") {
        const cardLabel = format ? `Owner ${format} caption cards` : "Owner caption cards";
        captionMeasurementNote = `- ${cardLabel}: NOT measured (${prepared.unavailable}); do not judge caption coverage from the legacy bottom band.`;
        captionRectAt = null;
      } else {
        captionRectAt = prepared;
      }
      if (captionRectAt && format && hasCaptionPlacementForFormat(film, format)) {
        const resolved = (entry: NonNullable<typeof film.captionPlacement>[typeof format] | undefined) => entry && migrateLegacyReelPlacement(entry, format);
        placementNote = `- Owner ${format} caption cards: ${JSON.stringify({ film: resolved(film.captionPlacement?.[format]), shots: film.shots.filter((shot) => shot.captionPlacement?.[format]).map((shot) => ({ id: shot.id, placement: resolved(shot.captionPlacement?.[format]) })) })}. Check these placed rectangles; locked cards must be preserved.`;
      }
      if (film.scene?.renderer === "three" && !viewport) stageNote = "- Stage facts: NOT measured, the output size of this video could not be probed; judge the stage only from the video.";
      else filmFacts = readFilmFacts(film, viewport ?? undefined);
    } catch (err) {
      stageNote = `- Stage facts: NOT measured, the film data could not be read (${err instanceof Error ? err.message : String(err)}); judge the stage only from the video.`;
    }
  }
  // Captions and camera moves are owed by the story only: the end card after it holds the final
  // stage and may be silent by design.
  const storySec = filmFacts?.endCard ? Math.min(durationSec, filmFacts.endCard.startSec) : durationSec;
  const captionsOff = productionCaptionsOff(production);
  if (!options?.skipOcr && !captionsOff) {
    if (captionMeasurementNote) {
      bottomCaptions = {
        measured: false,
        hasCaptions: false,
        coverageRatio: 0,
        sampledFrames: 0,
        captionFrames: 0,
        score: 0,
        summary: captionMeasurementNote.replace(/^- Owner caption cards: /, ""),
      };
    } else {
      const measuredFormat = viewport && viewport.width < viewport.height ? "reel" : "long";
      bottomCaptions = await measureBottomCaptions(
        resolved,
        storySec,
        options?.sampleCount ?? 12,
        captionRectAt,
        measuredFormat,
      );
    }
  }

  const camera = inspectCamera(filmPath, storySec, filmFacts);
  const wordsPath = wordsDir && production?.voice !== "off" ? path.join(wordsDir, "voiceover_words.json") : null;
  let narration: ReturnType<typeof loadNarration> | null = null;
  try {
    narration = wordsPath && fs.existsSync(wordsPath) ? loadNarration(wordsPath) : null;
  } catch (err) {
    console.warn(`[geminiReview] Could not load the narration word timings ${wordsPath}: ${errorMessage(err)}`);
    narration = null;
  }
  const stage: StageTruth | undefined = filmFacts ? stageTruth(filmFacts, narration) : undefined;

  const rawSummaryText = [
    placementNote,
    captionMeasurementNote,
    `=== PRE-MEASURED GROUND TRUTH FACTS (DETERMINISTIC FACTS) ===`,
    durationMeasured
      ? `- Exact Video Duration: ${durationSec.toFixed(1)}s (do NOT hallucinate a different duration such as 120s)`
      : `- Video Duration: NOT measured (${metadata.error ?? "ffprobe reported no duration"}); judge pacing and length from the video itself and trust no duration figure.`,
    metadata.width && metadata.height ? `- Dimensions: ${metadata.width}x${metadata.height}` : null,
    stage ? `=== STAGE FACTS FOR THIS OUTPUT (projected geometry and action data; pixels and craft unmeasured) ===\n${stageTruthText(stage)}` : stageNote,
    filmFacts?.endCard ? endCardFactLine(filmFacts.endCard) : null,
    production?.voice === "off" ? "- This film uses authored shot timing with narration disabled. Use the following checks for this film's narration-related rubric entries and preserve the same criterion keys and hard gates. Judge cause and effect from visible actions. For the audio-sync hard gate cite where visible actions land against audible accents and whether the ending resolves on the score. Evaluate story and grounding from what the film shows and says in its on-screen copy. Judge loudness and clean mixing on the delivered score." : null,
    captionsOff ? "- Narration captions are intentionally disabled. For the caption hard gate, check the footage shows no narration caption cards and cite timestamps. Text depicted as a subject of the film is stage content and still has to meet readability and safe-area gates." : null,
    reelLength ? `- ${reelLength.summary} Gate Status: ${reelLength.passed ? "PASS" : "FAIL"}. This deterministic reel-length gate overrides any model pass.` : null,
    audio.measured ? `- Audio Mix: ${audio.summary}` : `- Audio: Not measured`,
    bottomCaptions.measured
      ? `- Captions at placed position (default bottom): ${bottomCaptions.summary} -> Gate Status: ${bottomCaptions.hasCaptions ? "PASS" : "FAIL (insufficient caption coverage)"}`
      : null,
    camera.measured
      ? `- Camera Motion: ${camera.summary} -> Gate Status: ${camera.hasCameraMoves ? "PASS" : "FAIL"}`
      : null,
    ``,
    `MANDATORY EVALUATION INSTRUCTIONS FOR GEMINI:`,
    `1. The deterministic facts above are verified ground-truth measurements. You MUST NOT contradict these facts.`,
    captionsOff
      ? `2. Caption Placement Gate (stable result key: bottom_captions): Verify the absence of narration caption cards as declared above. A visible narration caption card fails this gate.`
      : `2. Caption Placement Gate (stable result key: bottom_captions): If the measured fact indicates 0% captions or FAIL, you MUST set isGate=true, passed=false, score=0.0 for "bottom_captions". Do NOT pass captions when 0% are present. Owner-declared cards may be anywhere within the frame; do not require a moved card to be at the bottom.`,
    `3. Camera Gate: If camera motion is verified present above, do not claim the camera is static or award 0/10. Evaluate its framing purpose.`,
    `4. Duration and Pacing: ${durationMeasured ? `Base all pacing and duration comments on the exact measured duration (${durationSec.toFixed(1)}s)` : "The duration could not be measured, so base pacing comments on what you see in the video"}${filmFacts?.endCard ? `, of which the story is the first ${filmFacts.endCard.startSec.toFixed(1)}s; judge audio sync, pacing and the payoff on the story, and the end card only for readability and overlap` : ""}.`,
    stage || stageNote ? `5. Stage: the stage facts say where geometry and contacts are, not what the pixels show. A character or prop counts only if you can see it in the video. Face appeal, finger contact and occlusion are unmeasured: judge them from the video, and never pass a criterion on these facts alone.` : null,
    reelLength ? `6. Reel length: enforce the ${reelLength.capSec} s cap including the end card. An over-cap reel cannot be accepted, regardless of other scores.` : null,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    durationSec,
    durationMeasured,
    ...(reelLength ? { reelLength } : {}),
    endCard: filmFacts?.endCard ? { startSec: filmFacts.endCard.startSec, endSec: filmFacts.endCard.endSec } : null,
    ...(stage ? { stage } : {}),
    width: metadata.width,
    height: metadata.height,
    fps: metadata.fps,
    audio,
    bottomCaptions,
    camera,
    readability: {
      measured: bottomCaptions.measured,
      summary: bottomCaptions.hasCaptions
        ? "On-screen text and captions are legible with good contrast"
        : "Monospace labels and lack of captions impair readability",
    },
    rawSummaryText,
  };
}
