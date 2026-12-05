/**
 * File Description: Real studio journey for a film whose legacy sfx entries carry durationSec. Slice 8 moved the Studio preview from the Remotion Player (whose Html5Audio tag limit this journey guarded) to the native renderer, which does not mix legacy music and effects: the preview must say so, with the reasons, and raise no browser error.
 * Inputs and outputs: short film with voiceover, music and eight legacy sfx, opened in headless Chrome -> the "cannot be previewed natively yet" state naming the legacy audio, and no browser error.
 * Used by: npm run test:journeys (the CI journeys job).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { journey, REPO_ROOT } from "./harness";
import { findChromeBinary } from "../scene/renderStill";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { writeFilm, packageDir } from "../pipeline/filmStore";
import { getVideosDir } from "../videoPackageLoader";
import type { Film } from "../../src/dl/schema";

const SLUG = "journey-legacy-sfx-preview";
const SFX_COUNT = 8;

// Writes a silent mono WAV so the journey needs no recording and no tone synthesis.
function silentWav(file: string, seconds: number): void {
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", String(seconds), file]);
}

journey("legacy sfx with durationSec: the studio preview says the native renderer cannot mix them, with no browser error", async () => {
  const chrome = findChromeBinary();
  if (!chrome) {
    if (process.env.AIDEOS_SMOKE_REQUIRED === "1") throw new Error("Chrome required for the legacy sfx preview journey");
    return;
  }
  const pkgDir = packageDir(SLUG);
  fs.mkdirSync(path.join(pkgDir, "audio"), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene/visuals"), path.join(pkgDir, "visuals"), { recursive: true });
  silentWav(path.join(pkgDir, "voiceover.wav"), 12);
  silentWav(path.join(pkgDir, "audio/music.wav"), 12);
  silentWav(path.join(pkgDir, "audio/sfx-tick.wav"), 0.2);

  const film: Film = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "examples/hello-scene/film.json"), "utf8"));
  film.id = SLUG;
  film.voiceover = { src: `videos/${SLUG}/voiceover.wav`, volume: 0.7 };
  film.music = { src: `videos/${SLUG}/audio/music.wav`, volume: 1, duckUnderVoiceover: true };
  // Eight short effects inside the first four seconds: with voiceover and music that is ten tags if none unmounts.
  film.sfx = Array.from({ length: SFX_COUNT }, (_, i) => ({
    timeSec: 0.2 + i * 0.4,
    src: `videos/${SLUG}/audio/sfx-tick.wav`,
    volume: 0.35,
    durationSec: 0.2,
  }));
  writeFilm(SLUG, film, { owner: true });

  const server = await startEditor(getVideosDir());
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.goto(server.url);
    await page.eval(`localStorage.setItem('aideos_active_film_id', ${JSON.stringify(SLUG)})`);
    await page.goto(`${server.url}#cut`);
    await page.reload();
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'unsupported'`, "the preview to refuse the legacy audio", 30000);
    const text = await page.eval<string>(`document.body.innerText`);
    assert.match(text, /cannot be previewed natively yet/, "the preview names its refusal");
    assert.match(text, /legacy music, effects and timeline audio clips are not mixed natively/, "the preview gives the reason");
    assert.deepEqual(page.errors, [], "the preview refused the film without a browser error");
  } finally {
    await page?.close();
    server.stop();
  }
});
