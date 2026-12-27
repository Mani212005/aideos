/**
 * File Description: The tools the Studio's film chat adds for its agent: see the pictures of the message, look at any moment of the film as the Studio draws it, find and change a few lines of a long design file, offer other words for a spoken line, and put a question with ready answers to the owner. Together with the design and edit tools they are everything a chat agent has, for one film only.
 * Inputs and outputs: MCP tool calls naming the film -> pictures, lines of a design file, a changed design file, or a stored question.
 * Used by: backend/agentRun/mcpRoute.ts.
 */

import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { buildDesign, type DesignBuildStatus } from "../designSpec/build";
import { readFilm } from "../pipeline/filmStore";
import { sharedCinemaPreviewEngine } from "../preview/cinemaPreview";
import { sharedPreviewEngine } from "../preview/previewRoutes";
import { currentMessage, noteCarriedOut, offerChoices, offerSpokenLine, watchFilm } from "../studioChat/chat";
import { planSpokenLine } from "../spokenLine";
import { picturePath, pictureType } from "../studioChat/store";
import { MAX_COMMENTS_SENT } from "../studioChat/types";
import { READABLE, registerDesignTools, resolveFilmFile, WRITABLE, writeDesignFile } from "./designTools";
import { registerEditTools } from "./editTools";
import { registerTakeTools } from "./takeTools";

/** The width of a still in each format: enough to judge a picture, small enough to look at several. */
const STILL_WIDTH = { long: 1280, reel: 720 } as const;
/** The most lines one search or read returns. */
const MAX_LINES = 400;
/** The most characters of one line that are shown: an SVG can be a single line. */
const MAX_LINE = 2000;
/**
 * Maximum reply size (bytes) for chat read/search tools. Antigravity moves MCP answers over ~10 KB (10 KB stayed whole,
 * 12 KB spilled in probes) to a file and tries to grep it with its refused shell.
 */
const MAX_FIND_BYTES = 9_000;

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

// Wraps text or pictures in the shape MCP results use.
function reply(content: string | Content[], isError = false) {
  return { content: typeof content === "string" ? [{ type: "text" as const, text: content }] : content, ...(isError ? { isError: true } : {}) };
}

// Runs a tool body and turns a throw into an answer the agent can act on.
async function guarded(body: () => Promise<ReturnType<typeof reply>> | ReturnType<typeof reply>) {
  try {
    return await body();
  } catch (error) {
    return reply(error instanceof Error ? error.message : String(error), true);
  }
}

// Numbers lines within both the line and byte budgets, returning the formatted slice and how many lines fit.
function numberedBounded(lines: string[], from: number, maxLines: number, maxBytes: number): { text: string; count: number } {
  const out: string[] = [];
  let bytes = 0;
  const end = Math.min(lines.length, from + maxLines);
  for (let i = from; i < end; i++) {
    const raw = lines[i];
    const line = `${i + 1}: ${raw.length > MAX_LINE ? `${raw.slice(0, MAX_LINE)}... (${raw.length} characters)` : raw}`;
    const lineBytes = Buffer.byteLength(line, "utf8") + (out.length > 0 ? 1 : 0);
    if (out.length > 0 && bytes + lineBytes > maxBytes) break;
    out.push(line);
    bytes += lineBytes;
  }
  return { text: out.join("\n"), count: out.length };
}

/** The arguments by which a tool can name the film it works on. */
export const FILM_ARGUMENTS = ["filmId", "slug", "film"] as const;

type ToolRun = (args: Record<string, unknown>, extra: unknown) => Promise<ReturnType<typeof reply>> | ReturnType<typeof reply>;

