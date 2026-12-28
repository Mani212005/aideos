/**
 * File Description: Renders a film package to videos/<slug>/renders/<format>.mp4 with the review profile, so
 * `aideos all-check` can measure the current cut of a film. The native renderer draws it (hardware encode
 * where the machine has one); a film it cannot draw fails with the reason.
 * Inputs and outputs: video slug, aspect ratio and a log sink -> rendered MP4 video under videos/<slug>/renders/, and one line naming the film being drawn.
 * Used by: backend/allCheck/round.ts, backend/filmCheck/worker.ts.
 */

import path from "node:path";
import { writeDescriptionCredits } from "../masterAudio";
import { readFilm } from "../pipeline/filmStore";
import { resolvePackageDir } from "../videoPackageLoader";
import { reelForRender } from "../reelCut/store";
import { createRenderJob } from "../renderJob";
import { createNativeRenderer } from "../nativeRenderer";

// Renders the video for a given slug with the review profile through the native renderer. A draft goes to a place of its own, so it never stands where a video of the owner does.
export async function renderVideoForSlug(
  slug: string,
  format: "long" | "reel" = "long",
  onLog: (message: string) => void = (message) => console.error(`[review render] ${message}`),
  draft?: { outPath: string; onOutput: (text: string) => void; onJob: (job: ReturnType<typeof createRenderJob>) => void },
): Promise<string> {
  const film = format === "reel" ? reelForRender(slug) : readFilm(slug);
  const pkgDir = resolvePackageDir(slug);
  const rendersDir = path.join(pkgDir, "renders");
  const outPath = draft?.outPath ?? path.join(rendersDir, `${format}.mp4`);
  if (!film) throw new Error(`No film found for "${slug}"`);
  onLog(`${format}: native renderer draws "${film.id}"`);
  const job = createRenderJob({ film, format, outPath, profile: "review" }, createNativeRenderer(), draft && { onOutput: draft.onOutput });
  draft?.onJob(job);
  await job.run();
  if (!draft) writeDescriptionCredits(rendersDir, [film]);
  return outPath;
}
