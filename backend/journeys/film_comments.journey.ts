/**
 * File Description: The owner comments on the film itself (owner's wish 2026-12-27): they click Comment, the film stands still, they click a spot and write. Two comments at two moments survive a reload, go to Claude together, and the change lands at the moment and the place of the comment that asked for it; the other one stays open. Undo opens it again.
 * Inputs and outputs: the packet fixture, a stand-in claude and the real Studio in Chrome -> checks on the pins, the marks on the timeline, what Claude was told, film.json and the picture on screen.
 * Used by: npm run test:journeys (the CI journeys job).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after } from "node:test";
import { buildDesign } from "../designSpec/build";
import { FILMS_DIR, readFilm } from "../pipeline/filmStore";
import { findChromeBinary } from "../scene/renderStill";
import { installFakeClaude } from "../testSupport/fakeClaude";
import { runFixtureProduction } from "../testSupport/fixtureProduction";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { getVideosDir } from "../videoPackageLoader";
import { journey } from "./harness";
import { journeyRequest, writeSceneDesign } from "./sceneFilm";

const SLUG = "film-comments";
const packageDir = () => path.join(getVideosDir(), SLUG);
after(() => fs.rmSync(path.join(FILMS_DIR, `${SLUG}.ts`), { force: true }));

/** The brightness of a wide strip of the film picture around a height, as the owner sees it. */
const stripAt = (y: number) => `(() => {
  const canvas = document.querySelector('[data-film-preview] canvas');
  const copy = document.createElement('canvas'); copy.width = 320; copy.height = 180;
  const context = copy.getContext('2d'); context.drawImage(canvas, 0, 0, 320, 180);
  return [...context.getImageData(0, Math.round(${y} * 180) - 12, 320, 24).data].reduce((sum, value) => sum + value, 0);
})()`;

