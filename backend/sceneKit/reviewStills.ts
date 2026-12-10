/**
 * File Description: Renders review stills of a film as it will ship (both formats, real fonts and compositing)
 * rather than as a compiled data structure: `aideos-render` draws them on the emitted Render IR (no browser, no
 * bundle). A film the native renderer cannot draw, or a machine without the built binary, gets no stills: the
 * render throws, naming why.
 * Inputs and outputs: a film and sample frame numbers -> rendered wide and reel PNG stills.
 * Used by: backend/designCheck/stills.ts and backend/sceneKit/reviewFrames.ts.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import { checkRenderPackage, emitFilmIr, NativeLoadRefusal, nativeBinaryProblem, nativeRendererBinary, stageRenderPackage, summarizeRefusals } from "../nativeRenderer";
import { nativeSupport, type NativeFormat } from "../renderIr/emit";

const execute = promisify(execFile);

/** One still to render: which composition, which frame, and the output file's base name. */
export interface StillPick {
  composition: "Long" | "Reel";
  frame: number;
  name: string;
}

// Picks one frame just past the middle of every shot in the wide cut, named in shot order.
export function midShotPicks(spans: Map<string, { from: number; to: number }>, composition: "Long" | "Reel" = "Long"): StillPick[] {
  const prefix = composition === "Long" ? "long" : "reel";
  return [...spans].map(([shotId, span], i) => ({
    composition,
    frame: Math.round(span.from + (span.to - span.from) * 0.55),
    name: `${prefix}-${String(i + 1).padStart(2, "0")}-${shotId}`,
  }));
}

/** The native format a pick's composition is drawn in. */
function pickFormat(pick: StillPick): NativeFormat {
  return pick.composition === "Long" ? "long" : "reel";
}

/** Why the native route cannot draw these picks of this film (empty when it can): the binary, `nativeSupport` per format, the emitter and the loader. */
function nativeStillRefusals(film: Film, formats: NativeFormat[], binary: string): string[] {
  const problem = nativeBinaryProblem(binary);
  if (problem) return [problem];
  return formats.flatMap((format) => nativeSupport(film, format).map((reason) => `${format}: ${reason}`));
}

/** Resamples a full-size PNG to `scale` of its size with a box filter (the stills were once rendered at that scale). */
async function resampleStill(input: string, output: string, scale: number): Promise<void> {
  await execute("ffmpeg", ["-v", "error", "-y", "-i", input, "-vf", `scale=trunc(iw*${scale}/2+0.5)*2:trunc(ih*${scale}/2+0.5)*2:flags=area`, output], { timeout: 60_000 });
}


/**
 * Renders the picks of a film natively: emits each needed format's Render IR once, stages it, has the native loader
 * check it, and draws every still with `aideos-render <ir> --frame N`. Returns the output directory; a film the native
 * renderer refuses (the binary, `nativeSupport`, the emitter or the loader) throws with every reason, as the render job does.
 */
export async function renderReviewStills(
  film: Film, picks: StillPick[], outDir: string, scale = 0.5, binary = nativeRendererBinary(),
): Promise<string> {
  if (!(scale > 0 && scale <= 1)) throw new Error(`the still scale must be above 0 and at most 1 (got ${scale})`);
  const formats = [...new Set(picks.map(pickFormat))];
  const refusals = nativeStillRefusals(film, formats, binary);
  if (refusals.length) throw new Error(`the native renderer cannot draw the stills of "${film.id}": ${summarizeRefusals(refusals)}`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-review-stills-"));
  try {
    const packages = new Map<NativeFormat, { ir: string; dir: string; frames: number }>();
    for (const format of formats) {
      const emitted = emitFilmIr(film, format, binary);
      const dir = path.join(work, format);
      // A still draws no sound, so the narration and music files (absent from a fixture or a draft package) are not staged.
      const silent = { ir: { ...emitted.ir, assets: emitted.ir.assets.filter((asset) => asset.kind !== "audio"), audio: [] }, files: emitted.files.filter((file) => !file.path.startsWith("audio/")) };
      const ir = stageRenderPackage(silent, dir);
      const refusal = checkRenderPackage(ir, dir, binary);
      if (refusal) throw new NativeLoadRefusal(`${format}: ${refusal}`);
      packages.set(format, { ir, dir, frames: emitted.ir.film.durationFrames });
    }
    fs.mkdirSync(outDir, { recursive: true });
    for (const pick of picks) {
      const format = pickFormat(pick);
      const staged = packages.get(format)!;
      const frame = Math.max(0, Math.min(pick.frame, staged.frames - 1));
      const target = path.join(outDir, `${pick.name}.png`);
      const full = scale === 1 ? target : path.join(work, `${pick.name}-full.png`);
      await execute(binary, [staged.ir, "--frame", String(frame), "--format", format, "--package", staged.dir, "--out", full], { timeout: 5 * 60_000 });
      if (scale !== 1) await resampleStill(full, target, scale);
      console.log(`  ${pick.name} (${pick.composition} @ ${frame}, native)`);
    }
    return outDir;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
