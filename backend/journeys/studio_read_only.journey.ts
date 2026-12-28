/**
 * File Description: Reproduces a non-local Studio session where dispatch and preview were refused.
 * Inputs and outputs: A proxied page and a scratch copy of hello-scene -> read-only browsing with local startup guidance.
 * Used by: The test:journeys suite and CI journey shards.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey, REPO_ROOT } from "./harness";
import { findChromeBinary } from "../scene/chromeBinary";
import { startEditor, StudioPage } from "../testSupport/studioDriver";

// A forwarded HTTP page exercises the same non-local decisions without exposing a server to the network.
journey("Non-local Studio keeps Look browsable and explains how to edit locally", async ({ workDir }) => {
  const chrome = findChromeBinary();
  if (!chrome) {
    if (process.env.AIDEOS_SMOKE_REQUIRED === "1") throw new Error("Chrome required for the read-only Studio journey");
    return;
  }
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), path.join(workDir, "hello-scene"), { recursive: true });
  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.send("Network.enable");
    await page.send("Network.setExtraHTTPHeaders", { headers: { "X-Forwarded-Host": "studio.example" } });
    await page.goto(server.url);
    await page.eval(`localStorage.setItem("aideos_active_film_id", "hello-scene")`);
    await page.goto(`${server.url}#look`);
    await page.reload();
    await page.waitFor(`document.querySelector('[data-preview-state="error"], [data-preview-state="unsupported"]')`, "the refused preview");
    assert.match(await page.eval<string>("document.body.innerText"), /Read-only/);
    assert.doesNotMatch(await page.eval<string>("document.body.innerText"), /Retry|Origin is not allowed/);
    assert.equal(await page.eval(`document.querySelector('input[aria-label="Ask"]')`), null, "Look has a second box to ask in");
    for (const label of ["Design with agent", "Export", "Saved"]) {
      assert.ok(await page.eval(`[...document.querySelectorAll("button")].some(b => b.innerText.trim() === "${label}" && b.matches(":disabled"))`), label);
    }
    await page.clickButton("Scene 2");
    assert.equal(await page.eval(`document.querySelector('select[aria-label="Shot"]').value`), "beat-02");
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
