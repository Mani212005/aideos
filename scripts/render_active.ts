/**
 * File Description: CLI entry point for rendering the currently active film in Long (16:9) or Reel (9:16) format to videos/<slug>/renders/ through the native renderer; a film it cannot draw fails with the reason. `--props='{"showRail":false}'` (inline JSON or a path to a JSON file) draws the film without the chapter rail; any other argument is refused.
 * Inputs and outputs: format argument and an optional `--props` value -> rendered MP4 video under videos/<slug>/renders/.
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
import { createNativeRenderer } from "../backend/nativeRenderer";
import { requestedShowRail } from "../backend/renderArgs";

const REPO_ROOT = repositoryRoot;

// Refuses any argument other than `--props` and its value, so a mistyped or retired flag is never silently ignored.
function assertOnlyProps(argv: string[]): void {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--props") i++;
    else if (!arg.startsWith("--props=")) throw new Error(`Unknown render argument "${arg}": only --props (for example --props='{"showRail":false}') is accepted`);
  }
}

// Resolves the active package and renders it natively in the requested format.
async function main(): Promise<void> {
  const format = (process.argv[2] || "Long").toLowerCase() === "reel" ? "reel" : "long";
  const options = process.argv.slice(3);
  assertOnlyProps(options);
  const showRail = requestedShowRail(options);
  const { activeFilm } = ensureGenerated();
  if (!activeFilm) throw new Error("No active film found. Ensure a video package exists in videos/ or examples/.");
  const film = format === "reel" ? reelForRender(activeFilm) : readFilm(activeFilm);
  if (!film) throw new Error(`No film found for "${activeFilm}"`);
  const rendersDir = path.join(resolvePackageDir(activeFilm), "renders");
  const outPath = path.join(rendersDir, `${format}.mp4`);
  const renderer = createNativeRenderer({
    showRail,
    onLog: (message) => console.log(`[render] ${message}`),
    onReport: (r) => console.log(`[render] native: ${r.frames} frames in ${r.elapsedSec.toFixed(1)} s (${r.framesPerSecond.toFixed(1)} fps), encoder ${r.encoder}${r.fallbackReason ? ` (${r.fallbackReason})` : ""}`),
  });
  console.log(`[render] Rendering active film "${activeFilm}" (${format}, native) to ${path.relative(REPO_ROOT, outPath)}...`);
  await createRenderJob({ film, format, outPath, profile: "final" }, renderer).run();
  writeDescriptionCredits(rendersDir, [film]);
  console.log(`[render] Render complete: ${outPath}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
