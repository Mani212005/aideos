/**
 * File Description: Validates, stores, reads, and describes the owner's own storyboard pictures inside a film's package folder (<film>/storyboard/owner/). Enforces PNG/JPEG/WebP magic bytes, count and byte caps, safe filenames with no path traversal, and atomic writes.
 * Inputs and outputs: film id and uploaded picture data URLs -> ordered files and manifest on disk, safe lookup paths, and brief text for agents.
 * Used by: backend/server/routes/projects.ts, backend/server/routes/storyboard.ts, backend/filmContext.ts, backend/team/jobPrompt.ts, backend/studioChat/prompt.ts, backend/mcp/storyboardTools.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  MAX_OWNER_STORYBOARD_COUNT,
  MAX_OWNER_STORYBOARD_FILE_BYTES,
  MAX_OWNER_STORYBOARD_TOTAL_BYTES,
  type OwnerStoryboardItem,
  type OwnerStoryboardManifest,
  type OwnerStoryboardMime,
} from "../../src/storyboard/ownerStoryboardTypes";
import { writeFileAtomic, writeJsonAtomic } from "../fsAtomic";
import { packageDir } from "../pipeline/filmStore";
import { sha256Hex } from "../sha256";
import { isSafeId, resolveInside } from "../studioRequest";

const SAFE_STORED_FILE = /^\d{2}-[0-9a-f]{12}\.(png|jpg|webp)$/;
const DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/;
const MAX_LABEL_CHARS = 120;

/** A refusal while validating or saving owner storyboard pictures, with HTTP status and plain message. */
export class OwnerStoryboardRefusal extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code = "invalid_storyboard") {
    super(message);
    this.name = "OwnerStoryboardRefusal";
    this.status = status;
    this.code = code;
  }
}

/** One validated owner storyboard picture ready to write to disk. */
export interface DecodedOwnerStoryboardItem {
  order: number;
  name: string;
  mimeType: OwnerStoryboardMime;
  ext: "png" | "jpg" | "webp";
  bytes: Buffer;
}

const manifestSchema = z.object({
  version: z.literal(1),
  createdAt: z.string(),
  items: z.array(
    z.object({
      order: z.number().int().min(1),
      file: z.string().regex(SAFE_STORED_FILE),
      name: z.string().min(1).max(MAX_LABEL_CHARS),
      mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
      bytes: z.number().int().min(1),
    }),
  ),
});

// Detects PNG, JPEG, or WebP from the file's leading magic bytes.
function detectPictureFormat(bytes: Buffer): "png" | "jpeg" | "webp" | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "png";
  }
  if (bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
    return "jpeg";
  }
  if (bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") {
    return "webp";
  }
  return null;
}

// Strips directory separators, traversal segments, and control characters from a display label.
function sanitizePictureName(raw: unknown, order: number): string {
  if (typeof raw !== "string") return `picture-${order}`;
  const leaf = raw.replace(/[\\/]+/g, "/").split("/").pop() ?? "";
  const cleaned = [...leaf]
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return `picture-${order}`;
  return cleaned.slice(0, MAX_LABEL_CHARS);
}

/** Validates raw storyboard upload payloads before any film folder is created. */
export function parseOwnerStoryboardUploads(raw: unknown): DecodedOwnerStoryboardItem[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new OwnerStoryboardRefusal(400, "Storyboard pictures must be sent as a list.");
  }
  if (raw.length > MAX_OWNER_STORYBOARD_COUNT) {
    throw new OwnerStoryboardRefusal(
      400,
      `You can add up to ${MAX_OWNER_STORYBOARD_COUNT} storyboard pictures.`,
      "too_many_pictures",
    );
  }
  const decoded: DecodedOwnerStoryboardItem[] = [];
  let totalBytes = 0;

  for (let i = 0; i < raw.length; i++) {
    const order = i + 1;
    const entry = raw[i] as { name?: unknown; dataUrl?: unknown } | null;
    if (!entry || typeof entry !== "object" || typeof entry.dataUrl !== "string") {
      throw new OwnerStoryboardRefusal(400, `Picture ${order} could not be read.`);
    }
    const name = sanitizePictureName(entry.name, order);
    const match = DATA_URL_RE.exec(entry.dataUrl);
    if (!match) {
      throw new OwnerStoryboardRefusal(400, `${name} is not a PNG, JPEG or WebP picture.`, "unsupported_type");
    }
    const declared = match[1] as "png" | "jpeg" | "webp";
    const bytes = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
    if (bytes.length === 0) {
      throw new OwnerStoryboardRefusal(400, `${name} is empty.`, "empty_file");
    }
    if (bytes.length > MAX_OWNER_STORYBOARD_FILE_BYTES) {
      throw new OwnerStoryboardRefusal(
        413,
        `${name} is larger than ${Math.round(MAX_OWNER_STORYBOARD_FILE_BYTES / (1024 * 1024))} MB.`,
        "file_too_large",
      );
    }
    const detected = detectPictureFormat(bytes);
    if (detected !== declared) {
      throw new OwnerStoryboardRefusal(400, `${name} is not a valid PNG, JPEG or WebP picture.`, "unsupported_type");
    }
    totalBytes += bytes.length;
    if (totalBytes > MAX_OWNER_STORYBOARD_TOTAL_BYTES) {
      throw new OwnerStoryboardRefusal(
        413,
        `Your storyboard pictures are larger than ${Math.round(MAX_OWNER_STORYBOARD_TOTAL_BYTES / (1024 * 1024))} MB in all.`,
        "total_too_large",
      );
    }
    decoded.push({
      order,
      name,
      mimeType: `image/${declared}`,
      ext: declared === "jpeg" ? "jpg" : declared,
      bytes,
    });
  }

  return decoded;
}

