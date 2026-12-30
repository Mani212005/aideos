/**
 * File Description: Finds the channel handle a film's end card shows, from the private channel profiles outside Git.
 * Inputs and outputs: a film's slug or package folder -> its channel's handle, or an empty text when the end card shows none.
 * Used by: backend/nativeRenderer.ts (every render and preview), backend/reelCut/keptLook.ts (the reel's source fingerprint).
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { DELIVERY_CONFIG } from "../../src/dl/delivery";
import { environment } from "../env";
import { resolvePackageDir } from "../videoPackageLoader";
import { listChannelProfiles } from "./store";

/** Explicit handle override for isolated runs (such as release acceptance) so a film keeps its handle without copying private channel data. */
export const END_CARD_HANDLE_ENV = "AIDEOS_END_CARD_HANDLE";

/** Only the channel is read, so a finished film whose approval no longer fits today's recipes still renders. */
const approvedChannelSchema = z.object({ channel: z.string() });

// Reads the channel a film was proposed or approved on, or undefined for a film without an approval record.
function approvedChannel(packageDir: string): string | undefined {
  const file = path.join(packageDir, "approval.json");
  if (!fs.existsSync(file)) return undefined;
  return approvedChannelSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))).channel;
}

// A film on a channel shows that channel's handle. A film without one shows the handle of the only channel that has one:
// with several, nobody can know whose film it is. `endCard.handle` in aideos.config.json, when set, is for a film no channel answers for.
export function endCardHandleForDir(packageDir: string): string {
  const override = environment[END_CARD_HANDLE_ENV];
  if (override !== undefined) return override.trim();
  const slug = approvedChannel(packageDir);
  const profiles = listChannelProfiles();
  if (slug !== undefined) return profiles.find((profile) => profile.slug === slug)?.publishing.youtubeHandle ?? "";
  const handles = profiles.flatMap((profile) => profile.publishing.youtubeHandle ?? []);
  return handles.length === 1 ? handles[0] : DELIVERY_CONFIG.endCard.handle;
}

export function endCardHandle(filmId: string): string {
  return endCardHandleForDir(resolvePackageDir(filmId));
}
