/**
 * File Description: Motion grammar constants, the cubic-bezier expo easing curve, and duration helpers for film animations. Pure: no React and no Remotion, so the camera solver, the native emitter and the review tools read the same grammar in plain Node; the React entrance and progress hooks live in src/dl/motionHooks.ts.
 * Inputs and outputs: frame counts, durations, and progress values -> eased progress numbers.
 * Used by: src/dl/camera.ts, src/dl/stagePanel.ts, src/dl/motionHooks.ts, the Remotion components in src/dl (Film, CanvasGraph, EndCard, KineticSubtitles, devices, primitives), src/dl/endCardLayout.ts, backend/renderIr/emit*.ts, backend/reelCut, backend/review/source.ts.
 */

import { bezier } from "./bezier";

/**
 * ---------------------------------------------------------------------------
 * DESIGN LANGUAGE - MOTION GRAMMAR
 * ---------------------------------------------------------------------------
 * Implements §03. One curve, four durations, one entrance. The point of fixing
 * these is that independently animated elements read as one piece: if every
 * component picks its own easing you get a pile of tweens, not a film.
 */

/**
 * ease-out-expo. The only curve in the system.
 *
 * It is chosen for what it *feels* like rather than what it looks like on a
 * graph: it has already arrived while a linear move is still crossing, which
 * reads as a UI responding rather than an object falling. No springs, no
 * bounce - overshoot implies mass, and none of this has mass.
 */
export const EXPO = bezier(0.16, 1, 0.3, 1);

/** Fixed durations, in milliseconds. Nothing in the system invents its own. */
export const MS = {
  /** Anything entering frame. */
  enter: 400,
  /** Leaving is always faster than arriving. */
  exit: 220,
  /** Between siblings. Order defines stagger; no block declares its own delay. */
  stagger: 70,
  /** A camera pan or zoom between two stations. */
  move: 900,
  /** An edge drawing itself in, before its target node enters. */
  edge: 400,
} as const;

/** How far below its resting position a thing starts. Authored pixels. */
export const RISE = 12;

/** The whole frame drifts 100% → 104% across a held shot, and never further. */
export const DRIFT = 1.04;

/** A duration in milliseconds as a (fractional) frame count at `fps`. */
export const frames = (milliseconds: number, fps: number) =>
  (milliseconds / 1000) * fps;

/** Pure form of the same easing, for values computed outside a hook. */
export const easeExpo = (t: number) => EXPO(Math.max(0, Math.min(1, t)));
