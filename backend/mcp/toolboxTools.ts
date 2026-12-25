/**
 * File Description: The MCP tool that shows an agent every creative tool aideos has, short or in full.
 * Inputs and outputs: an optional area, tool id or search words -> the matching part of the toolbox as text.
 * Used by: backend/mcp/server.ts.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { answerToolboxQuestion } from "../toolbox/catalog";

/** Registers the toolbox tool on a server. */
export function registerToolboxTools(server: McpServer): void {
  server.registerTool(
    "aideos_toolbox",
    {
      title: "See every creative tool",
      description:
        "Read this before you plan or design anything. Lists every look, light, ground, voice, sound, camera and ending aideos has, one line each. " +
        "Ask again with an area, a tool id or any words to learn when a tool is the right choice, when it is not, and exactly how to use it.",
      inputSchema: { what: z.string().optional().describe('An area ("music"), a tool id ("light/dots") or any words ("horror"). Leave out for the short list.') },
      annotations: { readOnlyHint: true },
    },
    async ({ what }) => {
      try {
        return { content: [{ type: "text" as const, text: answerToolboxQuestion(what) }] };
      } catch (error) {
        return { content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }], isError: true };
      }
    },
  );
}
