/**
 * File Description: Exercises the shipped examples in Look, both behind a proxy and with a local plan.
 * Inputs and outputs: Shipped films and a malformed local plan -> visible shots, artwork, times and plan guidance.
 * Used by: The test:journeys suite and CI journey shards.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey, REPO_ROOT } from "./harness";
import { encodeWav } from "../pcm";
import { readFilm, packageDir } from "../pipeline/filmStore";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { findChromeBinary } from "../scene/chromeBinary";
import { startEditor, StudioPage } from "../testSupport/studioDriver";

// Opens a listed film through the same Films card and Look tab a viewer uses.
async function openLook(page: StudioPage, slug: string): Promise<void> {
  const card = `[role="button"][data-film="${slug}"]`;
  await page.waitFor(`document.querySelector('${card}') && !document.querySelector('${card}').closest('[inert]')`, `${slug} in Films`);
  await page.eval(`document.querySelector('${card}').click()`);
  await page.waitFor(`document.querySelector('header [title="${slug}"]') && location.hash === "#script"`, `${slug} to open`);
  await page.clickButton("Look", { exact: true });
}

// Reproduces the hosted deployment where Films listed examples that Look could not read.
journey("Studio opens both shipped examples in Look without a personal package", async ({ workDir }) => {
  const chrome = findChromeBinary();
  if (!chrome) {
    if (process.env.AIDEOS_SMOKE_REQUIRED === "1") throw new Error("Chrome required for the Studio examples journey");
    return;
  }
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.send("Network.enable");
    await page.send("Network.setExtraHTTPHeaders", { headers: { "X-Forwarded-Host": "aideos.vercel.app" } });
    await page.goto(`${server.url}#films`);
    for (const slug of ["diagram-parts", "hello-scene"]) {
      await openLook(page, slug);
      const selector = 'select[aria-label="Shot"] option';
      await page.waitFor(`document.querySelector('${selector}') || document.body.innerText.includes("Look did not load")`, `Look for ${slug}`);
      assert.ok(await page.eval(`document.querySelectorAll('${selector}').length > 0`), `Look failed to load shots for ${slug}`);
      await page.clickButton("Films", { exact: true });
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});

// Reproduces the broken thumbnails, wrapped times and raw validator output in the Look panel.
journey("Look shows example artwork, single-line shot times and a short invalid plan message", async ({ workDir }) => {
  const chrome = findChromeBinary();
  if (!chrome) {
    if (process.env.AIDEOS_SMOKE_REQUIRED === "1") throw new Error("Chrome required for the Studio artwork journey");
    return;
  }
  const film = path.join(workDir, "hello-scene");
  fs.cpSync(path.join(REPO_ROOT, "examples", "hello-scene"), film, { recursive: true });
  fs.mkdirSync(path.join(film, "design"), { recursive: true });
  fs.writeFileSync(path.join(film, "design", "look.json"), "{}");
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.goto(`${server.url}#films`);
    await openLook(page, "hello-scene");
    await page.waitFor('document.body.innerText.includes("look.json")', "invalid plan notice");
    const svg = await fetch(new URL("/examples/hello-scene/visuals/nodes.svg", server.url));
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get("content-type") ?? "", /^image\/svg\+xml\b/);
    // Every scene shows how it really looks; its artwork stands in where that still cannot be made.
    const stills = '[...document.querySelectorAll("main ol img")]';
    await page.waitFor(`${stills}.length === 3 && ${stills}.every(img => { img.loading = "eager"; return img.complete && img.naturalWidth > 0; })`, "a still of each scene", 60000);
    assert.deepEqual(await page.eval(`${stills}.map(img => img.alt)`), ["Scene 1", "Scene 2", "Scene 3"]);
    await page.eval(`${stills}.forEach(img => { img.src = "/api/preview/picture?film=hello-scene&scene=no-such-scene"; })`);
    await page.waitFor(`${stills}.length === 4 && ${stills}.every(img => img.complete)`, "shot artwork to load");
    const artwork = await page.eval('[...document.querySelectorAll("main ol img")].filter(img => img.naturalWidth > 0).map(img => img.alt)');
    assert.deepEqual(artwork, ["nodes", "query", "query", "query"]);
    const times = await page.eval(`[...document.querySelectorAll("main ol button div")]
      .filter(el => /^\\d+:\\d\\d-\\d+:\\d\\d$/.test(el.textContent))
      .filter(el => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) && el.scrollWidth <= el.clientWidth)
      .map(el => el.textContent)`);
    assert.deepEqual(times, ["0:00-0:03", "0:03-0:06", "0:06-0:10"]);
    const text = await page.eval<string>("document.body.innerText");
    assert.match(text, /look\.json.*schema.*aideos\.look\/1/);
    assert.doesNotMatch(text, /invalid_union/);
    await page.eval('document.querySelector("main ol img").src = "/examples/hello-scene/visuals/missing.svg"');
    await page.waitFor('document.querySelector(\'main ol [role="img"]\')?.innerText === "nodes"', "readable missing artwork label");
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});

journey("Studio opens a portrait-only film in Cut at 9:16", async ({ workDir }) => {
  const chrome = findChromeBinary();
  if (!chrome) {
    if (process.env.AIDEOS_SMOKE_REQUIRED === "1") throw new Error("Chrome required for the portrait journey");
    return;
  }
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
