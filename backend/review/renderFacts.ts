/**
 * File Description: Measures a rendered video's picture: layout persistence and stage clears (on a light
 * ground over the story with the caption card left out of the stage ink), cuts, declared-edit
 * reconciliation, intra-shot stability, blank runs and stillness from small decoded frames, and captions,
 * text size, contrast, overlap and on-screen numbers from OCR on full-resolution samples (captions from a
 * separate caption-region read). Everything it returns is a number or a timestamp; the criteria verdicts
 * are decided elsewhere (criteria.ts) so thresholds live in one place.
 * Inputs and outputs: video file path, fps, and duration -> computed RenderFacts (pixels and OCR).
 * Used by: backend/review/review.ts.
 */

import type { CaptionRect } from "../../src/dl/fullScreenHeroLayout";
import os from "node:os";
import { streamSampleFrames, streamSmallFrames } from "./media";
import { analyzeSample, captionRegion, ocrCaptionRegion, ocrFrame, type SampleAnalysis } from "./ocr";
import {
  classifyPixelSpikes,
  createStageMeter,
  hardCuts,
  pixelSpikes,
  intraShotPersistence,
  staticRuns,
  type FrameRegion,
  type PersistenceResult,
  type PixelSpikeClassification,
  type StaticRun,
} from "./pixels";
import { THRESHOLDS } from "./thresholds";
import type { VideoFacts } from "./types";

/** Declared-edit reconciliation summary attached when film or verified sidecar edits exist. */
export interface DeclaredEditsMeasure extends PixelSpikeClassification {
  source: "film" | "sidecar";
}

/** Everything measured from the picture. */
export interface RenderFacts {
  /** Layout persistence; null when the video is too short or too flat to correlate. */
  persistence: PersistenceResult | null;
  /** Seconds at which the stage was cleared (ink coverage collapsed). */
  stageClearTimes: number[];
  /** What the stage was measured over: its seconds (the story on a light ground), its ground level and whether the caption card was left out. */
  stage?: { measuredSec: number; storyOnly: boolean; groundLevel: number; captionCardExcluded: boolean };
  /** Times of the hard cuts found in the picture (10 fps); used when the film declares no edits. */
  hardCutTimes: number[];
  /** Reconciliation of raw pixel spikes against authored declared transitions, when declared edits exist. */
  declaredEdits?: DeclaredEditsMeasure;
  /** Contiguous blank or corrupt flat-frame runs across the story. */
  blankRuns?: StaticRun[];
  /** Layout stability measured strictly inside shots, excluding frames touching declared cuts. */
  intraShotPersistence?: PersistenceResult | null;
  staticRuns: StaticRun[];
  /** Mean ink coverage of the frame (0 to 1). */
  meanCoverage: number;
  /** One entry per OCR sample, in time order; empty when OCR was not run. */
  samples: SampleAnalysis[];
  ocrRan: boolean;
}

/** Knobs for a render measurement. */
export interface RenderOptions {
  /** Skip the OCR pass (pixel facts only). */
  skipOcr?: boolean;
  captionRectAt?: ((t: number) => CaptionRect | undefined) | null;
  /** Optional scheduled caption phrase lookup at sample time `t` (from film captions or verified sidecar evidence). */
  captionTextAt?: ((t: number) => string | undefined) | null;
  /** Optional authored transition timestamps (seconds) from film data or a verified cinema-evidence sidecar. */
  declaredEditTimes?: number[];
  /** Where `declaredEditTimes` came from. */
  declaredEditSource?: "film" | "sidecar";
  /** Second at which the story ends and the compulsory end card begins; the stage meter stops there on a light ground only. Null or absent when the video has none. */
  storyEndSec?: number | null;
  onProgress?: (message: string) => void;
}

// Maps the review's caption geometry to the frame region a caption card can cover at time `t`.
// The declared card when the film places captions, otherwise the same format default band the caption criterion reads; none when captions are off.
export function captionRegionAt(video: Pick<VideoFacts, "width" | "height">, captionRectAt: RenderOptions["captionRectAt"]): (t: number) => FrameRegion | null {
  if (captionRectAt === null) return () => null;
  if (captionRectAt) {
    return (t) => {
      const rect = captionRectAt(t);
      if (!rect || !(video.width > 0 && video.height > 0)) return null;
      return { left: rect.x / video.width, top: rect.y / video.height, right: (rect.x + rect.w) / video.width, bottom: (rect.y + rect.h) / video.height };
    };
  }
  const zone = THRESHOLDS.captions.reelSafeZone;
  const band: FrameRegion = video.width < video.height
    ? { left: zone.left, top: zone.top, right: zone.right, bottom: zone.bottom }
    : { left: 0, top: THRESHOLDS.captions.bandTopRatio, right: 1, bottom: 1 };
  return () => band;
}

