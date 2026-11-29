/**
 * File Description: CLI entry point for rendering the currently active film in Long (16:9) or Reel (9:16) format to videos/<slug>/renders/. The native renderer draws the film when it can and Remotion renders it otherwise, saying why; `--renderer remotion` (or AIDEOS_RENDERER=remotion) keeps it on Remotion and `--renderer native` requires native. `--props='{"showRail":false}'` drops the chapter rail in either renderer.
 * Inputs and outputs: format argument, an optional `--renderer auto|remotion|native` and Remotion flags (whose `--props` `showRail` both renderers honour) -> rendered MP4 video under videos/<slug>/renders/.
 * Used by: package.json (npm run render, npm run render:reel), bin/aideos.
 */

import { REPO_ROOT as repositoryRoot } from "../backend/paths";

import path from "node:path";
import { ensureGenerated } from "../backend/pipeline/generatedFiles";
import { resolvePackageDir } from "../backend/videoPackageLoader";
import { readFilm } from "../backend/pipeline/filmStore";
import { writeDescriptionCredits } from "../backend/masterAudio";
import { reelForRender } from "../backend/reelCut/store";
import { createRenderJob } from "../backend/renderJob";
import { createRemotionRenderer } from "../backend/remotionRenderer";
import { createNativeRenderer } from "../backend/nativeRenderer";
import { createSelectedRenderer, requestedRenderer, requestedShowRail } from "../backend/rendererSelection";

const REPO_ROOT = repositoryRoot;

// Resolves the active package and executes the shared job with the legacy manual command options.
async function main(): Promise<void> {
  const format = (process.argv[2] || "Long").toLowerCase() === "reel" ? "reel" : "long";
  const { activeFilm } = ensureGenerated();
  if (!activeFilm) throw new Error("No active film found. Ensure a video package exists in videos/ or examples/.");
  const film = format === "reel" ? reelForRender(activeFilm) : readFilm(activeFilm);
  if (!film) throw new Error(`No film found for "${activeFilm}"`);
  const rendersDir = path.join(resolvePackageDir(activeFilm), "renders");
  const outPath = path.join(rendersDir, `${format}.mp4`);
  const requested = requestedRenderer(process.argv.slice(3));
  // Remotion reads `--props` itself; the native renderer gets the same `showRail` switch from it, so both drop the rail alike.
  const showRail = requestedShowRail(requested.rest);
  // The choice is made while the job prepares, so the native loader's own refusal falls back to Remotion visibly.
  const renderer = createSelectedRenderer({
    mode: requested.name,
    remotion: () => createRemotionRenderer({ caller: "manual", extraArgs: requested.rest }),
    native: () => createNativeRenderer({
      showRail,
      onLog: (message) => console.log(`[render] ${message}`),
      onReport: (r) => console.log(`[render] native: ${r.frames} frames in ${r.elapsedSec.toFixed(1)} s (${r.framesPerSecond.toFixed(1)} fps), encoder ${r.encoder}${r.fallbackReason ? ` (${r.fallbackReason})` : ""}`),
    }),
    onChoice: (choice, message) => {
      (choice.fallbackReason ? console.warn : console.log)(`[render] ${message}`);
      console.log(`[render] Rendering active film "${activeFilm}" (${format}, ${choice.name}) to ${path.relative(REPO_ROOT, outPath)}...`);
    },
  });
  await createRenderJob({ film, format, outPath, profile: "final" }, renderer).run();
  writeDescriptionCredits(rendersDir, [film]);
  console.log(`[render] Render complete: ${outPath}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
