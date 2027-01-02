/**
 * File Description: J3 Studio journeys in headless Chrome cover Look styling from another directory, a message to Claude with its Undo, the film window (whole, large, uncovered, fold, split, just watch), project creation, script save and reload, input gating while the stored script loads, an edit made while the connection is down, and one made just before the page closes.
 * A stand-in `claude` on the PATH does the agent's part of a chat message through the studio's real tools; everything else (the panel, the dev server, the guarded write, the edit log, the disk) is real.
 * Inputs and outputs: a throwaway videos folder with a film made by the real pipeline (owner voice through the fake voice service, template design, no model or key) -> asserts the edit is applied, written to film.json, logged, and still there after a reload, where the native preview's frame matches the native export of the edited film; a new project's script is on disk and in the editor after a reload.
 * Used by: npm run test:journeys and npm run ci journeys (needs Chrome; AIDEOS_SMOKE_REQUIRED=1 turns a missing Chrome into a failure).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { journey } from "./harness";
import { findChromeBinary } from "../scene/chromeBinary";
import { installFakeClaude, onlyFakeClaude } from "../testSupport/fakeClaude";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { installVoiceOfChoiceForTests } from "../testSupport/fakeVcd";
import { loadAudioLibrary } from "../audioLibrary/library";
import { checkSoundtrack } from "../designCheck/soundtrack";
import type { DesignFinding } from "../designCheck/types";
import { readFilm } from "../pipeline/filmStore";
import { writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { buildTimeline } from "../../src/dl/camera";
import { deliveryTimeline } from "../../src/dl/delivery";
import { parseFilm, type Film } from "../../src/dl/schema";
import { captureStudioCanvas, openNativeExport, previewSsim, PREVIEW_SSIM_MIN } from "./playerFrames";
import { LOAD_BALANCER_SCREENPLAY } from "../testSupport/loadBalancerScreenplay";

// Narrate in the voice of choice (the owner voice) through the deterministic fake voice service, even when this file runs alone.
installVoiceOfChoiceForTests();

const AI_SLUG = "journey-ai-edit";
const NEW_SLUG = "journey-new-project";
const NEW_ACCENT = "#ff5500";

/** Runs `body` against a live studio on a throwaway videos folder, then restores the environment and stops the processes. */
async function withStudio(
  body: (studio: { page: StudioPage; url: string; videosDir: string; serverLog: () => string }) => Promise<void>,
  cwd?: string,
): Promise<void> {
  const chrome = findChromeBinary();
  if (!chrome) {
    if (process.env.AIDEOS_SMOKE_REQUIRED === "1") throw new Error("no Chrome or Chromium found; set AIDEOS_CHROME_PATH");
    console.warn("[journey] skipped: no Chrome or Chromium found (set AIDEOS_CHROME_PATH to enable)");
    return;
  }
  const videosDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-journey-studio-"));
  const envBefore = process.env.AIDEOS_VIDEOS_DIR;
  process.env.AIDEOS_VIDEOS_DIR = videosDir;
  let server: Awaited<ReturnType<typeof startEditor>> | undefined;
  let page: StudioPage | undefined;
  try {
    const { runFixtureProduction: runProduction } = await import("../testSupport/fixtureProduction");
    const produced = await runProduction({ script: LOAD_BALANCER_SCREENPLAY, title: "Journey studio", slug: AI_SLUG, ttsBackend: "vcd", design: "templates", skipAgent: true, stopAfter: "design", deviceCaller: null });
    assert.equal(produced.status, "stopped", `could not prepare the journey film: ${produced.status} ${produced.warnings.join("; ")}`);
    server = await startEditor(videosDir, cwd);
    page = await StudioPage.open(chrome);
    await body({ page, url: server.url, videosDir, serverLog: server.log });
  } finally {
    await page?.close();
    server?.stop();
    if (envBefore === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = envBefore;
    fs.rmSync(videosDir, { recursive: true, force: true });
  }
}

/** Opens the studio on one project at one stage with a fresh app state. */
async function openProject(page: StudioPage, url: string, slug: string, stage: string): Promise<void> {
  await page.goto(url);
  await page.eval(`localStorage.setItem('aideos_active_film_id', ${JSON.stringify(slug)})`);
  await page.goto(`${url}#${stage}`);
  await page.reload();
}

/** Opens the timeline to edit by hand (owner decision 2026-12-27: the calm timeline comes first, cutting by hand is one press away). */
async function editByHand(page: StudioPage): Promise<void> {
  await page.waitFor(`document.querySelector('[data-testid="calm-timeline"]')`, "the calm timeline");
  await page.clickButton("Edit by hand", { exact: true });
}

/** Fails with every browser error and dev-server error seen, so a journey that "passed" through a swallowed exception cannot. */
function assertNoErrors(page: StudioPage, serverLog: string): void {
  assert.deepEqual(page.errors, [], "errors in the browser");
  const serverErrors = serverLog.split("\n").filter((line) => /\[vite\].*(error|Error)/.test(line));
  assert.deepEqual(serverErrors, [], "dev server errors");
}

/** Waits for the header save button to report the autosave finished. */
async function waitForSaved(page: StudioPage): Promise<void> {
  await page.waitFor(`[...document.querySelectorAll('button')].some((b) => (b.getAttribute('title') || '').startsWith('Save the project') && /saved/i.test(b.textContent))`, "the autosave to finish", 15000);
}

journey("J3 studio: Test swim, Settings, and header tabs keep their layout and theme when launched outside the editor directory", async ({ workDir }) => {
  await withStudio(async ({ page, url, serverLog }) => {
    // Legacy #review link redirects cleanly to the Film view with always-visible Film | Script tabs.
    await openProject(page, url, AI_SLUG, "review");
    await page.waitFor(`document.querySelector('[data-testid="header-test-swim"]')`, "the Test swim header button");
    const tabs = `document.querySelector('[aria-label="Pages of this film"]')`;
    assert.equal(await page.eval(`getComputedStyle(${tabs}).display`), "flex", "header Film | Script tabs lost their row layout");
    assert.notEqual(
      await page.eval(`getComputedStyle(${tabs}).backgroundColor`),
      await page.eval(`getComputedStyle(document.querySelector('main')).backgroundColor`),
      "the header tabs lost their distinct panel background",
    );
    await page.clickButton("Test swim");
    await page.waitFor(`document.querySelector('[data-testid="test-swim-overlay"]')`, "the Test swim overlay");
    await page.clickButton("Close");
    await page.clickButton("Settings");
    await page.waitFor(`document.querySelector('[data-testid="studio-settings"]')`, "the Studio settings page");
    assertNoErrors(page, serverLog());
  }, workDir);
});

journey("J3 studio: a message to Claude changes the film, survives a reload, and one Undo takes it back", async (ctx) => {
  // The stand-in claude comes first on the studio's PATH; it changes the film through the studio's real tools.
  const calls = installFakeClaude(path.join(ctx.workDir, "bin"));
  const realMakersBack = onlyFakeClaude(path.join(ctx.workDir, "bin"));
  try {
    await withStudio(async ({ page, url, videosDir, serverLog }) => {
      const filmFile = path.join(videosDir, AI_SLUG, "film.json");
      const accentOnDisk = () => (JSON.parse(fs.readFileSync(filmFile, "utf8")) as { accent: string }).accent.toLowerCase();
      const accentBefore = accentOnDisk();
      assert.notEqual(accentBefore, NEW_ACCENT, "the request must change something");
      const field = '[data-testid="chat-field"]';
      const card = `document.querySelector('[data-testid="chat-change"]')`;
      const panelSays = (text: string) => `document.querySelector('[data-testid="film-chat"]')?.innerText.includes(${JSON.stringify(text)})`;

      // The panel is open when the film is, and says who is there without a key or a choice.
      await openProject(page, url, AI_SLUG, "cut");
      await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the preview to show the film");
      const makerSays = (state: string) => `document.querySelector('[data-testid="film-chat"][aria-label="Talk to Claude"][data-maker-state="${state}"]')`;
      await page.waitFor(makerSays("ready"), "the panel to have Claude ready");

      // The edge takes the arrow keys, the width stays after a reload, and the hidden panel's button stands where it was.
      const edge = '[role="separator"][aria-label="Chat width"]';
      const width = () => page.eval<number>(`Math.round(document.querySelector('[data-testid="film-chat"]').getBoundingClientRect().width)`);
      const normal = await width();
      await page.focus(edge);
      await page.key("ArrowRight");
      await page.waitFor(`Math.round(document.querySelector('[data-testid="film-chat"]').getBoundingClientRect().width) === ${normal + 20}`, "the panel to be wider");
      await page.reload();
      await page.waitFor(makerSays("ready"), "the panel after the reload");
      assert.equal(await width(), normal + 20, "the width was not remembered");
      await page.eval(`document.querySelector('${edge}').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
      assert.equal(await width(), normal, "a double click gives the normal width back");
      await page.clickButton("Hide this panel");
      const opener = `document.querySelector('[data-testid="chat-opener"] button')`;
      await page.waitFor(`${opener}?.getAttribute("aria-label") === "Talk to Claude, ready" && ${opener}.getBoundingClientRect().left < 48`, "the button on the left");
      assert.equal(await page.eval(`[...document.querySelectorAll('header button')].some((b) => b.title.startsWith("Talk to") && b.offsetParent)`), false, "a second button in the header");
      await page.eval(`${opener}.click()`);
      await page.waitFor(makerSays("ready"), "the panel to come back");

      await page.focus(field);
      await page.typeText("make it orange, slowly");
      await page.clickButton("Send (Enter)");
      await page.waitFor(`${makerSays("working")} && ${panelSays("Working")}`, "the panel to show the work");
      assert.equal(await page.eval(`${card} === null`), true, "a change was claimed while the work was still going on");
      await page.waitFor(card, "the change to be shown", 30000);
      assert.equal(accentOnDisk(), NEW_ACCENT, "the panel says changed and film.json does not carry the change");
      assert.ok(await page.eval(panelSays("The colour is orange now.")), "the answer is not shown");
      assert.equal(await page.eval(`document.querySelector('${field}').value`), "", "the sent text is still in the field");
      assert.equal(calls().length, 1, "one message is one run");

      const log = fs.readFileSync(path.join(videosDir, AI_SLUG, "edit_log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { dryRun?: boolean; ops?: Array<{ op: string }> });
      const committed = log.filter((r) => r.dryRun === false);
      assert.equal(committed.length, 1, "the committed edit is in edit_log.jsonl exactly once");
      assert.equal(committed[0].ops?.[0]?.op, "set_accent");

      // Reload: the conversation is still there, and the preview is the native export's frame of the changed film.
      await page.reload();
      await page.waitFor(`document.querySelector('[data-film-preview]')`, "the preview player after reload");
      await page.waitFor(card, "the conversation after reload");
      const preview = path.join(ctx.workDir, "reloaded-preview-0.png");
      const exported = path.join(ctx.workDir, "reloaded-export-0.png");
      ctx.keep(preview); ctx.keep(exported);
      await captureStudioCanvas(page, 0, preview);
      openNativeExport(AI_SLUG, ctx.workDir).still("Long", 0, exported);
      const score = previewSsim(preview, exported);
      assert.ok(score >= PREVIEW_SSIM_MIN, `the reloaded preview does not match the native export of the edited film (SSIM ${score}, under ${PREVIEW_SSIM_MIN})`);

      await page.eval(`[...${card}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Undo').click()`);
      await page.confirmUndo();
      await page.waitFor(panelSays("Undone. The film is as it was before."), "the undo to be confirmed");
      assert.equal(accentOnDisk(), accentBefore, "the undo did not reach film.json");
      assertNoErrors(page, serverLog());

      // An error never takes the words away.
      await page.intercept("POST", `/api/chat/${AI_SLUG}`, () => ({ status: 503, json: { error: "The Studio is busy. Try again." } }));
      await page.focus(field);
      await page.typeText("words I do not want to lose");
      await page.clickButton("Send (Enter)");
      await page.waitFor(panelSays("The Studio is busy. Try again."), "the error to be shown");
      assert.equal(await page.eval(`document.querySelector('${field}').value`), "words I do not want to lose");
    });
  } finally {
    realMakersBack();
  }
});

journey("J3 studio: the film is always whole, as large as the space allows, with its controls under it and nothing over it", async () => {
  await withStudio(async ({ page, url, serverLog }) => {
    type Box = { left: number; top: number; right: number; bottom: number };
    const boxOf = (selector: string) => page.eval<Box>(`(({ left, top, right, bottom }) => ({ left, top, right, bottom }))(document.querySelector('${selector}').getBoundingClientRect())`);
    const PICTURE = "[data-film-picture]";
    /** Lets the page lay itself out: the film follows the size of its place, one drawn frame later. */
    const laidOut = () => page.eval(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
    const resize = async (width: number, height: number) => {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await page.waitFor(`innerWidth === ${width} && innerHeight === ${height}`, "the window to have its size");
    };
    const ready = () => page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the film to be drawn");

    /** The owner's rules for the film window, at the window size and format on screen. */
    const holds = async (when: string, ratio: number) => {
      await ready();
      await laidOut();
      const [stage, film, controls] = [await boxOf("[data-film-host]"), await boxOf(PICTURE), await boxOf("[data-film-controls]")];
      const [width, height] = [film.right - film.left, film.bottom - film.top];
      assert.ok(Math.abs(width / height - ratio) < 0.01, `${when}: the film is not in its own shape (${width} x ${height})`);
      assert.ok(film.left >= stage.left && film.top >= stage.top && film.right <= stage.right && controls.bottom <= stage.bottom, `${when}: the film or its controls are cut off`);
      assert.ok(Math.abs(film.left - stage.left - (stage.right - film.right)) <= 2, `${when}: the film is not in the middle`);
      assert.ok(controls.top >= film.bottom, `${when}: the controls cover the film`);
      assert.ok(Math.abs(controls.left - film.left) <= 1 && Math.abs(controls.right - film.right) <= 1, `${when}: the controls are not as wide as the film`);
      // As large as the space allows: one direction is used up but for the margin and the controls.
      const [spareWidth, spareHeight] = [stage.right - stage.left - width, stage.bottom - stage.top - height];
      assert.ok(spareWidth <= 40 || spareHeight <= 80, `${when}: the film could be larger (${spareWidth} px beside it and ${spareHeight} px above and below it are empty)`);
      const covered = await page.eval<string[]>(`(() => {
        const film = document.querySelector('${PICTURE}');
        const { left, top, width, height } = film.getBoundingClientRect();
        const host = film.closest('[data-film-host]');
        const over = [];
        for (let x = 0.02; x < 1; x += 0.12) for (let y = 0.02; y < 1; y += 0.12) {
          const hit = document.elementFromPoint(left + width * x, top + height * y);
          if (!hit || !host.contains(hit) || hit.closest('[data-film-controls]')) over.push(hit?.outerHTML.slice(0, 80) ?? 'nothing');
        }
        return over;
      })()`);
      assert.deepEqual(covered, [], `${when}: something covers the film`);
    };

    await resize(1440, 900);
    await openProject(page, url, AI_SLUG, "cut");
    await page.waitFor(`document.querySelector('${PICTURE}')`, "the film");
    for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080], [1100, 1300]]) {
      await resize(width, height);
      await holds(`wide film, window ${width} x ${height}`, 16 / 9);
    }
    await page.clickButton("1080 by 1920");
    for (const [width, height] of [[1280, 720], [1440, 900]]) {
      await resize(width, height);
      await holds(`tall film, window ${width} x ${height}`, 9 / 16);
    }
    await page.clickButton("1920 by 1080");
    await holds("wide film again", 16 / 9);

    // Folding the timeline gives its room to the film.
    const areaOf = async () => { const film = await boxOf(PICTURE); return (film.right - film.left) * (film.bottom - film.top); };
    const before = await areaOf();
    await page.clickButton("Fold the timeline");
    await holds("timeline folded", 16 / 9);
    assert.ok((await areaOf()) > before, "the film did not grow when the timeline was folded");
    await page.clickButton("Open the timeline");
    await holds("timeline open again", 16 / 9);

    // The split follows the pointer and is remembered.
    const splitTop = async () => (await boxOf('[role="separator"][aria-label="Resize the timeline"]')).top;
    const [from, stage] = [await splitTop(), await boxOf("[data-film-host]")];
    const x = (stage.left + stage.right) / 2;
    await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y: from + 6, button: "left", clickCount: 1 });
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y: from - 54, button: "left" });
    await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y: from - 54, button: "left", clickCount: 1 });
    await page.waitFor(`Math.abs(document.querySelector('[role="separator"][aria-label="Resize the timeline"]').getBoundingClientRect().top - ${from - 60}) <= 2`, "the split to follow the pointer");
    await holds("after the split was dragged", 16 / 9);
    await page.reload();
    await page.waitFor(`document.querySelector('${PICTURE}')`, "the film after reload");
    await holds("after a reload", 16 / 9);
    assert.ok(Math.abs((await splitTop()) - (from - 60)) <= 2, "the split was not remembered");

    // Just watch: the film alone, and Escape goes back.
    await page.clickButton("Just watch");
    await page.waitFor(`document.querySelector('[data-film-host]').getBoundingClientRect().width === innerWidth`, "the film to fill the window");
    await holds("just watch", 16 / 9);
    await page.key("Escape");
    await page.waitFor(`document.querySelector('[data-film-host]').getBoundingClientRect().width < innerWidth`, "the editor to come back");
    assertNoErrors(page, serverLog());
  });
});

