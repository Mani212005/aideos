/**
 * File Description: Whether this Mac has room to draw a finished film, and the sentences the owner reads when it has not: before Start, and while the last check waits.
 * Inputs and outputs: a length in seconds and the folder the films lie in -> nothing, or how much is free and needed, in GB.
 * Used by: backend/server/routes/room.ts, backend/team/studioTeam.ts.
 */

import { freeDiskBytes, type StatFs } from "./farm/resources";
import { estimateOutputBytes } from "./nativeRenderer";
import { RENDER_RESERVE_BYTES } from "./renderProcess";
import { getVideosDir } from "./videoPackageLoader";

/** The length counted on before a film has one. */
const EXPECTED_SECONDS = 180;
const GB = 1024 ** 3;

/** What is free, what a film of this length needs, and how much is missing, in GB; null when there is room. */
function diskShortage(seconds = EXPECTED_SECONDS, statfs?: StatFs): { free: string; need: string; missing: string } | null {
  const free = freeDiskBytes(getVideosDir(), statfs);
  // Drawn as the renderer counts it, so this never says there is room where the drawing then refuses.
  const need = estimateOutputBytes(Math.ceil(seconds * 30), 30) + RENDER_RESERVE_BYTES;
  if (free >= need) return null;
  const missing = Math.max(0.1, Math.ceil(((need - free) / GB) * 10) / 10).toFixed(1);
  return {
    free: (Math.floor((free / GB) * 10) / 10).toFixed(1),
    need: (Math.ceil((need / GB) * 10) / 10).toFixed(1),
    missing,
  };
}

/** One plain sentence telling the owner how much space is missing for the final check and that their film is safe. */
export function missingSpaceSentence(missingGb?: string): string {
  return missingGb
    ? `Free about ${missingGb} GB on this Mac to run the final check; your film is safe.`
    : "Free some space on this Mac to run the final check; your film is safe.";
}

/** What the owner reads before Start. */
export function beforeStartSentence(statfs?: StatFs): string | null {
  const short = diskShortage(EXPECTED_SECONDS, statfs);
  return short && `This Mac has ${short.free} GB free and finishing a film needs about ${short.need} GB. Free some space; if you start now, the last check waits until there is room.`;
}

/** What stands with a film whose last check waits. */
export function lastCheckWaitsSentence(seconds: number | undefined, statfs?: StatFs): string | null {
  const short = diskShortage(seconds, statfs);
  return short && missingSpaceSentence(short.missing);
}
