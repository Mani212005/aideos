/**
 * File Description: The tools with which an agent works closely on one film: look at any moment as the Studio draws it, find lines in a long design file, and change exact pieces of one. Replies are capped, because some agents put a long one in a file they then may not read.
 * Inputs and outputs: MCP tool calls naming the film -> pictures, lines of a design file, or a changed design file.
 * Used by: backend/mcp/chatTools.ts.
 */

import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { buildDesign, buildFaults, readDesignStatus, type DesignBuildStatus } from "../designSpec/build";
import { packageDir, readFilm } from "../pipeline/filmStore";
import { sharedCinemaPreviewEngine } from "../preview/cinemaPreview";
import { sharedPreviewEngine } from "../preview/previewRoutes";
import { isDesigned } from "../scriptToFilm";
import { READABLE, resolveFilmFile, WRITABLE, writeDesignFile } from "./designTools";
import { type Content, guarded, reply } from "./reply";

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
export const MAX_FIND_BYTES = 9_000;

/** How many moments of a film are drawn in one look. */
export const MAX_MOMENTS = 6;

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

/** What the agent has to know after a build that did not pass: which of its files went back, and what to tell the owner. `canReplace`: its build can put the new version in the place of an edit when the owner wants that. */
export function afterFailedBuild(film: string, status: DesignBuildStatus | undefined, takenBack: boolean, canReplace: boolean): string[] {
  const back = takenBack ? ["Your changes to the design since the last build that passed, also the choice of a picture, were taken back, so film and design still belong together. Make them again with the fault repaired."] : [];
  if (status?.clashes?.length) return [...back, canReplace && status.clashes.every(({ replaceable }) => replaceable)
    ? "The film was changed at the same place since the last build, by the owner or at their wish. Tell them both versions plainly and call aideos_ask_owner so they can choose, then stop. If they choose the new one, make your changes again and call aideos_design_build with ownerChoseNew: true."
    : "The film was changed at the same place since the last build, by the owner or at their wish. That version stays, and yours cannot take its place, so do not offer it. Do what goes without it, and tell the owner in one sentence what stands in the way."];
  // The design that belongs to the film is back in place: only when a prior passing design exists and no longer passes is the film old.
  const designFile = path.join(packageDir(film), "design", "design.json");
  if (!fs.existsSync(designFile)) {
    const faults = status ? buildFaults(status).slice(0, 3) : [];
    return [
      ...back,
      faults.length > 0
        ? `This film has no design yet; your build failed with: ${faults.join("; ")}. Fix those errors in your design and run aideos_design_build again.`
        : "This film has no design yet. Fix the errors above in your design and run aideos_design_build again.",
    ];
  }
  const before = buildDesign(film, "agent", { checkOnly: true });
  if (before.state === "passed" || before.clashes?.length) return back;
  // A brand-new or template-fallback film whose design has never been built into film.json is not an older version.
  const current = readFilm(film);
  if (!current || !isDesigned(current)) {
    const faults = buildFaults(before).slice(0, 3);
    return [...back, faults.length > 0
      ? `This film has no passing design yet; the build failed with: ${faults.join("; ")}. Fix those errors and run aideos_design_build again.`
      : "This film has no passing design yet. Fix the errors above and run aideos_design_build again."];
  }
  // A check that became stricter refuses what it once passed; otherwise something in the film no longer fits its design.
  const last = readDesignStatus(film);
  if (last && (last.state !== "passed" || (last.inputHash && last.inputHash !== before.inputHash))) {
    return [...back, `The film's own design does not fit the film any more, also without your change: ${buildFaults(before).slice(0, 3).join("; ")}. Repair that together with your change. If you cannot, tell the owner in one plain sentence what does not fit.`];
  }
  return [...back, "The film's own design does not pass today's check either. Tell the owner in one sentence that this film was made with an older version, and that its drawings, cuts, titles, colours, captions and spoken words can still be changed."];
}

/** Draws moments of a film as it is on disk now, each with its second; a sentence when it cannot be drawn here. */
export async function momentsOf(filmId: string, atSec: number[], format: keyof typeof STILL_WIDTH): Promise<Content[] | string> {
  const film = readFilm(filmId);
  if (!film) return `There is no film "${filmId}".`;
  const cinema = sharedCinemaPreviewEngine();
  const engine = cinema.isCinemaFilm(film, format) ? cinema : sharedPreviewEngine();
  // The refresh key makes a changed drawing show even when film.json is the same.
  const session = await engine.openSession(film, format, { refresh: Date.now().toString(36) });
  if (!session.supported) return `The film cannot be drawn here: ${session.reasons.join("; ")}`;
  const content: Content[] = [];
  for (const second of atSec) {
    const frame = Math.min(session.durationFrames - 1, Math.round(second * session.fps));
    const drawn = await engine.frame(session.session, frame, { encoding: "jpeg", width: STILL_WIDTH[format], quality: 85 });
    content.push({ type: "text", text: `At second ${(frame / session.fps).toFixed(2)}:` }, { type: "image", data: drawn.bytes.toString("base64"), mimeType: "image/jpeg" });
  }
  return content;
}

/** Registers the tools for looking, finding and exact changes on a server. */
export function registerFilmFileTools(server: McpServer): void {
  server.registerTool(
    "aideos_look_at_film",
    {
      title: "Look at the film",
      description: "Draws the film as it is on disk now, at up to six moments, exactly as the Studio shows it. Use it to understand what is on screen and to check your change.",
      inputSchema: {
        filmId: z.string(),
        atSec: z.array(z.number().min(0)).min(1).max(MAX_MOMENTS).describe("The moments to look at, in seconds"),
        format: z.enum(["long", "reel"]).default("long").describe("long is the wide 16:9 film, reel the tall 9:16 one"),
      },
    },
    ({ filmId, atSec, format }) => guarded(async () => {
      const drawn = await momentsOf(filmId, atSec, format);
      return typeof drawn === "string" ? reply(drawn, true) : reply(drawn);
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
}
