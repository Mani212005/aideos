/**
 * File Description: MCP tools for the storyboard workflow: reading the drawing brief, writing checked SVG or owner frames, finishing a storyboard pass, and viewing either the owner's uploaded storyboard or the approved/drawn storyboard stills. No tool here can approve, skip, or modify owner comments.
 * Inputs and outputs: MCP server and film id / format / frame payload -> brief text, saved frame receipts, or ordered base64 image blocks.
 * Used by: backend/team/jobTools.ts, backend/mcp/chatTools.ts, backend/mcp/server.ts.
 */

import fs from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_STORYBOARD_FRAMES, type StoryboardFormat } from "../../src/storyboard/storyboardTypes";
import { ownerStoryboardFilePath, readOwnerStoryboard } from "../storyboard/ownerStoryboard";
import {
  beginStoryboardDraw,
  finishStoryboardDraw,
  hasStoryboardGate,
  readStoryboard,
  storyboardBriefText,
  storyboardFrameImagePath,
  writeStoryboardFrame,
} from "../storyboard/storyboardStore";
import { type Content, guarded, reply } from "./reply";

function imageMime(file: string): "image/png" | "image/jpeg" | "image/webp" {
  if (file.endsWith(".jpg") || file.endsWith(".jpeg")) return "image/jpeg";
  if (file.endsWith(".webp")) return "image/webp";
  return "image/png";
}

/** Registers the read-only storyboard viewer tool (`aideos_get_storyboard`). */
export function registerReadStoryboardTool(server: McpServer): void {
  server.registerTool(
    "aideos_get_storyboard",
    {
      title: "See the film's storyboard pictures",
      description:
        "Returns the storyboard pictures in order. When format is given (or an approved/drawn storyboard exists), returns those ordered stills with script lines and times; otherwise returns the owner's uploaded Start-page storyboard pictures.",
      inputSchema: {
        filmId: z.string().describe("Film id"),
        format: z.enum(["long", "reel"]).optional().describe("Film shape (long = wide 16:9, reel = tall 9:16)"),
      },
    },
    ({ filmId, format }) =>
      guarded(() => {
        const chosenFormat: StoryboardFormat | null =
          format ??
          (readStoryboard(filmId, "long")?.frames.length
            ? "long"
            : readStoryboard(filmId, "reel")?.frames.length
              ? "reel"
              : null);
        if (chosenFormat) {
          const doc = readStoryboard(filmId, chosenFormat);
          if (doc && doc.frames.length > 0) {
            const total = doc.frames.length;
            const statusLabel = doc.state === "approved" ? "Approved storyboard (binding)" : `Storyboard (${doc.state})`;
            const content: Content[] = [
              {
                type: "text",
                text: `${statusLabel} for ${chosenFormat === "reel" ? "tall Short (9:16)" : "wide film (16:9)"} (${total} pictures, in order):`,
              },
            ];
            for (const frame of doc.frames) {
              const filePath = storyboardFrameImagePath(filmId, chosenFormat, frame.imageFile);
              if (!filePath) continue;
              const commentNote = frame.comment ? ` | Owner comment: "${frame.comment.text}"` : "";
              content.push(
                {
                  type: "text",
                  text: `Picture ${frame.order} of ${total} (id: ${frame.id}, ${frame.fromSec}s..${frame.toSec}s, ${frame.source === "owner" ? "Yours" : "Drawn"}): "${frame.scriptLine}"${commentNote}`,
                },
                {
                  type: "image",
                  data: fs.readFileSync(filePath).toString("base64"),
                  mimeType: imageMime(frame.imageFile),
                },
              );
            }
            if (content.length > 1) return reply(content);
          }
        }

        const manifest = readOwnerStoryboard(filmId);
        if (!manifest || manifest.items.length === 0) {
          return reply("There are no storyboard pictures for this film yet.");
        }
        const total = manifest.items.length;
        const content: Content[] = [
          {
            type: "text",
            text:
              total === 1
                ? "The owner's storyboard (1 picture). Follow it and fill the gaps:"
                : `The owner's storyboard (${total} pictures, in order). Follow them in this order and fill the gaps:`,
          },
        ];
        for (const item of manifest.items) {
          const filePath = ownerStoryboardFilePath(filmId, item.file);
          if (!filePath) continue;
          content.push(
            {
              type: "text",
              text: `Picture ${item.order} of ${total}: storyboard/owner/${item.file} (${item.name})`,
            },
            {
              type: "image",
              data: fs.readFileSync(filePath).toString("base64"),
              mimeType: item.mimeType,
            },
          );
        }
        if (content.length === 1) {
          return reply("The owner's storyboard picture files are missing on disk.", true);
        }
        return reply(content);
      }),
  );
}