journey("J3 studio: deleting a scene of a film with sound effects saves, and so does every edit after it", async () => {
  await withStudio(async ({ page, url }) => {
    // The owner's film had an effect on its end card; the first scene's place stays empty after the delete, so the end card does not move.
    const stored = readFilm(AI_SLUG)!;
    // The first scene in two halves: the film stays long enough without one of them, and as long as its voice before that.
    const [first, ...rest] = stored.shots;
    const half = { ...first, dur: first.dur / 2, start: undefined, end: undefined };
    const film: Film = { ...stored, shots: [half, { ...half, id: "second-half" }, ...rest] };
    const lock = loadAudioLibrary().items.find((item) => item.id === "shut-lock")!;
    const endCard = deliveryTimeline(film, "long").storyFrames / film.fps;
    writeFixtureFilm(AI_SLUG, parseFilm({ ...film, soundtrack: { sections: [], sfx: [{ item: lock.id, sha256: lock.sha256, timeSec: endCard, gainDb: -20, event: "end-card", volume: 1 }] } }));
    const onDisk = () => readFilm(AI_SLUG)!;
    const scenes = onDisk().shots.length;
    assert.ok(scenes > 1, "the fixture film needs a scene to lose");

    await openProject(page, url, AI_SLUG, "cut");
    await editByHand(page);
    await page.waitFor(`document.querySelector('[data-lane-id="layer-animation-main"] [data-clip-id]')`, "the scenes on the timeline");
    await waitForSaved(page);
    const at = await page.eval<{ x: number; y: number }>(`(({ left, top }) => ({ x: left + 12, y: top + 8 }))(document.querySelector('[data-lane-id="layer-animation-main"] [data-clip-id]').getBoundingClientRect())`);
    for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
    await page.waitFor(`document.querySelector('[data-testid="cut-footer"]').innerText.includes('1 selected')`, "the scene to be selected");
    await page.key("Backspace");
    const refusal = `(/Autosave failed[^\\n]*/.exec(document.body.innerText) ?? [""])[0]`;
    const deadline = Date.now() + 15000;
    while (onDisk().shots.length === scenes && !(await page.eval<string>(refusal)) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 100));
    assert.equal(await page.eval<string>(refusal), "", "the save was refused");
    assert.equal(onDisk().shots.length, scenes - 1, "the deleted scene is still in film.json");
    await waitForSaved(page);

    // The end card stands where it stood, so its effect still belongs to it.
    const findings: DesignFinding[] = [];
    checkSoundtrack(onDisk(), findings, { formats: ["long"] });
    assert.deepEqual(findings.filter((finding) => finding.where === "soundtrack.sfx.shut-lock"), []);
  });
});

