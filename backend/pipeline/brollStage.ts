/**
 * File Description: The B-roll stage of runProduction: builds footage prompts and requests, checks
 * whether cached clips on disk can be reused, submits jobs to the configured video engine, and
 * probes the resulting clips.
 * Inputs and outputs: plain B-roll stage inputs (slug, pkgDir, wantsBroll, footageRequests, engineName, progress callback) -> rendered BrollClip list.
 * Used by: backend/pipeline/run.ts, backend/pipeline/pipeline.test.ts.
 */

import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { createEngine } from "../engine";
import { footageRequestFor, type FootageRequest } from "./design";
import { readFilm } from "./filmStore";
import { describeVideo } from "./render";
import type { BrollClip } from "./types";

/** Inputs to resolve which shots need B-roll footage on a fresh or resumed run. */
export interface FootageRequestsInput {
  slug: string;
  wantsBroll: boolean;
  designFootage: FootageRequest[];
  maxFootageSec: number;
}

/** Inputs to check whether saved B-roll clips on disk satisfy the current run. */
export interface CachedBrollInput {
  wantsBroll: boolean;
  footageRequests: FootageRequest[];
  savedClips: BrollClip[];
}

/** Inputs for rendering the B-roll stage clips. */
export interface RenderBrollInput {
  slug: string;
  pkgDir: string;
  wantsBroll: boolean;
  footageRequests: FootageRequest[];
  engineName: string;
  onProgress: (message: string, progress?: number) => void;
}

/**
 * Expands a screenplay's visual direction into a self-contained text-to-video prompt.
 *
 * The generator sees only this string, so it has to carry the whole look: the design language's
 * dark canvas and single indigo accent, real camera motion, and an explicit ban on the text and
 * logos diffusion models like to hallucinate into a frame that already has typography over it.
 */
export function buildFootagePrompt(direction: string): string {
  const subject = direction.replace(/\b(b-?roll|footage|live action|generated video|cinematic plate)\b[:,]?\s*/gi, "").trim();
  return (
    `${subject}. Cinematic macro photography, slow deliberate camera movement, ` +
    "near-black background, deep indigo and violet key light, thin volumetric haze, " +
    "shallow depth of field, high contrast, photoreal, no text, no logos, no captions, no watermark"
  );
}

/** Negative prompt paired with every footage job. */
const FOOTAGE_NEGATIVE =
  "text, letters, words, captions, subtitles, watermark, logo, ui, interface, distorted faces, " +
  "extra limbs, low quality, blurry, oversaturated, flicker";

/** Drives one B-roll job to completion on the configured engine and fetches the clip. */
async function renderOneClip(
  engineName: string,
  request: FootageRequest,
  destPath: string,
  emit: (message: string, progress?: number) => void,
): Promise<void> {
  const engine = createEngine(engineName);
  const spec = {
    prompt: buildFootagePrompt(request.prompt),
    negativePrompt: FOOTAGE_NEGATIVE,
    seconds: request.seconds,
  };

  const handle = await engine.submit(spec);
  emit(`${request.shotId}: job ${handle.jobId} submitted`, 0);

  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, 15000));
      const status = await engine.status(handle.jobId);
      if (status.state === "failed") throw new Error(status.error || `b-roll job for ${request.shotId} failed`);
      emit(`${request.shotId}: ${status.state}`, status.progress);
      if (status.state === "done") break;
    }
    await engine.fetchOutput(handle.jobId, destPath);
  } finally {
    // Be a good citizen on a shared box: never leave a tmux session behind.
    await engine.cancel(handle.jobId).catch((error) => {
      console.warn(`Could not release B-roll job ${handle.jobId}`, error);
    });
  }
}

/**
 * Rebuilds footage requests from the film on disk when the design stage was cached, using the same
 * budget and headroom as design so assemble never drops a resumed clip.
 */
export function resolveFootageRequests(input: FootageRequestsInput): FootageRequest[] {
  const { slug, wantsBroll, designFootage, maxFootageSec } = input;
  if (!wantsBroll) return [];
  if (designFootage.length > 0) return designFootage;
  return readFilm(slug)?.shots
    .filter((s) => s.needsFootage)
    .map((s) => footageRequestFor(s.id, s.visualDirection ?? s.scriptText ?? "", s.dur, maxFootageSec)) ?? [];
}

/** Returns cached B-roll clips when no footage is needed or every previously saved clip is still on disk. */
export function checkCachedBroll(input: CachedBrollInput): BrollClip[] | null {
  const { wantsBroll, footageRequests, savedClips } = input;
  if (!wantsBroll || footageRequests.length === 0) return [];
  return savedClips.length > 0 && savedClips.every((c) => fs.existsSync(c.path)) ? savedClips : null;
}

/** Runs the B-roll stage: skips when no footage is requested, otherwise renders or reuses each clip and probes it. */
export async function renderBrollClips(input: RenderBrollInput): Promise<BrollClip[]> {
  const { slug, pkgDir, wantsBroll, footageRequests, engineName, onProgress } = input;
  if (!wantsBroll || footageRequests.length === 0) {
    onProgress("no footage requested");
    return [];
  }
  const footageDir = path.join(pkgDir, "footage");
  await fsp.mkdir(footageDir, { recursive: true });

  const clips: BrollClip[] = [];
  for (const [index, job] of footageRequests.entries()) {
    const dest = path.join(footageDir, `${job.shotId}.mp4`);
    if (fs.existsSync(dest)) {
      onProgress(`${job.shotId}: reusing the clip already on disk`);
    } else {
      onProgress(`rendering clip ${index + 1}/${footageRequests.length} for ${job.shotId}`,
        index / footageRequests.length);
      await renderOneClip(engineName, job, dest, (message, progress) =>
        onProgress(message, (index + (progress ?? 0)) / footageRequests.length));
    }
    const probe = describeVideo("long", dest);
    clips.push({
      shotId: job.shotId,
      prompt: job.prompt,
      path: dest,
      // public/videos is a symlink to videos/, so this is what staticFile() resolves.
      staticPath: `videos/${slug}/footage/${job.shotId}.mp4`,
      durationSec: probe.durationSec,
      width: probe.width,
      height: probe.height,
    });
  }
  return clips;
}
