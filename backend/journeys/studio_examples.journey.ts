/**
 * File Description: Exercises the shipped examples opening from Films behind a proxy and opening a portrait-only film in Cut at 9:16.
 * Inputs and outputs: Shipped films -> opened example films and portrait aspect selection without browser errors.
 * Used by: The test:journeys suite and CI journey shards.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey } from "./harness";
import { encodeWav } from "../pcm";
import { readFilm, packageDir } from "../pipeline/filmStore";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { chromeForJourney, startEditor, StudioPage } from "../testSupport/studioDriver";

// Opens a listed film through the Films card.
async function openExample(page: StudioPage, slug: string): Promise<void> {
  const card = `[role="button"][data-film="${slug}"]`;
  await page.waitFor(`document.querySelector('${card}') && !document.querySelector('${card}').closest('[inert]')`, `${slug} in Films`);
  await page.eval(`document.querySelector('${card}').click()`);
  await page.waitFor(`document.querySelector('header [title="${slug}"]')`, `${slug} to open`);
}

// Reproduces the hosted deployment where Films listed examples that the Studio could not open without a personal package.
journey("Studio opens both shipped examples without a personal package", async ({ workDir }) => {
  const chrome = chromeForJourney("the Studio examples journey");
  if (!chrome) return;
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.send("Network.enable");
    await page.send("Network.setExtraHTTPHeaders", { headers: { "X-Forwarded-Host": "aideos.vercel.app" } });
    await page.goto(`${server.url}#films`);
    for (const slug of ["diagram-parts", "hello-scene"]) {
      await openExample(page, slug);
      await page.clickButton("Films", { exact: true });
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});

journey("Studio opens a portrait-only film in Cut at 9:16", async ({ workDir }) => {
  const chrome = chromeForJourney("the portrait journey");
  if (!chrome) return;
  const example = readFilm("hello-scene");
  assert.ok(example);
  const id = "portrait-only";
  writeFixtureFilm(id, { ...example, id, voiceover: { src: `videos/${id}/voiceover.wav`, volume: 1 }, production: { formats: ["reel"] } });
  fs.cpSync(packageDir(id), path.join(workDir, id), { recursive: true });
  fs.writeFileSync(path.join(workDir, id, "voiceover.wav"), encodeWav(new Float32Array(16000), 16000));
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.goto(`${server.url}?film=${id}#cut`);
    const selected = 'document.querySelector(\'[aria-label="Output format"] [aria-selected="true"]\')';
    await page.waitFor(`document.querySelector('header [title="${id}"]') && ${selected}`, "portrait film in Cut");
    assert.equal(await page.eval(`${selected}.title`), "1080 by 1920");
  } finally {
    await page?.close();
    server.stop();
  }
});