journey("J3 studio: a film is picked by its title and picture, opens as a film with its own address, and shows the scene that is chosen", async () => {
  await withStudio(async ({ page, url, serverLog }) => {
    await page.goto(`${url}#films`);
    const card = `document.querySelector('[data-testid="films-home"] [data-film="${AI_SLUG}"]')`;
    await page.waitFor(`${card}?.innerText.includes("Journey studio")`, "the film by its title");
    await page.waitFor(`${card}.querySelector("img")?.naturalWidth > 0`, "the picture of the film", 60000);
    await page.waitFor(`document.querySelector('[data-testid="films-home"] [role="status"]').textContent === ""`, "the states of the films");
    await page.eval(`${card}.click()`);
    await page.waitFor(`location.hash === "#cut" && new URLSearchParams(location.search).get("film") === "${AI_SLUG}"`, "the film itself, at its own address");

    // The address alone opens this film, whatever was open last.
    const address = await page.eval<string>("location.href");
    await page.eval(`localStorage.setItem("aideos_active_film_id", "hello-scene")`);
    await page.goto(address);
    await page.reload();
    await page.waitFor(`document.querySelector('header [title="${AI_SLUG}"]')?.innerText === "Journey studio"`, "the film the address names");
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the picture");

    // The film that is open already gets its address too when it is picked again.
    await page.eval(`localStorage.setItem("aideos_active_film_id", "${AI_SLUG}")`);
    await page.goto(`${url}#films`);
    await page.waitFor(`document.querySelector('header [title="${AI_SLUG}"]') && ${card}`, "the open film in the list");
    await page.eval(`${card}.click()`);
    await page.waitFor(`location.hash === "#cut" && new URLSearchParams(location.search).get("film") === "${AI_SLUG}"`, "the address of the open film");
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the picture again");

    // Choosing the second scene moves the film to it; the scenes are named by number and first words.
    await editByHand(page);
    const second = `document.querySelectorAll('[data-lane-id="layer-animation-main"] [data-clip-id]')[1]`;
    await page.waitFor(second, "the second scene on the timeline");
    assert.match(await page.eval<string>(`${second}.getAttribute("aria-label")`), /^2\. \w/);
    const at = await page.eval<{ x: number; y: number }>(`(({ left, top }) => ({ x: left + 12, y: top + 8 }))(${second}.getBoundingClientRect())`);
    for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
    const starts = buildTimeline(readFilm(AI_SLUG)!, readFilm(AI_SLUG)!.voiceover?.durationSec)[1].from;
    await page.waitFor(`document.querySelector('[data-film-controls] input[type="range"]').value === "${starts}"`, "the film to stand on the second scene");
    assertNoErrors(page, serverLog());
  });
});