/** Registers storyboard MCP tools (`aideos_get_storyboard`, `aideos_storyboard_brief`, `aideos_write_storyboard_frame`, `aideos_finish_storyboard`). */
export function registerStoryboardTools(server: McpServer): void {
  registerReadStoryboardTool(server);

  server.registerTool(
    "aideos_storyboard_brief",
    {
      title: "Get the storyboard brief",
      description:
        "Returns the drawing rules, planned colours/fonts, script lines with real voice timestamps, owner pictures to keep, and any requested revision comments for one shape of the film.",
      inputSchema: {
        filmId: z.string().describe("Film id"),
        format: z.enum(["long", "reel"]).default("long").describe("long for wide 16:9, reel for tall 9:16"),
        plannedCount: z.number().int().min(1).max(MAX_STORYBOARD_FRAMES).optional().describe("Optional planned picture count (6 to 16)"),
      },
    },
    ({ filmId, format, plannedCount }) =>
      guarded(() => {
        if (!hasStoryboardGate(filmId)) {
          return reply(
            "Storyboard review is turned off for this film (Auto mode). Do not draw a storyboard; go straight to pictures, movement, and check.",
          );
        }
        const existing = readStoryboard(filmId, format);
        if (!existing || existing.state === "idle" || existing.state === "failed") {
          beginStoryboardDraw(filmId, format, plannedCount);
        }
        return reply(storyboardBriefText(filmId, format));
      }),
  );

  server.registerTool(
    "aideos_write_storyboard_frame",
    {
      title: "Save one storyboard picture",
      description:
        "Checks and saves one storyboard picture for a script moment. For drawn pictures, validates static SVG safety, real aspect ratio, readable text inside the frame, and non-empty visuals, then renders a PNG still. For owner pictures, places the uploaded Start-page picture in its slot.",
      inputSchema: {
        filmId: z.string().describe("Film id"),
        format: z.enum(["long", "reel"]).default("long").describe("long for wide 16:9, reel for tall 9:16"),
        id: z.string().min(1).max(48).describe("Stable frame id (lowercase letters, digits, dashes, e.g. beat-01)"),
        order: z.number().int().min(1).max(MAX_STORYBOARD_FRAMES).describe("1-based position in the storyboard sheet"),
        scriptLine: z.string().min(1).max(500).describe("The script line this picture illustrates"),
        fromSec: z.number().min(0).describe("Start time in seconds from the voice timing or script estimate"),
        toSec: z.number().min(0).describe("End time in seconds"),
        source: z.enum(["drawn", "owner"]).default("drawn").describe("drawn for a new SVG, owner for a Start-page picture"),
        svg: z.string().optional().describe("Full static <svg> markup when source is drawn"),
        ownerFile: z.string().optional().describe("Filename from storyboard/owner/ when source is owner"),
        plannedCount: z.number().int().min(1).max(MAX_STORYBOARD_FRAMES).optional().describe("Total planned pictures for progress reporting"),
      },
    },
    ({ filmId, format, id, order, scriptLine, fromSec, toSec, source, svg, ownerFile, plannedCount }) =>
      guarded(async () => {
        const { doc, frame } = await writeStoryboardFrame(filmId, format, {
          id,
          order,
          scriptLine,
          fromSec,
          toSec,
          source,
          svg,
          ownerFile,
          plannedCount,
        });
        return reply(
          `Saved picture ${frame.order} of ${doc.plannedCount ?? doc.frames.length} (id "${frame.id}", ${frame.source}, ${frame.fromSec}s..${frame.toSec}s).`,
        );
      }),
  );

  server.registerTool(
    "aideos_finish_storyboard",
    {
      title: "Finish drawing the storyboard",
      description:
        "Marks the storyboard pass complete so the owner can review the stitched sheet and either request changes or approve it to start filming. Call this after writing all planned pictures (or all requested revision pictures), then stop.",
      inputSchema: {
        filmId: z.string().describe("Film id"),
        format: z.enum(["long", "reel"]).default("long").describe("long for wide 16:9, reel for tall 9:16"),
      },
    },
    ({ filmId, format }) =>
      guarded(() => {
        const doc = finishStoryboardDraw(filmId, format);
        return reply(
          `Storyboard ready for owner review (${doc.frames.length} pictures, round ${doc.round}). End your turn now; the owner reviews the sheet and decides whether to change pictures or make the film.`,
        );
      }),
  );
}
