/**
 * File Description: Solves a blocking shot's camera pose at any moment from its keyframes: every move between keyframes runs on ease-out-expo (the film's own EXPO curve) and the camera holds the last keyframe after it. Pure: no Node imports and no I/O.
 * Inputs and outputs: a shot and a time in seconds -> the camera position, look-at point and field of view; a scene -> the time and pose of every sequence frame it draws.
 * Used by: backend/blocking/render.ts, backend/blocking/blocking.test.ts.
 */

import { easeExpo } from "../../src/dl/motion";
import type { BlockingScene, BlockingShot, Vec3 } from "./schema";
import { shotFrameCount } from "./schema";

/** Where the camera is, what it looks at and how wide it sees at one moment. */
export interface CameraPose {
  position: Vec3;
  lookAt: Vec3;
  fov: number;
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
  const amount = easeExpo((timeSec - from.t) / (to.t - from.t));
  return { position: mixVec3(from.position, to.position, amount), lookAt: mixVec3(from.lookAt, to.lookAt, amount), fov };
}

/** One sequence frame the render draws: which shot, which frame of it and the moment it shows. */
export interface FramePlanEntry {
  shotId: string;
  /** 1-based number of the frame in its shot; frame 1 (t 0) is also the shot's start/reference frame. */
  number: number;
  timeSec: number;
  pose: CameraPose;
}

/** Every sequence frame a scene draws, shot by shot, at the scene's frame rate (frame n shows time (n - 1) / fps). */
export function planFrames(scene: BlockingScene): FramePlanEntry[] {
  const entries: FramePlanEntry[] = [];
  for (const shot of scene.shots) {
    const count = shotFrameCount(shot, scene.fps);
    for (let n = 1; n <= count; n++) {
      const timeSec = (n - 1) / scene.fps;
      entries.push({ shotId: shot.id, number: n, timeSec, pose: cameraPoseAt(shot, timeSec) });
    }
  }
  return entries;
}
