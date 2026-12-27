/**
 * File Description: Browser smoke check and scrub-save-reload journey (J3) for the Aideos Studio.
 * Starts the editor dev server on a throwaway videos folder holding a film made by the real pipeline, loads the studio in headless Chrome, enters through the Signal start page to a fully loaded Films home, and fails when the page does not render or throws. Then does what a user does in the Cut lens: jump to the end, step and scrub backwards and forwards with the keyboard (the frame readout must move by exactly the frames pressed), return to a frame and require the identical preview picture and that picture to match the native export of the same frame (the preview is drawn by the native renderer), split a clip, undo and redo a second split one step per key press, wait for the autosave, reload the page and require the edit to have survived.
 * Unit tests run in Node and cannot see a crash that only happens in the browser bundle (for example a Node-only import leaking into client code, which blanked the studio after #43), so this loads the real page the way a user does.
 * Inputs and outputs: none -> launches dev server and headless Chrome, returns exit code 0 on success.
 * Used by: npm run smoke:studio, npm run ci (journeys job).
 */

import { environment } from "../backend/env";
import { REPO_ROOT as repositoryRoot } from "../backend/paths";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSyncBounded } from "../backend/proc";
import { findChromeBinary } from "../backend/scene/renderStill";
import { startEditor, StudioPage } from "../backend/testSupport/studioDriver";
import { installVoiceOfChoiceForTests } from "../backend/testSupport/fakeVcd";
import { captureStudioCanvas, openNativeExport, previewSsim, PREVIEW_SSIM_MIN } from "../backend/journeys/playerFrames";

// Narrate in the voice of choice (the owner voice) through the deterministic fake voice service, even when this file runs alone.
installVoiceOfChoiceForTests();

const ROOT = repositoryRoot;
const SLUG = "smoke-studio";
// An element that only exists once the React app has rendered its shell.
// Owner decision 2026-12-27: the bar with the production stages is gone; the header is on every page.
const RENDERED_SELECTOR = 'header [aria-label="Front page"]';
const SCRIPT = [
  "## 0:00 - Idea",
  "[NARRATION] A load balancer shares incoming requests across several servers so that no single machine is overwhelmed by traffic.",
  "[VISUAL] A row of servers",
  "## 0:10 - Check",
  "[NARRATION] Every few seconds it asks each server whether it is healthy, and it stops sending work to any server that stays silent.",
  "[VISUAL] A heartbeat line",
].join("\n");

/** Reads the timeline's `m:ss:ff` readouts (playhead, then total) and returns them as frame numbers. */
async function readFrames(page: StudioPage, fps: number): Promise<{ at: number; total: number }> {
  const stamps = await page.eval<string[]>(
    `[...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && /^\\d+:\\d\\d:\\d\\d$/.test((e.textContent || '').trim())).map((e) => e.textContent.trim())`,
  );
  if (stamps.length < 2) throw new Error(`the timeline did not show its frame readouts (found ${JSON.stringify(stamps)})`);
  const frames = (s: string) => {
    const [m, sec, f] = s.split(":").map(Number);
    return (m * 60 + sec) * fps + f;
  };
  return { at: frames(stamps[0]), total: frames(stamps[1]) };
}

/** How many clips the Cut footer says the film has. */
async function clipCount(page: StudioPage): Promise<number> {
  const text = await page.eval<string>(`document.querySelector('[data-testid="cut-footer"]')?.innerText ?? ""`);
  const m = /(\d+)\s+clips/i.exec(text);
  if (!m) throw new Error("the Cut footer does not show a clip count");
  return Number(m[1]);
}

/** Waits until the Cut footer's clip count satisfies `accept` and returns it (an edit applies asynchronously). */
async function waitForClipCount(page: StudioPage, accept: (count: number) => boolean, what: string): Promise<number> {
  const deadline = Date.now() + 5000;
  let seen = -1;
  while (Date.now() < deadline) {
    seen = await clipCount(page);
    if (accept(seen)) return seen;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what} (the footer showed ${seen} clips)`);
}

/**
 * Sends one Ctrl+Z (or Ctrl+Shift+Z) to the window as a single event. A real key press lets React re-render
 * between two window listeners, which can hide a second undo handler on the same key; one dispatched event
 * reaches every listener first, so a duplicate handler undoes twice here every time.
 */
async function pressShortcut(page: StudioPage, key: string, shift: boolean): Promise<void> {
  await page.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, ctrlKey: true, shiftKey: ${shift}, bubbles: true, cancelable: true }))`);
}