// Runs the layout pass: decode small frames at 10 fps and measure the stage, cuts and stillness from them.
async function pixelPass(file: string, video: VideoFacts, opts: RenderOptions) {
  const { fps, width, height, inkLevels } = THRESHOLDS.analysis;
  const meter = createStageMeter({ width, height, fps, inkLevels, lightGroundMin: THRESHOLDS.persistence.lightGroundMin, lightInkFloor: THRESHOLDS.persistence.lightInkFloor, captionRegionAt: captionRegionAt(video, opts.captionRectAt) });
  await streamSmallFrames(file, { fps, width, height }, (frame) => meter.push(frame));
  return { ...meter.finish(opts.storyEndSec ?? null), fps };
}

// Runs the OCR pass: one full-resolution frame per sample interval plus its caption region, several tesseract processes at once.
async function ocrPass(
  file: string,
  video: VideoFacts,
  onProgress?: (m: string) => void,
  captionRectAt?: ((t: number) => CaptionRect | undefined) | null,
  captionTextAt?: ((t: number) => string | undefined) | null,
): Promise<SampleAnalysis[]> {
  const out: SampleAnalysis[] = [];
  const limit = Math.max(1, Math.min(4, os.cpus().length - 1));
  const inflight = new Set<Promise<void>>();
  await streamSampleFrames(file, video, THRESHOLDS.captions.sampleEverySec, async (gray, index, t) => {
    if (t > video.durationSec) return;
    const rect = captionRectAt === null ? null : captionRectAt?.(t);
    const scheduledText = captionTextAt === null ? null : captionTextAt?.(t) ?? null;
    const region = captionRegion(video.width, video.height, rect);
    const totalSamples = Math.max(1, Math.floor(video.durationSec / THRESHOLDS.captions.sampleEverySec));
    // Captions get their own pass over the caption region, so a card is read whatever the ground's tone.
    const job = ocrFrame(gray, video.width, video.height).then(async (words) => {
      const captionWords = region ? await ocrCaptionRegion(gray, video.width, video.height, region) : [];
      out.push(analyzeSample(words, gray, video.width, video.height, t, rect, captionWords, scheduledText));
      if (index % 4 === 3 || out.length === totalSamples) {
        onProgress?.(`ocr ${out.length}/${totalSamples} @${t.toFixed(1)}s`);
      }
    });
    const tracked = job.finally(() => inflight.delete(tracked));
    inflight.add(tracked);
    if (inflight.size >= limit) await Promise.race(inflight);
  });
  await Promise.all(inflight);
  return out.sort((a, b) => a.t - b.t);
}

// Measures the picture of a rendered video.
export async function measureRender(file: string, video: VideoFacts, opts: RenderOptions = {}): Promise<RenderFacts> {
  opts.onProgress?.("analysing layout");
  const px = await pixelPass(file, video, opts);
  const T = THRESHOLDS;
  const samples = opts.skipOcr ? [] : await ocrPass(file, video, opts.onProgress, opts.captionRectAt, opts.captionTextAt);
  const rawSpikes = pixelSpikes(px.diffs, px.fps, T.pacing.hardCutDiff);
  const declaredEditTimes = opts.declaredEditTimes?.filter((t) => Number.isFinite(t) && t > 0) ?? [];
  const declaredEdits: DeclaredEditsMeasure | undefined = declaredEditTimes.length > 0
    ? {
        ...classifyPixelSpikes(rawSpikes, declaredEditTimes, T.cinema.declaredEditToleranceSec),
        source: opts.declaredEditSource ?? "film",
      }
    : undefined;
  const intraShot = intraShotPersistence(px.grids, px.fps, declaredEditTimes, 0.2, 0.2, T.cinema.declaredEditToleranceSec);
  return {
    persistence: px.persistence,
    stageClearTimes: px.stageClearTimes,
    stage: { measuredSec: px.measuredSec, storyOnly: px.storyOnly, groundLevel: px.groundLevel, captionCardExcluded: px.captionCardExcluded },
    hardCutTimes: hardCuts(px.diffs, px.fps, T.pacing.hardCutDiff),
    ...(declaredEdits ? { declaredEdits } : {}),
    blankRuns: px.blankRuns,
    intraShotPersistence: intraShot,
    staticRuns: staticRuns(px.diffs, px.fps, T.pacing.staticDiff, T.pacing.staticRunMaxSec),
    meanCoverage: px.coverage.reduce((a, b) => a + b, 0) / Math.max(1, px.coverage.length),
    samples,
    ocrRan: !opts.skipOcr,
  };
}
