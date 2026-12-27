/**
 * File Description: Reads the narration a package already carries (voiceover.wav, captions.vtt,
 * voiceover_words.json and narration.json) and says whether it is complete and still spoken from the
 * package's script, so the narrate stage can resume it as is instead of synthesizing it again. It also says
 * which lines of the script are heard in the film as it is.
 * Inputs and outputs: package directory and script text -> the stored ProduceAudioResult, or null; package directory and lines -> true for each line in the voice of the film.
 * Used by: backend/pipeline/run.ts (narrate stage), backend/spokenLine.ts, backend/server/routes/scripts.ts (the Words lens).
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

/** Where a sentence ends, also before a closing quote or bracket. */
const SENTENCE_END = /[.?!\u2026]["'\u201d\u2019)\]]*$/;
/** A silence between two words this long separates two lines, also when the first has no full stop. */
const LINE_GAP_SEC = 0.2;

/** Text as it compares between a script and its timings: letters and digits only. */
function lettersOf(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");
}

/** What the timings of the voice say: all letters in a row, and the places in them where a line may begin or end. */
function timedSpeech(pkgDir: string): { letters: string; breaks: Set<number> } {
  const { words = [] } = JSON.parse(fs.readFileSync(path.join(pkgDir, "voiceover_words.json"), "utf8")) as { words?: Array<{ word: string; punctuated_word?: string; start: number; end: number }> };
  let letters = "";
  const breaks = new Set([0]);
  words.forEach(({ word, punctuated_word: shown = word, end }, index) => {
    letters += lettersOf(shown);
    const next = words[index + 1];
    if (!next || SENTENCE_END.test(shown) || next.start - end >= LINE_GAP_SEC) breaks.add(letters.length);
  });
  return { letters, breaks };
}

/** True when the timed speech has these words as a line of their own, not as a part of another one. */
function saysLine({ letters, breaks }: { letters: string; breaks: Set<number> }, line: string): boolean {
  const wanted = lettersOf(line);
  if (!wanted) return false;
  for (let at = letters.indexOf(wanted); at >= 0; at = letters.indexOf(wanted, at + 1)) {
    if (breaks.has(at) && breaks.has(at + wanted.length)) return true;
  }
  return false;
}

/**
 * For each script line, whether the film's present voice says it, whichever voice that is. narration.json tells it, and so do the
 * word timings, which are all that a film voiced in the Studio with a built-in voice has. All false when the package has neither.
 */
export function heardLines(pkgDir: string, lines: string[]): boolean[] {
  if (!fs.existsSync(path.join(pkgDir, "voiceover.wav"))) return lines.map(() => false);
  let recorded = new Set<string>();
  try {
    const { segments } = JSON.parse(fs.readFileSync(path.join(pkgDir, "narration.json"), "utf8")) as { segments?: Array<{ text: string }> };
    recorded = new Set((segments ?? []).map((segment) => spokenText([segment.text])));
  } catch {
    // No narration record, or one half written.
  }
  let speech = { letters: "", breaks: new Set<number>() };
  try {
    speech = timedSpeech(pkgDir);
  } catch {
    // No word timings, or half written ones.
  }
  return lines.map((line) => {
    const text = spokenText([stripSpokenMarkup(line)]);
    return recorded.has(text) || saysLine(speech, text);
  });
}
