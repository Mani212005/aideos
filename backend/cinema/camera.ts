/**
 * File Description: Manifest-driven Cinema camera moves (push, pull, pan): easing, validation against the review camera thresholds, and per-frame camera state.
 * Inputs and outputs: Shot camera move declarations with resolved start/end seconds -> ResolvedCameraMove records and per-frame CameraMoveState (zoom ratio and pan offset in reference pixels).
 * Used by: backend/cinema/cues.ts (timeline resolution and FrameContext), backend/cinema/craft/math3d.ts (applied at pack time), backend/cinema/soundDesign.ts and backend/cinema/evidence.ts.
 */

import { THRESHOLDS } from "../review/thresholds";
import type { CinemaCameraMove } from "./schema";

/** Default push or pull zoom change when a move omits `amount` (12% closer or wider). */
export const DEFAULT_CAMERA_ZOOM_AMOUNT = 0.12;
/** Default pan travel when a move omits `distance`, as a share of the frame width. */
export const DEFAULT_CAMERA_PAN_DISTANCE = 0.08;
/** Shortest camera move, in frames, so a declared move is never a one-frame snap. */
export const MIN_CAMERA_MOVE_FRAMES = 2;

/** Camera state a renderer applies on top of the scene's own framing for one frame. */
export interface CameraMoveState {
  /** Multiplier on the scene's perspective zoom (1 = unchanged, above 1 = pushed in, below 1 = pulled out). */
  zoom: number;
  /** Horizontal content offset in reference pixels (positive moves content right, so the camera pans left). */
  panX: number;
  /** Vertical content offset in reference pixels (positive moves content down, so the camera pans up). */
  panY: number;
}

/** Identity camera state: the scene's framing exactly as authored. */
export const IDENTITY_CAMERA_STATE: Readonly<CameraMoveState> = Object.freeze({ zoom: 1, panX: 0, panY: 0 });

/** One camera move resolved onto the cumulative frame clock. */
export interface ResolvedCameraMove {
  id: string;
  shotId: string;
  move: CinemaCameraMove["move"];
  ease: CinemaCameraMove["ease"];
  direction: NonNullable<CinemaCameraMove["direction"]> | null;
  startSec: number;
  endSec: number;
  startFrame: number;
  /** Exclusive end frame; the move reaches its full value on endFrame - 1 and holds from there. */
  endFrame: number;
  /** Zoom ratio the move ends on relative to its start (above 1 for a push, below 1 for a pull, 1 for a pan). */
  zoomRatio: number;
  /** Total content travel in reference pixels (0 for push and pull). */
  panX: number;
  panY: number;
  /** Total pan travel as a share of the frame width (0 for push and pull). */
  travelWidth: number;
  /** Fastest instantaneous speed in frame widths per second: pan travel, or ln(zoom ratio) for push and pull. */
  peakSpeedWidthPerSec: number;
}

// Evaluates the cubic-bezier(0.16, 1, 0.3, 1) ease-out-expo curve from the design standard at progress x in [0, 1].
function easeOutExpoBezier(x: number): number {
  const p1x = 0.16;
  const p1y = 1;
  const p2x = 0.3;
  const p2y = 1;
  const bx = (t: number) => 3 * (1 - t) * (1 - t) * t * p1x + 3 * (1 - t) * t * t * p2x + t * t * t;
  const by = (t: number) => 3 * (1 - t) * (1 - t) * t * p1y + 3 * (1 - t) * t * t * p2y + t * t * t;
  let lo = 0;
  let hi = 1;
  // The x(t) curve is monotonic for these control points, so bisection converges to the exact parameter.
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (bx(mid) < x) lo = mid;
    else hi = mid;
  }
  return by((lo + hi) / 2);
}

// Maps linear move progress in [0, 1] to eased progress for the named curve.
export function cameraEase(ease: CinemaCameraMove["ease"], progress: number): number {
  const x = Math.max(0, Math.min(1, progress));
  if (ease === "expo") return easeOutExpoBezier(x);
  // Smootherstep: zero velocity and acceleration at both ends, so a move never jolts at its start or end.
  return x * x * x * (x * (x * 6 - 15) + 10);
}

// Measures the steepest slope of an ease curve (eased progress per unit of linear progress) by dense sampling.
export function cameraEasePeakSlope(ease: CinemaCameraMove["ease"]): number {
  const steps = 2000;
  let peak = 0;
  let prev = cameraEase(ease, 0);
  for (let i = 1; i <= steps; i++) {
    const next = cameraEase(ease, i / steps);
    peak = Math.max(peak, (next - prev) * steps);
    prev = next;
  }
  return peak;
}

// Converts a pan direction (the way the camera travels) into a unit content-offset vector in screen pixels.
function panVector(direction: NonNullable<CinemaCameraMove["direction"]>): [number, number] {
  switch (direction) {
    case "left":
      return [1, 0];
    case "right":
      return [-1, 0];
    case "up":
      return [0, 1];
    case "down":
      return [0, -1];
  }
}

