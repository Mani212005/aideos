/**
 * File Description: The MCP tool that gives a connected agent the prompts to run on its OWN image and video tools. `aideos_prompt_pack` reads a film (screenplay shots, style, blocking references, takes already handed over) and returns, per shot, a set prompt, one prompt per character, a start-frame prompt, a video prompt with a SOUND RULE and timed AUDIO lines, and a take and cost log skeleton. It is read-only (writes nothing, calls no network, no image service and no video service), so it is safe in both the full toolset and the studio's confined toolset. Results come back through aideos_add_picture and aideos_add_clip, never from this tool.
 * Inputs and outputs: MCP tool call (filmId and optional style, setting, characters, soundRule, audio, blocking, format) -> the prompt pack as JSON or markdown text, or an error text.
 * Used by: backend/mcp/server.ts.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { loadPromptPackInput } from "../promptPack/load";
import { buildPromptPack, renderPromptPackMarkdown } from "../promptPack/promptPack";

/** Wraps text in the content shape MCP tool results use. */
function text(body: string, isError = false) {
  return { content: [{ type: "text" as const, text: body }], ...(isError ? { isError: true } : {}) };
}

/** A character the agent describes once for the whole film. */
const characterSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/).describe("Short id, e.g. king. Matches the blocking mannequin id when there is one."),
  label: z.string().min(1).max(60).describe("How the screenplay names them, e.g. the king. A shot gets this character's prompt when its text says the label."),
  description: z.string().min(1).max(600).optional().describe("What they look like. Defaults to the label."),
});

/** One timed sound line of a shot. */
const audioBeatSchema = z.object({
  atSec: z.number().min(0).max(600).describe("Seconds from the start of the shot."),
  sound: z.string().min(1).max(300).describe("The sound, e.g. one deep drum hit."),
});

/** Registers the prompt pack tool on a server. */
export function registerPromptPackTools(server: McpServer): void {
  server.registerTool(
    "aideos_prompt_pack",
    {
      title: "Get the prompt pack of a film",
      description:
        "Read-only. Returns, for every shot of a film, the prompts to run on YOUR OWN image and video tools (aideos generates nothing and calls no image or video service): " +
        "image.set (the place only, no people), image.characters (one prompt per character, kept apart from the set), image.startFrame (joins them), " +
        "video.prompt (the visual, a SOUND RULE line and timed AUDIO lines) and log (a take and cost log skeleton with the takes already handed over). " +
        "It uses the film's shots, design/design.json pictures.style and the newest blocking render when they exist. " +
        "Make the pictures and the clip with your own tools, hand them over with aideos_add_picture and aideos_add_clip, and fill log.entry for each take.",
      inputSchema: {
        filmId: z.string().describe("Film id, e.g. palace-archery"),
        style: z.string().min(1).max(1500).optional().describe("The film's one style paragraph. Defaults to pictures.style in design/design.json."),
        setting: z.string().min(1).max(1500).optional().describe("One paragraph about the place, shared by the set prompts."),
        characters: z.array(characterSchema).max(24).optional().describe("The film's characters, described once."),
        soundRule: z.string().min(1).max(1200).optional().describe("The SOUND RULE line. Defaults to room tone and foley only, no speech, no music."),
        audio: z.record(z.string(), z.array(audioBeatSchema).max(24)).optional().describe("Timed sound lines by shot id. A shot without them gets lines derived from its visual direction."),
        blocking: z.string().max(120).optional().describe("The blocking render folder to read references from. Defaults to the newest."),
        format: z.enum(["json", "markdown"]).default("json").describe("json for you to read, markdown for the owner."),
      },
    },
    async ({ filmId, style, setting, characters, soundRule, audio, blocking, format }) => {
      try {
        const input = loadPromptPackInput(filmId, { style, setting, characters, soundRule, audio, blocking });
        const pack = buildPromptPack(input);
        return text(format === "markdown" ? renderPromptPackMarkdown(pack) : JSON.stringify(pack, null, 2));
      } catch (err) {
        return text(err instanceof Error ? err.message : String(err), true);
      }
    },
  );
}
