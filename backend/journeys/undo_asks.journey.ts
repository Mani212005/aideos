/**
 * File Description: Every Undo in the Studio asks first and is final (owner's wish 2026-12-27: "are you sure about this", "this action can't be reverted"). The arrow, the keys and the chat open one and the same window; Cancel changes nothing, a yes takes back one step with everything that belongs to it, twice in a row too, and the next change does not take the undone one for an edit of the owner.
 * Inputs and outputs: the packet fixture, a stand-in claude and the real Studio in Chrome -> checks on the window, the focus, and every file of the film.
 * Used by: npm run test:journeys (the CI journeys job).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { buildDesign } from "../designSpec/build";
import { FILMS_DIR, readFilm } from "../pipeline/filmStore";
import { findChromeBinary } from "../scene/chromeBinary";
import { installFakeClaude, onlyFakeClaude } from "../testSupport/fakeClaude";
import { runFixtureProduction } from "../testSupport/fixtureProduction";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { getVideosDir } from "../videoPackageLoader";
import { journey } from "./harness";
import { journeyRequest, writeSceneDesign } from "./sceneFilm";

const SLUG = "undo-asks";
const packageDir = () => path.join(getVideosDir(), SLUG);
after(() => fs.rmSync(path.join(FILMS_DIR, `${SLUG}.ts`), { force: true }));

/** Everything a change can touch: the film, its design with the look in words, its drawings and its voice. */
function filesNow(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const dir of ["", "design", "visuals"]) {
    for (const entry of fs.readdirSync(path.join(packageDir(), dir), { withFileTypes: true })) {
      if (entry.isFile() && /^(film\.json|(design|look|base-film|unedited-film|status)\.json|LOOK\.md|.+\.svg|script\.md|voiceover.*|captions\.vtt)$/.test(entry.name)) out[path.join(dir, entry.name)] = fs.readFileSync(path.join(packageDir(), dir, entry.name), "base64");
    }
  }
  return out;
}

const change = (file: string, was: string, now: string) => ["aideos_change_file", { path: file, changes: [{ old: was, new: now }] }];
const NEW_DRAWING = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400"><g id="lamp"><circle id="bulb" cx="0" cy="0" r="40" fill="#635BFF"/></g></svg>`;
const newLamp = (scale: string) => [
  ["aideos_write_file", { path: "visuals/lamp.svg", content: NEW_DRAWING }],
  change("design/design.json", '"layer": 2,\n      "rotation": 0,\n      "opacity": 1\n    }', `"layer": 2,\n      "rotation": 0,\n      "opacity": 1\n    },\n    { "id": "lamp", "file": "visuals/lamp.svg", "position": [400, 300], "scale": ${scale}, "layer": 3 }`),
  ["aideos_design_build", {}],
];

