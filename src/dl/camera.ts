/**
 * File Description: 2D spatial camera and continuity solver for canvas graphs, framing nodes and computing expo-eased transitions across timeline shots, and the CSS 3D camera angles as data (`cameraAngleView`: the perspective distance and transform functions CanvasGraph writes as CSS and the native emitter lowers to a 4 x 4).
 * Inputs and outputs: Film canvas nodes, shot specifications, and frame dimensions -> TimedShot timeline and Cam transforms.
 * Used by: src/dl/CanvasGraph.tsx, src/dl/Film.tsx, src/dl/runtime.ts, src/dl/delivery.ts, backend/stageTimeline.ts, backend/renderIr/emit.ts, backend/renderIr/emitNodeGraph.ts, editor/src/screens/EditStage.tsx.
 */

import type { CanvasNode, Film, Shot, CameraAngle } from "./schema";
import { easeExpo, MS } from "./motion";
import { holdPushAt, holdPushPeak, type HoldRun } from "./holdPush";
import { REEL_CAPTION_SAFE_ZONE, stageCenterY } from "./fullScreenHeroLayout";

/**
 * ---------------------------------------------------------------------------
 * DESIGN LANGUAGE - CAMERA & CONTINUITY
 * ---------------------------------------------------------------------------
 * Implements §06. This is the single decision that stops the output reading as
 * a deck: there is one canvas per film and it never resets. Every idea is a
 * node in real space, every relationship is a drawn edge, and a "scene" is just
 * where the camera is looking.
 *
 * Pure - no React, no Remotion imports - so the validator and the storyboard
 * generator can solve the same camera path in plain Node.
 */

export type Box = { x: number; y: number; w: number; h: number };

/** Camera state: what point is centred, and how many pixels a canvas unit is. */
export type Cam = { cx: number; cy: number; ppu: number };

export const nodeBox = (n: CanvasNode): Box => ({ x: n.x, y: n.y, w: n.w, h: n.h });

export const union = (boxes: Box[]): Box => {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const r = Math.max(...boxes.map((b) => b.x + b.w));
  const b = Math.max(...boxes.map((b2) => b2.y + b2.h));
  return { x, y, w: r - x, h: b - y };
};

/**
 * The connector between two nodes.
 *
 * Forward edges leave the right face and enter the left, bending through the
 * midpoint so the curve reads as a wire rather than an arrow. A backward edge
 * (target sits left of source) instead drops out of the bottom and loops under
 * everything - routing it straight would draw it *through* the nodes between.
 */
