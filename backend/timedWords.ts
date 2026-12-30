/**
 * File Description: Reads the measured words of a narration from a voiceover_words.json file; a file that is not there gives no words.
 * Inputs and outputs: the path of a voiceover_words.json -> its words as TimedWord[] (empty when the file is missing or holds none). A file that is not valid JSON throws.
 * Used by: backend/designSpec/build.ts, backend/designSpec/designer.ts, backend/designCheck/designCheck.ts, backend/reelCut/build.ts, backend/beatTiming/apply.ts.
 */

import fs from "node:fs";
import type { TimedWord } from "./pcm";

/** The words a voiceover_words.json holds, or none when the file does not exist. */
export function readTimedWords(file: string): TimedWord[] {
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { words?: TimedWord[] }).words ?? [] : [];
}