journey("J3 studio: a new project's script saves to disk and is still there after a reload", async (ctx) => {
  // Without any maker the owner starts by hand. With one, Start gives the film to the team, and a real maker would work on it.
  const realMakersBack = onlyFakeClaude(path.join(ctx.workDir, "nobody"));
  await withStudio(async ({ page, url, videosDir, serverLog }) => {
    await openProject(page, url, AI_SLUG, "cut");
    await page.waitFor(`document.querySelector('[data-film-preview]')`, "the preview player");

    // Start a film from the Start box on the Films home, then answer the conversational start page.
    await page.clickButton("Films", { exact: true });
    await page.waitFor(`document.querySelector('#start-story')`, "the Start box");
    await page.focus("#start-story");
    await page.typeText("Journey new project");
    await page.clickButton("Start", { exact: true });
    await page.waitFor(`document.querySelector('[data-testid="start-conversation"]')`, "the start conversation");
    await page.eval(`document.querySelector('[data-testid="start-shape-wide"]')?.click()`);
    await page.eval(`document.querySelector('[data-testid="start-continue-btn"]')?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="start-take-time-btn"]')`, "the length wheel");
    await page.eval(`document.querySelector('[data-testid="start-take-time-btn"]')?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="start-voice-own"]')`, "the voice choices");
    await page.eval(`document.querySelector('[data-testid="start-voice-own"]')?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="start-channel-none"]')`, "the channel choices");
    await page.eval(`document.querySelector('[data-testid="start-channel-none"]')?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="start-look-cine"]')`, "the look choices");
    await page.eval(`document.querySelector('[data-testid="start-look-cine"]')?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="start-guess-ok-btn"]')`, "the filled-in defaults");
    await page.eval(`document.querySelector('[data-testid="start-guess-ok-btn"]')?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="start-mode-show"]')`, "the storyboard-or-auto choice");
    await page.eval(`document.querySelector('[data-testid="start-mode-show"]')?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="start-make-film-btn"]')`, "the order card");
    await page.eval(`document.querySelector('[data-testid="start-make-film-btn"]')?.click()`);
    await page.waitFor(`document.querySelector('textarea[aria-label="Line 1"]')`, "the story of the new project on the Script page");
    assert.ok(fs.existsSync(path.join(videosDir, NEW_SLUG, "script.md")), "creating the project did not write script.md");
    const { answers } = JSON.parse(fs.readFileSync(path.join(videosDir, NEW_SLUG, "vision.json"), "utf8"));
    assert.deepEqual([answers.channel, answers.voice], ["none", "own-recording"], "the owner's answers were not saved with the film");
    assert.match(answers.shape, /Wide film/i, "the chosen shape was not saved with the film");
    assert.match(answers.style, /Cinematic 3D/i, "the chosen look was not saved with the film");

    // Write the story over the first line and let Paper Page autosave it (and flush with Cmd/Ctrl+S).
    const written = "A cache keeps recent answers close so that repeated questions skip the slow database.";
    await page.focus('textarea[aria-label="Line 1"]');
    await page.eval(`document.querySelector('textarea[aria-label="Line 1"]').select()`);
    await page.typeText(written);
    const scriptFile = path.join(videosDir, NEW_SLUG, "script.md");
    const deadline = Date.now() + 10000;
    while (!fs.readFileSync(scriptFile, "utf8").includes(written) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 150));
    assert.ok(fs.readFileSync(scriptFile, "utf8").includes(`[NARRATION]\n${written}`), "script.md on disk is not the story the user saved, converted to the internal tagged form");

    await page.reload();
    await page.waitFor(`document.querySelector('textarea[aria-label="Line 1"]')`, "the story after reload");
    await page.waitFor(`document.querySelector('textarea[aria-label="Line 1"]').value.includes('A cache keeps recent answers')`, "the saved story to be shown after reload");
    assertNoErrors(page, serverLog());
  }).finally(realMakersBack);
});