journey("Undo asks first and is final: the arrow, the keys and the chat open one window, and each yes takes back one whole step", async (ctx) => {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is needed for this journey");
  const request = journeyRequest(SLUG, { formats: ["long"], stopAfter: "assemble" });
  await runFixtureProduction({ ...request, stopAfter: "look" });
  writeSceneDesign(SLUG);
  assert.equal(buildDesign(SLUG, "hand-built").state, "passed");
  assert.equal((await runFixtureProduction(request)).status, "stopped");

  const bin = path.join(ctx.workDir, "bin");
  installFakeClaude(bin);
  const realMakersBack = onlyFakeClaude(bin);
  const server = await startEditor(getVideosDir());
  realMakersBack();
  const page = await StudioPage.open(chrome);
  const WINDOW = `document.querySelector('[role="dialog"]')`;
  const windowText = () => page.eval<string>(`${WINDOW}?.innerText ?? ""`);
  const undoKeys = () => page.eval(`(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }))`);
  const press = async (key: "Escape" | "Tab" | "Enter") => {
    const windowsVirtualKeyCode = { Escape: 27, Tab: 9, Enter: 13 }[key];
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode, ...(key === "Enter" ? { text: "\r" } : {}) });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode });
  };
  const ARROW = `document.querySelector('header button[aria-label="Undo"]')`;
  const undone = () => page.eval<number>(`[...document.querySelectorAll('[data-testid="chat-change"]')].filter((card) => card.innerText.includes("Undone.")).length`);
  const saved = () => page.waitFor(`[...document.querySelectorAll("button")].some((button) => (button.title || "").startsWith("Save the project") && button.textContent.trim() === "Saved")`, "the save", 15_000);
  let asked = 0;
  /** Sends the agent to work with these tool calls and returns what it said. */
  const ask = async (name: string, steps: unknown[]): Promise<string> => {
    await page.focus('[data-testid="chat-field"]');
    await page.typeText(`use the tools ${JSON.stringify(steps)}`);
    await page.clickButton("Send (Enter)");
    asked += 1;
    await page.waitFor(`document.querySelectorAll('[data-chat-state="answered"]').length === ${asked}`, name, 60_000);
    const answer = await page.eval<string>(`[...document.querySelectorAll('[data-chat-state="answered"]')].pop().innerText`);
    assert.doesNotMatch(answer, /Nothing was changed/, `${name}: a change was refused`);
    assert.equal(await page.eval(`document.querySelectorAll('[data-testid="chat-change"]').length`), asked, `${name}: the film did not change. ${answer}`);
    return answer;
  };

  try {
    await page.goto(server.url);
    await page.eval(`localStorage.setItem('aideos_active_film_id', ${JSON.stringify(SLUG)})`);
    await page.goto(`${server.url}#cut`);
    await page.reload();
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]')?.innerText.includes("Claude, ready")`, "Claude to be ready");
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the film");
    assert.equal(await page.eval(`${ARROW}.disabled`), true, "there is nothing to undo yet");

    // One step by hand, then two by the agent: a new drawing with a new look, and a drawing only.
    const untouched = readFilm(SLUG)!;
    await page.clickButton("Edit by hand", { exact: true });
    await page.waitFor(`document.querySelector('[data-testid="cut-footer"]')`, "the timeline to edit by hand");
    for (let i = 0; i < 45; i += 1) await page.key("ArrowRight");
    await page.key("s");
    await page.waitFor(`${ARROW}.disabled === false`, "the cut");
    await saved();
    const afterHand = filesNow();
    await ask("the new drawing", [change("design/look.json", "One dark tabletop circuit", "One dark workbench circuit"), ["aideos_look_check", {}], ...newLamp("1")]);
    const afterLamp = filesNow();
    assert.ok(afterLamp["visuals/lamp.svg"] && afterLamp["design/LOOK.md"], "the step needs a new drawing and the look in words");
    await ask("the change of a drawing only", [change("visuals/packet.svg", 'x="-170" y="-44"', 'x="-170" y="-64"')]);
    const afterDrawing = filesNow();
    assert.equal(afterDrawing["film.json"], afterLamp["film.json"], "only a drawing changes in this step");

    // Writing in a field has its own undo.
    await page.focus('[data-testid="chat-field"]');
    await undoKeys();
    assert.equal(await page.eval(`Boolean(${WINDOW})`), false, "the keys of a field opened the window");

    // The keys ask; Escape and Cancel change nothing, and the focus goes back.
    await page.eval(`document.activeElement.blur()`);
    await undoKeys();
    await page.waitFor(WINDOW, "the window");
    assert.match(await windowText(), /^Undo "use the tools [^]*The film goes back to how it was before\.\s+This can't be reverted\.[^]*Cancel\s+Undo$/);
    await undoKeys();
    assert.equal(await page.eval(`document.querySelectorAll('[role="dialog"]').length`), 1);
    await press("Escape");
    await page.waitFor(`!${WINDOW}`, "Escape to close the window");
    await page.eval(`${ARROW}.focus(), ${ARROW}.click()`);
    await page.waitFor(WINDOW, "the window of the arrow");
    assert.equal(await page.eval(`document.activeElement.textContent`), "Cancel");
    await press("Enter");
    await page.waitFor(`!${WINDOW}`, "Cancel to close the window");
    assert.equal(await page.eval(`document.activeElement === ${ARROW}`), true, "the focus did not go back to the arrow");
    assert.deepEqual(filesNow(), afterDrawing, "Cancel changed something");

    // A double click on the yes is one Undo; the next one, right after it and with the keys only, takes the step before.
    await page.eval(`${ARROW}.click()`);
    await page.waitFor(WINDOW, "the window");
    await page.eval(`(() => { const yes = [...${WINDOW}.querySelectorAll("button")].find((button) => button.textContent.trim() === "Undo"); yes.click(); yes.click(); })()`);
    await page.waitFor(`!${WINDOW}`, "the first Undo");
    assert.deepEqual(filesNow(), afterLamp, "Undo of a change of a drawing only");
    assert.equal(await undone(), 1);
    await undoKeys();
    await page.waitFor(WINDOW, "the window for the step before");
    await press("Tab");
    await press("Enter");
    await page.waitFor(`!${WINDOW}`, "the second Undo");
    assert.deepEqual(filesNow(), afterHand, "Undo of a new drawing");
    assert.equal(await undone(), 2);

    // The same place changes again: nothing of what was undone is taken for an edit of the owner.
    assert.match(await ask("the drawing once more", newLamp("2")), /PASS/);
    await page.eval(`[...document.querySelectorAll('[data-testid="chat-change"] button')].find((button) => button.innerText.includes("Undo")).click()`);
    await page.confirmUndo();
    assert.deepEqual(filesNow(), afterHand, "Undo in the chat");
    assert.equal(await undone(), 3);

    // The owner's own step has its name, and after it there is nothing left, neither back nor forward.
    await page.eval(`${ARROW}.click()`);
    await page.waitFor(WINDOW, "the window for the cut");
    assert.match(await windowText(), /^Undo "Split at \d:\d\d"\?/);
    await page.confirmUndo();
    assert.deepEqual(readFilm(SLUG), untouched);
    assert.equal(await page.eval(`${ARROW}.disabled`), true);
    assert.equal(await page.eval(`[...document.querySelectorAll("button")].some((button) => /redo/i.test(button.title + button.ariaLabel + button.textContent))`), false);
  } finally {
    await page.close();
    server.stop();
  }
});
