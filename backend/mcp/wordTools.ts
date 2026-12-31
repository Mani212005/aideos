/**
 * File Description: The tools for the words of a film. A film nobody has spoken yet takes a whole new script; a film with a voice takes only offers, one line at a time, that its owner decides about with a button. No tool here makes a voice.
 * Inputs and outputs: MCP tool calls naming the film -> a new script.md, or the plan of one changed line handed to whoever shows it to the owner.
 * Used by: backend/mcp/chatTools.ts, backend/team/jobTools.ts.
 */

import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { hasOwnerSavedWords, writeScriptWithLog } from "../narrationLog";
import { changeFilm } from "../pipeline/filmStore";
import { newScript, openWords } from "../newWords";
import { findSpokenNotes } from "../scriptIntake";
import { planSpokenLine } from "../spokenLine";
import { oneLine, scriptLines } from "../storyScript";
import type { ScriptPart, SpokenLinePlan } from "../studioChat/types";
import { MAX_WRITE_BYTES, resolveFilmFile } from "./designTools";
import { guarded, reply } from "./reply";

/** The file with the words of a film. */
export const SCRIPT = "script.md";
/** The file with the Short's own words. */
export const SHORT_SCRIPT = "reel/script.md";

/** True when two sets of spoken lines say the exact same words in order. */
function sameSpokenLines(before: readonly string[], after: readonly string[]): boolean {
  return before.length === after.length && before.every((line, i) => oneLine(line) === oneLine(after[i]));
}

/** What the script tool asks of whoever holds it. */
export interface ScriptHooks {
  /** A script as this agent last saw it: when the owner changed it since, nothing is written. */
  lastRead(part: ScriptPart): string | undefined;
  /** True only after the owner answered a question in this job. */
  ownerApproved?: () => boolean;
  /** Told that the owner's own words were kept. */
  keptWords?: () => void;
  /** Lets the agent write the Short too, and makes it say which of the two it writes. */
  writesShort?: boolean;
}

const DESCRIPTION = "Writes script.md of a film that has no voice yet. Read script.md first and keep its form: [NARRATION] holds ONLY the words spoken aloud (never stage directions, camera cues, pause markers or notes), and [VISUAL] and [ON SCREEN] hold notes beside each paragraph. When script.md already holds the owner's own saved words, keep their [NARRATION] lines word for word unless you proposed a change with aideos_ask_owner and they said yes. A heading line such as '## 0:00-0:12 - The guard' holds the title of its scene (at most 36 characters). `title` gives the film itself another name. In a film with a voice use aideos_change_spoken_line.";
const SHORT_TOO = ` With part "short" it writes the Short's own script (${SHORT_SCRIPT}) instead, also when there is no Short yet and when only the full film has a voice. The same rules hold; read ${SHORT_SCRIPT} first when the Short has words already.`;
const PART = z.enum(["full", "short"]).describe('Which script: full is the wide film, short is the Short. When the owner is on the Short tab, "the script" means short.');

