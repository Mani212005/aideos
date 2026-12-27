/**
 * File Description: MCP tools that let a connected agent (Codex, Antigravity, Claude) hand AIDeos the images and video clips it made with its own native generation tools, with the prompt, tool, model, seed and take recorded, then list the takes of a shot or picture and pin the one the film uses. AIDeos never calls an image or video service; the agent already has those tools and AIDeos is the tool that keeps the takes and builds the film. A hand-over names an absolute path of a file on the agent's own machine (the stdio server and the studio's MCP endpoint both answer only processes on that machine); the path must be a plain file (not a link) of the right type, a clip must be a video and a picture must be a PNG, and nothing else on the machine is read. Writes are confined to a film's clip take list and pins, its asset store, its picture cache, the pin of a declared picture in design.json and, when a clip take is pinned, that shot's footage wiring in the film.
 * Inputs and outputs: MCP tool calls (film, shot or picture, file path, prompt, tool, model, seed, take, pin) -> stored takes, the take lists, and pins; every refusal returns its reason as a tool error, except a pin refused after the take was stored, which is reported in the result (stored, pinned, pinError).
 * Used by: backend/mcp/server.ts; its text and json result helpers also by blockingTools.ts and promptPackTools.ts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { writablePackageDir } from "../assets/package";
import { VIDEO_EXTENSIONS } from "../assets/schema";
import { addClip, describeTakes, listClipTakes, MAX_TAKE, pinClipTake } from "../clips/clips";
import { addPicture, pictureTakes, pinPictureTake } from "../pictures/cli";
import { readPngHeader } from "../pictures/png";
import { FILM_ID } from "../pipeline/filmStore";
import { execFileSyncBounded } from "../proc";

// Wraps text in the content shape MCP tool results use (shared by the MCP tool modules).
export function text(body: string, isError = false) {
  return { content: [{ type: "text" as const, text: body }], ...(isError ? { isError: true } : {}) };
}

// Wraps a JSON payload in the content shape MCP tool results use: one text block of 2-space JSON.
export function json(payload: unknown) {
  return text(JSON.stringify(payload, null, 2));
}

// Turns whatever a tool body threw into a tool error: an Error (every refusal is one) shows its message, anything else is rethrown.
function failure(error: unknown) {
  if (error instanceof Error) return text(error.message, true);
  throw error;
}

const MAX_PICTURE_BYTES = 20 * 1024 * 1024;
const MAX_PICTURE_DIM = 8192;
const MAX_PICTURE_PIXELS = 32 * 1024 * 1024;
const PNG_EXTENSIONS: readonly string[] = ["png"];
const JPEG_EXTENSIONS: readonly string[] = ["jpg", "jpeg"];
const PICTURE_EXTENSIONS: readonly string[] = [...PNG_EXTENSIONS, ...JPEG_EXTENSIONS];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);
const FFMPEG_CONVERT_TIMEOUT_MS = 15_000;

/** Options controlling who may hand files over and which take tools are registered. */
export interface TakeToolOptions {
  /** When set (Studio runs), only regular files whose real path lies inside one of these folders are accepted. Unset for CLI/stdio. */
  handoverDirs?: readonly string[];
  /** Register only the picture hand-over, take listing, and pinning tools (for Studio chat). */
  picturesOnly?: boolean;
}

// Reads only the leading signature bytes of a candidate file without loading it whole.
function hasSignature(file: string, signature: Buffer): boolean {
  const fd = fs.openSync(file, "r");
  try {
    const header = Buffer.alloc(signature.length);
    const read = fs.readSync(fd, header, 0, signature.length, 0);
    return read === signature.length && header.equals(signature);
  } finally {
    fs.closeSync(fd);
  }
}