// Resolves one declared move, already bound to start/end seconds, into frame-locked geometry and validates it against the review camera thresholds.
export function resolveCameraMove(params: {
  move: CinemaCameraMove;
  shotId: string;
  index: number;
  startSec: number;
  endSec: number;
  shotStartFrame: number;
  shotEndFrame: number;
  fps: number;
  refWidth: number;
}): ResolvedCameraMove {
  const { move, shotId, index, fps, refWidth } = params;
  const id = `${shotId}:camera-${index + 1}`;
  const startFrame = Math.round(params.startSec * fps);
  const endFrame = Math.min(params.shotEndFrame, Math.round(params.endSec * fps));
  if (startFrame < params.shotStartFrame || startFrame >= params.shotEndFrame) {
    throw new Error(
      `Camera move "${id}" starts at ${params.startSec.toFixed(3)}s, outside its shot [${(params.shotStartFrame / fps).toFixed(3)}s, ${(params.shotEndFrame / fps).toFixed(3)}s).`,
    );
  }
  if (endFrame - startFrame < MIN_CAMERA_MOVE_FRAMES) {
    throw new Error(
      `Camera move "${id}" spans ${Math.max(0, endFrame - startFrame)} frame(s); a move needs at least ${MIN_CAMERA_MOVE_FRAMES} frames inside its shot.`,
    );
  }
  // The move lands on its last shown frame (endFrame is exclusive), so the full move is on screen even when it runs to the cut.
  const durationSec = (endFrame - 1 - startFrame) / fps;

  let zoomRatio = 1;
  let panX = 0;
  let panY = 0;
  let travelWidth = 0;
  let peakSpeedWidthPerSec = 0;
  if (move.move === "push" || move.move === "pull") {
    const amount = move.amount ?? DEFAULT_CAMERA_ZOOM_AMOUNT;
    const ratio = 1 + amount;
    if (ratio < THRESHOLDS.camera.minZoomRatio) {
      throw new Error(
        `Camera move "${id}" (${move.move}) changes zoom by ${ratio.toFixed(3)}x; a purposeful move needs at least ${THRESHOLDS.camera.minZoomRatio}x (amount >= ${(THRESHOLDS.camera.minZoomRatio - 1).toFixed(2)}).`,
      );
    }
    zoomRatio = move.move === "push" ? ratio : 1 / ratio;
    // The review measures zoom speed as ln(ratio) frame widths per second (backend/review/source.ts); the same limit applies at the ease's peak.
    peakSpeedWidthPerSec = (Math.log(ratio) / durationSec) * cameraEasePeakSlope(move.ease);
    if (peakSpeedWidthPerSec > THRESHOLDS.camera.maxSpeedWidthPerSec + 1e-9) {
      throw new Error(
        `Camera move "${id}" (${move.move}) zooms at up to ${peakSpeedWidthPerSec.toFixed(3)} frame widths per second (ease "${move.ease}" over ${durationSec.toFixed(2)}s); the limit is ${THRESHOLDS.camera.maxSpeedWidthPerSec}. Lengthen the move, lower the amount or use the smooth ease.`,
      );
    }
  } else {
    if (!move.direction) {
      throw new Error(`Camera move "${id}" is a pan and needs a direction (left, right, up or down).`);
    }
    travelWidth = move.distance ?? DEFAULT_CAMERA_PAN_DISTANCE;
    if (travelWidth < THRESHOLDS.camera.minShiftWidth) {
      throw new Error(
        `Camera move "${id}" pans ${travelWidth.toFixed(3)} of the frame width; a purposeful pan needs at least ${THRESHOLDS.camera.minShiftWidth}.`,
      );
    }
    peakSpeedWidthPerSec = (travelWidth / durationSec) * cameraEasePeakSlope(move.ease);
    if (peakSpeedWidthPerSec > THRESHOLDS.camera.maxSpeedWidthPerSec + 1e-9) {
      throw new Error(
        `Camera move "${id}" pans at up to ${peakSpeedWidthPerSec.toFixed(3)} frame widths per second (ease "${move.ease}" over ${durationSec.toFixed(2)}s); the limit is ${THRESHOLDS.camera.maxSpeedWidthPerSec}. Lengthen the move, shorten the distance or use the smooth ease.`,
      );
    }
    const [vx, vy] = panVector(move.direction);
    panX = vx * travelWidth * refWidth;
    panY = vy * travelWidth * refWidth;
  }

  return {
    id,
    shotId,
    move: move.move,
    ease: move.ease,
    direction: move.direction ?? null,
    startSec: startFrame / fps,
    endSec: endFrame / fps,
    startFrame,
    endFrame,
    zoomRatio,
    panX,
    panY,
    travelWidth,
    peakSpeedWidthPerSec: Number(peakSpeedWidthPerSec.toFixed(4)),
  };
}

// Computes the composed camera state at a frame from the moves of its shot; each finished move holds its end value so framing never snaps back mid-shot.
export function cameraStateAtFrame(moves: readonly ResolvedCameraMove[], shotId: string, frame: number): CameraMoveState {
  let logZoom = 0;
  let panX = 0;
  let panY = 0;
  for (const move of moves) {
    if (move.shotId !== shotId || frame < move.startFrame) continue;
    const progress = cameraEase(move.ease, (frame - move.startFrame) / (move.endFrame - 1 - move.startFrame));
    logZoom += Math.log(move.zoomRatio) * progress;
    panX += move.panX * progress;
    panY += move.panY * progress;
  }
  return { zoom: Math.exp(logZoom), panX, panY };
}