/**
 * The preview picture, the part of the page that must be a pure function of the frame; kept under .ci-artifacts/studio/ so a failing run can be looked at.
 * The picture is only a function of the frame once its web fonts have arrived: a first capture taken before JetBrains Mono loaded drew the node tag
 * "01 / 02" in a fallback face and failed the equality check against the same frame later (a 1.5% pixel difference). So the capture waits for the
 * fonts and for the native preview to report the exact frame drawn, then for two captures 200 ms apart to be identical.
 */
async function previewShot(page: StudioPage, name: string): Promise<string> {
  await page.waitFor(`document.fonts.status === "loaded"`, "the web fonts to finish loading", 15000);
  // The native preview stages the film and draws a seek asynchronously: it says when the exact frame is on the canvas.
  await page.waitFor(`document.querySelector('[data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`, `the preview to draw the exact frame for "${name}"`, 60000);
  const deadline = Date.now() + 10000;
  let png = await page.screenshot("[data-film-preview]");
  for (;;) {
    await new Promise((r) => setTimeout(r, 200));
    const next = await page.screenshot("[data-film-preview]");
    if (next.equals(png)) break;
    if (Date.now() > deadline) throw new Error(`the preview picture "${name}" kept changing for 10 s on a fixed frame`);
    png = next;
  }
  const dir = path.join(environment.AIDEOS_CI_ARTIFACTS ?? path.join(ROOT, ".ci-artifacts"), "studio");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  fs.writeFileSync(file, png);
  return file;
}

/**
 * Share of pixels that differ between two same-size PNGs. The preview draws its own seek bar over the
 * picture and rounds the played portion by a pixel or two, so equality is "no more than 0.05%".
 */
function changedShare(a: string, b: string): number {
  const decode = (file: string) => spawnSyncBounded("ffmpeg", ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 256 * 1024 * 1024 }).stdout;
  const [x, y] = [decode(a), decode(b)];
  if (x.length === 0 || x.length !== y.length) return 1;
  let changed = 0;
  for (let i = 0; i < x.length; i += 3) if (x[i] !== y[i] || x[i + 1] !== y[i + 1] || x[i + 2] !== y[i + 2]) changed++;
  return changed / (x.length / 3);
}

