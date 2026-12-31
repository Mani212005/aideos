/**
 * File Description: The rules for new words of a film or its Short: which of the two can still take them, and what may stand in the narration. No voice is made here.
 * Inputs and outputs: a film id, which script and a text -> the script as it would be stored with its spoken lines, or the sentence that says why not.
 * Used by: backend/mcp/wordTools.ts, backend/studioChat/chat.ts.
 */

import { readScriptText } from "./narrationLog";
import { packageDir } from "./pipeline/filmStore";
import { findSpokenNotes, parseClaudeScript, plainTextToTaggedScript } from "./scriptIntake";
import { shortScriptNow } from "./shortScript";
import { hasShortVoice, hasVoice } from "./spokenLine";
import { oneLine, scriptLines } from "./storyScript";
import type { ScriptPart } from "./studioChat/types";

/** A line of an assistant talking about the script, which nobody means to hear in the film. */
const CHATTER = /^(((sure|okay|ok|certainly|of course)[,!.]?\s+)?(here(['\u2019]s| is| are)|below is)\s+(the|your|a|my)\s+((revised|updated|new|short|full|final|draft)\s+)*(script|short|version|draft)(\s+for\s+(you|the short|the film))?\s*[:.!]?|(let me know (if|what) (you|this)|would you like (me to|any))\b.*)$/i;

/** Collects any stage directions, camera cues or non-spoken labels placed inside [NARRATION] beats. */
function narrationNotesIn(script: string): string[] {
  const segments = parseClaudeScript(script);
  const rawBeats = segments.flatMap((seg) => seg.beats.filter((beat) => beat.type === "narration").map((beat) => beat.text));
  return rawBeats.flatMap((text) => findSpokenNotes(text));
}

/** The words a script holds now, or why it takes no others: its voice already says them, or they come from its pictures. */
export function openWords(filmId: string, part: ScriptPart): { now: string } | { closed: string } {
  if (part === "full") {
    if (hasVoice(filmId)) return { closed: "this film has a voice already, and its words change only together with it. Offer the new words line by line with aideos_change_spoken_line." };
    return { now: readScriptText(packageDir(filmId)) };
  }
  if (hasShortVoice(filmId)) return { closed: "the Short has a voice already, and its words change only together with it." };
  const { script, from } = shortScriptNow(packageDir(filmId), filmId);
  if (from === "cut" || from === "scenes") return { closed: "this Short takes its words from its pictures. They are changed on the Script page." };
  return { now: script };
}

/** A text as the script would store it, or why it cannot be a script. */
export function newScript(content: string): { script: string; lines: string[] } | { refused: string } {
  const script = plainTextToTaggedScript(content), lines = scriptLines(script);
  if (lines.length === 0) return { refused: "the script has no spoken words. Put them under [NARRATION]." };
  const leakedNotes = narrationNotesIn(script);
  if (leakedNotes.length > 0) return { refused: `[NARRATION] contains notes or stage cues (${leakedNotes.slice(0, 3).join(", ")}). Put visual, sound, camera and delivery notes in [VISUAL] or [ON SCREEN] beside the paragraph, never inside the spoken text.` };
  const chatter = lines.map(oneLine).find((line) => CHATTER.test(line));
  if (chatter) return { refused: `"${chatter}" is talk to the owner, not words of the film. Send only what the voice says.` };
  return { script, lines };
}