// Resolves <film>/storyboard/owner inside the film's package folder.
function ownerStoryboardDir(filmId: string): string {
  if (!isSafeId(filmId)) throw new OwnerStoryboardRefusal(400, `"${filmId}" is not a valid film id.`);
  return path.join(packageDir(filmId), "storyboard", "owner");
}

/** Saves validated owner storyboard pictures in order inside the film's package folder. */
export function saveOwnerStoryboard(filmId: string, items: readonly DecodedOwnerStoryboardItem[]): OwnerStoryboardManifest {
  const dir = ownerStoryboardDir(filmId);
  fs.mkdirSync(dir, { recursive: true });

  const writtenFiles = new Set<string>();
  const saved: OwnerStoryboardItem[] = [];
  for (const item of items) {
    const file = `${String(item.order).padStart(2, "0")}-${sha256Hex(item.bytes).slice(0, 12)}.${item.ext}`;
    const target = resolveInside(dir, file);
    if (!target) throw new OwnerStoryboardRefusal(400, "Invalid storyboard picture path.");
    writeFileAtomic(target, item.bytes);
    writtenFiles.add(file);
    saved.push({
      order: item.order,
      file,
      name: item.name,
      mimeType: item.mimeType,
      bytes: item.bytes.length,
    });
  }

  const manifest: OwnerStoryboardManifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    items: saved,
  };
  writeJsonAtomic(path.join(dir, "manifest.json"), manifest);

  // Remove any stale files if the storyboard is overwritten.
  for (const existing of fs.readdirSync(dir)) {
    if (existing !== "manifest.json" && !writtenFiles.has(existing)) {
      fs.rmSync(path.join(dir, existing), { force: true });
    }
  }

  return manifest;
}

/** Reads a film's saved owner storyboard manifest, or returns null when none exists. */
export function readOwnerStoryboard(filmId: string): OwnerStoryboardManifest | null {
  if (!isSafeId(filmId)) return null;
  const file = path.join(packageDir(filmId), "storyboard", "owner", "manifest.json");
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    const parsed = manifestSchema.safeParse(raw);
    if (!parsed.success || parsed.data.items.length === 0) return null;
    return parsed.data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return null;
  }
}

/** Resolves a stored owner storyboard image path safely inside the film package, or null if invalid/missing. */
export function ownerStoryboardFilePath(filmId: string, file: string): string | null {
  if (!isSafeId(filmId) || !SAFE_STORED_FILE.test(file)) return null;
  const dir = path.join(packageDir(filmId), "storyboard", "owner");
  const target = resolveInside(dir, file);
  if (!target || !fs.existsSync(target)) return null;
  return target;
}

/** Plain-language brief text naming the owner's storyboard pictures in order, or empty string when none exist. */
export function ownerStoryboardBriefText(filmId: string): string {
  const manifest = readOwnerStoryboard(filmId);
  if (!manifest || manifest.items.length === 0) return "";
  const count = manifest.items.length;
  const intro =
    count === 1
      ? "The owner gave 1 storyboard picture (it may already show the whole storyboard). The film follows it, and aideos fills the gaps. Call aideos_get_storyboard to look at it before planning or drawing."
      : `The owner gave their own storyboard (${count} pictures, in order). The film follows these pictures in this order, and aideos fills the gaps between them. Call aideos_get_storyboard to look at them before planning or drawing.`;
  const list = manifest.items
    .map((item) => `${item.order}. storyboard/owner/${item.file} (${item.name})`)
    .join("\n");
  return `${intro}\n\n${list}`;
}
