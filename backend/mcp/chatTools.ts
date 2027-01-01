/**
 * File Description: The tools the Studio's film chat adds for its agent: see the pictures of the message, write the script of a film nobody has spoken yet, offer other words for a spoken line, and put a question with ready answers to the owner. Together with the tools that work on a film they are everything a chat agent has, for one film only.
 * Inputs and outputs: MCP tool calls naming the film -> pictures, a stored offer or a stored question.
 * Used by: backend/agentRun/mcpRoute.ts.
 */

import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DesignBuildStatus } from "../designSpec/build";
import { copyScript, readScriptText } from "../narrationLog";
import { askedAbout, currentMessage, mayChangeOwnerWords, noteCarriedOut, noteClashes, noteKeptWords, noteScriptRead, noteScriptWritten, offerChoices, offerScript, offerSpokenLine, scriptRead, undoChatStep, watchFilm, wordsDir } from "../studioChat/chat";
import { picturePath, pictureType } from "../studioChat/store";
import { MAX_COMMENTS_SENT } from "../studioChat/types";
import { registerDesignTools } from "./designTools";
import { registerEditTools } from "./editTools";
import { afterFailedBuild, MAX_FIND_BYTES, registerFilmFileTools } from "./filmFileTools";
import { type Content, guarded, reply } from "./reply";
import { registerStoryboardTools } from "./storyboardTools";
import { registerTakeTools } from "./takeTools";
import { registerScriptOfferTool, registerScriptTool, registerSpokenLineTool, SCRIPT, SHORT_SCRIPT } from "./wordTools";
import { resolveStoryboardFormat } from "../team/storyboardStop";
import type { ScriptPart } from "../studioChat/types";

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
      // The script as it was before the call: a save of the owner in between is then noticed, and Undo has the words to put back.
      const reads: ScriptPart | undefined = name !== "aideos_read_file" ? undefined : args.path === SCRIPT ? "full" : args.path === SHORT_SCRIPT ? "short" : undefined;
      const writes: ScriptPart | undefined = name !== "aideos_write_script" ? undefined : args.part === "short" ? "short" : "full";
      const script = reads ? readScriptText(wordsDir(film, reads)) : undefined;
      const copy = writes ? copyScript(wordsDir(film, writes)) : undefined;
      let failed = true;
      let takenBack: boolean;
      let out: ReturnType<typeof reply>;
      try {
        out = await run(args, extra);
        failed = out.isError === true;
        if (!failed && reads && script !== undefined) noteScriptRead(film, reads, script);
        if (!failed && writes && copy) noteScriptWritten(film, writes, copy);
      } finally {
        // At once, before a save of the owner can come in between: the film as it is now is the agent's own work.
        takenBack = watchFilm(film, "after", { tool: name, failed });
      }
      if (name !== "aideos_design_build" || !failed) return out;
      return { ...out, content: [...out.content, ...afterFailedBuild(film, lastBuild(), takenBack, true).map((line) => ({ type: "text" as const, text: line }))] };
    });
  }) as McpServer["registerTool"];
}

/** Builds the server of one film's chat; none of its tools works on another film. */
export function createChatMcpServer(film: string, options: { handoverDirs?: readonly string[] } = {}): McpServer {
  const server = new McpServer({ name: "aideos", version: "1.0.0" }, { instructions: "The tools of the AIDeos Studio for the film its owner is looking at." });
  let lastBuild: DesignBuildStatus | undefined;
  holdToFilm(server, film, () => lastBuild);
  // Replies are capped, because some agents put a long one in a file they then may not read.
  registerDesignTools(server, {
    maxReadBytes: MAX_FIND_BYTES,
    onBuild: (status) => { lastBuild = status; noteClashes(film, (status.clashes ?? []).map(({ part }) => part)); },
    askedAbout: () => askedAbout(film),
    storyboardFormat: () => {
      const msg = currentMessage(film);
      return resolveStoryboardFormat(film, msg?.moment?.format, msg?.text ?? "");
    },
  });
  registerEditTools(server, { undoStep: (slug) => undoChatStep(slug) });
  registerTakeTools(server, { handoverDirs: options.handoverDirs ?? [], picturesOnly: true });
  registerFilmFileTools(server);
  registerStoryboardTools(server);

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

  registerSpokenLineTool(server, offerSpokenLine);
  registerScriptOfferTool(server, offerScript);
  registerScriptTool(server, { lastRead: (part) => scriptRead(film, part), ownerApproved: () => mayChangeOwnerWords(film), keptWords: () => noteKeptWords(film), writesShort: true });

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
