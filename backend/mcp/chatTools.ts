/**
 * File Description: The tools the Studio's film chat adds for its agent: see the pictures of the message, offer other words for a spoken line, and put a question with ready answers to the owner. Together with the tools that work on a film they are everything a chat agent has, for one film only.
 * Inputs and outputs: MCP tool calls naming the film -> pictures, a stored offer or a stored question.
 * Used by: backend/agentRun/mcpRoute.ts.
 */

import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DesignBuildStatus } from "../designSpec/build";
import { currentMessage, noteCarriedOut, offerChoices, offerSpokenLine, watchFilm } from "../studioChat/chat";
import { planSpokenLine } from "../spokenLine";
import { picturePath, pictureType } from "../studioChat/store";
import { MAX_COMMENTS_SENT } from "../studioChat/types";
import { registerDesignTools } from "./designTools";
import { registerEditTools } from "./editTools";
import { afterFailedBuild, type Content, guarded, MAX_FIND_BYTES, registerFilmFileTools, reply } from "./filmFileTools";
import { registerTakeTools } from "./takeTools";

/** The arguments by which a tool can name the film it works on. */
export const FILM_ARGUMENTS = ["filmId", "slug", "film"] as const;

type ToolRun = (args: Record<string, unknown>, extra: unknown) => Promise<ReturnType<typeof reply>> | ReturnType<typeof reply>;

// Holds every tool of a server to one film. A tool that does not say by a known argument which film it works on cannot be held to it, so it is refused when the server is built.
function holdToFilm(server: McpServer, film: string, lastBuild: () => DesignBuildStatus | undefined): void {
  const register = server.registerTool.bind(server) as (name: string, config: { inputSchema?: object }, run: ToolRun) => unknown;
  server.registerTool = ((name: string, config: { inputSchema?: object }, run: ToolRun) => {
    const names = FILM_ARGUMENTS.filter((argument) => argument in (config.inputSchema ?? {}));
    if (names.length === 0) throw new Error(`the chat tool ${name} does not say which film it works on (${FILM_ARGUMENTS.join(", ")})`);
    return register(name, config, async (args, extra) => {
      const other = names.find((argument) => args[argument] !== film);
      if (other) return reply(`This chat is about the film "${film}" and may not touch "${String(args[other])}".`, true);
      watchFilm(film, "before");
      let failed = true;
      let takenBack = false;
      let out: ReturnType<typeof reply>;
      try {
        out = await run(args, extra);
        failed = out.isError === true;
      } finally {
        // At once, before a save of the owner can come in between: the film as it is now is the agent's own work.
        takenBack = watchFilm(film, "after", { tool: name, failed });
      }
      if (name !== "aideos_design_build" || !failed) return out;
      return { ...out, content: [...out.content, ...afterFailedBuild(film, lastBuild(), takenBack).map((line) => ({ type: "text" as const, text: line }))] };
    });
  }) as McpServer["registerTool"];
}

/** Builds the server of one film's chat; none of its tools works on another film. */
export function createChatMcpServer(film: string, options: { handoverDirs?: readonly string[] } = {}): McpServer {
  const server = new McpServer({ name: "aideos", version: "1.0.0" }, { instructions: "The tools of the AIDeos Studio for the film its owner is looking at." });
  let lastBuild: DesignBuildStatus | undefined;
  holdToFilm(server, film, () => lastBuild);
  // Replies are capped, because some agents put a long one in a file they then may not read.
  registerDesignTools(server, { maxReadBytes: MAX_FIND_BYTES, onBuild: (status) => { lastBuild = status; } });
  registerEditTools(server);
  registerTakeTools(server, { handoverDirs: options.handoverDirs ?? [], picturesOnly: true });
  registerFilmFileTools(server);

  server.registerTool(
    "aideos_get_pictures",
    {
      title: "See the pictures of this message",
      description: "The pictures the owner sent with the message you are answering: first the film exactly as they saw it (a ring marks the spot they pointed at, a numbered pin the spot of a comment), then the reference pictures they added.",
      inputSchema: { filmId: z.string() },
    },
    ({ filmId }) => guarded(() => {
      const pictures = currentMessage(filmId)?.pictures ?? [];
      if (pictures.length === 0) return reply("There are no pictures with this message.");
      return reply(pictures.flatMap((picture): Content[] => {
        const file = picturePath(filmId, picture.file);
        if (!file) return [];
        return [{ type: "text", text: picture.comment !== undefined ? `The film as the owner saw it at comment ${picture.comment}:` : picture.kind === "moment" ? "The film as the owner sees it:" : "A reference picture from the owner:" }, { type: "image", data: fs.readFileSync(file).toString("base64"), mimeType: pictureType(file) }];
      }));
    }),
  );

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
      offerSpokenLine(filmId, plan);
      return reply(`The owner now sees the change of scene ${plan.scene} with a button. ${plan.needsRecording ? "Their own recording speaks this film, so they will record this one line themselves." : "Only this line is spoken again."} Nothing is changed yet. Ask them to read it and decide, and stop.`);
    }),
  );

  server.registerTool(
    "aideos_comments_done",
    {
      title: "Name the comments you carried out",
      description: "When the message carries comments on the film: the numbers of those you really carried out. The ones you leave out stay open for the owner.",
      inputSchema: { filmId: z.string(), numbers: z.array(z.number().int().min(1)).max(MAX_COMMENTS_SENT) },
    },
    ({ filmId, numbers }) => guarded(() => {
      noteCarriedOut(filmId, numbers);
      return reply("Noted. Now tell the owner in one sentence per comment what is different or why not.");
    }),
  );

  server.registerTool(
    "aideos_ask_owner",
    {
      title: "Ask the owner",
      description: "Offers the owner ready answers to the question you are about to ask; they appear as buttons under your message, and the owner can also write something else. Call it, then write the question itself as your last words and stop: their answer comes as the next message.",
      inputSchema: { filmId: z.string(), answers: z.array(z.string().min(1).max(400)).min(1).max(4).describe("Each answer in the owner's words, complete enough to act on") },
    },
    ({ filmId, answers }) => guarded(() => {
      offerChoices(filmId, answers);
      return reply("The answers are ready. Now write your question and stop.");
    }),
  );

  return server;
}
