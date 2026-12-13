/**
 * File Description: MCP tools for the blocking kit: check a grey-box blocking scene (aideos.blocking/1) and render its reference frames with three.js in headless Chrome. The connected agent writes the scene JSON, renders it here, then feeds each reference frame to its own image tool; aideos itself calls no image or video service. Writes are confined to videos/<film>/blocking/<name>-<hash>/ of an existing film.
 * Inputs and outputs: MCP tool calls carrying a scene object (and a film id) -> a validation report, or the written reference frames, manifest and hashes.
 * Used by: backend/mcp/server.ts.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { FILM_ID } from "../pipeline/filmStore";
import { sceneHash } from "../blocking/hash";
import { renderBlockingScene } from "../blocking/render";
import { BLOCKING_LIMITS, BLOCKING_SCHEMA_ID, formatBlockingIssues, parseBlockingScene } from "../blocking/schema";

// Wraps text in the content shape MCP tool results use.
function text(body: string, isError = false) {
  return { content: [{ type: "text" as const, text: body }], ...(isError ? { isError: true } : {}) };
}

/** What the scene looks like, written once for both tool descriptions. */
const SCENE_HELP =
  `A scene is JSON with schema "${BLOCKING_SCHEMA_ID}", a slug name, size {width,height} in pixels (default 360x640), fps, ` +
  "background, optional fog, ground {color,size}, light {direction,color,intensity,ambient}, blocks (box: position/size, cylinder: position/radius/height, each with a #rrggbb color), " +
  "mannequins (position of the feet, facingDeg, height, color, label) and shots, each with durationSec and camera {fov, keyframes: [{t, position, lookAt, easing}]}. " +
  "Units are metres, y is up, a mannequin at facingDeg 0 faces +z. light.direction points from the set toward the light and must have y above 0. " +
  "Keyframes start at t 0 and strictly increase; the move leaving a keyframe eases with ease-out-expo (default) or linear. " +
  `Limits: ${BLOCKING_LIMITS.maxShots} shots, ${BLOCKING_LIMITS.maxBlocks} blocks, ${BLOCKING_LIMITS.maxMannequins} mannequins, ${BLOCKING_LIMITS.maxFrames} frames in all.`;

/** Registers the blocking tools on a server. */
export function registerBlockingTools(server: McpServer): void {
  server.registerTool(
    "aideos_blocking_check",
    {
      title: "Check a blocking scene",
      description: `Validate a grey-box blocking scene without drawing it, and return the problems found, or its content hash on PASS. Field problems (keys, ranges, colours) come first; the cross-field rules (duplicate ids, keyframe order, camera and light) are checked once the fields are valid. ${SCENE_HELP}`,
      inputSchema: { scene: z.record(z.string(), z.unknown()).describe("The scene object (aideos.blocking/1).") },
    },
    async ({ scene }) => {
      const parsed = parseBlockingScene(scene);
      if (!parsed.ok) return text(`FAIL\n${formatBlockingIssues(parsed.issues)}`, true);
      return text(`PASS ${parsed.scene.name} (scene hash ${sceneHash(parsed.scene)}, ${parsed.scene.shots.length} shot(s))`);
    },
  );

  server.registerTool(
    "aideos_blocking_render",
    {
      title: "Render blocking reference frames",
      description:
        "Draw a grey-box blocking scene (set blocks, proxy mannequins, one light, a perspective camera that moves on keyframes) with three.js and write one start/reference PNG per shot, " +
        "plus optionally the whole PNG sequence, under videos/<film>/blocking/<name>-<hash>/ with a manifest. The same scene always draws the same pictures. " +
        "Then give each reference frame to YOUR OWN image tool as the composition guide for that shot's start frame: aideos makes the layout, you make the picture. " +
        "A scene that fails validation returns its problems and draws nothing. " +
        SCENE_HELP,
      inputSchema: {
        filmId: z.string().describe("Film id of an existing film package, e.g. speculative-decoding"),
        scene: z.record(z.string(), z.unknown()).describe("The scene object (aideos.blocking/1)."),
        sequence: z.boolean().optional().describe("Also draw the whole PNG sequence (every frame at the scene's fps). Defaults to false here so the call returns quickly; the CLI draws it by default."),
      },
    },
    async ({ filmId, scene, sequence }) => {
      if (!FILM_ID.test(filmId)) return text(`"${filmId}" is not a film id`, true);
      try {
        const result = await renderBlockingScene(scene, { film: filmId, sequence: sequence === true });
        return text(JSON.stringify({
          film: result.film,
          dir: result.dir,
          sceneHash: result.sceneHash,
          outputHash: result.outputHash,
          manifestFile: result.manifestFile,
          references: result.references,
          sequenceFrameCount: result.sequenceFrameCount,
          cast: result.manifest.cast,
          next: "Give each reference frame to your own image tool as the composition guide for that shot's start frame; the cast colours say which figure is who.",
        }, null, 2));
      } catch (err) {
        return text(err instanceof Error ? err.message : String(err), true);
      }
    },
  );
}
