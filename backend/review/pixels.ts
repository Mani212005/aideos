/**
 * File Description: Pure pixel analysis for `aideos review` (stage persistence, cuts, stillness).
 * Works on small gray frames. "Ink" is every pixel more than a fixed number of levels away from the
 * frame's median, which is the background; the coarse ink layout of a frame is a 48x27 grid of ink
 * density. Persistence is measured by how well the layout correlates with the layout two seconds
 * earlier, stage-clear events by ink coverage collapsing, never by overlapping pixels in place (that
 * rewards a diagram that simply sits still). Camera is deliberately not measured from pixels: a static
 * grid and HUD dominate global correlation, so camera comes from film data (see source.ts).
 * On a light ground the stage meter leaves the caption card out of the stage ink, measures ink against
 * the stable story ground and stops at the end card: the dark card blends into a dark ground, which is
 * what the thresholds were calibrated on, but on a pale ground it is the largest ink mass, so every
 * caption swap would read as a stage clear. A dark ground keeps the calibrated whole-frame measure.
 * Inputs and outputs: grayscale video frames -> layout persistence metrics, cut locations, and stillness scores.
 * Used by: backend/review/renderFacts.ts.
 */
import { THRESHOLDS } from "./thresholds";
export const GRID_W = 48;
export const GRID_H = 27;

/** What is kept of one decoded frame. */
export interface FrameFeatures {
  /** Share of pixels that are ink (0 to 1). */
  coverage: number;
  /** Ink density per coarse cell, GRID_W x GRID_H, row-major. */
  grid: Float32Array;
  /** Mean absolute pixel difference from the previous frame (0 to 255); 0 for the first frame. */
  diff: number;
  /** Median gray level of the measured pixels: the ground the ink is measured against. */
  ground: number;
  /** Count of measured pixels at each gray level (256 bins). */
  levels: Uint32Array;
  /** Number of measured pixels (the frame less any excluded region). */
  measured: number;
}

/** A region of a frame as fractions of its width and height (0 to 1), such as the caption card. */
export interface FrameRegion {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// Finds the median gray level from a 256-bin histogram of `counted` pixels.
export function histogramMedian(bins: Uint32Array, counted: number): number {
  const half = counted / 2;
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += bins[v];
    if (seen >= half) return v;
  }
  return 128;
}

// Share of the measured pixels more than `inkLevels` gray levels from `ground`.
export function inkAgainst(levels: Uint32Array, measured: number, ground: number, inkLevels: number): number {
  let ink = 0;
  for (let v = 0; v < 256; v++) if (Math.abs(v - ground) > inkLevels) ink += levels[v];
  return measured ? ink / measured : 0;
}

// Converts a fractional region to whole pixel bounds clamped to the frame; null when it covers no pixel.
function pixelBounds(region: FrameRegion, width: number, height: number): { x0: number; x1: number; y0: number; y1: number } | null {
  const clamp = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
  const x0 = Math.round(clamp(region.left) * width);
  const x1 = Math.round(clamp(region.right) * width);
  const y0 = Math.round(clamp(region.top) * height);
  const y1 = Math.round(clamp(region.bottom) * height);
  return x1 > x0 && y1 > y0 ? { x0, x1, y0, y1 } : null;
}

// Reduces one gray frame to its ink coverage, coarse ink layout and difference from the previous frame.
// Pixels inside `exclude` are left out of the ground, the ink and the coverage share (the difference still covers the whole frame).
export function frameFeatures(frame: Uint8Array, prev: Uint8Array | null, width: number, height: number, inkLevels: number, exclude: FrameRegion | null = null): FrameFeatures {
  const box = exclude ? pixelBounds(exclude, width, height) : null;
  const skipped = (x: number, y: number) => box !== null && x >= box.x0 && x < box.x1 && y >= box.y0 && y < box.y1;
  const levels = new Uint32Array(256);
  let measured = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (skipped(x, y)) continue;
      levels[frame[row + x]]++;
      measured++;
    }
  }
  const median = histogramMedian(levels, measured);
  const grid = new Float32Array(GRID_W * GRID_H);
  const cellW = width / GRID_W;
  const cellH = height / GRID_H;
  let inkTotal = 0;
  let diffTotal = 0;
  for (let y = 0; y < height; y++) {
    const gy = Math.min(GRID_H - 1, Math.floor(y / cellH));
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const v = frame[row + x];
      if (prev) diffTotal += Math.abs(v - prev[row + x]);
      if (skipped(x, y)) continue;
      if (Math.abs(v - median) > inkLevels) {
        inkTotal++;
        grid[gy * GRID_W + Math.min(GRID_W - 1, Math.floor(x / cellW))]++;
      }
    }
  }
  const cellPixels = cellW * cellH;
  for (let i = 0; i < grid.length; i++) grid[i] /= cellPixels;
  return { coverage: measured ? inkTotal / measured : 0, grid, diff: prev ? diffTotal / frame.length : 0, ground: median, levels, measured };
}