// Reads width and height from a JPEG's SOF marker without decoding pixels.
function readJpegDimensions(file: string): { width: number; height: number } | null {
  const fd = fs.openSync(file, "r");
  try {
    const fileSize = fs.fstatSync(fd).size;
    const readAt = (offset: number, length: number): Buffer | null => {
      if (offset < 0 || offset + length > fileSize) return null;
      const buf = Buffer.alloc(length);
      const read = fs.readSync(fd, buf, 0, length, offset);
      return read === length ? buf : null;
    };
    const soi = readAt(0, 2);
    if (!soi || soi[0] !== 0xff || soi[1] !== 0xd8) return null;
    let offset = 2;
    while (offset < fileSize) {
      const markerBuf = readAt(offset, 1);
      if (!markerBuf || markerBuf[0] !== 0xff) return null;
      // Skip fill 0xFF bytes before marker code.
      let code = 0xff;
      while (code === 0xff && offset + 1 < fileSize) {
        offset += 1;
        const next = readAt(offset, 1);
        if (!next) return null;
        code = next[0];
      }
      offset += 1;
      if (code === 0xd9 || code === 0xda) return null; // EOI or SOS before SOF
      if (code === 0x01 || (code >= 0xd0 && code <= 0xd7)) continue; // standalone markers
      const lenBuf = readAt(offset, 2);
      if (!lenBuf) return null;
      const segmentLen = lenBuf.readUInt16BE(0);
      if (segmentLen < 2 || offset + segmentLen > fileSize) return null;
      // SOF0-SOF15 except DHT (C4), JPG (C8), DAC (CC).
      if (code >= 0xc0 && code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc) {
        const sof = readAt(offset + 2, 5);
        if (!sof) return null;
        return { height: sof.readUInt16BE(1), width: sof.readUInt16BE(3) };
      }
      offset += segmentLen;
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

// Refuses dimensions that could unpack into an oversized bitmap.
function assertPictureBounds(width: number, height: number, fileName: string): void {
  if (width <= 0 || height <= 0 || width > MAX_PICTURE_DIM || height > MAX_PICTURE_DIM || width * height > MAX_PICTURE_PIXELS) {
    throw new Error(`${fileName} dimensions (${width}x${height}) exceed the allowed limit (max ${MAX_PICTURE_DIM}px per side and ${Math.round(MAX_PICTURE_PIXELS / (1024 * 1024))} MP)`);
  }
}

// Ensures a handover file's real path sits strictly inside one of the run's allowed folders.
function assertInsideHandoverDirs(file: string, allowedDirs: readonly string[]): string {
  const realFile = fs.realpathSync(file);
  const inside = allowedDirs.some((dir) => {
    try {
      const realRoot = fs.realpathSync(dir);
      const rel = path.relative(realRoot, realFile);
      return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    } catch {
      return false;
    }
  });
  if (!inside) throw new Error(`${file} is outside this run's folder; hand over a file created in this run`);
  return realFile;
}

// Converts a validated JPEG to a PNG inside a disposable folder using ffmpeg, then verifies the PNG before returning it.
function convertJpegToPng(jpegFile: string, tmpDir: string): string {
  const out = path.join(tmpDir, "converted.png");
  try {
    execFileSyncBounded(
      "ffmpeg",
      ["-nostdin", "-v", "error", "-y", "-f", "jpeg_pipe", "-i", jpegFile, "-frames:v", "1", "-f", "image2", out],
      { timeout: FFMPEG_CONVERT_TIMEOUT_MS, encoding: "utf8" },
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`could not convert ${path.basename(jpegFile)} to PNG with ffmpeg: ${detail}`);
  }
  const stats = fs.statSync(out);
  if (stats.size === 0 || stats.size > MAX_PICTURE_BYTES || !hasSignature(out, PNG_SIGNATURE)) {
    throw new Error(`converted PNG from ${path.basename(jpegFile)} is invalid or exceeds ${Math.round(MAX_PICTURE_BYTES / (1024 * 1024))} MB`);
  }
  const header = readPngHeader(fs.readFileSync(out));
  assertPictureBounds(header.width, header.height, path.basename(jpegFile));
  return out;
}

/**
 * Checks the file an agent names and returns its real path: it must be an absolute path to a regular file (a link is refused, so
 * a hand-over can never reach a file the agent did not name) with an extension of the allowed kind. For pictures (PNG or JPEG)
 * it also checks non-empty size (<= 20 MB), real magic bytes, and pixel dimensions (<= 8192px/side, <= 32 MP). When
 * `options.allowedDirs` is supplied (Studio runs), the real path must also live inside one of those folders.
 */
export function resolveHandoverFile(file: string, kind: "video" | "png", options?: { allowedDirs?: readonly string[] }): string {
  if (!path.isAbsolute(file)) throw new Error(`file must be an absolute path, got "${file}"`);
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(file);
  } catch {
    throw new Error(`there is no file at ${file}`);
  }
  if (stats.isSymbolicLink()) throw new Error(`${file} is a link; hand over the file itself`);
  if (!stats.isFile()) throw new Error(`${file} is not a regular file`);
  const extension = path.extname(file).slice(1).toLowerCase();
  const allowed: readonly string[] = kind === "video" ? VIDEO_EXTENSIONS : PICTURE_EXTENSIONS;
  if (!allowed.includes(extension)) throw new Error(`${path.basename(file)} is not a ${kind === "video" ? "video" : "PNG or JPEG"} file (allowed: ${allowed.join(", ")})`);
  const resolved = options?.allowedDirs !== undefined ? assertInsideHandoverDirs(file, options.allowedDirs) : file;
  if (kind === "png") {
    if (stats.size === 0) throw new Error(`${path.basename(file)} is empty`);
    if (stats.size > MAX_PICTURE_BYTES) {
      throw new Error(`${path.basename(file)} is larger than ${Math.round(MAX_PICTURE_BYTES / (1024 * 1024))} MB`);
    }
    if (PNG_EXTENSIONS.includes(extension)) {
      if (!hasSignature(resolved, PNG_SIGNATURE)) throw new Error(`${path.basename(file)} is not a valid PNG file (bad signature)`);
      const header = readPngHeader(fs.readFileSync(resolved));
      assertPictureBounds(header.width, header.height, path.basename(file));
    } else {
      if (!hasSignature(resolved, JPEG_SIGNATURE)) throw new Error(`${path.basename(file)} is not a valid JPEG file (bad signature)`);
      const dims = readJpegDimensions(resolved);
      if (!dims) throw new Error(`${path.basename(file)} is not a valid JPEG file (could not read dimensions)`);
      assertPictureBounds(dims.width, dims.height, path.basename(file));
    }
  }
  return resolved;
}

// Resolves a film id to its writable package directory, refusing a bad id, a missing film and a shipped example.
function packageOf(filmId: string): string {
  if (!FILM_ID.test(filmId)) throw new Error(`"${filmId}" is not a film id`);
  return writablePackageDir(filmId);
}

/** Registers the take tools on a server. */
export function registerTakeTools(server: McpServer, options: TakeToolOptions = {}): void {
  const handoverOpts = options.handoverDirs !== undefined ? { allowedDirs: options.handoverDirs } : undefined;
  if (!options.picturesOnly) server.registerTool(
    "aideos_add_clip",
    {
      title: "Hand over a generated clip",
      description:
        "Hand AIDeos a video clip you made with your own video generation tool as one take of a shot. AIDeos stores the file byte for byte with the prompt, tool, model, seed and take number you give, and never generates anything itself. " +
        "Each re-roll is a new take (Try 1, Try 2, Final); a take number never holds two different files. Pass pin: true to make this take the one the film plays (it is wired into the shot as full-screen footage). " +
        "Pass sha256 of the file to have a changed or wrong file refused. " +
        "When the pin is refused the take is still stored: the result has stored: true, pinned: false and pinError with the reason (ok is false), and the take can be pinned later with aideos_pin_take. " +
        "The clip needs no approval to render. Only one the owner marked as blocked is refused.",
      inputSchema: {
        filmId: z.string().describe("Film id, e.g. speculative-decoding"),
        shot: z.string().describe("The shot id in the film, e.g. hook-1 (aideos_get_film lists them)"),
        file: z.string().describe("Absolute path of the video file exactly as your tool returned it (mp4, mov, m4v, webm or mkv)"),
        prompt: z.string().min(1).max(8000).describe("The exact prompt you gave your video tool"),
        tool: z.string().min(1).max(64).describe("The tool that made it, e.g. codex-video or antigravity-veo"),
        model: z.string().max(64).optional().describe("The model the tool used"),
        seed: z.union([z.string().max(64), z.number()]).optional().describe("The seed the tool used"),
        take: z.number().int().min(1).max(MAX_TAKE).optional().describe("Which try this is. Default: one more than the highest take of the shot."),
        sha256: z.string().regex(/^[0-9a-f]{64}$/).optional().describe("The sha256 you expect the file to have; a different file is refused"),
        pin: z.boolean().optional().describe("Also make this take the one the film plays in the shot"),
      },
    },
    async ({ filmId, shot, file, prompt, tool, model, seed, take, sha256, pin }) => {
      try {
        const pkg = packageOf(filmId);
        const result = await addClip(pkg, filmId, { shot, file: resolveHandoverFile(file, "video", handoverOpts), prompt, tool, model, seed, take, sha256, pin, addedBy: "agent" });
        const takes = listClipTakes(pkg, shot)[0];
        const number = result.take.take;
        const next = result.pinError === null
          ? null
          : `take ${number} was stored (unpinned); the pin was refused: ${result.pinError}. Fix the cause, then pin it with aideos_pin_take (shot "${shot}", take ${number})`;
        return json({
          ok: result.pinError === null, stored: true, created: result.created, pinned: result.pinned, pinError: result.pinError, next,
          take: result.take, rights: result.rights, takes: describeTakes(takes),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "aideos_add_picture",
    {
      title: "Hand over a generated picture",
      description:
        "Hand AIDeos a PNG or JPEG you made with your own image generation tool as the picture a design declares (design/design.json pictures.items). PNGs are stored byte for byte; JPEGs are converted to PNG by AIDeos with ffmpeg before storing. AIDeos records the model, seed, take number and the prompt you gave your tool, and never generates anything itself. " +
        "A different image for a prompt that already has one is refused unless replace is true; then the earlier image is kept as an earlier take. Pass pin: true to approve this image (its sha256 is pinned in design.json); when that pin fails the image is still stored and the result says so (stored: true, pinned: false, pinError). " +
        "The tool must equal the label the design declares for the picture, because the tool is part of its fingerprint.",
      inputSchema: {
        filmId: z.string().describe("Film id"),
        pictureId: z.string().describe("The picture id declared in design.json pictures.items"),
        file: z.string().describe("Absolute path of the PNG or JPEG exactly as your tool returned it"),
        tool: z.string().max(64).optional().describe("The tool that made it; must equal the tool the design declares for this picture"),
        model: z.string().max(64).optional().describe("The model the tool used"),
        seed: z.union([z.string().max(64), z.number()]).optional().describe("The seed the tool used"),
        take: z.number().int().min(1).max(MAX_TAKE).optional().describe("Which try this is. Default: one more than the highest take of the picture."),
        prompt: z.string().max(8000).optional().describe("The exact prompt you gave your image tool, when it differs from the composed prompt aideos_design_brief shows"),
        seconds: z.number().min(0).optional().describe("How long the generation took, in seconds (default 0)"),
        replace: z.boolean().optional().describe("Store a different image over an existing one; the previous image is kept as an earlier take"),
        pin: z.boolean().optional().describe("Also approve this image by pinning its sha256 in design.json"),
      },
    },
    async ({ filmId, pictureId, file, tool, model, seed, take, prompt, seconds, replace, pin }) => {
      let tmpDir: string | undefined;
      try {
        packageOf(filmId);
        const resolved = resolveHandoverFile(file, "png", handoverOpts);
        const isJpeg = JPEG_EXTENSIONS.includes(path.extname(resolved).slice(1).toLowerCase());
        const pngPath = isJpeg
          ? convertJpegToPng(resolved, (tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-pic-convert-"))))
          : resolved;
        const result = addPicture(filmId, pictureId, pngPath, {
          seconds: seconds ?? 0, pin, replace, model, seed: seed === undefined ? undefined : String(seed), take, givenPrompt: prompt, tool,
        });
        const next = result.pinError === null
          ? null
          : `take ${result.take} was stored (not pinned); the pin was refused: ${result.pinError}. Fix the cause, then pin it with aideos_pin_take (pictureId "${pictureId}", take ${result.take})`;
        return json({ ok: result.pinError === null, stored: true, pinned: result.pinned, pinError: result.pinError, next, message: result.message.split("\n"), takes: pictureTakes(filmId, pictureId).map((t) => ({ take: t.take, pinned: t.pinned, current: t.current, tool: t.record.tool, model: t.record.model, seed: t.record.seed, sha256: t.record.sha256 })) });
      } catch (error) {
        return failure(error);
      } finally {
        if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );

  server.registerTool(
    "aideos_list_takes",
    {
      title: "List the takes of a shot or picture",
      description: "List the stored takes (Try 1, Try 2, Final) with their prompt, tool, model, seed and sha256 and which one is pinned. Pass shot for the clip takes of one shot (or leave both out for every shot of the film), or pictureId for the takes of one declared picture.",
      inputSchema: {
        filmId: z.string().describe("Film id"),
        shot: z.string().optional().describe("Only the clip takes of this shot"),
        pictureId: z.string().optional().describe("The takes of this declared picture instead of clips"),
      },
    },
    async ({ filmId, shot, pictureId }) => {
      try {
        const pkg = packageOf(filmId);
        if (pictureId !== undefined) {
          return json({ filmId, pictureId, takes: pictureTakes(filmId, pictureId).map((t) => ({ take: t.take, pinned: t.pinned, current: t.current, file: t.file, record: t.record })) });
        }
        return json({ filmId, shots: listClipTakes(pkg, shot) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "aideos_pin_take",
    {
      title: "Pin a take",
      description: "Choose the take the film uses. For a clip (give shot) the take's master is wired into the shot as full-screen footage. For a picture (give pictureId) the take becomes the current image and its sha256 is pinned in design.json.",
      inputSchema: {
        filmId: z.string().describe("Film id"),
        take: z.number().int().min(1).max(MAX_TAKE).describe("The take number from aideos_list_takes"),
        shot: z.string().optional().describe("The shot whose clip take to pin"),
        pictureId: z.string().optional().describe("The declared picture whose take to pin"),
      },
    },
    async ({ filmId, take, shot, pictureId }) => {
      try {
        const pkg = packageOf(filmId);
        if ((shot === undefined) === (pictureId === undefined)) return text("give exactly one of shot (a clip take) or pictureId (a picture take)", true);
        if (shot !== undefined) {
          const pin = await pinClipTake(pkg, filmId, shot, take);
          return json({ ok: true, pinned: pin });
        }
        return json({ ok: true, message: pinPictureTake(filmId, pictureId as string, take) });
      } catch (error) {
        return failure(error);
      }
    },
  );
}