journey("Comments on the film: two are pinned, survive a reload and go to Claude, the change lands where one asked for it, and Undo opens it again", async (ctx) => {
  const chrome = findChromeBinary();
  if (!chrome) throw new Error("Chrome is needed for this journey");
  const request = journeyRequest(SLUG, { formats: ["long"], stopAfter: "assemble" });
  await runFixtureProduction({ ...request, stopAfter: "look" });
  writeSceneDesign(SLUG);
  assert.equal(buildDesign(SLUG, "hand-built").state, "passed");
  assert.equal((await runFixtureProduction(request)).status, "stopped");
  const { fps } = readFilm(SLUG)!;

  const bin = path.join(ctx.workDir, "bin"), calls = installFakeClaude(bin);
  const pathBefore = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${pathBefore ?? ""}`;
  const server = await startEditor(getVideosDir());
  process.env.PATH = pathBefore;
  const page = await StudioPage.open(chrome);
  const frame = () => page.eval<number>("Number(document.querySelector('input[type=range]').value)");
  const pins = () => page.eval<string[]>("[...document.querySelectorAll('[data-comment-pin]')].map((pin) => pin.dataset.commentPin)");
  const list = () => page.eval<string>("document.querySelector('[data-testid=\"comment-list\"]')?.innerText ?? ''");
  const inCard = (label: string) => page.eval(`[...document.querySelectorAll('[data-testid="comment-card"] button')].find((button) => button.innerText === ${JSON.stringify(label)}).click()`);
  const click = async (x: number, y: number) => {
    for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  };
  const goTo = async (at: number) => {
    await page.waitFor(`document.querySelector('input[type=range]')?.disabled === false`, "the film to be open");
    await page.eval(`(() => { const range = document.querySelector('input[type=range]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(range, String(${at})); range.dispatchEvent(new Event('input', { bubbles: true })); range.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await page.waitFor(`Number(document.querySelector('input[type=range]').value) === ${at}`, `frame ${at}`);
  };
  // Places a comment with the mouse and the keyboard, as the owner does.
  const comment = async (at: number, x: number, y: number, text: string) => {
    await goTo(at);
    await page.eval(`document.querySelector('[data-testid="comment-button"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="comment-place"]')`, "the film to wait for a spot");
    const box = await page.eval<{ left: number; top: number; width: number; height: number }>(`(() => { const { left, top, width, height } = document.querySelector('[data-testid="comment-place"]').getBoundingClientRect(); return { left, top, width, height }; })()`);
    await click(box.left + box.width * x, box.top + box.height * y);
    await page.waitFor(`document.activeElement?.dataset.testid === 'comment-field'`, "the cursor in the comment");
    await page.typeText(text);
    await inCard("Save");
    await page.waitFor(`!document.querySelector('[data-comment-draft]') && document.querySelector('[data-testid="comment-list"]')?.innerText.includes(${JSON.stringify(text)})`, "the comment to be saved");
  };

  try {
    await page.goto(server.url);
    await page.eval(`localStorage.setItem('aideos_active_film_id', ${JSON.stringify(SLUG)})`);
    await page.goto(`${server.url}#cut`);
    await page.reload();
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]')?.innerText.includes("Claude, ready")`, "Claude to be ready");
    const [first, second] = [2 * fps, 8 * fps];
    await comment(first, 0.4, 0.15, 'write "Look here" here');
    await comment(second, 0.25, 0.5, "this can stay as it is");
    assert.deepEqual(await pins(), ["2"], "only the comment of this moment is pinned");

    await page.reload();
    await page.waitFor(`document.querySelectorAll('[data-comment-mark]').length === 2`, "both marks on the timeline after the reload");
    await page.eval(`document.querySelector('[data-comment-mark="1"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="comment-card"]')?.innerText.includes("Look here")`, "the first comment to open");
    assert.equal(await frame(), first, "the mark leads to another moment");
    assert.deepEqual(await pins(), ["1"]);
    const place = await page.eval<{ x: number; y: number }>(`(() => { const pin = document.querySelector('[data-comment-pin="1"]').getBoundingClientRect(), film = document.querySelector('[data-film-preview] canvas').getBoundingClientRect(); return { x: (pin.left + pin.width / 2 - film.left) / film.width, y: (pin.top + pin.height / 2 - film.top) / film.height }; })()`);
    assert.ok(Math.abs(place.x - 0.4) < 0.01 && Math.abs(place.y - 0.15) < 0.01, `the pin is at ${JSON.stringify(place)}`);

    // Half a second later a title would be fully there. The picture itself is read before and after, not what Claude says.
    await goTo(first + fps / 2);
    const before = fs.readFileSync(path.join(packageDir(), "film.json"), "utf8"), empty = await page.eval<number>(stripAt(0.15));
    await page.clickButton("Send 2 to Claude");
    await page.waitFor(`document.querySelector('[data-testid="chat-change"]')`, "the change to be shown");
    const [{ prompt }] = calls();
    assert.match(prompt, /COMMENT 1 is at 0:02 [^]*40% from the left and 15% from the top[^]*COMMENT 2 is at 0:08 [^]*25% from the left and 50% from the top/);
    assert.match(prompt, /the film as they saw it at each comment, with its pin/);
    const title = readFilm(SLUG)!.overlayClips!.find((clip) => clip.kind === "text")! as { position: number; payload: { x?: number; y?: number } };
    assert.equal(title.position, first / fps, "the change is at another moment");
    assert.deepEqual([title.payload.x, title.payload.y], [0.4, 0.15], "the change is at another spot");
    assert.match(await page.eval<string>(`document.querySelector('[data-testid="chat-change"]').innerText`), /The titles over the film[^]*0:02 to 0:03/);
    await page.waitFor(`${stripAt(0.15)} > ${empty + 20_000}`, "the title at the height of the comment");
    await page.waitFor(`document.querySelector('[data-testid="comment-list"]').innerText.includes("1 done")`, "the comment to be done");
    assert.match(await list(), /this can stay as it is/, "the comment nothing was done for is not open any more");
    assert.doesNotMatch(await list(), /Look here/);

    await page.eval(`[...document.querySelectorAll('[data-testid="chat-change"] button')].find((button) => button.innerText.includes("Undo")).click()`);
    await page.waitFor(`document.querySelector('[data-testid="comment-list"]').innerText.includes("Send 2 to Claude")`, "both comments to be open after Undo");
    assert.equal(fs.readFileSync(path.join(packageDir(), "film.json"), "utf8"), before);

    await page.eval(`document.querySelector('[data-comment-mark="2"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="comment-card"]')?.innerText.includes("Comment 2")`, "the second comment to open");
    await page.eval(`document.querySelector('[aria-label="Delete this comment"]').click()`);
    await page.waitFor(`document.querySelectorAll('[data-comment-mark]').length === 1`, "the comment to be deleted");

    // A comment made on the tall film opens the tall film, also from the wide one.
    const formatIs = (size: string) => `document.querySelector('[aria-label="Output format"] [aria-selected="true"]')?.title === "${size}"`;
    const show = async (size: string) => {
      await page.eval(`document.querySelector('[aria-label="Output format"] [title="${size}"]').click()`);
      await page.waitFor(formatIs(size), `the film at ${size}`);
    };
    await show("1080 by 1920");
    await comment(second, 0.5, 0.3, "only on the tall film");
    await show("1920 by 1080");
    await goTo(first);
    await page.eval(`[...document.querySelectorAll('[data-testid="comment-list"] li button')].find((row) => row.innerText.includes("only on the tall film")).click()`);
    await page.waitFor(`document.querySelector('[data-testid="comment-card"]')?.innerText.includes("only on the tall film") && ${formatIs("1080 by 1920")}`, "the tall film with its comment");
    await page.waitFor(`document.querySelector('input[type=range]')?.disabled === false && document.querySelector('[data-film-preview] canvas').dataset.stageFrame === "${second}"`, "the picture of the comment's moment");
    assert.equal(await frame(), second, "the comment leads to another moment");
    assert.equal((await pins()).length, 1, "the comment is not pinned on the tall film");
  } finally {
    await page.close();
    server.stop();
  }
});