// Pearson correlation of two equal-length vectors; null when either is constant.
export function correlation(a: Float32Array, b: Float32Array): number | null {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  if (saa === 0 || sbb === 0) return null;
  return sab / Math.sqrt(saa * sbb);
}

// Linear-interpolated percentile (p in 0..100) of a list of numbers; NaN for an empty list.
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((x, y) => x - y);
  const pos = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** How well the on-screen layout holds from one moment to the next. */
export interface PersistenceResult {
  median: number;
  p10: number;
  min: number;
  /** The weakest samples, lowest correlation first, as times in seconds. */
  weakest: Array<{ t: number; corr: number }>;
  samples: number;
}

// Correlates the ink layout at every half second with the layout two seconds earlier.
export function layoutPersistence(grids: Float32Array[], fps: number, lagSec = 2, stepSec = 0.5): PersistenceResult | null {
  const lag = Math.round(lagSec * fps);
  const step = Math.max(1, Math.round(stepSec * fps));
  const samples: Array<{ t: number; corr: number }> = [];
  for (let i = lag; i < grids.length; i += step) {
    const c = correlation(grids[i], grids[i - lag]);
    if (c !== null) samples.push({ t: i / fps, corr: c });
  }
  return summarizePersistence(samples);
}

// Finds stage-clear events: moments ink coverage drops below `ratio` of its trailing 3 s median within the next second.
// A window whose trailing median is at or under `floor` has no stage to clear and is skipped.
export function stageClears(coverage: number[], fps: number, ratio = 0.45, floor = 0.01): number[] {
  const trail = 3 * fps;
  const ahead = fps;
  const events: number[] = [];
  let last = -Infinity;
  for (let i = trail; i < coverage.length - ahead; i++) {
    const base = percentile(coverage.slice(i - trail, i), 50);
    if (base <= floor) continue;
    let low = Infinity;
    for (let k = i; k < i + ahead; k++) low = Math.min(low, coverage[k]);
    if (low < ratio * base && i - last > trail) {
      events.push(i / fps);
      last = i;
    }
  }
  return events;
}

// Lists the times at which consecutive frames differ by more than `threshold`: cuts, fast moves and pops alike.
export function pixelSpikes(diffs: number[], fps: number, threshold: number): number[] {
  const cuts: number[] = [];
  diffs.forEach((d, i) => {
    if (i > 0 && d > threshold) cuts.push(i / fps);
  });
  return cuts;
}

// Lists the pixel spikes that are hard cuts. A cut changes the picture between two frames and stands clear of the frames beside it; a camera move or a pop spreads its change over several.
export function hardCuts(diffs: number[], fps: number, threshold: number): number[] {
  return pixelSpikes(diffs, fps, threshold).filter((t) => {
    const i = Math.round(t * fps);
    return diffs[i] >= THRESHOLDS.pacing.hardCutStandsClear * Math.max(diffs[i - 1] ?? 0, diffs[i + 1] ?? 0);
  });
}

/** One declared edit matched to a detected pixel-diff spike within tolerance. */
export interface MatchedDeclaredEdit {
  editTimeSec: number;
  spikeTimeSec: number;
  deltaSec: number;
}

/** Result of reconciling pixel-diff spikes against declared editorial transitions. */
export interface PixelSpikeClassification {
  declaredCount: number;
  matched: MatchedDeclaredEdit[];
  unmatchedDeclaredTimes: number[];
  unexplainedSpikeTimes: number[];
  totalPixelSpikes: number;
  toleranceSec: number;
}

// Reconciles detected pixel-diff spikes against declared editorial transitions in time order (at most one spike per declared edit).
export function classifyPixelSpikes(
  pixelSpikeTimes: number[],
  declaredEditTimes: number[],
  toleranceSec = 0.15,
): PixelSpikeClassification {
  const spikes = pixelSpikeTimes.filter((t) => Number.isFinite(t) && t > 0).sort((a, b) => a - b);
  const rawDeclared = declaredEditTimes.filter((t) => Number.isFinite(t) && t > 0).sort((a, b) => a - b);
  // Deduplicate identical declared timestamps within 1 ms.
  const declared: number[] = [];
  for (const t of rawDeclared) {
    if (declared.length === 0 || t - declared[declared.length - 1] > 0.001) declared.push(t);
  }
  const usedSpikes = new Set<number>();
  const matched: MatchedDeclaredEdit[] = [];
  const unmatchedDeclaredTimes: number[] = [];
  for (const editTimeSec of declared) {
    let bestIdx = -1;
    let bestDelta = Infinity;
    for (let idx = 0; idx < spikes.length; idx++) {
      if (usedSpikes.has(idx)) continue;
      const delta = Math.abs(spikes[idx] - editTimeSec);
      if (delta <= toleranceSec + 1e-9 && delta < bestDelta) {
        bestDelta = delta;
        bestIdx = idx;
      }
    }
    if (bestIdx >= 0) {
      usedSpikes.add(bestIdx);
      matched.push({ editTimeSec, spikeTimeSec: spikes[bestIdx], deltaSec: bestDelta });
    } else {
      unmatchedDeclaredTimes.push(editTimeSec);
    }
  }
  const unexplainedSpikeTimes = spikes.filter((_, idx) => !usedSpikes.has(idx));
  return {
    declaredCount: declared.length,
    matched,
    unmatchedDeclaredTimes,
    unexplainedSpikeTimes,
    totalPixelSpikes: spikes.length,
    toleranceSec,
  };
}

