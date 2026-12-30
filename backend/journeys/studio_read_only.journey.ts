/**
 * File Description: Reproduces a non-local Studio session where dispatch and preview were refused.
 * Inputs and outputs: A proxied page and a scratch copy of hello-scene -> read-only browsing with local startup guidance.
 * Used by: The test:journeys suite and CI journey shards.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey, REPO_ROOT } from "./harness";
import { chromeForJourney, startEditor, StudioPage } from "../testSupport/studioDriver";

// A forwarded HTTP page exercises the same non-local decisions without exposing a server to the network.
journey("Non-local Studio keeps films browsable, redirects legacy #look links, and explains how to edit locally", async ({ workDir }) => {
  const chrome = chromeForJourney("the read-only Studio journey");
  if (!chrome) return;
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), path.join(workDir, "hello-scene"), { recursive: true });
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.send("Network.enable");
    await page.send("Network.setExtraHTTPHeaders", { headers: { "X-Forwarded-Host": "studio.example" } });
    await page.goto(server.url);
    await page.eval(`localStorage.setItem("aideos_active_film_id", "hello-scene")`);
    // Legacy #look links fall back to the Film view cleanly.
    await page.goto(`${server.url}#look`);
    await page.reload();
    await page.waitFor(`document.body.innerText.includes("Read-only")`, "the read-only notice");
    assert.doesNotMatch(await page.eval<string>("document.body.innerText"), /Retry|Origin is not allowed/);
    for (const label of ["Export", "Saved"]) {
      assert.ok(await page.eval(`[...document.querySelectorAll("button")].some(b => b.innerText.trim() === "${label}" && b.matches(":disabled"))`), label);
    }
    await page.clickButton("Agent", { exact: true });
    await page.waitFor(`document.querySelector('[role="dialog"]')`, "the Agent sheet");
    assert.match(await page.eval<string>(`document.querySelector('[role="dialog"]').innerText`), /aideos studio/);
    await page.clickButton("Close sheet");
    await page.clickButton("Films", { exact: true });
    await page.waitFor(`document.querySelector('[data-testid="films-home"]')`, "the Films home");
    assert.match(await page.eval<string>("document.body.innerText"), /Read-only/);
    assert.ok(await page.eval(`!document.querySelector("#start-story:enabled")`));
    assert.deepEqual(page.errors, []);
  } finally {
    await page?.close();
    server.stop();
  }
});
