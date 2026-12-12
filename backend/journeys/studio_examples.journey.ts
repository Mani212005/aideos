/**
 * File Description: Exercises Look on an examples-only Studio behind a proxy.
 * Inputs and outputs: Empty personal package directory and the two shipped films -> both open with shots in Look.
 * Used by: The test:journeys suite and CI journey shards.
 */

import assert from "node:assert/strict";
import { journey } from "./harness";
import { findChromeBinary } from "../scene/renderStill";
import { startEditor, StudioPage } from "../testSupport/studioDriver";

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
      const card = `[role="button"][aria-label="${slug}"]`;
      await page.waitFor(`document.querySelector('${card}') && !document.querySelector('${card}').closest('[inert]')`, `${slug} in Films`);
      await page.eval(`document.querySelector('${card}').click()`);
      await page.waitFor(`document.querySelector("header")?.innerText.includes("${slug}") && location.hash === "#script"`, `${slug} to open`);
      await page.clickButton("Look", { exact: true });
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
