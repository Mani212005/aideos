/**
 * File Description: The thresholds `aideos review` holds a video to.
 * Every number here was set from the calibration videos (see scripts/calibrate_review.ts and the
 * table in the review README), not guessed. Change a value only by re-running the calibration and
 * keeping the recorded reference ordering. The pace numbers (pacing.deadAirMaxSec, the pacing wpm window,
 * pacing.meanBeatMaxSec, camera.movePerSec and the story hold) are the exception: they come from the house pacing
 * profile (src/dl/pacingProfile.ts), the captain's 2026-11-21 pace decision, not from calibration.
 * Inputs and outputs: none -> calibrated threshold constants for review criteria.
 * Used by: backend/review/criteria.ts.
 */

import { STORY_HOLD_MAX_SEC } from "../stageTimeline";
import { HOUSE_PACE } from "../../src/dl/pacingProfile";
import { VISIBLE_OPACITY_MIN } from "../../src/dl/scene/visibility";
import { REEL_CAPTION_SAFE_ZONE } from "../../src/dl/fullScreenHeroLayout";
import { DEFAULT_MAX_IN_SENTENCE_GAP_SEC } from "../narrationFlow";

/**
 * The explainer persistent-stage window, defined once for `persistence` and `persistenceProfiles.default`.
 * Median correlation of the ink layout with the layout two seconds earlier: A 0.85, selected reference B 0.69 and
 * accepted DNS 0.68 pass; rejected RAG 0.50 fails. The 0.65 cutoff leaves 0.15 below the weakest accepted
 * measurement and 0.15 above RAG, while the element-boundary carry and stage-clear limits remain independent
 * checks against actual clears.
 */
const EXPLAINER_LAYOUT_MEDIAN_MIN = 0.65;
/** Stage-clear events (ink collapses below 45% of its trailing 3 s median) per 30 s; A 1.7, B 2.6, RAG 5.5. */
const EXPLAINER_CLEARS_PER_30S_MAX = 2.2;

