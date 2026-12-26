/**
 * File Description: The MCP tool that saves what the owner wants from a film. Its description carries the questions, so an
 * agent knows what to ask before it calls anything.
 * Inputs and outputs: film slug and the owner's answers -> the saved vision as text, or the questions still open.
 * Used by: backend/mcp/server.ts.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GROUND_WISH, GROUND_WISHES, VISION_QUESTIONS, VISION_QUESTION_IDS, YOU_DECIDE, questionList, visionText, type VisionQuestionId } from "../../src/vision";
import { errorMessage } from "../fsErrors";
import { saveVision } from "../vision/store";

/** Registers the vision tool on a server. */
export function registerVisionTools(server: McpServer): void {
  const answers = Object.fromEntries(
    VISION_QUESTION_IDS.map((id) => [id, z.string().optional().describe(`${VISION_QUESTIONS[id].ask} ${VISION_QUESTIONS[id].hint}`)]),
  ) as Record<VisionQuestionId, z.ZodOptional<z.ZodString>>;
  server.registerTool(
    "aideos_save_vision",
    {
      title: "Save what the owner wants",
      description:
        `Call this first for every new film. Ask the owner in one message:\n${questionList()}\n` +
        `Then save the answers in the owner's own words. Write "${YOU_DECIDE}" where the owner says so, and never answer for the owner. ` +
        "Call it again with one answer to change that answer.",
      inputSchema: { slug: z.string().describe("Package slug under videos/, the same one you give aideos_produce_film."), ...answers, ground: z.enum(GROUND_WISHES).optional().describe(GROUND_WISH) },
    },
    async ({ slug, ...given }) => {
      try {
        return { content: [{ type: "text" as const, text: `Saved for "${slug}":\n${visionText(saveVision(slug, given, "an agent").answers)}` }] };
      } catch (error) {
        return { content: [{ type: "text" as const, text: errorMessage(error) }], isError: true };
      }
    },
  );
}
