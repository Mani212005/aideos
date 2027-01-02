/**
 * File Description: MCP tools for planning the look and designing a film without a shell or a checkout.
 * The agent the studio runs for a task (backend/agentRun/runner.ts) reads the look brief,
 * writes and checks look.json, reads the design brief, writes design.json and its SVG artwork, then
 * builds and checks, all through these tools. Writes are confined to a film's look plan, design spec
 * and visuals folder, so an agent can never touch anything else on the studio server; the build still
 * refuses any design that fails the design check.
 * Inputs and outputs: MCP tool calls for look plan, design and brief -> updated look.json, design.json and SVG files.
 * Used by: backend/mcp/server.ts, backend/mcp/chatTools.ts.
 */

import { beaconExample, scenePath, tracePicture } from "../pictures/trace/render";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../fsAtomic";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Film } from "../../src/dl/schema";
import { changeFilm, FILM_ID, packageDir, readFilm, VIDEOS_DIR } from "../pipeline/filmStore";
import { hasExplicitEffects, hasExplicitMusic, prepareDefaultSoundtrack, primaryFormatFor } from "../defaultSoundtrack";
import { isDesigned } from "../scriptToFilm";
import { parseSvgDocument, repeatedSvgIds } from "../../src/dl/scene/svgDocument";
import { validateSceneWithNodeAssets } from "../scene/validateSceneNode";
import { buildDesign, formatBuildStatus, type DesignBuildStatus } from "../designSpec/build";
import { writeDesignBrief } from "../designSpec/brief";
import { checkFilmDesignById, formatDesignReport } from "../designCheck/designCheck";
import { writeLookBrief } from "../lookPlan/brief";
import { checkLookPlanById, formatLookReport } from "../lookPlan/check";
import { writeLookMd } from "../lookPlan/render";
import type { StoryboardFormat } from "../../src/storyboard/storyboardTypes";
import { storyboardBuildRefusal } from "../team/storyboardStop";
import { readVision } from "../vision/store";
import { YOU_DECIDE } from "../../src/vision";
import { guarded, reply } from "./reply";

// The ids a drawing uses more than once. A drawing that cannot be read is left to the checks that already judge it.
function repeatedIdsOf(svg: string): string[] {
  try {
    return repeatedSvgIds(parseSvgDocument(svg));
  } catch {
    return [];
  }
}

/** Files an agent may read inside a film package. */
export const READABLE = /^(cinema\/BRIEF\.md|(?:reel\/)?cinema\/manifest\.json|reel\/(REEL_BRIEF\.md|cut\.json|script\.md|film\.json|voiceover_words\.json)|script\.md|voiceover_words\.json|vision\.json|design\/(design|look|status|visual-choices|base-film)\.json|design\/(BRIEF|LOOK_BRIEF|LOOK)\.md|visuals\/[a-z0-9-]+\.(?:svg|metal)|film\.json)$/;
/** Files an agent may write inside a film package. */
export const WRITABLE = /^((?:reel\/)?cinema\/manifest\.json|design\/(design|look)\.json|visuals\/[a-z0-9-]+\.svg)$/;
/** Largest file an agent may write. */
export const MAX_WRITE_BYTES = 300_000;

/** How an agent may change a film's design. */
export interface DesignToolOptions {
  /** Cap aideos_read_file output (bytes) so agents like Antigravity never spill long replies to a file and try to grep them. */
  maxReadBytes?: number;
  /** Told how each build ended. */
  onBuild?: (status: DesignBuildStatus) => void;
  /** The parts that clashed when the owner was last asked which version they want. Only with this can a build put the new version in the place of an edit. */
  askedAbout?: () => readonly string[];
  /** Active storyboard shape for this caller (team job or chat message), when known. */
  storyboardFormat?: () => StoryboardFormat | undefined;
}

