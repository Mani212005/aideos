/**
 * File Description: The committed native golden frames of the journeys that once compared the native renderer with a live Remotion render. They were frozen from the last Remotion parity run (every frame then scored at least 0.995 SSIM against Remotion on the stage, the bar of the native parity reports) and are now the reference: a frame drawn by the release binary is box-averaged 4 x 4 to the golden scale and held to its golden at the strict golden tolerance, native against native, never loosened. With AIDEOS_NATIVE_GOLDEN_UPDATE=1 (the switch of the cargo golden test) the frame is drawn twice, the two must be identical, and the golden is rewritten; each case folder is cleared once per run so no golden outlives its frame.
 * Inputs and outputs: a golden name (`<case>/<file>`, one case folder per journey) and a callback that draws the frame to a PNG -> null or one failure line; golden PNGs (and the audio references of backend/journeys/audioParity.ts) under backend/journeys/goldens/.
 * Used by: the native parity journeys in backend/journeys/ and backend/journeys/audioParity.ts.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { decodeFrame, frameDiff, type JourneyContext, type Rgb } from "./harness";
import { boxAverage, renderNativeFrame, stageNativePackage } from "./nativeFrames";
import { initChannelProfile } from "../channels/store";
import { createNativeRenderer } from "../nativeRenderer";
import type { NativeFormat } from "../renderIr/emit";
import type { Film } from "../../src/dl/schema";

// The frozen pictures were drawn with this handle on the end card. In the throwaway channels folder of the tests it is the
// only channel with a handle, so the fixture films show it and the pictures stay as they were frozen.
initChannelProfile("golden-pictures", "tech-explainer", { youtubeHandle: "@Mani_Jos" });

/** The strict golden tolerance (the same in native/aideos-render/tests/golden.rs): a changed layout moves far more than this. Never loosen it. */
export const TOLERANCE = { meanAbs: 0.05, changedShare: 0.001 };

/** Where the journeys' native goldens live: `<case>/<format>-<frame>.png`. */
export const JOURNEY_GOLDEN_ROOT = path.resolve(__dirname, "goldens");

/** Case folders already cleared by this run in update mode. */
const cleared = new Set<string>();

/** Whether this run rewrites the goldens instead of comparing against them. */
export function nativeGoldenUpdate(): boolean {
  return process.env.AIDEOS_NATIVE_GOLDEN_UPDATE === "1";
}

/**
 * The committed file of golden `name` (`<case>/<file>`) with its suffix. In update mode the case folder is cleared the first
 * time this run asks for one of its files, so a golden whose frame or track is no longer measured is not left behind.
 */
export function goldenFile(name: string, suffix: string): string {
  if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(name)) throw new Error(`golden name ${JSON.stringify(name)} must be "<case>/<file>" in lowercase letters, digits and hyphens`);
  const file = path.join(JOURNEY_GOLDEN_ROOT, `${name}${suffix}`);
  const caseDir = path.dirname(file);
  if (nativeGoldenUpdate() && !cleared.has(caseDir)) {
    fs.rmSync(caseDir, { recursive: true, force: true });
    cleared.add(caseDir);
  }
  return file;
}

/** Writes a raw RGB frame as a PNG through ffmpeg. */
function writeRgbPng(frame: Rgb, out: string): void {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${frame.width}x${frame.height}`, "-i", "-", "-frames:v", "1", out], { input: frame.data });
}

/**
 * Draws one frame through `draw` and holds it to its committed golden at the golden scale and tolerance (or rewrites the golden
 * in update mode). Returns null when it matches, else one line naming the golden and what changed; the frame and the golden are
 * kept as failure evidence.
 */
export function matchNativeGolden(ctx: JourneyContext, name: string, draw: (out: string) => void): string | null {
  const golden = goldenFile(name, ".png");
  const full = path.join(ctx.workDir, `golden-${name.replace("/", "-")}.png`);
  draw(full);
  const small = boxAverage(decodeFrame(full));
  if (nativeGoldenUpdate()) {
    const again = path.join(ctx.workDir, `golden-${name.replace("/", "-")}-again.png`);
    draw(again);
    if (!boxAverage(decodeFrame(again)).data.equals(small.data)) {
      ctx.keep(full);
      ctx.keep(again);
      return `${name}: two draws of the same frame differ, so it cannot be a golden`;
    }
    writeRgbPng(small, golden);
    return null;
  }
  if (!fs.existsSync(golden)) return `${name}: no committed golden ${path.relative(process.cwd(), golden)} (make it with AIDEOS_NATIVE_GOLDEN_UPDATE=1 after the picture change is reviewed)`;
  const diff = frameDiff(decodeFrame(golden), small, 8);
  if (diff.meanAbs > TOLERANCE.meanAbs || diff.changedShare > TOLERANCE.changedShare) {
    ctx.keep(full);
    ctx.keep(golden);
    return `${name}: ${(diff.changedShare * 100).toFixed(3)}% of pixels changed, mean difference ${diff.meanAbs.toFixed(3)}`;
  }
  return null;
}

/** Prepares a film with the native renderer in both formats so its emitter and loader accept it. */
export async function assertNativePrepares(ctx: JourneyContext, film: Film, subDir?: string): Promise<void> {
  const never = new AbortController().signal;
  for (const format of ["long", "reel"] as const) {
    const renderer = createNativeRenderer();
    const out = subDir ? path.join(ctx.workDir, subDir, "renders", `${format}.mp4`) : path.join(ctx.workDir, "renders", `${format}.mp4`);
    await renderer.prepare!({ film, format, outPath: out, profile: "draft" }, { signal: never, forceSignal: never, onOutput: () => {} });
    await renderer.cleanup?.();
  }
}

/** Stages each format picture-only and returns every golden failure line for the requested frames. */
export function goldenFramesChanged(ctx: JourneyContext, film: Film, goldenPrefix: string, frames: Record<NativeFormat, number[]>, subDir?: string): string[] {
  const changed: string[] = [];
  for (const format of ["long", "reel"] as const) {
    const pkgDir = subDir ? path.join(ctx.workDir, subDir, `pkg-${format}`) : path.join(ctx.workDir, `pkg-${format}`);
    const staged = stageNativePackage(film, format, pkgDir, { pictureOnly: true });
    for (const frame of frames[format]) {
      const problem = matchNativeGolden(ctx, `${goldenPrefix}${format}-${frame}`, (out) => renderNativeFrame(staged, format, frame, out));
      if (problem) changed.push(problem);
    }
  }
  return changed;
}
