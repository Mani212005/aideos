/**
 * File Description: What the owner's yes to a script means at this moment: which words it belongs to, and what is missing before the team may go on. The team never makes a voice; the owner reads the words and starts it, or records it.
 * Inputs and outputs: a film -> the mark of its script, whether the voice says it, and what the owner does first.
 * Used by: backend/team/teamRunner.ts.
 */

import crypto from "node:crypto";
import { readScriptText } from "../narrationLog";
import { linesToRecord, ownVoiceState } from "../ownVoice";
import { packageDir, readPackageFilm } from "../pipeline/filmStore";
import { hasVoice, speaksScript } from "../spokenLine";
import { scriptLines } from "../storyScript";
import type { ScriptStop } from "./types";

/** What the owner is asked, by what has to come before the yes. */
const QUESTION: Record<ScriptStop["needs"], string> = {
  voice: "The script is ready. Read it, and make the voice when you like the words; then the team goes on. Or say what should change.",
  recording: "The script is ready. Your own voice speaks this film, so please record these lines; then the team goes on. Or say what should change.",
  nothing: "The script is ready. Shall the team go on with it, or what should change?",
};
const OFFERED = "New words wait in the chat, each with its own button. When you have decided, shall the team go on, or what should change?";

/** Looks how the script of a film stands now. */
export function scriptStop(filmId: string): ScriptStop {
  const pkgDir = packageDir(filmId), film = readPackageFilm(filmId), script = readScriptText(pkgDir);
  const rev = crypto.createHash("sha256").update(script).digest("hex").slice(0, 16);
  // Drawn scenes, and not the plain ones AIDeos lays out from a script by itself.
  const hasDesign = Boolean(film?.scene || (film?.design && film.design.source !== "templates"));
  // Without a film there is only an idea, and a film that asked for no voice waits for none.
  if (!film || film.production?.voice === "off") return { rev, needs: "nothing", hasDesign, spoken: false };
  const spoken = hasVoice(filmId) && speaksScript(filmId);
  if (ownVoiceState(pkgDir) || film.production?.narrator === "owner") {
    const lines = linesToRecord(pkgDir, scriptLines(script)).map(({ text }) => text);
    return { rev, needs: spoken && lines.length === 0 ? "nothing" : "recording", hasDesign, spoken, ...(lines.length ? { lines } : {}) };
  }
  return { rev, needs: spoken ? "nothing" : "voice", hasDesign, spoken };
}

/** The question that belongs to it. */
export function scriptQuestion({ needs, spoken }: ScriptStop): string {
  return needs === "nothing" && spoken ? OFFERED : QUESTION[needs];
}

/** Why the owner's yes cannot count, in a sentence, or null when it does. `asked` is what the owner was shown, `read` the mark of the words they said yes to. */
export function refuseYes(asked: ScriptStop, now: ScriptStop, read: string | undefined): string | null {
  // In a film that is spoken already, only the owner's own buttons change the words.
  const ownDecision = asked.needs === "nothing" && asked.spoken && now.spoken;
  if (read !== now.rev && !ownDecision) return "The words changed since you read them. Please read them again.";
  if (now.needs === "voice") return "This film has no voice for these words yet. Make the voice first, then the team goes on.";
  if (now.needs === "recording") return "Your recording does not say all of these words yet. Record the lines first, then the team goes on.";
  return null;
}
