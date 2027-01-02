/**
 * File Description: Start a film from one story and what its owner wants from it. It names the film from the first words of the story, makes an id that no other film uses, and asks the dev server to create the film and compile its first cut. The server contract is /api/projects/new, which saves the answers with the film and refuses a film without them.
 * Inputs and outputs: the story text, the vision answers and the film ids that exist -> the new film (or an error message in words a director can act on).
 * Used by: editor/src/components/shell/StartBox.tsx.
 */

import { wholeTitle } from "../../../backend/scriptIntake";
import type { Film } from "../../../src/dl/schema";
import type { OwnerStoryboardUploadItem } from "../../../src/storyboard/ownerStoryboardTypes";
import type { VisionAnswers } from "../../../src/vision";
import { jsonInit, noAnswerSentence, refusalSentence, reply } from "./ask";

/** The most ids tried when the server says an id is taken. */
const MAX_ATTEMPTS = 20;

/** The most characters in a name: the film schema limits a canvas node label to 28. */
const TITLE_CHARS = 28;

/** The opening of the story, up to 28 characters and not cut in the middle of a thought, with section markers and punctuation at the ends removed. */
export function storyTitle(story: string): string {
  const line = story
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !/^#+\s*\w*\s*$/.test(l) && !/^\[[A-Z ]+\]$/.test(l) && !/^##\s*\d+:\d+/.test(l));
  const opening = (line ?? "").replace(/^#+\s*/, "").replace(/^\[[A-Z ]+\]\s*/, "").split(/(?<=[.?!])\s+/)[0];
  const title = wholeTitle(opening, TITLE_CHARS, "");
  return title.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/** A lowercase id of letters, digits and dashes from a title, with a number added when another film has it. */
export function uniqueFilmId(title: string, taken: readonly string[]): string {
  const base =
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "film";
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

// Turns a storyboard filename into a clean short fallback title when no idea text was typed.
function storyboardTitle(files: readonly File[]): string {
  const first = files[0]?.name ?? "";
  const stem = first.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();
  const title = wholeTitle(stem, TITLE_CHARS, "");
  return title.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || "Storyboard film";
}

// Encodes one browser File into a base64 data URL.
function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error(`Could not read ${file.name}.`));
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

/** Optional start-page run settings sent alongside the vision answers. */
export interface StartFilmOptions {
  /** Whether the film pauses for a storyboard review ("show", default) or runs straight to Export ("auto"). */
  storyboardMode?: "show" | "auto";
}

/** Creates a film from the story (and optional owner storyboard pictures) and the owner's answers on the dev server and returns it. Throws an Error with a short message on failure. */
export async function startFilm(
  story: string,
  vision: VisionAnswers,
  taken: readonly string[],
  storyboard: readonly File[] = [],
  options: StartFilmOptions = {},
): Promise<Film> {
  const text = story.trim();
  if (!text && storyboard.length === 0) throw new Error("Add a story or your storyboard.");
  const title = (text ? storyTitle(text) : storyboardTitle(storyboard)) || "Film";
  const uploads: OwnerStoryboardUploadItem[] = await Promise.all(
    storyboard.map(async (file) => ({ name: file.name, dataUrl: await fileToDataUrl(file) })),
  );
  const used = [...taken];
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const id = uniqueFilmId(title, used);
    const res = await reply<{ film?: Film }>(
      "/api/projects/new",
      jsonInit("POST", {
        title,
        id,
        script: text,
        autoCompile: true,
        vision,
        ...(options.storyboardMode ? { storyboardMode: options.storyboardMode } : {}),
        ...(uploads.length > 0 ? { storyboard: uploads } : {}),
      }),
    );
    if (res.status === 409) {
      used.push(id);
      continue;
    }
    const data = res.data;
    if (res.ok && data === null) throw new Error(noAnswerSentence(res.status, null));
    if (!res.ok || !data?.film) throw new Error(refusalSentence(res, (status) => `Start failed (${status}).`));
    return data.film;
  }
  throw new Error("Start failed: every film name is taken.");
}
