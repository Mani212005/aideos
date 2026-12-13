/**
 * File Description: Solves a blocking shot's camera pose at any moment from its keyframes: the move leaving each keyframe runs on that keyframe's easing (ease-out-expo is the film's own EXPO curve) and the camera holds the last keyframe after it. Pure: no Node imports and no I/O.
 * Inputs and outputs: a shot and a time in seconds -> the camera position, look-at point and field of view; a scene -> the time of every frame it draws.
 * Used by: backend/blocking/render.ts, backend/blocking/camera.test.ts.
 */

import { easeExpo } from "../../src/dl/motion";
import type { BlockingScene, BlockingShot, CameraKeyframe, Vec3 } from "./schema";
import { shotFrameCount } from "./schema";

/** Where the camera is, what it looks at and how wide it sees at one moment. */
export interface CameraPose {
  position: Vec3;
  lookAt: Vec3;
  fov: number;
}

/** Maps linear progress 0..1 to eased progress for one named easing. */
function easedProgress(easing: CameraKeyframe["easing"], progress: number): number {
  return easing === "linear" ? Math.max(0, Math.min(1, progress)) : easeExpo(progress);
}

/** Blends two points by an eased amount. */
function mixVec3(from: Vec3, to: Vec3, amount: number): Vec3 {
  return [from[0] + (to[0] - from[0]) * amount, from[1] + (to[1] - from[1]) * amount, from[2] + (to[2] - from[2]) * amount];
}

/** The camera pose of a shot at `timeSec` seconds into it; times before the first keyframe or after the last hold that keyframe. */
export function cameraPoseAt(shot: BlockingShot, timeSec: number): CameraPose {
  const keys = shot.camera.keyframes;
  const fov = shot.camera.fov;
  const last = keys[keys.length - 1];
  if (timeSec <= keys[0].t) return { position: [...keys[0].position], lookAt: [...keys[0].lookAt], fov };
  if (timeSec >= last.t) return { position: [...last.position], lookAt: [...last.lookAt], fov };
  // The segment whose start is the latest keyframe not after timeSec.
  let index = 0;
  while (index < keys.length - 2 && keys[index + 1].t <= timeSec) index++;
  const from = keys[index];
  const to = keys[index + 1];
  const amount = easedProgress(from.easing, (timeSec - from.t) / (to.t - from.t));
  return { position: mixVec3(from.position, to.position, amount), lookAt: mixVec3(from.lookAt, to.lookAt, amount), fov };
}

/** One frame the render draws: which shot, which frame of its sequence (or the reference) and the moment it shows. */
export interface FramePlanEntry {
  shotId: string;
  kind: "frame" | "reference";
  /** 1-based number of a sequence frame; 0 for the reference. */
  number: number;
  timeSec: number;
  pose: CameraPose;
}

/** Every frame a scene draws, shot by shot: the reference first, then the sequence at the scene's frame rate (frame n shows time (n - 1) / fps). */
export function planFrames(scene: BlockingScene, options: { sequence: boolean }): FramePlanEntry[] {
  const entries: FramePlanEntry[] = [];
  for (const shot of scene.shots) {
    entries.push({ shotId: shot.id, kind: "reference", number: 0, timeSec: shot.referenceSec, pose: cameraPoseAt(shot, shot.referenceSec) });
    if (!options.sequence) continue;
    const count = shotFrameCount(shot, scene.fps);
    for (let n = 1; n <= count; n++) {
      const timeSec = (n - 1) / scene.fps;
      entries.push({ shotId: shot.id, kind: "frame", number: n, timeSec, pose: cameraPoseAt(shot, timeSec) });
    }
  }
  return entries;
}
