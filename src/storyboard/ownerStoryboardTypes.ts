/**
 * File Description: Shared types, size and count limits, and pure client-side file checks for the owner's own storyboard pictures added on the Start page. Browser-safe so the editor and server share one set of rules and plain messages.
 * Inputs and outputs: file metadata (name, type, size) and existing counts/bytes -> accepted files and plain-language refusal messages.
 * Used by: editor/src/components/shell/StartBox.tsx, editor/src/components/shell/StoryboardStrip.tsx, editor/src/state/startFilm.ts, backend/storyboard/ownerStoryboard.ts.
 */

const OWNER_STORYBOARD_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type OwnerStoryboardMime = (typeof OWNER_STORYBOARD_MIME_TYPES)[number];

/** HTML file input accept filter for owner storyboard pictures. */
export const OWNER_STORYBOARD_ACCEPT = "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp";

/** Maximum number of storyboard pictures the owner can attach to one film on Start. */
export const MAX_OWNER_STORYBOARD_COUNT = 24;

/** Maximum size of a single storyboard picture (10 MB). */
export const MAX_OWNER_STORYBOARD_FILE_BYTES = 10 * 1024 * 1024;

/** Maximum combined size of all storyboard pictures for one film (64 MB). */
export const MAX_OWNER_STORYBOARD_TOTAL_BYTES = 64 * 1024 * 1024;

/** One saved owner storyboard picture inside a film's folder. */
export interface OwnerStoryboardItem {
  /** 1-based position in the owner's chosen order. */
  order: number;
  /** Server-generated safe filename inside storyboard/owner/. */
  file: string;
  /** Sanitized original filename shown as a label. */
  name: string;
  mimeType: OwnerStoryboardMime;
  bytes: number;
}

/** Manifest stored at <film>/storyboard/owner/manifest.json. */
export interface OwnerStoryboardManifest {
  version: 1;
  createdAt: string;
  items: OwnerStoryboardItem[];
}

/** One picture uploaded from the Start page when creating a film. */
export interface OwnerStoryboardUploadItem {
  name: string;
  dataUrl: string;
}

const ALLOWED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".m4v", ".mkv"]);

function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

/** True when a file looks like a video clip dropped onto the Start box. */
export function isStartVideoFile(file: { name: string; type: string }): boolean {
  if (file.type.startsWith("video/")) return true;
  return VIDEO_EXTENSIONS.has(fileExtension(file.name));
}

// True when a file has an accepted storyboard image MIME type or extension.
function isAllowedStoryboardPicture(file: { name: string; type: string }): boolean {
  const type = file.type.toLowerCase();
  if ((OWNER_STORYBOARD_MIME_TYPES as readonly string[]).includes(type)) return true;
  return type === "" && ALLOWED_EXTENSIONS.has(fileExtension(file.name));
}

/** Checks a batch of newly chosen or dropped pictures against the count, type, and size limits. */
export function checkOwnerStoryboardFiles<T extends { name: string; type: string; size: number }>(
  files: readonly T[],
  existingCount: number,
  existingBytes: number,
): { accepted: T[]; errors: string[] } {
  const accepted: T[] = [];
  const errors: string[] = [];
  let count = existingCount;
  let totalBytes = existingBytes;
  let countExceeded = false;
  let totalExceeded = false;

  for (const file of files) {
    const label = file.name.trim() || "This file";
    if (!isAllowedStoryboardPicture(file)) {
      errors.push(`${label} is not a PNG, JPEG or WebP picture.`);
      continue;
    }
    if (file.size <= 0) {
      errors.push(`${label} is empty.`);
      continue;
    }
    if (file.size > MAX_OWNER_STORYBOARD_FILE_BYTES) {
      errors.push(`${label} is larger than ${Math.round(MAX_OWNER_STORYBOARD_FILE_BYTES / (1024 * 1024))} MB.`);
      continue;
    }
    if (count >= MAX_OWNER_STORYBOARD_COUNT) {
      if (!countExceeded) {
        errors.push(`You can add up to ${MAX_OWNER_STORYBOARD_COUNT} storyboard pictures.`);
        countExceeded = true;
      }
      continue;
    }
    if (totalBytes + file.size > MAX_OWNER_STORYBOARD_TOTAL_BYTES) {
      if (!totalExceeded) {
        errors.push(`Your storyboard pictures are larger than ${Math.round(MAX_OWNER_STORYBOARD_TOTAL_BYTES / (1024 * 1024))} MB in all.`);
        totalExceeded = true;
      }
      continue;
    }
    accepted.push(file);
    count += 1;
    totalBytes += file.size;
  }

  return { accepted, errors };
}