export const edgePath = (a: CanvasNode, b: CanvasNode): string => {
  const x1 = a.x + a.w;
  const y1 = a.y + a.h / 2;
  const x2 = b.x;
  const y2 = b.y + b.h / 2;

  if (x2 < x1) {
    const my = Math.max(y1, y2) + 60;
    const ax = a.x + a.w / 2;
    const bx = b.x + b.w / 2;
    return `M${ax} ${a.y + a.h} C${ax} ${my}, ${bx} ${my}, ${bx} ${b.y}`;
  }

  const mx = (x1 + x2) / 2;
  return `M${x1} ${y1} C${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
};

/** Padding around whatever a shot is looking at, in canvas units. */
const PAD = 46;

/**
 * Solve a shot's framing from the nodes it names.
 *
 * Fit-to-box rather than authored coordinates is what makes rule 1 of §09 true:
 * reorder the script, move a node, and every shot re-frames itself. It is also
 * what makes the reel free - the same solve against a 9:16 frame naturally
 * gives a narrower camera on tight shots and pulls back far enough on the
 * payoff that the whole structure still fits. Neither format is authored twice.
 */
export const solveCam = (
  box: Box,
  frame: { width: number; height: number },
  zoom: number,
): Cam => {
  // In 9:16 reels, fit the stage into the upper band above the reel caption safe zone.
  const fitHeight = frame.width < frame.height
    ? frame.height * (REEL_CAPTION_SAFE_ZONE.defaultY - 0.08)
    : frame.height;
  const ppu =
    Math.min(frame.width / (box.w + PAD * 2), fitHeight / (box.h + PAD * 2)) * zoom;
  return { cx: box.x + box.w / 2, cy: box.y + box.h / 2, ppu };
};

export const lookBox = (film: Film, shot: Shot): Box => {
  const byId = new Map(film.canvas.nodes.map((n) => [n.id, n]));
  if (shot.look === "all") return union(film.canvas.nodes.map(nodeBox));
  const ids = Array.isArray(shot.look) ? shot.look : [shot.look];
  const boxes = ids.map((id) => byId.get(id)).filter((n): n is CanvasNode => Boolean(n)).map(nodeBox);
  // The schema rejects unknown ids, so an empty result here means an empty
  // canvas - fall back to the whole thing rather than dividing by zero.
  return boxes.length > 0 ? union(boxes) : union(film.canvas.nodes.map(nodeBox));
};

export type TimedShot = {
  shot: Shot;
  index: number;
  /** Frame this shot's move begins. */
  from: number;
  /** Frame the next shot begins. */
  to: number;
  durationInFrames: number;
  /** Which chapter this shot belongs to, derived from `cut` boundaries. */
  chapter: number;
};

/** No shot is allowed to collapse below half a second of screen time. */
export const MIN_SHOT_FRAMES = 15;

/**
 * Lay the shots out on the timeline. Starts are computed, never authored, so
 * the whole class of "scene 7 starts 0.5s before scene 6 ends" bugs cannot
 * occur - that failure silently distorted every camera move in the old engine.
 *
 * Boundaries are rounded, not durations. Rounding each duration independently
 * and summing them lets a half-frame error per shot accumulate, so by the end
 * of a three-minute film the picture sat up to half a second away from the
 * narration it was describing. Rounding the running total instead keeps every
 * shot start within half a frame of its true time no matter how many precede it.
 */
export const buildTimeline = (film: Film, targetDurationSec?: number): TimedShot[] => {
  let cursor = 0;
  let elapsedSec = 0;
  let chapter = -1;

  const getShotDur = (s: Shot): number => {
    if (s.end !== undefined && s.start !== undefined && s.end > s.start) {
      return s.end - s.start;
    }
    return s.dur || 3;
  };

  const baseTotalDur = film.shots.reduce((acc, s) => acc + getShotDur(s), 0);
  const effectiveTotalSec =
    targetDurationSec && targetDurationSec > 0
      ? targetDurationSec
      : film.voiceover?.durationSec && film.voiceover.durationSec > 0
        ? film.voiceover.durationSec
        : baseTotalDur;
  const scaleRatio = baseTotalDur > 0 ? effectiveTotalSec / baseTotalDur : 1;

  return film.shots.map((shot, index) => {
    const rawDur = getShotDur(shot);
    const idealEndSec = elapsedSec + rawDur * scaleRatio;
    let from = cursor;
    // Round the running total, never the individual duration: the next shot's
    // start is therefore always within half a frame of its true time.
    const exactFrames = Math.round(idealEndSec * film.fps) - from;
    const clamped = exactFrames < MIN_SHOT_FRAMES;
    let durationInFrames = clamped ? MIN_SHOT_FRAMES : exactFrames;

    const explicitPos = shot.position ?? shot.startSec;
    if (explicitPos !== undefined) {
      from = Math.round(explicitPos * film.fps);
      durationInFrames = Math.max(MIN_SHOT_FRAMES, Math.round(rawDur * film.fps));
      cursor = Math.max(cursor, from + durationInFrames);
      elapsedSec = cursor / film.fps;
    } else {
      cursor += durationInFrames;
      // Only a clamped shot moves the clock off the script's own timing; an
      // unclamped one carries the exact ideal end forward so rounding never
      // compounds from shot to shot.
      elapsedSec = clamped ? cursor / film.fps : idealEndSec;
    }

    const to = from + durationInFrames;
    if (shot.move === "cut") chapter += 1;
    return {
      shot,
      index,
      from,
      to,
      durationInFrames,
      chapter: Math.max(0, chapter),
    };
  });
};

export const totalFrames = (timeline: TimedShot[]) =>
  timeline.length === 0 ? 1 : timeline.reduce((max, t) => Math.max(max, t.to), 1);

export const activeShotAt = (timeline: TimedShot[], frame: number): TimedShot | null => {
  for (const t of timeline) {
    if (frame >= t.from && frame < t.to) return t;
  }
  return null;
};

export const shotAt = (timeline: TimedShot[], frame: number): TimedShot => {
  for (const t of timeline) if (frame < t.to) return t;
  return timeline[timeline.length - 1];
};

/**
 * The hold a shot's slow push-in rides, as frames: it starts when the shot's own move has landed (at once for a
 * cut or the first shot) and runs to the shot's last frame. The next move carries the push away by starting
 * from where it ended, so no hand-back frames are needed here.
 */
const shotHoldRun = (timeline: TimedShot[], index: number, moveFrames: number): HoldRun => {
  const t = timeline[index];
  const lands = index > 0 && t.shot.move !== "cut" ? t.from + moveFrames : t.from;
  return { start: Math.min(lands, t.to - 1), end: t.to - 1, travelAfter: 0 };
};

/** The log-scale push-in a shot has reached at a frame: 0 unless the shot opted into `holdPush`. */
export const holdPushLogAt = (film: Film, timeline: TimedShot[], index: number, frame: number): number => {
  const amount = timeline[index].shot.holdPush;
  if (!amount) return 0;
  const run = shotHoldRun(timeline, index, (MS.move / 1000) * film.fps);
  return holdPushAt(run, holdPushPeak(run, amount, film.fps), frame);
};

/**
 * The camera at a given frame.
 *
 * Move, never cut: every station is reached by a 900ms travel on the expo
 * curve, and only an explicit `cut` (a chapter boundary) is allowed to jump.
 * Scale interpolates in log space - linear scale interpolation makes a zoom
 * start fast and crawl to a halt, which fights the curve doing the easing.
 */
export const camAt = (
  film: Film,
  timeline: TimedShot[],
  frame: number,
  frameSize: { width: number; height: number },
): Cam => {
  const current = shotAt(timeline, frame);
  const target = solveCam(lookBox(film, current.shot), frameSize, current.shot.zoom);

  const previous = current.index > 0 ? timeline[current.index - 1] : null;
  const moveFrames = (MS.move / 1000) * film.fps;

  let cam = target;
  if (previous && current.shot.move !== "cut" && frame < current.from + moveFrames) {
    const start = solveCam(lookBox(film, previous.shot), frameSize, previous.shot.zoom);
    // Leave the previous hold from where its push-in ended, so the move never snaps back first.
    start.ppu *= Math.exp(holdPushLogAt(film, timeline, previous.index, previous.to - 1));
    const p = easeExpo((frame - current.from) / moveFrames);
    cam = {
      cx: start.cx + (target.cx - start.cx) * p,
      cy: start.cy + (target.cy - start.cy) * p,
      ppu: Math.exp(Math.log(start.ppu) + (Math.log(target.ppu) - Math.log(start.ppu)) * p),
    };
  }

  const push = holdPushLogAt(film, timeline, current.index, frame);
  return push === 0 ? cam : { ...cam, ppu: cam.ppu * Math.exp(push) };
};

/**
 * Which shot each node first becomes current in. Drives §06 rule 02: visited
 * nodes stay drawn and dim to muted, unvisited ones sit ghosted at 0.4. The
 * canvas accumulates; nothing is ever destroyed.
 */
export const nodeArrivals = (film: Film, timeline: TimedShot[]): Map<string, number> => {
  const arrivals = new Map<string, number>();
  timeline.forEach((t) => {
    const ids =
      t.shot.look === "all"
        ? film.canvas.nodes.map((n) => n.id)
        : Array.isArray(t.shot.look)
          ? t.shot.look
          : [t.shot.look];
    ids.forEach((id) => {
      if (!arrivals.has(id)) arrivals.set(id, t.from);
    });
  });
  return arrivals;
};

/** One CSS transform function of a camera angle: a rotation in degrees or a vertical move in canvas pixels. */
export type CameraAngleStep =
  | { fn: "rotateX" | "rotateY" | "rotateZ"; deg: number }
  | { fn: "translateY"; px: number };

/**
 * A camera angle as data: the CSS `perspective` distance in pixels (null: none) and the transform functions applied to the
 * canvas after the camera's translate and scale, in CSS order. `getCameraPerspective` writes them as CSS for CanvasGraph and
 * the native emitter (backend/renderIr/emitNodeGraph.ts) lowers the same data to a 4 x 4 matrix, so the two cannot disagree.
 */
export const cameraAngleView = (
  angle: CameraAngle = "flat",
  frame: number = 0,
): { perspective: number | null; steps: CameraAngleStep[] } => {
  switch (angle) {
    case "isometric":
      return { perspective: 1600, steps: [{ fn: "rotateX", deg: 26 }, { fn: "rotateY", deg: -14 }, { fn: "rotateZ", deg: 3 }] };
    case "cinematic-tilt":
      return { perspective: 1200, steps: [{ fn: "rotateX", deg: 14 }, { fn: "rotateZ", deg: -3.5 }] };
    case "low-angle":
      return { perspective: 1000, steps: [{ fn: "rotateX", deg: -18 }, { fn: "translateY", px: 25 }] };
    case "orbit":
      return {
        perspective: 1400,
        steps: [{ fn: "rotateX", deg: 16 + Math.sin(frame * 0.02) * 6 }, { fn: "rotateY", deg: Math.cos(frame * 0.02) * 10 }],
      };
    case "top-down":
    case "flat":
    default:
      return { perspective: null, steps: [] };
  }
};

/** Dynamic 3D Camera Angles & Perspectives: `cameraAngleView` as the CSS `perspective` and `transform` values. */
export const getCameraPerspective = (
  angle: CameraAngle = "flat",
  frame: number = 0,
): { perspective: string; transform: string } => {
  const view = cameraAngleView(angle, frame);
  const css = (s: CameraAngleStep) => (s.fn === "translateY" ? `translateY(${s.px}px)` : `${s.fn}(${s.deg}deg)`);
  return {
    perspective: view.perspective === null ? "none" : `${view.perspective}px`,
    transform: view.steps.length ? view.steps.map(css).join(" ") : "none",
  };
};

/** The transform that puts canvas space on screen with optional 3D perspective angle. */
export const camTransform = (
  cam: Cam,
  frameSize: { width: number; height: number },
  angle: CameraAngle = "flat",
  frame: number = 0,
) => {
  const cyScreen = stageCenterY(frameSize.width, frameSize.height);
  const base = `translate(${frameSize.width / 2 - cam.cx * cam.ppu}px, ${
    cyScreen - cam.cy * cam.ppu
  }px) scale(${cam.ppu})`;
  const persp = getCameraPerspective(angle, frame);
  if (persp.transform === "none") return base;
  return `${base} ${persp.transform}`;
};

/** Where a canvas box lands on screen under a given camera. */
export const projectBox = (
  box: Box,
  cam: Cam,
  frameSize: { width: number; height: number },
): Box => ({
  x: frameSize.width / 2 + (box.x - cam.cx) * cam.ppu,
  y: stageCenterY(frameSize.width, frameSize.height) + (box.y - cam.cy) * cam.ppu,
  w: box.w * cam.ppu,
  h: box.h * cam.ppu,
});
