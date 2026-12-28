/**
 * File Description: Renders and delivers a named film (or the active film when no slug is given) in Long (16:9) or Reel (9:16) format, without changing the active film. The showRail prop can hide the chapter rail.
 * Inputs and outputs: format argument, optional film slug (`<slug>` or `--film <slug>`), optional `--channel` and `--props` -> delivered MP4 and a receipt.
 * Used by: package.json (npm run render, npm run render:reel), bin/aideos.
 */

import path from "node:path";
import { resolvePackageDir } from "../backend/videoPackageLoader";
import { writeDescriptionCredits } from "../backend/masterAudio";
import { reelForRender } from "../backend/reelCut/store";
import { createRenderJob } from "../backend/renderJob";
import { createNativeRenderer } from "../backend/nativeRenderer";
import { parseRenderOptions, requestedShowRail, resolveRenderTarget } from "../backend/renderArgs";
import { resolveChannelDefaults } from "../backend/channels/store";

// Resolves the requested (or active) package and renders it natively in the requested format.
async function main(): Promise<void> {
  const format = (process.argv[2] || "Long").toLowerCase() === "reel" ? "reel" : "long";
  const { film: requestedSlug, channel, propArgs } = parseRenderOptions(process.argv.slice(3));
  const channelDefaults = channel ? resolveChannelDefaults(channel) : undefined;
  const showRail = requestedShowRail(propArgs);
  const { slug, film: original } = resolveRenderTarget(requestedSlug);
  const film = format === "reel" ? reelForRender(slug) : original;
  const rendersDir = path.join(resolvePackageDir(slug), "renders");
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
  console.log(`[render] Rendering ${JSON.stringify(original.title)} (${slug}, ${format}, native)...`);
  writeDescriptionCredits(rendersDir, [film]);
  const { output } = await createRenderJob({ film, format, outPath, profile: "final", delivery: { title: original.title } }, renderer).run();
  console.log(`[render] Delivered ${JSON.stringify(output.delivery)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
