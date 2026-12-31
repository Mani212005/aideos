/**
 * File Description: Opens one film in the real Studio for a journey: the stand-in claude on the PATH (and, when asked, a stand-in voice), the editor server, and Chrome on the cut view with that film active, once the chat says Claude is ready. Everything is closed afterwards.
 * Inputs and outputs: a work folder, a film id, the journey's steps and an optional stand-in voice -> the page, a chat text check and the stand-in claude's runs, handed to the steps.
 * Used by: backend/journeys/chat_spoken_words.journey.ts, backend/journeys/film_comments.journey.ts, backend/journeys/undo_asks.journey.ts.
 */

import path from "node:path";
import { findChromeBinary } from "../scene/chromeBinary";
import { getVideosDir } from "../videoPackageLoader";
import { installFakeClaude, onlyFakeClaude } from "./fakeClaude";
import { startEditor, StudioPage } from "./studioDriver";

/** What the steps get: the page, a check that the chat shows a text, and the runs of the stand-in claude. */
export interface StudioDesk {
  page: StudioPage;
  says: (text: string) => string;
  calls: ReturnType<typeof installFakeClaude>;
}

/** Opens `slug` in the real Studio with the stand-in claude, runs `body`, and closes the page, the server and the voice whatever happens. */
export async function inStudio(workDir: string, slug: string, body: (desk: StudioDesk) => Promise<void>, options: { voice?: () => Promise<{ url: string; close: () => void }> } = {}): Promise<void> {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is needed for this journey");
  const bin = path.join(workDir, "bin");
  const calls = installFakeClaude(bin);
  const voice = options.voice ? await options.voice() : undefined;
  const realMakersBack = onlyFakeClaude(bin);
  const { AIDEOS_VCD_URL: voiceBefore } = process.env;
  if (voice) Object.assign(process.env, { AIDEOS_VCD_URL: voice.url });
  const server = await startEditor(getVideosDir());
  if (voice) Object.assign(process.env, { AIDEOS_VCD_URL: voiceBefore });
  realMakersBack();
  const page = await StudioPage.open(chrome);
  const says = (text: string) => `document.querySelector('[data-testid="film-chat"]')?.innerText.includes(${JSON.stringify(text)})`;
  try {
    await page.goto(server.url);
    await page.eval(`localStorage.setItem('aideos_active_film_id', ${JSON.stringify(slug)})`);
    await page.goto(`${server.url}#cut`);
    await page.reload();
    await page.waitFor(`document.querySelector('[data-testid="film-chat"][aria-label="Talk to Claude"][data-maker-state="ready"]')`, "the panel to have Claude ready", 60_000);
    await body({ page, says, calls });
  } finally {
    await page.close();
    server.stop();
    voice?.close();
  }
}
