/**
 * File Description: Renders and delivers the active film in Long (16:9) or Reel (9:16) format. The showRail prop can hide the chapter rail.
 * Inputs and outputs: format argument and an optional `--props` value -> delivered MP4 and a receipt.
 * Used by: package.json (npm run render, npm run render:reel), bin/aideos.
 */

import path from "node:path";
import { ensureGenerated } from "../backend/pipeline/generatedFiles";
import { resolvePackageDir } from "../backend/videoPackageLoader";
import { readFilm } from "../backend/pipeline/filmStore";
import { writeDescriptionCredits } from "../backend/masterAudio";
import { reelForRender } from "../backend/reelCut/store";
import { createRenderJob } from "../backend/renderJob";
import { createNativeRenderer } from "../backend/nativeRenderer";
import { requestedShowRail } from "../backend/renderArgs";
import { resolveChannelDefaults } from "../backend/channels/store";

// Parses and validates render flags, allowing only --props and --channel so mistyped flags are never silently ignored.
function parseRenderOptions(argv: string[]): { channel?: string; propArgs: string[] } {
  let channel: string | undefined;
  const propArgs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--props") {
      if (i + 1 >= argv.length) throw new Error("Missing value after --props");
      propArgs.push(arg, argv[++i]);
    } else if (arg.startsWith("--props=")) {
      propArgs.push(arg);
    } else if (arg === "--channel") {
      if (i + 1 >= argv.length) throw new Error("Missing channel slug after --channel");
      channel = argv[++i];
    } else if (arg.startsWith("--channel=")) {
      channel = arg.slice("--channel=".length);
    } else {
      throw new Error(
        `Unknown render argument "${arg}": only --props (for example --props='{"showRail":false}') and --channel <slug> are accepted`,
      );
    }
  }
  return { channel, propArgs };
}

// Resolves the active package and renders it natively in the requested format.
async function main(): Promise<void> {
  const format = (process.argv[2] || "Long").toLowerCase() === "reel" ? "reel" : "long";
  const { channel, propArgs } = parseRenderOptions(process.argv.slice(3));
  const channelDefaults = channel ? resolveChannelDefaults(channel) : undefined;
  const showRail = requestedShowRail(propArgs);
  const { activeFilm } = ensureGenerated();
  if (!activeFilm) throw new Error("No active film found. Ensure a video package exists in videos/ or examples/.");
  const original = readFilm(activeFilm);
  if (!original) throw new Error(`No film found for "${activeFilm}"`);
  const film = format === "reel" ? reelForRender(activeFilm) : original;
  const rendersDir = path.join(resolvePackageDir(activeFilm), "renders");
  const outPath = path.join(rendersDir, `${format}.mp4`);
  const renderer = createNativeRenderer({
    showRail,
    onLog: (message) => console.log(`[render] ${message}`),
    onReport: (r) => console.log(`[render] native: ${r.frames} frames in ${r.elapsedSec.toFixed(1)} s (${r.framesPerSecond.toFixed(1)} fps), encoder ${r.encoder}${r.fallbackReason ? ` (${r.fallbackReason})` : ""}`),
  });
  if (channelDefaults) {
    console.log(
      `[render] Channel ${channelDefaults.profile.displayName} (${channelDefaults.profile.slug}): ` +
        `lens=${channelDefaults.profile.visual.defaultLens}, cadence=${channelDefaults.profile.visual.cadence}, ` +
        `darkroom=${channelDefaults.profile.visual.darkroomPreset}, allowSilencePauses=${channelDefaults.allowSilencePauses}`,
    );
  }
  console.log(`[render] Rendering ${JSON.stringify(original.title)} (${format}, native)...`);
  writeDescriptionCredits(rendersDir, [film]);
  const { output } = await createRenderJob({ film, format, outPath, profile: "final", delivery: { title: original.title } }, renderer).run();
  console.log(`[render] Delivered ${JSON.stringify(output.delivery)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