// Resolves a package-relative path after checking the film id and the path against a rule.
export function resolveFilmFile(filmId: string, rel: string, rule: RegExp): string {
  if (!FILM_ID.test(filmId)) throw new Error(`"${filmId}" is not a film id`);
  const clean = rel.replace(/^\.?\//, "");
  if (!rule.test(clean)) throw new Error(`"${rel}" is not a file this tool may touch (allowed: ${rule.source})`);
  if (clean.endsWith(".metal")) return scenePath(filmId, path.basename(clean, ".metal"));
  const pkg = path.join(VIDEOS_DIR, filmId);
  if (!fs.existsSync(path.join(pkg, "film.json")) && !fs.existsSync(path.join(pkg, "cinema/BRIEF.md"))) throw new Error(`there is no film "${filmId}"`);
  return path.join(pkg, clean);
}

/** A drawing of a film's design. */
const DRAWING = /^visuals\/[a-z0-9-]+\.svg$/;

/** True when `rel` is an SVG drawing referenced by the film's current scene on disk. */
export function isDrawingInFilm(film: Film | null, filmId: string, rel: string): boolean {
  const clean = rel.replace(/^\.?\//, "");
  if (!DRAWING.test(clean) || !film?.scene) return false;
  return [film.scene.background, ...(film.scene.props ?? [])].some(
    (asset) => asset && "svgSource" in asset && asset.svgSource?.endsWith(`/${filmId}/${clean}`),
  );
}

// What is wrong with a film's scene as its files are now.
function sceneProblems(film: Film | null): string[] {
  return film?.scene ? validateSceneWithNodeAssets(film.scene).errors.map((error) => error.message) : [];
}

/** Writes one design file whole. For any drawing used by the film on disk, refuses edits that break the film's scene. */
export function writeDesignFile(filmId: string, rel: string, contents: string): void {
  const file = resolveFilmFile(filmId, rel, WRITABLE);
  const name = path.relative(path.join(VIDEOS_DIR, filmId), file);
  if (name.endsWith(".json")) JSON.parse(contents);
  const repeated = name.endsWith(".svg") ? repeatedIdsOf(contents) : [];
  if (repeated.length > 0) throw new Error(`Nothing was changed. ${name} gives more than one part the same id: ${repeated.join(", ")}. Give every part of a drawing its own id.`);
  const film = name.endsWith(".svg") ? readFilm(filmId) : null;
  const used = Boolean(film && isDrawingInFilm(film, filmId, name));
  const known = used ? new Set(sceneProblems(film)) : null;
  const before = used && fs.existsSync(file) ? fs.readFileSync(file) : null;
  writeFileAtomic(file, contents);
  if (!before || !known) return;
  const problems = sceneProblems(film).filter((problem) => !known.has(problem));
  if (problems.length === 0) return;
  writeFileAtomic(file, before);
  throw new Error(`Nothing was changed. The film does not work with this drawing: ${problems.join("; ")}`);
}

/** Registers the design tools on a server. */
export function registerDesignTools(server: McpServer, options: DesignToolOptions = {}): void {
  server.registerTool(
    "aideos_trace_picture",
    {
      title: "Draw a Cinematic 3D picture",
      description: "Draw a Metal scene in visuals/<scene>.metal. With example:true get source and a camera to adapt. Supply source once per change. Inspect the result, then merge pictures.items into design.json with unique ids. Drafts are quarter size.",
      inputSchema: {
        filmId: z.string(), example: z.boolean().optional(), scene: z.string().optional(),
        source: z.string().max(65536).optional(), camera: z.record(z.string(), z.unknown()).optional(),
        atlas: z.string().optional().describe("Read visuals/<atlas>.png using picture(uv) in mat"), draft: z.boolean().optional(),
      },
    },
    args => guarded(async () => {
      if (args.example) return reply(JSON.stringify(beaconExample()));
      if (!args.scene) throw new Error("Give a scene name, or use example:true.");
      const result = await tracePicture({ ...args, scene: args.scene, camera: args.camera });
      const sharp = (await import("sharp")).default;
      const thumbnail = await sharp(path.join(packageDir(args.filmId), result.file)).resize({
        width: 720, height: 720, fit: "inside", withoutEnlargement: true,
      }).png().toBuffer();
      return reply([{ type: "text", text: JSON.stringify(result) }, { type: "image", data: thumbnail.toString("base64"), mimeType: "image/png" }]);
    }),
  );

  // Cuts a reply that is too long for the agent and says how to read on in the film's file `rel`.
  const capped = (rel: string, contents: string): string => {
    const totalBytes = Buffer.byteLength(contents, "utf8");
    if (!options.maxReadBytes || totalBytes <= options.maxReadBytes) return contents;
    const cut = contents.slice(0, options.maxReadBytes);
    const breakAt = cut.lastIndexOf("\n");
    const chunk = breakAt > 0 ? cut.slice(0, breakAt) : cut;
    const next = breakAt > 0
      ? `Call aideos_find_in_file on ${rel} with "find" or fromLine: ${chunk.split("\n").length + 1} to read more.`
      : `Call aideos_find_in_file on ${rel} with "find" to search inside it.`;
    return `${chunk}\n(file continues past ${Buffer.byteLength(chunk, "utf8")} of ${totalBytes} bytes. ${next})`;
  };

  server.registerTool(
    "aideos_look_brief",
    {
      title: "Get a film's look brief",
      description: "Write and return the brief for design/look.json. Do this before creating any picture assets, then call aideos_look_check.",
      inputSchema: { filmId: z.string().describe("Film id, e.g. speculative-decoding") },
    },
    async ({ filmId }) => {
      const file = writeLookBrief(filmId);
      return reply(capped("design/LOOK_BRIEF.md", fs.readFileSync(file, "utf8")));
    },
  );

  server.registerTool(
    "aideos_look_check",
    {
      title: "Check a film's look plan",
      description: "Validate design/look.json, including that every cue is spoken in its shot. On PASS, writes design/LOOK.md; fix every finding before calling aideos_produce_film again.",
      inputSchema: { filmId: z.string().describe("Film id, e.g. speculative-decoding") },
    },
    async ({ filmId }) => {
      if (!FILM_ID.test(filmId)) return reply(`"${filmId}" is not a film id`, true);
      const report = checkLookPlanById(filmId);
      if (report.ok) {
        try {
          writeLookMd(filmId);
        } catch (err) {
          return reply(`${formatLookReport(report)}\nCould not write LOOK.md: ${err instanceof Error ? err.message : String(err)}`, true);
        }
      }
      return reply(formatLookReport(report), !report.ok);
    },
  );

  server.registerTool(
    "aideos_design_brief",
    {
      title: "Get a film's design brief",
      description:
        "Write and return the design brief for a film: what it says shot by shot, the standard layer every design must meet, the design.json format and a worked example. Start here.",
      inputSchema: { filmId: z.string().describe("Film id, e.g. speculative-decoding") },
    },
    async ({ filmId }) => {
      const file = writeDesignBrief(filmId);
      return reply(capped("design/BRIEF.md", fs.readFileSync(file, "utf8")));
    },
  );

  server.registerTool(
    "aideos_read_file",
    {
      title: "Read a design file",
      description: "Read cinema/BRIEF.md, script.md, voiceover_words.json, vision.json, either Cinema manifest, or a design file from a film package: film.json, design/design.json, design/status.json, design/visual-choices.json, design/BRIEF.md or visuals/<name>.svg.",
      inputSchema: { filmId: z.string(), path: z.string().describe("Path inside the film package, e.g. design/design.json") },
    },
    async ({ filmId, path: rel }) => {
      const file = resolveFilmFile(filmId, rel, READABLE);
      if (!fs.existsSync(file)) return reply(`${rel} does not exist yet`, true);
      const contents = fs.readFileSync(file, "utf8");
      return reply(capped(rel, contents));
    },
  );

  server.registerTool(
    "aideos_write_file",
    {
      title: "Write a design file",
      description:
        "Write cinema/manifest.json or reel/cinema/manifest.json and resume production. For Canvas write design/design.json or visuals/<name>.svg (lowercase, digits and dashes) in a film package. Nothing else can be written. Run aideos_design_build afterwards: only a passing build changes the film.",
      inputSchema: { filmId: z.string(), path: z.string(), content: z.string().max(MAX_WRITE_BYTES) },
    },
    async ({ filmId, path: rel, content }) => {
      writeDesignFile(filmId, rel, content);
      return reply(`wrote videos/${filmId}/${rel.replace(/^\.?\//, "")} (${Buffer.byteLength(content)} bytes)`);
    },
  );

  server.registerTool(
    "aideos_design_build",
    {
      title: "Build a film's design",
      description:
        "Compile design/design.json onto the film, run the design check, and write the film only when it passes. Returns PASS or every error to fix. The studio reloads the film on a pass.",
      inputSchema: {
        filmId: z.string(), requestId: z.string().optional().describe("Open request id this build answers"),
        ...(options.askedAbout ? { ownerChoseNew: z.boolean().optional().describe("True only when an earlier build clashed with an edit, you asked the owner, and they now chose the new version") } : {}),
      },
    },
    async ({ filmId, requestId, ownerChoseNew }) => {
      if (!FILM_ID.test(filmId)) return reply(`"${filmId}" is not a film id`, true);
      const storyboardRefused = storyboardBuildRefusal(filmId, options.storyboardFormat?.());
      if (storyboardRefused) return reply(storyboardRefused, true);
      const replace = ownerChoseNew ? options.askedAbout?.() ?? [] : [];
      if (ownerChoseNew && replace.length === 0) return reply("Not built: nobody asked the owner about a clash yet. Build without ownerChoseNew.", true);
      const beforeBuild = readFilm(filmId);
      const wasDesigned = Boolean(beforeBuild && isDesigned(beforeBuild));
      const status = buildDesign(filmId, "agent", { ...(requestId ? { requestId } : {}), replace });
      options.onBuild?.(status);
      const body = formatBuildStatus(filmId, status);
      if (status.state !== "passed") return reply(body, true);
      const saved = readFilm(filmId);
      const needsScore = Boolean(
        saved &&
        (saved.soundtrack?.defaultScore ||
          (!wasDesigned &&
            ((saved.production?.music !== "off" && !hasExplicitMusic(saved)) ||
              (saved.production?.sfx !== "off" && !hasExplicitEffects(saved))))),
      );
      const format = needsScore ? (saved!.soundtrack?.defaultScore?.format ?? primaryFormatFor(saved!)) : undefined;
      if (!format) return reply(body);
      // The music and effects AIDeos chose itself follow the new timing.
      const notes: string[] = [];
      try {
        await changeFilm(filmId, (film) => prepareDefaultSoundtrack(film, format, (message) => notes.push(message)), { owner: false, generated: true });
      } catch (err) {
        notes.push(`The film is built, but its music and effects could not be fitted to it again and may play at the old times: ${err instanceof Error ? err.message : String(err)}`);
      }
      return reply([body, ...notes.map((note) => `  note  ${note}`)].join("\n"));
    },
  );

  server.registerTool(
    "aideos_design_check",
    {
      title: "Check a film's design",
      description: "Run the design check on a film as it is now (schema, palette, type, continuity, timing, honest numbers) and return the findings.",
      inputSchema: { filmId: z.string() },
    },
    async ({ filmId }) => {
      if (!FILM_ID.test(filmId)) return reply(`"${filmId}" is not a film id`, true);
      const report = checkFilmDesignById(filmId);
      let style: string | undefined;
      try {
        style = readVision(filmId)?.answers.style?.trim();
      } catch {
        // Corrupt vision.json must not prevent running the mechanical design check.
      }
      const visionReminder = style && style.toLowerCase() !== YOU_DECIDE.toLowerCase()
        ? `\nOwner's visual brief (vision.json): "${style}" - check the rendered stills with aideos_look_at_film against these words too; a mechanical PASS does not mean flat icons or easy work meet what the owner asked for.`
        : "";
      return reply(`${formatDesignReport(report)}${visionReminder}`, !report.ok);
    },
  );
}
