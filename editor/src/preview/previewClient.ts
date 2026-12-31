/**
 * File Description: The editor's client of the native preview routes (backend/preview/previewRoutes.ts): opens a preview session of a film in one format, fetches one exact frame (PNG, the export's pixels) or a run of playback frames (JPEG, drawn in parallel by the native worker) as decoded bitmaps with the caption cards each draws, and measures caption words in the font that draws them.
 * Inputs and outputs: a film, a format and frame numbers -> session facts (or the reasons the native renderer cannot draw the film yet), decoded frames and caption word widths.
 * Used by: editor/src/preview/FilmPreviewCanvas.tsx and editor/src/components/captions/CaptionObject.tsx.
 */

import type { Film } from "../../../src/dl/schema";

/** A format of the film as the native renderer names it. */
export type PreviewFormat = "long" | "reel";

/** One caption card a frame draws, in composition pixels, with the phrase it shows (the preview engine's own type). */
import type { PreviewCaptionCard } from "../../../backend/preview/previewEngine";
export type { PreviewCaptionCard };

/** An open session, or why the film cannot be previewed natively. */
export type PreviewSession =
  | { supported: true; session: string; film: string; format: PreviewFormat; width: number; height: number; fps: number; durationFrames: number; audio: string | null; held?: string }
  | { supported: false; kind: "unsupported" | "unavailable"; reasons: string[] };

/** A decoded frame ready to draw. */
export interface PreviewBitmap {
  frame: number;
  /** True for the lossless full-size frame (the export's pixels); false for a playback JPEG. */
  exact: boolean;
  bitmap: ImageBitmap;
  captions: PreviewCaptionCard[];
}

/** The session is gone from the server (evicted or the server restarted): open it again. */
export class PreviewSessionGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewSessionGoneError";
  }
}

/** Why the preview failed: one sentence for the owner, and the details to copy. */
export class PreviewFault extends Error {
  readonly details: string;
  constructor(message: string, details: string) {
    super(message);
    this.name = "PreviewFault";
    this.details = details;
  }
}

/** Reads a failed response. */
async function failure(response: Response, what: string): Promise<Error> {
  let message = "This film cannot be shown right now.";
  let details = `${what} failed (HTTP ${response.status})`;
  try {
    const body = (await response.json()) as { error?: unknown; code?: unknown; details?: unknown };
    if (typeof body.error === "string") message = body.error;
    if (typeof body.details === "string") details = `${details}: ${body.details}`;
    if (body.code === "session_gone") return new PreviewSessionGoneError(message);
  } catch {
    /* A proxy error page is not JSON; the status says enough. */
  }
  return new PreviewFault(message, details);
}

/** Opens (or reuses) the preview session of a film in one format. */
export async function openPreviewSession(
  film: Film,
  format: PreviewFormat,
  options: { refresh?: string; signal?: AbortSignal } = {},
): Promise<PreviewSession> {
  const response = await fetch("/api/preview/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ film, format, ...(options.refresh ? { refresh: options.refresh } : {}) }),
    signal: options.signal,
  });
  // Retrying cannot change the page origin. Keep allowed hosted previews on the normal session path.
  if (response.status === 403) {
    return { supported: false, kind: "unavailable", reasons: ["Open Studio on the local machine to preview this film."] };
  }
  if (!response.ok) throw await failure(response, "Opening the preview");
  return (await response.json()) as PreviewSession;
}

/** Fetches and decodes the exact full-size frame (lossless PNG). */
export async function fetchExactFrame(session: string, frame: number, signal?: AbortSignal): Promise<PreviewBitmap> {
  const response = await fetch(`/api/preview/frame?session=${session}&frame=${frame}&encoding=png`, { signal });
  if (!response.ok) throw await failure(response, `Drawing frame ${frame}`);
  const meta = JSON.parse(response.headers.get("X-Aideos-Frame") ?? "{}") as { captions?: PreviewCaptionCard[] };
  const bitmap = await createImageBitmap(await response.blob());
  return { frame, exact: true, bitmap, captions: meta.captions ?? [] };
}

/** Fetches and decodes a run of playback frames (JPEG at `width` pixels wide), drawn in parallel by the worker. */
export async function fetchPlaybackFrames(session: string, from: number, count: number, width: number, signal?: AbortSignal): Promise<PreviewBitmap[]> {
  const response = await fetch(`/api/preview/frames?session=${session}&from=${from}&count=${count}&encoding=jpeg&width=${width}`, { signal });
  if (!response.ok) throw await failure(response, `Drawing frames ${from} to ${from + count - 1}`);
  const data = new Uint8Array(await response.arrayBuffer());
  const indexLength = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0);
  const index = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + indexLength))) as Array<{ frame: number; bytes: number; captions: PreviewCaptionCard[] }>;
  let offset = 4 + indexLength;
  const parts = index.map((entry) => {
    const bytes = data.slice(offset, offset + entry.bytes);
    offset += entry.bytes;
    return { entry, bytes };
  });
  if (offset !== data.length) throw new Error(`Drawing frames ${from} to ${from + count - 1}: the reply is ${data.length} bytes, its index names ${offset}`);
  return Promise.all(
    parts.map(async ({ entry, bytes }) => ({
      frame: entry.frame,
      exact: false,
      bitmap: await createImageBitmap(new Blob([bytes], { type: "image/jpeg" })),
      captions: entry.captions,
    })),
  );
}

/** The widths of caption words in the font and size the session's captions are drawn in; null when it shows no captions. */
export async function fetchCaptionWidths(session: string, texts: string[], signal?: AbortSignal): Promise<number[] | null> {
  const response = await fetch("/api/preview/caption-widths", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session, texts }),
    signal,
  });
  if (!response.ok) throw await failure(response, "Measuring the captions");
  return ((await response.json()) as { widths: number[] | null }).widths;
}

/** The URL of a mixed soundtrack by its audio key (from the session facts). */
export function previewAudioUrl(audioKey: string): string {
  return `/api/preview/audio?key=${audioKey}`;
}
