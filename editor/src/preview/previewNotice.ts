/**
 * File Description: Pure status/fault notice rules for FilmPreviewCanvas: keeps the last good picture and hides raw file-name errors while a model is actively working on the film.
 * Inputs and outputs: preview error, server held reason, and whether a model is working -> calm updating notice or honest fault banner.
 * Used by: editor/src/preview/FilmPreviewCanvas.tsx and backend/preview/previewParallel.test.ts.
 */

export type PreviewNotice =
  | { kind: "updating"; message: string }
  | { kind: "held" | "error"; message: string; details: string };

/** Derives what banner (if any) the preview canvas shows over the picture. Never leaks raw file-name errors while a model is actively working. */
export function previewNotice(input: {
  error: { message: string; details: string } | null;
  held?: string;
  working?: boolean;
}): PreviewNotice | null {
  if (!input.error && !input.held) return null;
  if (input.working) return { kind: "updating", message: "Updating the picture..." };
  if (input.error) return { kind: "error", message: input.error.message, details: input.error.details };
  return {
    kind: "held",
    message: "The last change cannot be shown yet, so this is the picture from before it.",
    details: input.held!,
  };
}
