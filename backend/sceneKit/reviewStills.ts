/**
 * File Description: Renders review stills of a film as it will ship (both formats, real fonts and compositing)
 * rather than as a compiled data structure. A film the native renderer draws gets its stills from
 * `aideos-render` on the emitted Render IR (no browser, no bundle); a film `nativeSupport` refuses, or a machine
 * without the built binary, keeps the Remotion route (one browser serves the whole batch, because opening one per
 * still is by far the slowest part of the job). Remotion is imported only when that route runs.
 * Inputs and outputs: a film (or the active Remotion film) and sample frame numbers -> rendered wide and reel PNG stills.
 * Used by: backend/designCheck/stills.ts and backend/sceneKit/reviewFrames.ts.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import { checkRenderPackage, emitFilmIr, nativeBinaryProblem, nativeRendererBinary, stageRenderPackage, summarizeRefusals } from "../nativeRenderer";
import { NativeUnsupportedError, nativeSupport, type NativeFormat } from "../renderIr/emit";
import { stagePublicDir } from "../pipeline/render";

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

// Logs, in one wording, that a film's stills fall back to Remotion because the native renderer refused it.
export function logStillsOnRemotion(label: string, refusals: string[]): void {
  console.log(`[${label}] stills on Remotion, the native renderer does not draw it (${summarizeRefusals(refusals)})`);
}

/**
 * Renders the picks of a film natively: emits each needed format's Render IR once, stages it, has the native loader
 * check it, and draws every still with `aideos-render <ir> --frame N`. Returns null when it rendered them, or the reasons
 * the film is not drawn natively (the caller then keeps the Remotion route); a film native accepted that then fails to
 * render throws, as the native render job does.
 */
export async function renderNativeReviewStills(
  film: Film, picks: StillPick[], outDir: string, scale = 0.5, binary = nativeRendererBinary(),
): Promise<string[] | null> {
  if (!(scale > 0 && scale <= 1)) throw new Error(`the still scale must be above 0 and at most 1 (got ${scale})`);
  const formats = [...new Set(picks.map(pickFormat))];
  const refusals = nativeStillRefusals(film, formats, binary);
  if (refusals.length) return refusals;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-review-stills-"));
  try {
    const packages = new Map<NativeFormat, { ir: string; dir: string; frames: number }>();
    for (const format of formats) {
      let emitted;
      try {
        emitted = emitFilmIr(film, format, binary);
      } catch (error) {
        if (error instanceof NativeUnsupportedError) return error.reasons.map((reason) => `${format}: ${reason}`);
        throw error;
      }
      const dir = path.join(work, format);
      // A still draws no sound, so the narration and music files (absent from a fixture or a draft package) are not staged.
      const silent = { ir: { ...emitted.ir, assets: emitted.ir.assets.filter((asset) => asset.kind !== "audio"), audio: [] }, files: emitted.files.filter((file) => !file.path.startsWith("audio/")) };
      const ir = stageRenderPackage(silent, dir);
      const refusal = checkRenderPackage(ir, dir, binary);
      if (refusal) return [`${format}: ${refusal}`];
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
    return null;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Bundles the compositions once and screenshots every pick through a single browser (the Remotion route, for the active film). */
export async function renderReviewStills(picks: StillPick[], outDir: string, scale = 0.5): Promise<string> {
  // The Remotion packages load only when this route runs, so the native route never starts them.
  const { bundle } = await import("@remotion/bundler");
  const { openBrowser, renderStill, selectComposition } = await import("@remotion/renderer");
  type HeadlessBrowser = Awaited<ReturnType<typeof openBrowser>>;
  const root = path.resolve(__dirname, "../..");
  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-review-stills-"));
  let staged: ReturnType<typeof stagePublicDir> = null;
  let browser: HeadlessBrowser | undefined;
  try {
    staged = stagePublicDir();
    const serveUrl = await bundle({
      entryPoint: path.join(root, "src/index.ts"),
      outDir: bundleDir,
      ...(staged ? { publicDir: staged.dir } : {}),
    });
    browser = await openBrowser("chrome");
    const compositions = new Map<string, Awaited<ReturnType<typeof selectComposition>>>();
    for (const pick of picks) {
      if (!compositions.has(pick.composition)) {
        compositions.set(pick.composition, await selectComposition({ serveUrl, id: pick.composition, inputProps: {}, puppeteerInstance: browser }));
      }
      const composition = compositions.get(pick.composition)!;
      const frame = Math.min(pick.frame, composition.durationInFrames - 1);
      await renderStill({
        composition,
        serveUrl,
        output: path.join(outDir, `${pick.name}.png`),
        frame,
        puppeteerInstance: browser,
        scale,
      });
      console.log(`  ${pick.name} (${pick.composition} @ ${frame})`);
    }
  } finally {
    await browser?.close({ silent: true }).catch(() => undefined);
    fs.rmSync(bundleDir, { recursive: true, force: true });
    staged?.cleanup();
  }
  return outDir;
}