journey("J3 studio: the story takes no input until the stored script has loaded, then replaces it cleanly", async () => {
  await withStudio(async ({ page, url, serverLog }) => {
    // The stored script's answer is held in flight, which is what a slow or loaded server looks like to a user.
    const releaseScript = await page.hold("GET", `/api/scripts/${AI_SLUG}`);
    await openProject(page, url, AI_SLUG, "script");
    await page.waitFor(`document.querySelector('[data-testid="story-editor"]')?.textContent.includes('Loading the story...')`, "the story editor waiting for its stored script");
    assert.equal(await page.eval<number>(`document.querySelectorAll('[data-testid="story-editor"] textarea').length`), 0, "the editor exposed an input before the stored script had loaded");

    // Once the script arrives, selecting and typing replaces the narration exactly.
    releaseScript();
    await page.waitFor(`document.querySelector('textarea[aria-label="Line 1"]')?.value.includes('A load balancer shares incoming requests')`, "the stored script to load into an editable line");
    const replacement = "Only this text should remain in the field.";
    await page.focus('textarea[aria-label="Line 1"]');
    await page.eval(`document.querySelector('textarea[aria-label="Line 1"]').select()`);
    await page.typeText(replacement);
    assert.equal(await page.eval<string>(`document.querySelector('textarea[aria-label="Line 1"]').value`), replacement, "typing over the selected narration did not replace it");
    assertNoErrors(page, serverLog());
  });
});

