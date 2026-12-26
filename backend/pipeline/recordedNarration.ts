/**
 * File Description: Reads the narration a package already carries (voiceover.wav, captions.vtt,
 * voiceover_words.json and narration.json) and says whether it is complete and still spoken from the
 * package's script, so the narrate stage can resume it as is instead of synthesizing it again. It also says
 * which lines of the script are heard in the film as it is.
 * Inputs and outputs: package directory and script text -> the stored ProduceAudioResult, or null; package directory and lines -> true for each line in the voice of the film.
 * Used by: backend/pipeline/run.ts (narrate stage), editor/vite.config.ts (the Words lens).
 */

import fs from "fs";
import path from "path";
import { stripSpokenMarkup } from "../../src/dl/spokenMarkup";
import { splitScriptIntoSegments, type ProduceAudioResult } from "../audio";
import { ownVoiceState } from "../ownVoice";

/** Files a finished narration leaves in its package; narration.json is written last. */
const NARRATION_FILES = ["narration.json", "voiceover.wav", "captions.vtt", "voiceover_words.json"];

/** Collapses whitespace so segment joins and script line breaks compare equal. */
function spokenText(parts: string[]): string {
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** Returns the package's stored narration when it is complete and matches the script, else null. */
export function readRecordedNarration(pkgDir: string, script: string): ProduceAudioResult | null {
  if (!NARRATION_FILES.every((file) => fs.existsSync(path.join(pkgDir, file)))) return null;
  // A recording attached without timings (narration.json still tells of the voice before it) is timed by the narrate stage.
  if (ownVoiceState(pkgDir)?.state === "untimed") return null;
  try {
    const cached = JSON.parse(fs.readFileSync(path.join(pkgDir, "narration.json"), "utf8")) as ProduceAudioResult;
    const words = JSON.parse(fs.readFileSync(path.join(pkgDir, "voiceover_words.json"), "utf8"));
    const complete = Array.isArray(cached.segments) && Array.isArray(cached.shotDurations) &&
      cached.segments.length === cached.shotDurations.length && cached.segments.length > 0 &&
      Array.isArray(words.words) && cached.totalAudioDuration > 0;
    if (!complete) return null;
    // Segments can be merged when one comes out too short, so compare the whole spoken text, not the count.
    const stored = spokenText(cached.segments.map((segment) => segment.text));
    return stored === spokenText(splitScriptIntoSegments(script)) ? cached : null;
  } catch {
    return null;
  }
}

/** For each script line, whether the film's present voice says it, whichever voice that is. All false when the package has no readable narration. */
export function heardLines(pkgDir: string, lines: string[]): boolean[] {
  let heard = new Set<string>();
  try {
    if (fs.existsSync(path.join(pkgDir, "voiceover.wav"))) {
      const { segments } = JSON.parse(fs.readFileSync(path.join(pkgDir, "narration.json"), "utf8")) as { segments?: Array<{ text: string }> };
      heard = new Set((segments ?? []).map((segment) => spokenText([segment.text])));
    }
  } catch {
    // A film voiced before narration.json existed, or one half written: nothing is known to be heard.
  }
  return lines.map((line) => heard.has(spokenText([stripSpokenMarkup(line)])));
}