/** Lets an agent write the words of a film, or of its Short, that nobody has spoken yet. */
export function registerScriptTool(server: McpServer, { lastRead, ownerApproved, keptWords, writesShort }: ScriptHooks): void {
  const inputSchema = {
    filmId: z.string(),
    content: z.string().trim().min(1).max(MAX_WRITE_BYTES),
    title: z.string().trim().min(1).max(60).optional().describe("Another name for the film, only when the one it has reads badly"),
    ...(writesShort ? { part: PART } : {}),
  };
  server.registerTool(
    "aideos_write_script",
    { title: "Write the script", description: writesShort ? DESCRIPTION + SHORT_TOO : DESCRIPTION, inputSchema },
    (args) => guarded(async () => {
      const { filmId, content, title } = args, part: ScriptPart = (args as { part?: ScriptPart }).part ?? "full";
      const short = part === "short", file = short ? SHORT_SCRIPT : SCRIPT;
      const pkg = path.dirname(resolveFilmFile(filmId, SCRIPT, /^script\.md$/));
      const open = openWords(filmId, part);
      if ("closed" in open) return reply(`Nothing was written: ${open.closed}`, true);
      const now = open.now, known = lastRead(part);
      if (known === undefined && now.trim()) return reply(`Nothing was written: read ${file} first, so nothing in it is lost.`, true);
      if (known !== undefined && known !== now) return reply(`Nothing was written: the owner changed the script since you read it. Read ${file} again and keep what they wrote.`, true);
      const words = newScript(content);
      if ("refused" in words) return reply(`Nothing was written: ${words.refused}`, true);
      const { script, lines } = words;
      const wordsDir = short ? path.join(pkg, "reel") : pkg;
      if (hasOwnerSavedWords(wordsDir) && !sameSpokenLines(scriptLines(now), lines) && !ownerApproved?.()) {
        keptWords?.();
        return reply(`Nothing was written: ${file} holds the owner's own saved words. Keep their spoken [NARRATION] lines word for word and put visual or on-screen notes in [VISUAL] or [ON SCREEN] beside each paragraph. To change their spoken words, propose the exact change with aideos_ask_owner and wait for their yes first.`, true);
      }
      writeScriptWithLog(wordsDir, script, "agent");
      const renamed = title && !short ? title : undefined;
      if (renamed) await changeFilm(filmId, (film) => (film.title === renamed ? film : { ...film, title: renamed }), { owner: false });
      const count = `${lines.length} spoken ${lines.length === 1 ? "line" : "lines"}`;
      const called = renamed ? ` The film is called "${renamed}" now.` : "";
      if (!writesShort) return reply(`Written: ${count}.${called} The owner reads them before anybody makes the voice.`);
      return reply(`Written: ${count} into ${short ? "the Short" : "the Full film's script"}.${called} The owner reads them on the Script page. Tell them in one sentence what you put where; do not repeat the script.`);
    }),
  );
}

/** Lets an agent show the owner a script without writing it. `offer` shows it with a button that puts in exactly these words. */
export function registerScriptOfferTool(server: McpServer, offer: (filmId: string, offered: { part: ScriptPart; script: string; lines: string[] }) => void): void {
  server.registerTool(
    "aideos_offer_script",
    {
      title: "Show a script with a button",
      description: "Shows the owner a whole script in the chat without writing it, with a button that puts in exactly these words. Use it when they ask to SEE a script or want it here only. The same form as aideos_write_script: [NARRATION] holds only the spoken words.",
      inputSchema: { filmId: z.string(), content: z.string().trim().min(1).max(MAX_WRITE_BYTES), part: PART },
    },
    ({ filmId, content, part }) => guarded(() => {
      const open = openWords(filmId, part);
      if ("closed" in open) return reply(`No button was shown: ${open.closed} Write the words in your answer instead.`, true);
      const words = newScript(content);
      if ("refused" in words) return reply(`Nothing was shown: ${words.refused}`, true);
      offer(filmId, { part, ...words });
      return reply("The owner now sees the words in the chat with a button. Nothing is written. Say in one sentence what you wrote, and do not repeat the words.");
    }),
  );
}

/** Lets an agent offer other words for one spoken line. `offer` shows the plan to the owner, who decides. */
export function registerSpokenLineTool(server: McpServer, offer: (filmId: string, plan: SpokenLinePlan) => void): void {
  server.registerTool(
    "aideos_change_spoken_line",
    {
      title: "Offer other words for a spoken line",
      description: "Prepares a change of one line the voice says. The owner sees the old and the new words and what else moves, and decides with a button; nothing is changed before that. The film's own computer voice then says only this line again. In a film with the owner's own recording the owner records only this line, and no computer voice takes over. Call it, then ask the owner in one sentence to read it and decide, and stop.",
      inputSchema: {
        filmId: z.string(),
        line: z.string().min(1).max(2000).describe("The whole line as the film says it now: the paragraph of script.md, word for word"),
        newLine: z.string().min(1).max(2000).describe("The whole line as it should be said, in plain sentences with no stage notes or cues"),
      },
    },
    ({ filmId, line, newLine }) => guarded(() => {
      const leakedNotes = findSpokenNotes(newLine);
      if (leakedNotes.length > 0) {
        return reply(`Nothing was offered: the proposed line contains notes or stage cues (${leakedNotes.slice(0, 3).join(", ")}). Put notes in [VISUAL] or [ON SCREEN], never inside the spoken text.`, true);
      }
      const plan = planSpokenLine(filmId, line, newLine);
      offer(filmId, plan);
      return reply(`The owner now sees the change of scene ${plan.scene} with a button. ${plan.needsRecording ? "Their own recording speaks this film, so they will record this one line themselves." : "Only this line is spoken again."} Nothing is changed yet. Ask them to read it and decide, and stop.`);
    }),
  );
}
