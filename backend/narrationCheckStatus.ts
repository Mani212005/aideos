/**
 * File Description: Says whether the narration a package has now was compared with its script, so every place that shows a film's checks can show what was not checked.
 * Inputs and outputs: a package folder (narration.json, voiceover_words.json, voiceover.wav) -> checked, or not checked with a plain reason; null when the film has no narration.
 * Used by: backend/filmAcceptance/store.ts, backend/designCheck/designCheck.ts, backend/review/review.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { namesToCheckText, type PronunciationCheckReport } from "./narrationPronunciation";

export interface NarrationCheckStatus {
  checked: boolean;
  /** What was compared, or what was not and why, in plain sentences. */
  detail: string;
  /** Listed names that were heard as something else, with the moment to listen to; absent when there are none. */
  listenTo?: string;
}

// Reads a JSON file of the package, or null when it is missing or unreadable.
function read(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Whether the package's narration was compared with its script, line by line. */
export function narrationCheckStatus(pkgDir: string): NarrationCheckStatus | null {
  if (!fs.existsSync(path.join(pkgDir, "voiceover.wav"))) return null;
  const not = (why: string): NarrationCheckStatus => ({ checked: false, detail: `${why} Listen for missing, cut-off and repeated lines yourself.` });
  const recorded = read(path.join(pkgDir, "narration.json"));
  if (!recorded) return not("This voice was not made from the script here, so it was not compared with it.");
  // A Booth take or an edit replaces the voice and its word times but not narration.json.
  const now = read(path.join(pkgDir, "voiceover_words.json"));
  if (now && Array.isArray(recorded.words) && JSON.stringify(now.words) !== JSON.stringify(recorded.words)) {
    return not("The voice was changed after it was checked.");
  }
  const check = recorded.pronunciationCheck as PronunciationCheckReport | undefined;
  if (check?.status === "disabled") return not("The speech check was turned off when this voice was made.");
  if (!check?.lines) return not(check?.reason ? `Not compared with the script: ${check.reason}.` : "This voice was made before lines were compared with the script.");
  const listenTo = check.lines.namesToCheck.length > 0 ? { listenTo: `${namesToCheckText(check.lines.namesToCheck)}.` } : {};
  if (check.lines.notJudged.length > 0) {
    const lines = check.lines.notJudged.map(({ line, reason }) => `line ${line} (${reason})`).join(", ");
    return { ...not(`Speech recognition here only judges English. Not checked: ${lines}.`), ...listenTo };
  }
  return { checked: true, detail: `All ${check.lines.checked} lines were compared with the script.`, ...listenTo };
}
