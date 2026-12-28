/**
 * File Description: Resolves a package's Voice Booth takes folder and says whether its narration is what the owner recorded there, so nothing replaces it by accident.
 * Inputs and outputs: a film package folder (and optional path parts) -> the takes folder path, or the id of the recorded take voiceover.wav came from.
 * Used by: backend/audio.ts, backend/ownVoice.ts, backend/audio/voiceBooth/recordedTakes.ts, backend/preview/voiceBoothRoutes.ts, backend/pipeline/run.ts and backend/designCheck/designCheck.ts.
 */

import fs from "node:fs";
import path from "node:path";

// Path of a package's Voice Booth takes folder, or a path inside it.
export function voiceBoothTakesDir(pkgDir: string, ...parts: string[]): string {
  return path.join(pkgDir, "voice-booth", "takes", ...parts);
}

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
  const takes = voiceBoothTakesDir(pkgDir);
  if (!fs.existsSync(narration) || !fs.existsSync(takes)) return undefined;
  return fs.readdirSync(takes).find((take) => {
    const master = path.join(takes, take, "master.wav");
    return fs.existsSync(master) && sameBytes(master, narration) && isRecording(path.join(takes, take));
  });
}