// Finds a quantile (0..1) gray level from a 256-bin pixel histogram.
export function histogramQuantile(bins: Uint32Array, counted: number, q: number): number {
  if (counted <= 0) return 0;
  const target = counted * q;
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += bins[v];
    if (seen >= target) return v;
  }
  return 255;
}

// Detects contiguous blank or corrupt flat-frame runs longer than `minRunSec` (ignoring single-frame cut flashes).
export function blankFrameRuns(
  frames: ReadonlyArray<Pick<FrameFeatures, "coverage" | "levels" | "measured">>,
  fps: number,
  maxCoverage: number = THRESHOLDS.cinema.blankFrameCoverageMax,
  maxSpread: number = THRESHOLDS.cinema.blankFrameSpreadMax,
  minRunSec: number = THRESHOLDS.cinema.blankFrameRunMinSec,
): StaticRun[] {
  const runs: StaticRun[] = [];
  let startIdx = -1;
  const close = (endIdx: number) => {
    if (startIdx >= 0 && (endIdx - startIdx) / fps >= minRunSec - 1e-9) {
      runs.push({ start: startIdx / fps, end: endIdx / fps });
    }
    startIdx = -1;
  };
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const spread = histogramQuantile(f.levels, f.measured, 0.99) - histogramQuantile(f.levels, f.measured, 0.01);
    const isBlank = f.coverage <= maxCoverage && spread <= maxSpread;
    if (isBlank) {
      if (startIdx < 0) startIdx = i;
    } else {
      close(i);
    }
  }
  close(frames.length);
  return runs;
}

// Summarizes correlation samples: median, 10th percentile, minimum and the five weakest; null when there are none.
function summarizePersistence(samples: Array<{ t: number; corr: number }>): PersistenceResult | null {
  if (samples.length === 0) return null;
  const corrs = samples.map((s) => s.corr);
  return {
    median: percentile(corrs, 50),
    p10: percentile(corrs, 10),
    min: Math.min(...corrs),
    weakest: [...samples].sort((a, b) => a.corr - b.corr).slice(0, 5),
    samples: samples.length,
  };
}

// Measures intra-shot layout stability strictly inside shots by excluding pairs that cross or touch a declared edit boundary.
export function intraShotPersistence(
  grids: Float32Array[],
  fps: number,
  declaredEditTimes: number[],
  lagSec = 0.2,
  stepSec = 0.2,
  cutMarginSec = 0.15,
): PersistenceResult | null {
  const lag = Math.max(1, Math.round(lagSec * fps));
  const step = Math.max(1, Math.round(stepSec * fps));
  const edits = declaredEditTimes.filter((t) => Number.isFinite(t) && t > 0).sort((a, b) => a - b);
  const crossesEdit = (tPrev: number, tCur: number) =>
    edits.some((e) => e >= tPrev - cutMarginSec && e <= tCur + cutMarginSec);
  const samples: Array<{ t: number; corr: number }> = [];
  for (let i = lag; i < grids.length; i += step) {
    const tPrev = (i - lag) / fps;
    const tCur = i / fps;
    if (crossesEdit(tPrev, tCur)) continue;
    const c = correlation(grids[i], grids[i - lag]);
    if (c !== null) samples.push({ t: tCur, corr: c });
  }
  return summarizePersistence(samples);
}

/** A stretch where the picture did not change. */
export interface StaticRun {
  start: number;
  end: number;
}

// Finds runs longer than `minSec` in which every frame differs from the last by less than `threshold`.
export function staticRuns(diffs: number[], fps: number, threshold: number, minSec: number): StaticRun[] {
  const runs: StaticRun[] = [];
  let from = -1;
  const close = (endIdx: number) => {
    if (from >= 0 && (endIdx - from) / fps > minSec) runs.push({ start: from / fps, end: endIdx / fps });
    from = -1;
  };
  for (let i = 1; i < diffs.length; i++) {
    if (diffs[i] < threshold) {
      if (from < 0) from = i - 1;
    } else close(i);
  }
  close(diffs.length);
  return runs;
}