journey("J3 studio: an edit made while the connection is down saves itself when the connection returns", async () => {
  await withStudio(async ({ page, url, videosDir }) => {
    const filmFile = path.join(videosDir, AI_SLUG, "film.json");
    await openProject(page, url, AI_SLUG, "cut");
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the preview to show the film");
    await waitForSaved(page);
    const before = fs.readFileSync(filmFile, "utf8");
    const connection = (offline: boolean) => page.send("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

    await editByHand(page);
    await page.send("Network.enable");
    await connection(true);
    await page.key("End");
    for (let i = 0; i < 3; i++) await page.key("ArrowLeft", { shift: true });
    await page.key("s");
    await page.waitFor(`document.body.innerText.includes('Autosave failed')`, "the studio to say the edit could not be saved");
    assert.equal(fs.readFileSync(filmFile, "utf8"), before, "the edit reached the disk without a connection");

    // Closing or reloading the page now would drop the edit, so the browser must ask first.
    const asksBeforeLeaving = () => page.eval<boolean>(`!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))`);
    assert.equal(await asksBeforeLeaving(), true, "the page would close without a word while the edit is not saved");

    await connection(false);
    const deadline = Date.now() + 15000;
    while (fs.readFileSync(filmFile, "utf8") === before && Date.now() < deadline) await new Promise((r) => setTimeout(r, 150));
    assert.notEqual(fs.readFileSync(filmFile, "utf8"), before, "the edit was still not on disk 15 s after the connection returned");
    await waitForSaved(page);
    assert.equal(await asksBeforeLeaving(), false, "the page still asks before closing after the edit was saved");
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the preview to draw again", 20000);
  });
});

journey("J3 studio: an edit made just before the page closes is saved", async () => {
  await withStudio(async ({ page, url, videosDir }) => {
    const filmFile = path.join(videosDir, AI_SLUG, "film.json");
    await openProject(page, url, AI_SLUG, "cut");
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the preview to show the film");
    await waitForSaved(page);
    const before = fs.readFileSync(filmFile, "utf8");
    await editByHand(page);
    await page.key("End");
    for (let i = 0; i < 3; i++) await page.key("ArrowLeft", { shift: true });
    await page.key("s");
    assert.equal(fs.readFileSync(filmFile, "utf8"), before, "the autosave ran before the page closed, so this proves nothing");

    // Leaving for another page ends this one the way closing the tab does.
    await page.goto("about:blank", 0);
    const deadline = Date.now() + 5000;
    while (fs.readFileSync(filmFile, "utf8") === before && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    assert.notEqual(fs.readFileSync(filmFile, "utf8"), before, "the edit was lost when the page closed");
  });
});
