/**
 * File Description: The React side of the motion grammar for the Remotion render components: the timing context FilmView
 * supplies, the one entrance (fade up from 12px low over 400ms) and timed progress, all on the expo curve from the pure
 * src/dl/motion.ts. Remotion-only (it uses Remotion's `interpolate`), so it goes when the Remotion render tree does.
 * Inputs and outputs: a start frame, sibling index and durations, plus the frame and rate in MotionContext -> entrance opacity and transform, or eased progress 0..1.
 * Used by: src/dl/Film.tsx (MotionContext), src/dl/EndCard.tsx, src/dl/devices.tsx, src/dl/primitives.tsx.
 */

import { createContext, useContext } from "react";
import { interpolate } from "remotion";
import { EXPO, frames, MS, RISE } from "./motion";

export type Entrance = { opacity: number; transform: string };

/** Frame and rate for motion primitives, with a stable still outside a composition. */
export const MotionContext = createContext({ frame: 30, fps: 30 });

// Reads the composition timing supplied by FilmView, or the static preview default.
export const useMotionTiming = () => useContext(MotionContext);

/**
 * The one entrance in the system: invisible, sitting 12px low, fading up into
 * place over 400ms on the curve. Never a slide across the screen - horizontal
 * entrances imply the thing came from somewhere, and on a canvas where position
 * carries meaning that is a lie.
 *
 * `index` is the element's position among its siblings, which is the only thing
 * that decides its delay.
 */
export const useEntrance = (
  startFrame: number,
  index = 0,
  risePx = RISE,
): Entrance => {
  const { frame, fps } = useMotionTiming();
  const from = startFrame + frames(MS.stagger * index, fps);
  const p = interpolate(frame, [from, from + frames(MS.enter, fps)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EXPO,
  });
  return { opacity: p, transform: `translateY(${(1 - p) * risePx}px)` };
};

/**
 * Progress 0..1 through a timed move that begins at `startFrame`, on the curve.
 * Used for anything that is not an entrance - camera moves, bars growing, edges
 * drawing, counters counting.
 */
export const useProgress = (
  startFrame: number,
  durationMs: number,
  delayMs = 0,
): number => {
  const { frame, fps } = useMotionTiming();
  const from = startFrame + frames(delayMs, fps);
  return interpolate(frame, [from, from + frames(durationMs, fps)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: EXPO,
  });
};