/** How the stage meter reads one video. */
export interface StageMeterOptions {
  width: number;
  height: number;
  fps: number;
  inkLevels: number;
  /** A ground whose median gray level is at least this is light: the stage is then measured on the light-ground path. */
  lightGroundMin: number;
  /** On the light-ground path, a window whose trailing ink median is at or under this has no stage to clear. */
  lightInkFloor: number;
  /** Where the caption card can be at time `t` (seconds); null when no card can be on screen then. */
  captionRegionAt: (t: number) => FrameRegion | null;
}

/** The stage of one video. */
export interface StageMeasure {
  /** Layout persistence; null when the measured frames are too few or too flat to correlate. */
  persistence: PersistenceResult | null;
  /** Seconds at which the stage was cleared (stage ink coverage collapsed). */
  stageClearTimes: number[];
  /** Seconds the stage was measured over: the story before the end card on a light ground, every frame on a dark one. */
  measuredSec: number;
  /** True when the ground is light and the stage was measured over the story only. */
  storyOnly: boolean;
  /** Median gray level of the ground across the story (0 to 255). */
  groundLevel: number;
  /** True when the ground is light, so the caption card was left out of the stage ink. */
  captionCardExcluded: boolean;
  /** Whole-frame ink coverage of every frame (end card included). */
  coverage: number[];
  /** Whole-frame difference from the previous frame, for every frame. */
  diffs: number[];
  /** Coarse ink grids per frame for intra-shot stability analysis. */
  grids: Float32Array[];
  /** Detected blank or corrupt flat-frame runs across the story. */
  blankRuns: StaticRun[];
}

/** Takes decoded frames one at a time and measures the stage once the video ends. */
export interface StageMeter {
  push(frame: Uint8Array): void;
  finish(storyEndSec: number | null): StageMeasure;
}

// Builds a stage meter: whole-frame features for every frame, plus caption-free features where a caption card can be.
// The ground decides the path from the story frames (before any end card). A dark ground is measured over every frame,
// whole-frame, exactly as calibrated. A light ground is measured over the story only (a light end card is a near-paper
// panel that always collapses the stage ink, a false clear in every light film), without the caption card, and with ink
// taken against the stable story ground so that a near-blank frame cannot shift its own baseline.
export function createStageMeter(opts: StageMeterOptions): StageMeter {
  const { width, height, fps, inkLevels } = opts;
  if (!(width > 0 && height > 0 && fps > 0)) throw new Error(`stage meter needs a positive frame size and fps, got ${width}x${height} at ${fps}`);
  const whole: FrameFeatures[] = [];
  const captionFree: Array<FrameFeatures | null> = [];
  let prev: Uint8Array | null = null;
  return {
    push(frame) {
      if (frame.length !== width * height) throw new Error(`stage meter frame has ${frame.length} pixels, expected ${width * height}`);
      const t = whole.length / fps;
      whole.push(frameFeatures(frame, prev, width, height, inkLevels));
      const region = opts.captionRegionAt(t);
      captionFree.push(region ? frameFeatures(frame, null, width, height, inkLevels, region) : null);
      prev = frame;
    },
    finish(storyEndSec) {
      const storyFrames = storyEndSec !== null && Number.isFinite(storyEndSec) && storyEndSec > 0 ? Math.min(whole.length, Math.ceil(storyEndSec * fps)) : whole.length;
      const groundLevel = storyFrames ? percentile(whole.slice(0, storyFrames).map((f) => f.ground), 50) : NaN;
      const light = groundLevel >= opts.lightGroundMin;
      const grids = whole.map((f) => f.grid);
      const blankRuns = blankFrameRuns(whole.slice(0, storyFrames), fps);
      const result = { groundLevel, captionCardExcluded: false, coverage: whole.map((f) => f.coverage), diffs: whole.map((f) => f.diff), grids, blankRuns };
      if (!light) {
        return { ...result, persistence: layoutPersistence(grids, fps), stageClearTimes: stageClears(result.coverage, fps), measuredSec: whole.length / fps, storyOnly: false };
      }
      const stage = whole.slice(0, storyFrames).map((f, i) => captionFree[i] ?? f);
      const ink = stage.map((f) => inkAgainst(f.levels, f.measured, groundLevel, inkLevels));
      return {
        ...result,
        persistence: layoutPersistence(stage.map((f) => f.grid), fps),
        stageClearTimes: stageClears(ink, fps, undefined, opts.lightInkFloor),
        measuredSec: storyFrames / fps,
        storyOnly: true,
        captionCardExcluded: captionFree.slice(0, storyFrames).some((f) => f !== null),
      };
    },
  };
}
