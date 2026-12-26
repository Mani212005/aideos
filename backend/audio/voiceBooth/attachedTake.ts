/**
 * File Description: Says whether a film's narration is what the owner recorded in the Voice Booth, so nothing replaces it by accident.
 * Inputs and outputs: a film package folder -> the id of the recorded take voiceover.wav came from, or undefined.
 * Used by: backend/preview/voiceBoothRoutes.ts (sameBytes), backend/pipeline/run.ts and backend/designCheck/designCheck.ts.
 */

import fs from "node:fs";
import path from "node:path";

// True when two files hold exactly the same bytes.
export function sameBytes(a: string, b: string): boolean {
  return fs.statSync(a).size === fs.statSync(b).size && fs.readFileSync(a).equals(fs.readFileSync(b));
}

// True for a take the owner spoke. The Booth can also clean the film's own computer narration, which is not a recording.
function isRecording(takeDir: string): boolean {
  const facts = path.join(takeDir, "take.json");
  return !fs.existsSync(facts) || (JSON.parse(fs.readFileSync(facts, "utf8")) as { source?: string }).source !== "film-narration";
}

// Finds the recording that is the film's narration right now.
export function attachedRecording(pkgDir: string): string | undefined {
  const narration = path.join(pkgDir, "voiceover.wav");
  const takes = path.join(pkgDir, "voice-booth", "takes");
  if (!fs.existsSync(narration) || !fs.existsSync(takes)) return undefined;
  return fs.readdirSync(takes).find((take) => {
    const master = path.join(takes, take, "master.wav");
    return fs.existsSync(master) && sameBytes(master, narration) && isRecording(path.join(takes, take));
  });
}
