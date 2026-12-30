/**
 * File Description: End-to-end Studio journey for Test Swim: opens a deliverable demo film, confirms Film | Script tabs and no Check page, starts a real Test Swim, stops it cleanly, runs a second swim to completion while opening "See the checks", checks reload persistence, and opens Settings.
 * Inputs and outputs: isolated copy of the-keeper-of-a-small with synthetic audio -> verified Studio UI, SSE progress, clean stop, full completion, and Settings view with zero browser errors.
 * Used by: The test:journeys suite and CI journey shards.
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { encodeWav } from "../pcm";
import { onlyFakeClaude } from "../testSupport/fakeClaude";
import { journey, REPO_ROOT } from "./harness";
import { chromeForJourney, startEditor, StudioPage } from "../testSupport/studioDriver";

const FIXTURE_PKG = path.join(REPO_ROOT, "backend/testSupport/fixtures/packages/the-keeper-of-a-small");

function seedDeliverableFilm(workDir: string, slug: string): void {
  const pkgDir = path.join(workDir, slug);
  fs.cpSync(FIXTURE_PKG, pkgDir, { recursive: true });
  fs.rmSync(path.join(pkgDir, "design"), { recursive: true, force: true });

  // Point soundtrack at the synthetic test library items prepared by fixtureVideosDir so CI needs no cached mp3s.
  const libPath = process.env.AIDEOS_AUDIO_LIBRARY;
  assert.ok(libPath && fs.existsSync(libPath), "AIDEOS_AUDIO_LIBRARY must be set by harness");
  const libRaw = fs.readFileSync(libPath);
  const lib = JSON.parse(libRaw.toString("utf8")) as { items: Array<{ id: string; sha256: string }> };
  const libHash = crypto.createHash("sha256").update(libRaw).digest("hex");
  const music = lib.items.find((i) => i.id === "test-music-a");
  const sfx = lib.items.find((i) => i.id === "test-sfx-card");
  assert.ok(music && sfx, "synthetic test-music-a and test-sfx-card must exist");

  // Hard-link synthetic audio cache into workDir/.audio-library so the worker finds it under workDir.
  const srcCache = path.join(path.dirname(libPath), "files");
  const dstCache = path.join(workDir, ".audio-library");
  fs.mkdirSync(dstCache, { recursive: true });
  for (const name of fs.readdirSync(srcCache)) {
    const dst = path.join(dstCache, name);
    if (!fs.existsSync(dst)) fs.copyFileSync(path.join(srcCache, name), dst);
  }

  const rawFilm = fs
    .readFileSync(path.join(pkgDir, "film.json"), "utf8")
    .replaceAll("videos/the-keeper-of-a-small/", `videos/${slug}/`);
  const film = JSON.parse(rawFilm) as {
    id: string;
    soundtrack: { library: string; sections: Array<Record<string, unknown>>; sfx: Array<Record<string, unknown>> };
    voiceover: { durationSec: number };
    [k: string]: unknown;
  };
  film.id = slug;
  film.soundtrack.library = libHash;
  film.soundtrack.sections = film.soundtrack.sections.map((sec) => ({
    ...sec,
    item: music.id,
    sha256: music.sha256,
    offsetSec: 0,
    sourceChannels: 1,
  }));
  film.soundtrack.sfx = film.soundtrack.sfx.map((fx) => ({
    ...fx,
    item: sfx.id,
    sha256: sfx.sha256,
  }));
  fs.writeFileSync(path.join(pkgDir, "film.json"), JSON.stringify(film, null, 2));

  // Generate matching spoken-level voiceover WAV so the real native render and audio checks succeed.
  const sampleRate = 24000;
  const dur = film.voiceover.durationSec || 24.57;
  const samples = new Float32Array(Math.round(sampleRate * dur));
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / sampleRate;
    samples[i] = 0.12 * Math.sin(2 * Math.PI * 220 * t) * (0.5 + 0.5 * Math.sin(t * Math.PI * 0.5));
  }
  fs.writeFileSync(path.join(pkgDir, "voiceover.wav"), encodeWav(samples, sampleRate));
}

journey("Test Swim: start, stop cleanly, run to completion with See the checks, survive reload, and open Settings", async ({ workDir }) => {
  const chrome = chromeForJourney("the Test Swim journey");
  if (!chrome) return;
  const slug = "swim-demo";
  seedDeliverableFilm(workDir, slug);
  // Isolate from real AI CLIs and user HOME while preserving ffmpeg/ffprobe for native rendering.
  const bin = path.join(workDir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const tool of ["ffmpeg", "ffprobe"]) {
    const found = pathDirs.map((d) => path.join(d, tool)).find((f) => fs.existsSync(f));
    if (found && !fs.existsSync(path.join(bin, tool))) fs.symlinkSync(fs.realpathSync(found), path.join(bin, tool));
  }
  const restoreEnv = onlyFakeClaude(bin);
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.goto(`${server.url}?film=${slug}#cut`);

    // 1. Film | Script tabs are always visible in the header, Check page is gone, Test swim sits beside Export.
    await page.waitFor(`document.querySelector('[data-testid="header-test-swim"]')`, "Test swim header button");
    const tabLabels = await page.eval<string[]>(`[...document.querySelectorAll('[aria-label="Pages of this film"] [role="tab"]')].map(el => el.textContent.trim())`);
    assert.deepEqual(tabLabels, ["Film", "Script"]);

    // 2. Open Test Swim -> Start -> verify running -> Stop cleanly.
    await page.clickButton("Test swim");
    await page.waitFor(`document.querySelector('[data-testid="start-test-swim"]')`, "Start test swim button");
    await page.clickButton("Start test swim");
    await page.waitFor(`document.querySelector('[data-testid="test-swim-running"]')`, "running Test Swim view", 15000);
    await page.clickButton("Stop", { exact: true });
    await page.waitFor(`document.body.innerText.includes("Test swim stopped")`, "clean stopped message", 15000);

    // 3. Run a second swim to the end, opening "See the checks" via the fish along the way.
    await page.clickButton("Run test swim");
    await page.waitFor(`document.querySelector('[data-testid="test-swim-running"]')`, "second running Test Swim", 15000);
    await page.eval(`document.querySelector('.ts-fish-btn')?.click()`);
    await page.waitFor(`document.body.innerText.includes("See the checks")`, "See the checks popover", 5000);
    await page.clickButton("See the checks");
    await page.waitFor(`document.querySelector('[data-testid="test-swim-inside"]')`, "See the checks view", 5000);

    // Wait for the real checkFilm() run to finish (passed or problems).
    await page.waitFor(
      `Boolean(document.querySelector('[data-testid="test-swim-passed"], [data-testid="test-swim-problems"]'))`,
      "Test Swim to finish checking the film",
      90000,
    );
    const finishedTestId = await page.eval<string>(
      `document.querySelector('[data-testid="test-swim-passed"], [data-testid="test-swim-problems"]').getAttribute('data-testid')`,
    );
    assert.ok(finishedTestId === "test-swim-passed" || finishedTestId === "test-swim-problems");
    // acceptance.json must NOT be created or modified by a Test Swim.
    assert.equal(fs.existsSync(path.join(workDir, slug, "acceptance.json")), false, "Test Swim must never write acceptance.json");

    // 4. Reload the page and confirm the saved Test Swim state survives reload.
    await page.reload();
    await page.waitFor(`document.querySelector('[data-testid="header-test-swim"]')`, "header after reload");
    await page.eval(`document.querySelector('[data-testid="header-test-swim"]').click()`);
    await page.waitFor(
      `Boolean(document.querySelector('[data-testid="${finishedTestId}"]'))`,
      "restored Test Swim state after reload",
      10000,
    );

    // 5. Open Settings from the header gear and confirm YouTube, Team, and Appearance sections render.
    await page.clickButton("Close");
    await page.clickButton("Settings");
    await page.waitFor(`document.querySelector('[data-testid="studio-settings"]')`, "Settings page");
    const settingsText = await page.eval<string>(`document.querySelector('[data-testid="studio-settings"]').innerText`);
    assert.match(settingsText, /YouTube channel/);
    assert.match(settingsText, /Team & subscriptions/);
    assert.match(settingsText, /Appearance/);
    assert.deepEqual(page.errors, [], "zero browser errors");
  } finally {
    await page?.close();
    server.stop();
    restoreEnv();
  }
});
