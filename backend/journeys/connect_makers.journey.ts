/**
 * File Description: Journey of the owner's makers: the very first start asks once who makes the films, a sign-in turns to Connected by itself, a tick decides who works and stays after a reload, and the keyboard alone is enough.
 * Inputs and outputs: a stand-in claude that is signed out and an empty home folder -> assertions on the page and on the saved ticks.
 * Used by: scripts/run_node_tests.ts.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { getVideosDir } from "../videoPackageLoader";
import { findChromeBinary } from "../scene/renderStill";
import { installFakeClaude, onlyFakeClaude } from "../testSupport/fakeClaude";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { journey } from "./harness";

journey("Connect: the first start asks once, a sign-in shows by itself, and a tick decides who works", async (ctx) => {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is needed for this journey");
  const bin = path.join(ctx.workDir, "bin");
  installFakeClaude(bin);
  fs.writeFileSync(path.join(bin, "signed-out"), "");
  const realMakersBack = onlyFakeClaude(bin);
  const server = await startEditor(getVideosDir());
  realMakersBack();
  const page = await StudioPage.open(chrome);
  const saved = () => JSON.parse(fs.readFileSync(path.join(bin, "home/.aideos/connections.json"), "utf8")) as { enabled: Record<string, boolean> };
  const dialog = "document.querySelector('[role=\"dialog\"]')";
  const button = (label: string) => `[...document.querySelectorAll('[role="dialog"] button')].find((one) => (one.ariaLabel ?? one.innerText).startsWith(${JSON.stringify(label)}))`;
  const press = async (key: string, code: number, text?: string) => {
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key, code: key === " " ? "Space" : key, windowsVirtualKeyCode: code, ...(type === "keyDown" && text ? { text } : {}) });
  };
  try {
    await page.goto(`${server.url}#films`);
    await page.waitFor(`${dialog}?.innerText.includes("Who makes your films with you?") && ${button("Sign in")}`, "the first start");
    assert.equal(await page.eval(`${button("Start")}.disabled`), true, "nobody is connected, so nothing can start");
    await page.eval(`${button("Sign in")}.click()`);
    await page.waitFor(`${dialog}.innerText.includes("Finish on the page that opened")`, "the sign-in to begin");
    await page.waitFor(`${button("Start with Claude")}?.disabled === false`, "the row to turn to Connected by itself");
    // Who signs in from here wants to use it: the tick is saved before Start is pressed.
    assert.equal(await page.eval(`(async () => { for (let i = 0; i < 40; i++) { const all = await (await fetch("/api/connections")).json(); if (!all.first && all.connections[0].enabled) return true; await new Promise((next) => setTimeout(next, 250)); } return false; })()`), true, "the sign-in did not save a tick");
    // A folder in the place of the file: nothing can be saved, so the screen stays and says so.
    const file = path.join(bin, "home/.aideos/connections.json");
    fs.rmSync(file);
    fs.mkdirSync(file);
    await page.eval(`${button("Start with Claude")}.click()`);
    await page.waitFor(`${dialog}?.querySelector('[role="alert"]')`, "the screen to say that nothing was saved");
    await new Promise((next) => setTimeout(next, 4_000));
    assert.equal(await page.eval(`Boolean(${dialog}?.querySelector('[role="alert"]'))`), true, "the sentence went away though nothing was saved");
    fs.rmdirSync(file);
    await page.eval(`${button("Start with Claude")}.click()`);
    await page.waitFor(`!${dialog}`, "the first start to close");
    assert.equal(saved().enabled.claude, true);

    await page.reload();
    await page.waitFor(`document.querySelector('header')?.innerText.includes("Claude")`, "Claude to be the one who works");
    assert.equal(await page.eval(`Boolean(${dialog})`), false, "the first start came a second time");

    // From here the keyboard only.
    await page.goto(`${server.url}#cut`);
    await page.reload();
    const opener = `document.querySelector('[aria-label="Choose who does the work"]')`;
    await page.waitFor(`${opener} && document.querySelector('[data-testid="film-chat"]').innerText.includes("Claude, ready")`, "the chat to be ready");
    await page.eval(`${opener}.focus()`);
    await press("Enter", 13, "\r");
    const claude = `${dialog}?.querySelector('[role="checkbox"]')`;
    await page.waitFor(`${claude}?.ariaChecked === "true"`, "the tick at Claude");
    await press("Tab", 9);
    await press("Tab", 9);
    assert.equal(await page.eval(`document.activeElement === ${claude}`), true, "the second Tab does not reach the first maker");
    await press(" ", 32, " ");
    await page.waitFor(`${claude}.ariaChecked === "false"`, "the tick to go");
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes("Not connected")`, "the chat to say that nobody is connected");
    assert.equal(saved().enabled.claude, false);
    await press(" ", 32, " ");
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]').innerText.includes("Claude, ready")`, "Claude to work again");
    await press("Escape", 27);
    await page.waitFor(`!${dialog} && document.activeElement === ${opener}`, "the focus to come back to the button");
  } finally {
    await page.close();
    server.stop();
  }
});