// What the agent has to know after a build that did not pass: which of its files went back, and what to tell the owner.
function afterFailedBuild(film: string, status: DesignBuildStatus | undefined, takenBack: boolean): string[] {
  const back = takenBack ? ["Your changes to the design since the last build that passed, also the choice of a picture, were taken back, so film and design still belong together. Make them again with the fault repaired."] : [];
  if (status?.clashes?.length) return [...back, "The owner changed the same thing. Tell them both versions plainly and call aideos_ask_owner so they can choose, then stop."];
  // The design that belongs to the film is back in place: only when that one does not pass either is the film too old, and not the change wrong.
  const before = buildDesign(film, "agent", { checkOnly: true });
  return before.state === "passed" || before.clashes?.length ? back
    : [...back, "The film's own design does not pass today's check either. Tell the owner in one sentence that this film was made with an older version, and that its drawings, cuts, titles, colours, captions and spoken words can still be changed."];
}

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
    "aideos_look_at_film",
    {
      title: "Look at the film",
      description: "Draws the film as it is on disk now, at up to six moments, exactly as the Studio shows it. Use it to understand what is on screen and to check your change.",
      inputSchema: {
        filmId: z.string(),
        atSec: z.array(z.number().min(0)).min(1).max(6).describe("The moments to look at, in seconds"),
        format: z.enum(["long", "reel"]).default("long").describe("long is the wide 16:9 film, reel the tall 9:16 one"),
      },
    },
    ({ filmId, atSec, format }) => guarded(async () => {
      const film = readFilm(filmId);
      if (!film) return reply(`There is no film "${filmId}".`, true);
      const cinema = sharedCinemaPreviewEngine();
      const engine = cinema.isCinemaFilm(film, format) ? cinema : sharedPreviewEngine();
      // The refresh key makes a changed drawing show even when film.json is the same.
      const session = await engine.openSession(film, format, { refresh: Date.now().toString(36) });
      if (!session.supported) return reply(`The film cannot be drawn here: ${session.reasons.join("; ")}`, true);
      const content: Content[] = [];
      for (const second of atSec) {
        const frame = Math.min(session.durationFrames - 1, Math.round(second * session.fps));
        const drawn = await engine.frame(session.session, frame, { encoding: "jpeg", width: STILL_WIDTH[format], quality: 85 });
        content.push({ type: "text", text: `At second ${(frame / session.fps).toFixed(2)}:` }, { type: "image", data: drawn.bytes.toString("base64"), mimeType: "image/jpeg" });
      }
      return reply(content);
    }),
  );

  server.registerTool(
    "aideos_find_in_file",
    {
      title: "Find or read lines of a film file",
      description: `Reads part of a long file of the film (design/design.json, a drawing, voiceover_words.json...). Give "find" to get every line holding that text with some lines around it, or "fromLine" to read on from a line. At most ${MAX_LINES} lines come back.`,
      inputSchema: {
        filmId: z.string(),
        path: z.string().describe("For example design/design.json or visuals/chat.svg"),
        find: z.string().min(1).optional().describe("Text to look for, exactly as written"),
        around: z.number().int().min(0).max(80).default(12).describe("Lines to show before and after each match"),
        fromLine: z.number().int().min(1).optional(),
      },
    },
    ({ filmId, path: rel, find, around, fromLine }) => guarded(() => {
      const lines = fs.readFileSync(resolveFilmFile(filmId, rel, READABLE), "utf8").split("\n");
      if (!find) {
        const from = (fromLine ?? 1) - 1;
        const { text: body, count } = numberedBounded(lines, from, MAX_LINES, MAX_FIND_BYTES - 120);
        const more = from + count < lines.length ? ` Call again with fromLine: ${from + count + 1} for more.` : "";
        return reply(`${body}\n(${lines.length} lines in all.${more})`);
      }
      const hits = lines.flatMap((line, index) => (line.includes(find) ? [index] : []));
      if (hits.length === 0) return reply(`"${find}" is not in ${rel} (${lines.length} lines).`);
      const parts: string[] = [];
      let [shown, end, bytes] = [0, 0, 0];
      const budget = MAX_FIND_BYTES - 120;
      for (const hit of hits) {
        const [from, to] = [Math.max(end, hit - around), Math.min(lines.length, hit + around + 1)];
        if (to <= from) continue;
        const remainingLines = MAX_LINES - shown;
        const remainingBytes = budget - bytes;
        if (remainingLines <= 0 || remainingBytes <= 100) {
          parts.push(`(more matches follow; ${hits.length} in all. Search for something more exact.)`);
          break;
        }
        const chunk = numberedBounded(lines, from, Math.min(to - from, remainingLines), remainingBytes);
        if (chunk.count === 0) {
          parts.push(`(more matches follow; ${hits.length} in all. Search for something more exact.)`);
          break;
        }
        parts.push(chunk.text);
        shown += chunk.count;
        bytes += Buffer.byteLength(chunk.text, "utf8") + 5;
        end = from + chunk.count;
        if (chunk.count < to - from) {
          parts.push(`(more matches follow; ${hits.length} in all. Search for something more exact.)`);
          break;
        }
      }
      return reply(parts.join("\n...\n"));
    }),
  );

  server.registerTool(
    "aideos_change_file",
    {
      title: "Change lines of a design file or drawing",
      description: "Replaces exact pieces of text in a drawing (visuals/<name>.svg) or design file (design/design.json, design/look.json). Each old text must occur exactly once (add a neighbouring line to make it unique). All replacements are made, or none. Drawings show at once; design.json changes apply after aideos_design_build passes.",
      inputSchema: {
        filmId: z.string(),
        path: z.string(),
        changes: z.array(z.object({ old: z.string().min(1), new: z.string() })).min(1).max(60),
      },
    },
    ({ filmId, path: rel, changes }) => guarded(() => {
      const file = resolveFilmFile(filmId, rel, WRITABLE);
      let contents = fs.readFileSync(file, "utf8");
      for (const [index, change] of changes.entries()) {
        const found = contents.split(change.old).length - 1;
        if (found !== 1) return reply(`Nothing was changed. The old text of change ${index + 1} occurs ${found} times in ${rel}; it must occur exactly once.`, true);
        contents = contents.replace(change.old, () => change.new);
      }
      writeDesignFile(filmId, rel, contents);
      return reply(`Changed ${changes.length} ${changes.length === 1 ? "place" : "places"} in ${rel}.`);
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
