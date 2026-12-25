/**
 * File Description: J3 Studio journeys in headless Chrome cover Look styling from another directory, AI edit Apply, project creation, script save and reload, input gating while the stored script loads, an edit made while the connection is down, and one made just before the page closes.
 * The journey makes the model-backed `/api/ai-edit` endpoint deterministic by answering it from the test (a valid `set_accent` plan) and leaves every other request real: the click on Apply Edits runs the real interpreter in the page, and the save, the edit log and the reload hit the real dev server and disk.
 * Inputs and outputs: a throwaway videos folder with a film made by the real pipeline (owner voice through the fake voice service, template design, no model or key) -> asserts the edit is applied, written to film.json, logged, and still there after a reload, where the native preview's frame matches the native export of the edited film; a new project's script is on disk and in the editor after a reload.
 * Used by: npm run test:journeys and npm run ci journeys (needs Chrome; AIDEOS_SMOKE_REQUIRED=1 turns a missing Chrome into a failure).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { journey } from "./harness";
import { findChromeBinary } from "../scene/renderStill";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { installVoiceOfChoiceForTests } from "../testSupport/fakeVcd";
import { captureStudioCanvas, openNativeExport, previewSsim, PREVIEW_SSIM_MIN } from "./playerFrames";

// Narrate in the voice of choice (the owner voice) through the deterministic fake voice service, even when this file runs alone.
installVoiceOfChoiceForTests();

const ROOT = path.resolve(__dirname, "../..");
const AI_SLUG = "journey-ai-edit";
const NEW_SLUG = "journey-new-project";
const NEW_ACCENT = "#ff5500";
const SCRIPT = [
  "## 0:00 - Idea",
  "[NARRATION] A load balancer shares incoming requests across several servers so that no single machine is overwhelmed by traffic.",
  "[VISUAL] A row of servers",
  "## 0:10 - Check",
  "[NARRATION] Every few seconds it asks each server whether it is healthy, and it stops sending work to any server that stays silent.",
  "[VISUAL] A heartbeat line",
].join("\n");

/** Runs `body` against a live studio on a throwaway videos folder, then restores the env, the generated shadows and the processes. */
async function withStudio(
  slugs: string[],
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
    const produced = await runProduction({ script: SCRIPT, title: "Journey studio", slug: AI_SLUG, ttsBackend: "vcd", design: "templates", broll: false, skipAgent: true, stopAfter: "design", deviceCaller: null });
    assert.equal(produced.status, "stopped", `could not prepare the journey film: ${produced.status} ${produced.warnings.join("; ")}`);
    server = await startEditor(videosDir, cwd);
    page = await StudioPage.open(chrome);
    await body({ page, url: server.url, videosDir, serverLog: server.log });
  } finally {
    await page?.close();
    server?.stop();
    for (const slug of slugs) fs.rmSync(path.join(ROOT, "src/dl/films", `${slug}.ts`), { force: true });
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

journey("J3 studio: Look keeps its layout and theme when launched outside the editor directory", async ({ workDir }) => {
  await withStudio([AI_SLUG], async ({ page, url, serverLog }) => {
    await openProject(page, url, AI_SLUG, "look");
    await page.waitFor(`document.querySelector('select[aria-label="Shot"]')`, "the Look shot selector");
    const nav = `document.querySelector('nav[aria-label="Production stages"]')`;
    assert.equal(await page.eval(`getComputedStyle(${nav}).display`), "flex", "stage tabs lost their row layout");
    assert.notEqual(
      await page.eval(`getComputedStyle(${nav}).backgroundColor`),
      await page.eval(`getComputedStyle(document.querySelector('main')).backgroundColor`),
      "the stage bar lost its distinct panel background",
    );
    assertNoErrors(page, serverLog());
  }, workDir);
});

journey("J3 studio: Apply Edits on an AI edit plan applies, saves and survives a reload", async (ctx) => {
  await withStudio([AI_SLUG], async ({ page, url, videosDir, serverLog }) => {
    const filmFile = path.join(videosDir, AI_SLUG, "film.json");
    const accentBefore = (JSON.parse(fs.readFileSync(filmFile, "utf8")) as { accent: string }).accent;
    assert.notEqual(accentBefore.toLowerCase(), NEW_ACCENT, "the fixture plan must change something");

    const planRequests: Array<{ request?: string; dryRun?: boolean; film?: { id?: string } }> = [];
    await page.intercept("POST", "/api/ai-edit", (req) => {
      planRequests.push(JSON.parse(req.body ?? "{}"));
      return { json: { ok: true, dryRun: true, plan: "Set the accent colour to orange.", ops: [{ op: "set_accent", hex: NEW_ACCENT }], warnings: [], attempts: 1 } };
    });

    await openProject(page, url, AI_SLUG, "cut");
    await page.waitFor(`document.querySelector('[data-film-preview]')`, "the preview player");

    // The user asks, reviews the plan, and clicks Apply Edits.
    await page.waitFor(`document.querySelector('input[placeholder^="Ask AI to edit"]')`, "the AI edit prompt");
    await page.focus('input[placeholder^="Ask AI to edit"]');
    await page.typeText("make the accent orange");
    await page.clickButton("Plan", { exact: true });
    await page.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Apply Edits')`, "the plan to be shown");
    assert.equal(planRequests.length, 1, "the studio asked for exactly one plan");
    assert.equal(planRequests[0].request, "make the accent orange");
    assert.equal(planRequests[0].film?.id, AI_SLUG);

    // Nothing may claim the edit is saved or applied while its writes are in flight: the header read
    // "Saved" during the save request, so a reader of the disk (this journey in CI) could run ahead of it.
    const releaseSave = await page.hold("POST", `/api/films/${AI_SLUG}`);
    const releaseLog = await page.hold("POST", "/api/edit-log");
    const headerSays = (pattern: string) =>
      `[...document.querySelectorAll('button')].some((b) => (b.getAttribute('title') || '').startsWith('Save the project') && ${pattern}.test(b.textContent))`;
    await page.clickButton("Apply Edits", { exact: true });
    await page.waitFor(headerSays("/saving/i"), "the header to show the save in flight");
    assert.ok(!(await page.eval<boolean>(headerSays("/saved/i"))), "the header says Saved while the save is held");
    assert.ok(!(await page.eval<string>("document.body.innerText")).includes("Applied AI edit successfully"), "the apply was confirmed before its save landed");
    assert.equal((JSON.parse(fs.readFileSync(filmFile, "utf8")) as { accent: string }).accent, accentBefore, "the held save reached the disk");
    releaseSave();
    await waitForSaved(page);
    assert.ok(!(await page.eval<string>("document.body.innerText")).includes("Applied AI edit successfully"), "the apply was confirmed before its edit log landed");
    releaseLog();

    await page.waitFor(`document.body.innerText.includes('Applied AI edit successfully') || document.body.innerText.includes('Application rejected')`, "the apply to finish");
    const shown = await page.eval<string>("document.body.innerText");
    assert.ok(!shown.includes("Application rejected"), `Apply Edits was rejected: ${/Application rejected[^\n]*/.exec(shown)?.[0]}`);
    assert.ok(shown.includes("Applied AI edit successfully"), "the studio did not confirm the edit");

    // It is on disk (the apply gesture's own save and the autosave), and the edit is logged as committed.
    await waitForSaved(page);
    const saved = JSON.parse(fs.readFileSync(filmFile, "utf8")) as { accent: string };
    assert.equal(saved.accent.toLowerCase(), NEW_ACCENT, "film.json on disk does not carry the applied edit");
    const log = fs.readFileSync(path.join(videosDir, AI_SLUG, "edit_log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { dryRun?: boolean; source?: string; ops?: Array<{ op: string }> });
    const committed = log.filter((r) => r.dryRun === false);
    assert.equal(committed.length, 1, "the committed edit is in edit_log.jsonl exactly once");
    assert.equal(committed[0].ops?.[0]?.op, "set_accent");

    // Reload: the studio reads the film back and shows the new accent on its own controls.
    await page.reload();
    await page.waitFor(`document.querySelector('[data-film-preview]')`, "the preview player after reload");
    await page.waitFor(`document.querySelector('input[placeholder^="Ask AI to edit"]')`, "the AI edit prompt after reload");
    await page.focus('input[placeholder^="Ask AI to edit"]');
    await page.typeText("x");
    const planBackground = await page.eval<string>(`getComputedStyle([...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Plan')).backgroundColor`);
    assert.equal(planBackground, "rgb(255, 85, 0)", "after a reload the studio does not show the applied accent");
    // The reloaded preview is the native renderer's frame of the edited film: it matches the native export of frame 0.
    const preview = path.join(ctx.workDir, "reloaded-preview-0.png");
    const exported = path.join(ctx.workDir, "reloaded-export-0.png");
    ctx.keep(preview); ctx.keep(exported);
    await captureStudioCanvas(page, 0, preview);
    openNativeExport(AI_SLUG, ctx.workDir).still("Long", 0, exported);
    const score = previewSsim(preview, exported);
    assert.ok(score >= PREVIEW_SSIM_MIN, `the reloaded preview does not match the native export of the edited film (SSIM ${score}, under ${PREVIEW_SSIM_MIN})`);
    assertNoErrors(page, serverLog());
  });
});

journey("J3 studio: a new project's script saves to disk and is still there after a reload", async () => {
  await withStudio([AI_SLUG, NEW_SLUG], async ({ page, url, videosDir, serverLog }) => {
    await openProject(page, url, AI_SLUG, "cut");
    await page.waitFor(`document.querySelector('[data-film-preview]')`, "the preview player");

    // Start a film from the one Start box on the Films home. The film is named from the first words of the story.
    await page.clickButton("Films", { exact: true });
    await page.waitFor(`document.querySelector('#start-story')`, "the Start box");
    await page.focus("#start-story");
    await page.typeText("Journey new project");
    // The owner says what the film should be first: Start waits for a channel and a voice.
    await page.waitFor(`document.querySelector('#vision-voice')`, "the questions about the film");
    await assert.rejects(page.clickButton("Start", { exact: true }), /no enabled button/, "Start was open before the channel and the voice were picked");
    await page.choose("#vision-channel", "No channel");
    await page.choose("#vision-voice", "I will record it myself");
    await page.clickButton("Start", { exact: true });
    await page.waitFor(`document.querySelector('textarea[aria-label="Narration paragraph"]')`, "the story of the new project in Words");
    assert.ok(fs.existsSync(path.join(videosDir, NEW_SLUG, "script.md")), "creating the project did not write script.md");
    const { answers } = JSON.parse(fs.readFileSync(path.join(videosDir, NEW_SLUG, "vision.json"), "utf8"));
    assert.deepEqual([answers.channel, answers.voice, answers.music], ["none", "own-recording", "You decide"], "the owner's answers were not saved with the film");

    // Write the story over the first paragraph and save it with the Save Script button.
    const written = "A cache keeps recent answers close so that repeated questions skip the slow database.";
    await page.focus('textarea[aria-label="Narration paragraph"]');
    await page.eval(`document.querySelector('textarea[aria-label="Narration paragraph"]').select()`);
    await page.typeText(written);
    await page.clickButton("Save Script", { exact: true });
    const scriptFile = path.join(videosDir, NEW_SLUG, "script.md");
    const deadline = Date.now() + 10000;
    while (!fs.readFileSync(scriptFile, "utf8").includes(written) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 150));
    assert.ok(fs.readFileSync(scriptFile, "utf8").includes(`[NARRATION]\n${written}`), "script.md on disk is not the story the user saved, converted to the internal tagged form");

    await page.reload();
    await page.waitFor(`document.querySelector('textarea[aria-label="Narration paragraph"]')`, "the story after reload");
    await page.waitFor(`document.querySelector('textarea[aria-label="Narration paragraph"]').value.includes('A cache keeps recent answers')`, "the saved story to be shown after reload");
    assertNoErrors(page, serverLog());
  });
});

journey("J3 studio: the story takes no input until the stored script has loaded, then replaces it cleanly", async () => {
  await withStudio([AI_SLUG], async ({ page, url, serverLog }) => {
    // The stored script's answer is held in flight, which is what a slow or loaded server looks like to a user.
    const releaseScript = await page.hold("GET", `/api/scripts/${AI_SLUG}`);
    await openProject(page, url, AI_SLUG, "script");
    await page.waitFor(`document.querySelector('[data-testid="story-editor"]')?.textContent.includes('Loading the story...')`, "the story editor waiting for its stored script");
    assert.equal(await page.eval<number>(`document.querySelectorAll('[data-testid="story-editor"] textarea').length`), 0, "the editor exposed an input before the stored script had loaded");

    // Once the script arrives, selecting and typing replaces the narration exactly.
    releaseScript();
    await page.waitFor(`document.querySelector('textarea[aria-label="Narration paragraph"]')?.value.includes('A load balancer shares incoming requests')`, "the stored script to load into an editable paragraph");
    const replacement = "Only this text should remain in the field.";
    await page.focus('textarea[aria-label="Narration paragraph"]');
    await page.eval(`document.querySelector('textarea[aria-label="Narration paragraph"]').select()`);
    await page.typeText(replacement);
    assert.equal(await page.eval<string>(`document.querySelector('textarea[aria-label="Narration paragraph"]').value`), replacement, "typing over the selected narration did not replace it");
    assertNoErrors(page, serverLog());
  });
});

journey("J3 studio: an edit made while the connection is down saves itself when the connection returns", async () => {
  await withStudio([AI_SLUG], async ({ page, url, videosDir }) => {
    const filmFile = path.join(videosDir, AI_SLUG, "film.json");
    await openProject(page, url, AI_SLUG, "cut");
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the preview to show the film");
    await waitForSaved(page);
    const before = fs.readFileSync(filmFile, "utf8");
    const connection = (offline: boolean) => page.send("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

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
  await withStudio([AI_SLUG], async ({ page, url, videosDir }) => {
    const filmFile = path.join(videosDir, AI_SLUG, "film.json");
    await openProject(page, url, AI_SLUG, "cut");
    await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, "the preview to show the film");
    await waitForSaved(page);
    const before = fs.readFileSync(filmFile, "utf8");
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
