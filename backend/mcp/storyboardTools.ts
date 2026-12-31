/**
 * File Description: MCP tool that returns the owner's ordered storyboard pictures saved with a film, so any vision-capable agent working on the film can look at them in order.
 * Inputs and outputs: MCP server and film id -> ordered image content blocks with their position and filename.
 * Used by: backend/team/jobTools.ts, backend/mcp/chatTools.ts, backend/mcp/server.ts.
 */

import fs from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ownerStoryboardFilePath, readOwnerStoryboard } from "../storyboard/ownerStoryboard";
import { type Content, guarded, reply } from "./reply";

/** Registers `aideos_get_storyboard` on an MCP server. */
export function registerStoryboardTools(server: McpServer): void {
  server.registerTool(
    "aideos_get_storyboard",
    {
      title: "See the owner's storyboard pictures",
      description:
        "Returns the storyboard pictures the owner attached when starting this film, in their exact order. The film follows them in this order and aideos fills the gaps.",
      inputSchema: { filmId: z.string().describe("Film id") },
    },
    ({ filmId }) =>
      guarded(() => {
        const manifest = readOwnerStoryboard(filmId);
        if (!manifest || manifest.items.length === 0) {
          return reply("The owner did not attach storyboard pictures for this film.");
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