/** Calibrated on 2026-10-01 against references A, B and RAG (frames at 10 fps, 480x270, ink = 28 levels off the median). */
export const THRESHOLDS = {
  /** Frames decoded for pixel analysis. */
  analysis: { fps: 10, width: 480, height: 270, inkLevels: 28 },
  persistence: {
    /** Median correlation of the ink layout with the layout two seconds earlier (see EXPLAINER_LAYOUT_MEDIAN_MIN). */
    medianMin: EXPLAINER_LAYOUT_MEDIAN_MIN,
    /** Stage-clear events per 30 s (see EXPLAINER_CLEARS_PER_30S_MAX). */
    clearsPer30sMax: EXPLAINER_CLEARS_PER_30S_MAX,
    /** Element-level (film data): share of beat boundaries that keep the previous beat's elements on stage. */
    boundaryCarryMin: 0.6,
    /**
     * A ground (median gray level across the story) at or above this is light. On a dark ground the dark
     * caption card blends into the ground, as on every calibration video; on a light ground it is the
     * largest ink mass, so it is left out of the stage ink and a caption swap is not read as a stage clear.
     * Measured 2026-11-28: the finished dark films sit at 5 to 42 (distillation short 5, Riemann short 21,
     * distillation long 38, Riemann long 42; no story frame above 49) and the Phase 1B paper film at 238
     * to 242, so mid-gray leaves 79 levels above the brightest dark frame and 110 below the paper.
     * Second method (film data): the declared theme canvas puts every one of these films on the same side
     * of mid-gray (smooth-dark canvas luma 10 for all four dark films, paper-white 246 for the paper film).
     */
    lightGroundMin: 128,
    /**
     * On a light ground the stage-clear scan skips a window whose trailing ink median (ink taken against the
     * stable story ground, caption card left out) is at or under this, instead of the dark 0.01. Sparse
     * artwork on paper sits far below 0.01: the Phase 1B paper film's caption-free stage ink is about 0.003
     * to 0.005 in its first 4 s and 0.012 to 0.017 after, so the dark floor would hide the clear of a
     * hairline stage. A blank paper ground, even with its fine texture, has no pixel beyond inkLevels from
     * the ground, so its ink is 0 and never counts as a stage. Dark grounds keep 0.01.
     */
    lightInkFloor: 0.001,
  },
  captions: {
    /** Share of narrated sample times with captions in the declared card, or the format default safe zone. */
    coverageMin: 0.6,
    /** A word in the band at least this tall (px at 1080 short side) counts as caption text. */
    wordHeightMin: 28,
    /** Caption lines allowed at once. */
    maxLines: 2,
    /** Widescreen 16:9 fallback band: bottom quarter of the frame when no placement metadata exists. */
    bandTopRatio: 0.75,
    /** Vertical 9:16 reel default platform safe zone (y 40-60%, x 6-84%, shared with fullScreenHeroLayout.ts). */
    reelSafeZone: REEL_CAPTION_SAFE_ZONE,
    /** Persistent platform HUD obstruction zones on 9:16 Shorts/Reels, evaluated separately from caption visibility. */
    reelHudZones: {
      topHeader: { left: 0, right: 1, top: 0, bottom: 0.08 },
      rightActions: { left: 0.87, right: 1, top: 0.4, bottom: 0.8 },
      bottomInfo: { left: 0, right: 1, top: 0.62, bottom: 1 },
    },
    /** Seconds between OCR samples. */
    sampleEverySec: 2,
  },
  readability: {
    /** An OCR word shorter than this (px at 1080 short side) is too small to read at normal size. */
    wordHeightMin: 18,
    /** Share of confident OCR words that may be under the minimum height. */
    smallShareMax: 0.58,
    /** WCAG contrast ratio for text against its local background. */
    contrastMin: 3,
    /** Share of confident OCR words that may fall under the contrast minimum. */
    lowContrastShareMax: 0.1,
    /** OCR confidence a word needs to be counted at all. */
    confidenceMin: 60,
  },
  overlap: {
    /** Intersection over the smaller box above which two OCR words are overlapping text. */
    overlapRatio: 0.3,
    /** Only words OCR read at least this confidently are tested for overlap. */
    confidenceMin: 80,
    /** A box wider than this many glyph-heights per character is an OCR artefact, not a word. */
    maxCharAspect: 1.3,
    /** Margin kept clear of the frame edge, px at 1080 short side. */
    safeMarginPx: 24,
    /** Frames (of those sampled) allowed to show overlapping or off-safe-area text. */
    badFrameShareMax: 0.1,
  },
  audioSync: {
    /** Seconds a cue may sit from its word start: about one frame at 30 fps, because word edges are so dense that a looser window is met by chance. */
    cueToleranceSec: 0.04,
    /** Seconds a shot boundary may sit from the nearest word edge, with no word spoken across it. */
    boundaryToleranceSec: 0.12,
    /** Seconds the film length may differ from the voiceover length. */
    lengthToleranceSec: 0.1,
  },
  pacing: {
    /** Longest the picture may hold unchanged, seconds. */
    staticRunMaxSec: STORY_HOLD_MAX_SEC,
    /** Frame difference (0 to 255) below which two frames count as unchanged. */
    staticDiff: 0.05,
    /** Silence longer than this inside narrated speech is dead air, seconds (house pace). */
    deadAirMaxSec: HOUSE_PACE.deadAirMaxSec,
    /** Narration pace window, words per minute (house pace: 1.2x the 120 to 180 window before 2026-11-21). */
    wpmMin: HOUSE_PACE.wpmWindow[0],
    wpmMax: HOUSE_PACE.wpmWindow[1],
    /** Longest the mean shot (beat) length may be, seconds (house pace); shorter is fine. */
    meanBeatMaxSec: HOUSE_PACE.meanBeatMaxSec,
    /** Hard cuts (frame difference above this at 10 fps) allowed per minute. */
    hardCutDiff: 12,
    /** How many times larger a hard cut's difference is than the ones just before and after it. In a film with no cuts, 187 of its 191 differences over hardCutDiff stay under 2 (moves and pops); spliced at 23 places, 21 of the 23 cuts are found: the two missed sit beside a camera move as large as the cut. */
    hardCutStandsClear: 2,
    /** Hard cuts allowed per minute (house pace: 2 before 2026-11-21, scaled by the narration rate). */
    hardCutsPerMinMax: HOUSE_PACE.hardCutsPerMinMax,
  },
  /**
   * Reel hook (reel reviews only, gating since the owner's 2026-12-01 answer). Set from the reference-video study
   * (data/aideos-reference-video-viral-shorts/report.md, section 5.1 idea 4): the reference shorts voice
   * their first word at 0.0 s and open on a 10 to 16 word statement of fact or paradox. The three
   * calibration references (A, B, RAG) are long cuts and this check never runs on them, so their recorded
   * ordering is untouched; re-measure on real reels before tightening any value.
   */
  hook: {
    /** The first spoken word must start before this many seconds (house pace: 0.3 s before 2026-11-21). */
    firstWordMaxSec: HOUSE_PACE.hookFirstWordMaxSec,
    /** The first sentence has at least this many words. */
    sentenceWordsMin: 10,
    /** The first sentence has at most this many words. */
    sentenceWordsMax: 16,
    /** A real picture counts as the hook image when it is on screen at any moment before this many seconds (docs/DIRECTOR_GUIDE.md "Reel hook"). */
    imageWindowSec: 3,
  },
  /**
   * Named narration pace windows for criterion 9. `default` mirrors `pacing.wpmMin`/`wpmMax` and is what
   * every review uses. `reel-fast` is opt-in (a reel review that names it) and only raises the upper bound to
   * 240 words per minute (the 200 it allowed before the 2026-11-21 house pace, scaled by the narration rate);
   * the lower bound is the house floor, not loosened. It never applies to a long review.
   */
  pacingProfiles: {
    default: { wpmMin: HOUSE_PACE.wpmWindow[0], wpmMax: HOUSE_PACE.wpmWindow[1] },
    "reel-fast": { wpmMin: HOUSE_PACE.wpmWindow[0], wpmMax: HOUSE_PACE.reelFastWpmMax },
  },
  /**
   * Named persistent-stage windows for criterion 1. `default` is the explainer window shared with `persistence`
   * and is what every review uses (the explainer calibration above, unchanged).
   * `kinetic-launch` is opt-in (only a film that declares `stageProfile: "kinetic-launch"`, an owner-classed launch film)
   * for a launch film that restages on every feature on purpose, so each feature is a different composition and
   * the layout is not meant to correlate with two seconds earlier the way an explainer's stage does. It changes
   * only these two numbers. The element-boundary carry floor, the light-ground measure, and every other
   * criterion (overlap, pacing, hard cuts) are shared with `default`.
   *
   * Calibrated 2026-12-13 on Bolo Reimagined (long cut, no voice-over, music led), the one owner-accepted kinetic
   * launch film. Round 1 (one object on one stage) passed the default gate at median 0.94, 0 clears per 30 s.
   * Round 2 (a different composition per feature, the cut the owner watched and called "really, really good")
   * measures median 0.344, 3.6 clears per 30 s (6 in 50 s), and its drafts d4 and d5 sit at 0.328 and 0.329 / 3.6.
   * The two earlier round 2 drafts with hard cuts between panels, d2 and d3, measure 0.207 and 0.250 / 4.2 and
   * lose most of their elements across beats (boundary carry 0.36). So:
   * - medianMin 0.30 sits 0.044 under the accepted cut and 0.05 over the cut-between-panels draft d3.
   * - clearsPer30sMax 4.0 sits 0.4 over the accepted cut and 0.2 under the cut-between-panels drafts (one clear in
   *   50 s is 0.6 per 30 s), and stays under the rejected explainer RAG at 5.5, so a stage cleared at RAG's rate fails.
   * Evidence is one accepted film plus its own earlier drafts: re-measure on the next launch film the owner accepts
   * before tightening either value. scripts/calibrate_review.ts re-checks these films (AIDEOS_CALIBRATION_LAUNCH_*);
   * the explainer references A, B and RAG keep their ordering under the untouched default window.
   */
  persistenceProfiles: {
    default: { medianMin: EXPLAINER_LAYOUT_MEDIAN_MIN, clearsPer30sMax: EXPLAINER_CLEARS_PER_30S_MAX },
    "kinetic-launch": { medianMin: 0.3, clearsPer30sMax: 4.0 },
  },
  loudness: {
    lufsMin: -18,
    lufsMax: -14,
    truePeakMaxDb: -1,
    musicUnderVoiceMinDb: 12,
    musicUnderVoiceTargetDb: 18,
  },
  cinemaSound: {
    /**
     * A Cinema effect event counts as audible when its loudest 50 ms window is at least this many dB relative to the
     * narration's speech RMS. The captain's 2026-12-24 order: effects on every transition, zoom, reveal and hook,
     * audible under the voice. The audit measured RoPE effects 29 dB under the voice (inaudible); the planner's
     * targets sit at -6 to -10 dB, and canvas caps effect peaks at least 8 dB under the narration peak.
     */
    effectAudibleMinDb: -14,
  },
  camera: {
    /** At least one purposeful move per this many seconds (house pace). */
    movePerSec: HOUSE_PACE.cameraMovePerSec,
    /** No move faster than this share of the frame width per second. */
    maxSpeedWidthPerSec: 0.2,
    /** A move must change the framing by at least this share of the frame width (or zoom ratio). */
    minShiftWidth: 0.04,
    minZoomRatio: 1.05,
  },
  planAdherence: {
    /** Plan-directed scene motion must start this close to its spoken cue. */
    cueToleranceSec: 0.4,
    /** A visible object must remain present for at least this opacity. */
    visibleOpacityMin: VISIBLE_OPACITY_MIN,
    /**
     * A drawn stage cast member counts as present in an output when at least this share of its
     * projected posed box (outline included) lies inside that output's frame.
     */
    stagePresentShareMin: 0.5,
    /**
     * A performance's evaluated contact must land within this many frames of its decisive cue
     * resolved from the timed words: one frame absorbs rounding a word time to a frame, nothing more.
     */
    contactCueToleranceFrames: 1,
  },
  grounding: {
    /** On-screen numbers not said in the narration that still pass (the rubric allows zero). */
    ungroundedMax: 0,
  },
  narrationFlow: {
    /** Maximum silence (seconds) allowed strictly inside a sentence before the standing flow gate fails (2026-11-28 decision). */
    maxInSentenceGapSec: DEFAULT_MAX_IN_SENTENCE_GAP_SEC,
  },
  /**
   * Opt-in `direction: "cinema"` review thresholds. Cinema allows deliberate cross-cut color-world shifts
   * while strictly enforcing intra-shot stability, zero blank/corrupt frame runs and declared transition alignment.
   */
  cinema: {
    /** Tolerance (seconds) for matching a pixel-diff spike at 10 fps against a declared transition timestamp. */
    declaredEditToleranceSec: 0.15,
    /** Maximum ink coverage on a frame before it counts as blank/flat when its luminance spread is also negligible. */
    blankFrameCoverageMax: 0.0005,
    /** Maximum 1st-to-99th percentile gray spread (0..255) on a blank/corrupt frame. */
    blankFrameSpreadMax: 8,
    /** Minimum consecutive duration (seconds) of blank frames required to fail as a blank/corrupt dropout (ignores 1-frame 57ms cut flashes). */
    blankFrameRunMinSec: 0.2,
    /** Minimum median intra-shot layout correlation (0.2 s lag strictly inside shots, never crossing a declared cut). */
    intraShotCorrelationMin: 0.35,
    /** Minimum share of declared transitions that align with an observable visual transition at 10 fps. */
    declaredTransitionMatchMin: 0.75,
  },
} as const;

/** Names of the persistent-stage windows in `THRESHOLDS.persistenceProfiles`. */
export type StageProfileName = keyof typeof THRESHOLDS.persistenceProfiles;

/** Names of the narration pace windows in `THRESHOLDS.pacingProfiles`. */
export type PacingProfileName = keyof typeof THRESHOLDS.pacingProfiles;
