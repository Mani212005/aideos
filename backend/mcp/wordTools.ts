/**
 * File Description: The tools for the words of a film. A film nobody has spoken yet takes a whole new script; a film with a voice takes only offers, one line at a time, that its owner decides about with a button. No tool here makes a voice.
 * Inputs and outputs: MCP tool calls naming the film -> a new script.md, or the plan of one changed line handed to whoever shows it to the owner.
 * Used by: backend/mcp/chatTools.ts, backend/team/jobTools.ts.
 */

import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readScriptText, writeScriptWithLog } from "../narrationLog";
import { changeFilm } from "../pipeline/filmStore";
import { plainTextToTaggedScript } from "../scriptIntake";
import { hasVoice, planSpokenLine } from "../spokenLine";
import { scriptLines } from "../storyScript";
import type { SpokenLinePlan } from "../studioChat/types";
import { MAX_WRITE_BYTES, resolveFilmFile } from "./designTools";
import { guarded, reply } from "./filmFileTools";

/** The file with the words of a film. */
export const SCRIPT = "script.md";

/** Lets an agent write the words of a film without a voice. `lastRead` gives the script as this agent last saw it: when the owner changed it since, nothing is written. */
export function registerScriptTool(server: McpServer, lastRead: () => string | undefined): void {
  server.registerTool(
    "aideos_write_script",
    {
      title: "Write the script",
      description: "Writes the whole script (script.md) of a film that has no voice yet. Read script.md first and keep its form: [NARRATION] holds the spoken words, [VISUAL] and [ON SCREEN] what is seen. A heading line such as '## 0:00-0:12 - The guard' holds the title of its scene: correct one that is cut in the middle of a sentence or says too little, in at most 36 characters. `title` gives the film itself another name. It makes no voice: the owner reads the words first and starts the voice. In a film with a voice use aideos_change_spoken_line.",
      inputSchema: { filmId: z.string(), content: z.string().trim().min(1).max(MAX_WRITE_BYTES), title: z.string().trim().min(1).max(60).optional().describe("Another name for the film, only when the one it has reads badly") },
    },
    ({ filmId, content, title }) => guarded(async () => {
      const pkg = path.dirname(resolveFilmFile(filmId, SCRIPT, /^script\.md$/));
      if (hasVoice(filmId)) return reply("Nothing was written: this film has a voice already, and its words change only together with it. Offer the new words line by line with aideos_change_spoken_line.", true);
      const now = readScriptText(pkg), known = lastRead();
      if (known === undefined && now.trim()) return reply("Nothing was written: read script.md first, so nothing in it is lost.", true);
      if (known !== undefined && known !== now) return reply("Nothing was written: the owner changed the script since you read it. Read script.md again and keep what they wrote.", true);
      const script = plainTextToTaggedScript(content), lines = scriptLines(script);
      if (lines.length === 0) return reply("Nothing was written: the script has no spoken words. Put them under [NARRATION].", true);
      writeScriptWithLog(pkg, script, "agent");
      if (title) await changeFilm(filmId, (film) => (film.title === title ? film : { ...film, title }), { owner: false });
      return reply(`Written: ${lines.length} spoken ${lines.length === 1 ? "line" : "lines"}.${title ? ` The film is called "${title}" now.` : ""} The owner reads them before anybody makes the voice.`);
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
        newLine: z.string().min(1).max(2000).describe("The whole line as it should be said, in plain sentences"),
      },
    },
    ({ filmId, line, newLine }) => guarded(() => {
      const plan = planSpokenLine(filmId, line, newLine);
      offer(filmId, plan);
      return reply(`The owner now sees the change of scene ${plan.scene} with a button. ${plan.needsRecording ? "Their own recording speaks this film, so they will record this one line themselves." : "Only this line is spoken again."} Nothing is changed yet. Ask them to read it and decide, and stop.`);
    }),
  );
}