/** Waits until the playhead sits on `frame` (the keyboard seek is applied asynchronously). */
async function expectFrame(page: StudioPage, fps: number, frame: number, why: string): Promise<void> {
  const deadline = Date.now() + 5000;
  let seen = -1;
  while (Date.now() < deadline) {
    seen = (await readFrames(page, fps)).at;
    if (seen === frame) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${why}: expected the playhead on frame ${frame}, it is on ${seen}`);
}

/** The scrub, return, edit, autosave, reload journey in the Cut lens; returns what went wrong. */
async function scrubSaveReload(page: StudioPage, url: string, filmFile: string): Promise<string[]> {
  const problems: string[] = [];
  const fps = 30;
  await page.goto(url);
  await page.eval(`localStorage.setItem('aideos_active_film_id', ${JSON.stringify(SLUG)})`);
  await page.goto(`${url}#cut`);
  await page.reload();
  await page.waitFor(`document.querySelector('[data-film-preview]')`, "the preview player");
  await page.waitFor(`document.querySelector('header [title=${JSON.stringify(SLUG)}]')`, "the opened film in the header");
  // Owner decision 2026-12-27: the calm timeline comes first; cutting by hand is one press away.
  await page.clickButton("Edit by hand", { exact: true });
  await page.waitFor(`document.querySelector('[data-testid="cut-footer"]')`, "the timeline to edit by hand");
  const { total } = await readFrames(page, fps);
  if (total < fps * 5) problems.push(`the opened film is only ${total} frames; the narrated fixture should be longer`);
  await expectFrame(page, fps, 0, "a freshly opened film starts at frame 0");

  // Scrub forwards with real keys: each press moves exactly one frame, shift moves a second.
  for (let i = 0; i < 45; i++) await page.key("ArrowRight");
  await expectFrame(page, fps, 45, "45 ArrowRight presses");
  const atFrame45 = await previewShot(page, "frame-45-first");
  // The preview is the native renderer's own frame: its exact canvas pixels must match the native export of that frame.
  const parityDir = path.join(environment.AIDEOS_CI_ARTIFACTS ?? path.join(ROOT, ".ci-artifacts"), "studio");
  fs.mkdirSync(parityDir, { recursive: true });
  const canvas45 = path.join(parityDir, "frame-45-canvas.png");
  const export45 = path.join(parityDir, "frame-45-native-export.png");
  await captureStudioCanvas(page, 45, canvas45);
  openNativeExport(SLUG, parityDir).still("Long", 45, export45);
  const parity = previewSsim(canvas45, export45);
  if (parity < PREVIEW_SSIM_MIN) problems.push(`the preview at frame 45 does not match the native export (SSIM ${parity}, under ${PREVIEW_SSIM_MIN}; compare ${canvas45} with ${export45})`);

  // Away to the end and back by different routes, then onto the same frame again.
  await page.clickButton("Go to end");
  const end = (await readFrames(page, fps)).at;
  if (end <= 45) problems.push(`"Go to end" left the playhead on frame ${end}`);
  await page.key("ArrowLeft", { shift: true });
  await expectFrame(page, fps, end - fps, "shift+ArrowLeft goes back one second");
  await page.key("Home");
  await expectFrame(page, fps, 0, "Home");
  const atFrame0 = await previewShot(page, "frame-0");
  for (let i = 0; i < 45; i++) await page.key("ArrowRight");
  await expectFrame(page, fps, 45, "scrubbing back onto frame 45");
  const again = await previewShot(page, "frame-45-again");
  const drift = changedShare(atFrame45, again);
  if (drift > 0.0005) problems.push(`preview at frame 45 is not the same picture after scrubbing away and back (${(drift * 100).toFixed(3)}% of pixels differ; compare ${atFrame45} with ${again})`);
  if (changedShare(atFrame45, atFrame0) < 0.005) problems.push("preview at frame 0 and frame 45 are the same picture, so the equality check above proves nothing");

  // Edit, wait for the autosave, reload: the edit must still be there.
  const before = await clipCount(page);
  const savedBefore = fs.statSync(filmFile).mtimeMs;
  await page.key("s");
  await page.waitFor(`document.querySelector('[data-testid="cut-footer"]')`, "the Cut footer");
  const after = await clipCount(page);
  if (after <= before) problems.push(`splitting at the playhead did not add a clip (${before} before, ${after} after)`);
  await page.waitFor(`[...document.querySelectorAll('button')].some((b) => (b.getAttribute('title') || '').startsWith('Save the project') && /saved/i.test(b.textContent))`, "the autosave to finish", 15000);
  if (fs.statSync(filmFile).mtimeMs <= savedBefore) problems.push("the autosave reported success but film.json on disk did not change");

  // One Cmd/Ctrl+Z takes back exactly one edit: a second split, then undo and redo, one step each.
  for (let i = 0; i < 15; i++) await page.key("ArrowRight");
  await page.key("s");
  const afterSecond = await waitForClipCount(page, (n) => n > after, "the second split to add clips");
  await pressShortcut(page, "z", false);
  const undone = await waitForClipCount(page, (n) => n < afterSecond, "Ctrl+Z to take back the second split");
  if (undone !== after) problems.push(`one Ctrl+Z left ${undone} clips, expected ${after}: it must undo only the second split`);
  await pressShortcut(page, "z", true);
  const redone = await waitForClipCount(page, (n) => n > undone, "Ctrl+Shift+Z to redo the second split");
  if (redone !== afterSecond) problems.push(`one Ctrl+Shift+Z left ${redone} clips, expected ${afterSecond}`);
  await pressShortcut(page, "z", false);
  await waitForClipCount(page, (n) => n === after, "Ctrl+Z to return to the first split");
  await page.waitFor(`[...document.querySelectorAll('button')].some((b) => (b.getAttribute('title') || '').startsWith('Save the project') && /saved/i.test(b.textContent))`, "the autosave after undo", 15000);

  await page.reload();
  await page.waitFor(`document.querySelector('[data-film-preview]')`, "the preview player after reload");
  await expectFrame(page, fps, 0, "a reloaded studio starts at frame 0");
  await page.waitFor(`document.querySelector('[data-testid="cut-footer"]')`, "the Cut footer after reload");
  const reloaded = await clipCount(page);
  if (reloaded !== after) problems.push(`the split did not survive a reload (${after} clips before, ${reloaded} after)`);
  await page.clickButton("Go to end");
  if ((await readFrames(page, fps)).at <= 0) problems.push("scrubbing does not work after a reload");
  return problems;
}

// Runs the smoke check and exits non-zero when the studio fails to render or the journey breaks.
async function main(): Promise<void> {
  const chrome = findChromeBinary();
  if (!chrome) {
    if (environment.AIDEOS_SMOKE_REQUIRED === "1") throw new Error("no Chrome or Chromium found; set AIDEOS_CHROME_PATH");
    console.warn("[smoke] skipped: no Chrome or Chromium found (set AIDEOS_CHROME_PATH to enable)");
    return;
  }

  // The film is made by the real pipeline (owner voice through the fake voice service, template design) in a throwaway videos
  // folder, so the journey never touches anyone's own videos and needs no model or key.
  const videosDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-smoke-videos-"));
  environment.AIDEOS_VIDEOS_DIR = videosDir;
  const shadow = path.join(ROOT, "src/dl/films", `${SLUG}.ts`);
  // The studio server rewrites the generated active-film module when a project is opened; put it back afterwards.
  const activeFile = path.join(ROOT, "src/dl/activeFilm.ts");
  const activeBefore = fs.existsSync(activeFile) ? fs.readFileSync(activeFile, "utf8") : null;
  let server: Awaited<ReturnType<typeof startEditor>> | undefined;
  let page: StudioPage | undefined;
  try {
    const { runProduction } = await import("../backend/pipeline/run");
    const produced = await runProduction({ script: SCRIPT, title: "Smoke studio", slug: SLUG, ttsBackend: "vcd", design: "templates", broll: false, skipAgent: true, stopAfter: "design", deviceCaller: null, exemptFromOwnerApproval: true });
    if (produced.status !== "stopped") throw new Error(`could not prepare the smoke film: ${produced.status} ${produced.warnings.join("; ")}`);

    server = await startEditor(videosDir);
    page = await StudioPage.open(chrome);
    const problems: string[] = [];

    await page.goto(server.url, 8000);
    // The bare address is the front page, and its link must lead to Films before the production stages are available.
    await page.waitFor(`location.pathname === "/front/" && document.querySelector('a.open')?.textContent === "Explore more"`, "the front page");
    await page.eval(`document.querySelector('a.open').click()`);
    await page.waitFor(`location.hash === "#films" && document.querySelector('[data-testid="films-home"]')`, "Films after Explore more");
    // Films reads each film's Check state on open; leaving mid-read logs "Failed to fetch", which the server-error gate flags.
    await page.waitFor(
      `!!document.querySelector('[data-testid="films-home"] [data-film=${JSON.stringify(SLUG)}]') && document.querySelector('[data-testid="films-home"] [role="status"]')?.textContent === ""`,
      "Films to list the smoke film and finish loading film statuses",
    );
    if (!(await page.eval<boolean>(`!!document.querySelector('${RENDERED_SELECTOR}')`))) problems.push("the studio shell did not render (blank page)");

    problems.push(...(await scrubSaveReload(page, server.url, path.join(videosDir, SLUG, "film.json"))));

    if (page.errors.length) problems.push(`errors in the browser:\n  ${page.errors.slice(0, 5).join("\n  ")}`);
    const serverErrors = server.log().split("\n").filter((line) => /\[vite\].*(error|Error)/.test(line));
    if (serverErrors.length) problems.push(`dev server errors:\n  ${serverErrors.slice(0, 5).join("\n  ")}`);
    if (problems.length) throw new Error(`studio smoke check failed:\n- ${problems.join("\n- ")}`);
    console.log(`[smoke] studio rendered at ${server.url}; scrub, return, split, autosave and reload all behaved, with no uncaught errors`);
  } finally {
    await page?.close();
    server?.stop();
    fs.rmSync(shadow, { force: true });
    if (activeBefore !== null && fs.readFileSync(activeFile, "utf8") !== activeBefore) fs.writeFileSync(activeFile, activeBefore);
    fs.rmSync(videosDir, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
