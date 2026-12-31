/**
 * File Description: Request hygiene for the Studio HTTP API: the one id pattern that may become a folder or file name, and JSON request bodies that are read with a byte cap so a huge or endless upload cannot exhaust the server's memory.
 * Inputs and outputs: ids, URL path pieces, request headers and request body streams -> an id check, a decoded and folder-contained path, a declared-size check, and a parsed JSON body or a rejection.
 * Used by: backend/server/studioServer.ts, backend/server/http.ts, backend/server/routes/media.ts, backend/server/routes/export.ts, backend/server/routes/scripts.ts, backend/server/routes/voiceover.ts, backend/server/routes/projects.ts, backend/studioRequest.test.ts, backend/studioRequestLive.test.ts.
 */

import path from "node:path";
import type { IncomingHttpHeaders } from "node:http";
import { ASSET_UPLOAD_BODY_LIMIT_BYTES } from "./assets/limits";

/** The pattern every film id, shot id and project id follows (the same one `src/dl/schema.ts` enforces on films and shots). */
export const SAFE_ID = /^[a-z0-9-]+$/;

/** True when `value` is a string that is safe to join onto a folder path: lowercase letters, digits and dashes only. */
export function isSafeId(value: unknown): value is string {
  return typeof value === "string" && SAFE_ID.test(value);
}

/** Decodes one URL path piece, or returns null when it is not valid percent-encoding (decodeURIComponent would throw). */
export function safeDecodeURIComponent(piece: string): string | null {
  try {
    return decodeURIComponent(piece);
  } catch {
    return null;
  }
}

/** The absolute path of `relative` under `root`, or null when it would leave `root` (a `..` step, an absolute path, a NUL byte). */
export function resolveInside(root: string, relative: string): string | null {
  if (relative.includes("\0")) return null;
  const base = path.resolve(root);
  const target = path.resolve(base, relative);
  return target === base || target.startsWith(base + path.sep) ? target : null;
}

/** The largest JSON body most routes accept: a film manifest or script with room to spare. */
export const DEFAULT_BODY_LIMIT_BYTES = 32 * 1024 * 1024;

/** The largest upload body: a media file as base64 inside JSON, which must still fit one string in memory. */
export const UPLOAD_BODY_LIMIT_BYTES = 256 * 1024 * 1024;

/** The largest new-project body: enough for up to 64 MB of base64-encoded owner storyboard pictures plus the script and vision answers. */
const OWNER_STORYBOARD_BODY_LIMIT_BYTES = 96 * 1024 * 1024;

/** Thrown when a request body is larger than its route allows. */
export class BodyTooLargeError extends Error {
  readonly status = 413;

  /** Builds the error naming the cap that was exceeded. */
  constructor(limitBytes: number) {
    super(`Request body is larger than the ${Math.round(limitBytes / (1024 * 1024))} MB this route accepts`);
    this.name = "BodyTooLargeError";
  }
}

/** The body cap of a request URL: a base64 media upload gets the large cap, a streamed asset upload the per-file asset limit, everything else the default. */
export function bodyLimitFor(requestUrl: string | undefined): number {
  const pathname = (requestUrl ?? "").split("?")[0];
  if (pathname === "/api/assets/upload" || pathname === "/api/raw-clip/start") return ASSET_UPLOAD_BODY_LIMIT_BYTES;
  if (pathname === "/api/projects/new") return OWNER_STORYBOARD_BODY_LIMIT_BYTES;
  // A chat message carries its pictures in the request itself.
  return pathname === "/api/media/upload" || pathname.startsWith("/api/chat/") ? UPLOAD_BODY_LIMIT_BYTES : DEFAULT_BODY_LIMIT_BYTES;
}

/** True when the request announces (by Content-Length) a body larger than its route allows, so it can be refused before a byte is read. */
export function declaredBodyTooLarge(headers: IncomingHttpHeaders, requestUrl: string | undefined): boolean {
  const declared = Number(headers["content-length"]);
  return Number.isFinite(declared) && declared > bodyLimitFor(requestUrl);
}

/**
 * Reads a whole request body as JSON, rejecting with `BodyTooLargeError` as soon as more than `maxBytes`
 * have arrived (a chunked body has no Content-Length to check up front) and with "body is not JSON"
 * when the bytes do not parse.
 */
export async function readJsonBody(body: AsyncIterable<Buffer | string>, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    size += bytes.length;
    if (size > maxBytes) throw new BodyTooLargeError(maxBytes);
    chunks.push(bytes);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("body is not JSON");
  }
}
