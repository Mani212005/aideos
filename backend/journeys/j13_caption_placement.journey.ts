/**
 * File Description: Real studio journeys for caption click-select, drag, edge resize, lock, undo, reset and reload in both formats.
 * Captain decision 6 (movable captions as a direct object: click selects, drag moves for the whole video): the old
 * Move-captions mode, scope-tab, wide-outline and locked-drag steps are replaced by click-select-drag steps. The save, undo,
 * reload, lock-persistence, AI-panel and preview-equals-export (2 px) checks are unchanged. Owner feedback on V10 (caption box hugs its text): every caption phrase of the film is measured in both formats, no row overflows the card and an auto-width card keeps the fixed 29 px inset on both sides within 1 px. Slice 8: the Studio preview is drawn by the native
 * renderer, so the export side of preview-equals-export is the native export (a cold `aideos-render` still and an `aideos-render video` mp4),
 * the preview must also match the native still at the SSIM parity bar, and the caption-hug check measures the word boxes the native renderer painted,
 * reading each sampled frame only once the preview has drawn that exact frame (the native preview draws asynchronously).
 * Inputs and outputs: deterministic short narrated film and native Chrome pointer events -> saved independent placements and matching preview/export pixels.
 * Used by: npm run test:journeys and the journeys CI job.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { journey, decodeFrame } from "./harness";
import { findChromeBinary } from "../scene/renderStill";
import { startEditor, StudioPage } from "../testSupport/studioDriver";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { readFilm } from "../pipeline/filmStore";
import { writeFixtureFilm as writeFilm } from "../testSupport/writeFixtureFilm";
import { getVideosDir } from "../videoPackageLoader";
import { execFileSync } from "node:child_process";
import { nativeRendererBinary } from "../nativeRenderer";
import { stageNativePackage } from "./nativeFrames";
import { captureStudioCanvas, openNativeExport, previewSsim, PREVIEW_SSIM_MIN } from "./playerFrames";
import { captionCardRect, DEFAULT_CAPTION_PLACEMENT_WIDTH_BY_FORMAT } from "../../src/dl/captionPlacement";
import { buildTimeline, totalFrames } from "../../src/dl/camera";
import { resolveCaptionPlacement } from "../../src/dl/captionPlacement";
import { installVoiceOfChoiceForTests } from "../testSupport/fakeVcd";

// Narrate in the voice of choice (the owner voice) through the deterministic fake voice service, even when this file runs alone.
installVoiceOfChoiceForTests();

const SLUG = "journey-caption-placement";
const SCRIPT =
  "## 0:00 - Question\n[NARRATION] A cache keeps recent answers close so repeated questions skip the slow database, and the first request pays the full price while every later one comes back almost for free.\n[VISUAL] One request arrives at the cache.\n## 0:08 - Answer\n[NARRATION] The next request finds the saved answer and returns it to the caller, which is why the second visit to a busy page feels so much faster than the first one did.\n[VISUAL] The request returns with its answer.";
// Dispatches real pointer input to a composition-scaled control, including a release away from its start.
async function drag(
  page: StudioPage,
  selector: string,
  dx: number,
  dy: number,
): Promise<void> {
  await page.waitFor(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()`,
    "caption control ready for pointer input",
  );
  const box = await page.eval<{ x: number; y: number }>(
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  await page.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: box.x,
    y: box.y,
  });
  await page.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: box.x,
    y: box.y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await page.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: box.x + dx,
    y: box.y + dy,
    buttons: 1,
  });
  await page.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: box.x + dx,
    y: box.y + dy,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
}
// Waits for the real autosave before inspecting disk or reloading, and for the native preview to have drawn the saved
// film (it stages each edit asynchronously, where the Remotion Player re-rendered in the same commit).
async function saved(page: StudioPage): Promise<void> {
  await page.eval(
    "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
  await page.waitFor(
    `[...document.querySelectorAll('button')].some((b) => (b.title || '').startsWith('Save the project') && /saved/i.test(b.textContent))`,
    "caption autosave",
    15000,
  );
  await page.waitFor(
    `document.querySelector('[data-preview-host] [data-film-preview]')?.getAttribute('data-preview-state') === 'ready'`,
    "the preview to draw the saved film",
  );
}
// Selects geometry from the active preview rather than another mounted editor surface.
function previewSelector(selector: string): string {
  return `document.querySelector('[data-preview-host]').querySelector(${JSON.stringify(selector)})`;
}
// Reads the active caption phrase and layout width without animated child transforms.
async function readVisibleCard(page: StudioPage): Promise<{ phrase: string; width: number }> {
  return page.eval<{ phrase: string; width: number }>(
    `(() => { const phrase = ${previewSelector("[data-caption-phrase]")}; const card = ${previewSelector("[data-caption-card]")}; return { phrase: phrase.innerText, width: card.offsetWidth }; })()`,
  );
}
// Reads the authoritative saved film for assertions outside React state.
function film() {
  const result = readFilm(SLUG);
  assert.ok(result);
  return result;
}

// Confirms the selection ring hugs the rendered caption card (decision 6: the entire blue box is highlighted).
async function assertRingHugsCard(page: StudioPage): Promise<void> {
  const boxes = await page.eval<{ ring: number[]; card: number[] }>(
    `(() => { const ring = ${previewSelector("[data-caption-ring]")}.getBoundingClientRect(); const card = ${previewSelector("[data-caption-card]")}.getBoundingClientRect(); return { ring: [ring.x, ring.y, ring.width, ring.height], card: [card.x, card.y, card.width, card.height] }; })()`,
  );
  for (let i = 0; i < 4; i++)
    assert.ok(Math.abs(boxes.ring[i] - boxes.card[i]) <= 1, `selection ring must hug the rendered card: ${boxes.ring.join(",")} vs ${boxes.card.join(",")}`);
}
// Seeks the parity preview page with its own button and resolves once the native preview has drawn that exact frame and
// committed its caption cards. The native preview fetches each exact frame (and the caption boxes that come with it)
// asynchronously and coalesces seeks, so the caption DOM read right after a seek belongs to an older frame; on a slow
// runner a whole sweep then sees only one or two drawn frames. Waits on animation frames in the page, not by polling, and
// under the 30 s DevTools command timeout.
async function seekDrawn(page: StudioPage, frame: number): Promise<void> {
  const drawn = await page.eval<boolean>(
    `(() => {
      document.getElementById("frame").value = ${frame};
      document.getElementById("seek").click();
      const deadline = performance.now() + 25000;
      const done = () => document.querySelector("canvas[data-stage-frame]")?.getAttribute("data-stage-frame") === "${frame}" && document.querySelector("[data-film-preview]")?.getAttribute("data-preview-state") === "ready";
      return new Promise((resolve) => { const check = () => done() ? resolve(true) : performance.now() > deadline ? resolve(false) : requestAnimationFrame(check); check(); });
    })()`,
  );
  assert.ok(drawn, `the preview did not draw the exact frame ${frame} within 25 s`);
}
// Seeks the parity preview page every few frames, waits until each exact frame is drawn, and measures each visible caption phrase's rows against its card: no row may overflow the card, and for a content-sized card the widest row's margin on both sides equals the fixed horizontal inset (28 px padding + 1 px border) within 1 px.
async function assertCaptionCardsHugText(
  page: StudioPage,
  format: "long" | "reel",
  autoWidth: boolean,
): Promise<void> {
  const frameCount = totalFrames(buildTimeline(film(), film().voiceover?.durationSec));
  const seen = new Map<string, { rows: number }>();
  for (let frame = 0; frame < frameCount; frame += 5) {
    await seekDrawn(page, frame);
    const measured = await page.eval<{
      text: string; card: [number, number]; rows: Array<[number, number]>;
    } | null>(
      `(() => {
        const phrase = document.querySelector("[data-caption-phrase]");
        const card = phrase && phrase.querySelector("[data-caption-card]");
        if (!card || Number(getComputedStyle(phrase).opacity) < 0.99) return null;
        const c = card.getBoundingClientRect();
        const rows = [];
        for (const span of card.querySelectorAll("span")) {
          const r = span.getBoundingClientRect();
          const scale = new DOMMatrixReadOnly(getComputedStyle(span).transform).a || 1;
          const mid = (r.left + r.right) / 2;
          const half = r.width / scale / 2;
          const cy = Math.round((r.top + r.bottom) / 2 / 4);
          const row = rows.find((x) => Math.abs(x.cy - cy) <= 1);
          const entry = { left: mid - half - 6, right: mid + half + 6 };
          if (row) { row.left = Math.min(row.left, entry.left); row.right = Math.max(row.right, entry.right); }
          else rows.push({ cy, ...entry });
        }
        return { text: phrase.innerText, card: [c.left, c.right], rows: rows.map((x) => [x.left, x.right]) };
      })()`,
    );
    if (!measured || seen.has(measured.text)) continue;
    const [cardLeft, cardRight] = measured.card;
    const inset = 29;
    for (const [left, right] of measured.rows)
      assert.ok(
        left >= cardLeft + inset - 1 && right <= cardRight - inset + 1,
        `${format} caption "${measured.text}" overflows its card: row ${left.toFixed(1)}..${right.toFixed(1)} in card ${cardLeft.toFixed(1)}..${cardRight.toFixed(1)}`,
      );
    if (autoWidth) {
      const widestLeft = Math.min(...measured.rows.map((row) => row[0]));
      const widestRight = Math.max(...measured.rows.map((row) => row[1]));
      assert.ok(
        Math.abs(widestLeft - cardLeft - inset) <= 1 && Math.abs(cardRight - widestRight - inset) <= 1,
        `${format} caption "${measured.text}" card does not hug its text: margins ${(widestLeft - cardLeft).toFixed(1)} and ${(cardRight - widestRight).toFixed(1)} px, expected ${inset} px within 1 px`,
      );
    }
    seen.set(measured.text, { rows: measured.rows.length });
  }
  assert.ok(seen.size >= 2, `${format}: measured ${seen.size} caption phrases`);
  console.info(`[caption-journey] ${format}: ${seen.size} phrases hug their text (${[...seen.values()].filter((x) => x.rows > 1).length} wrapped)`);
}
// Compares the visible saved card with the collision rectangle in composition pixels and checks the ring hugs it.
async function assertCardGeometry(
  page: StudioPage,
  format: "long" | "reel",
  placement: ReturnType<typeof resolveCaptionPlacement>,
): Promise<void> {
  const width = format === "long" ? 1920 : 1080;
  const rect = captionCardRect(format, width, format === "long" ? 1080 : 1920, placement);
  const cardWidth = await page.eval<number>(`${previewSelector("[data-caption-card]")}.offsetWidth`);
  assert.equal(rect.w, (placement.w ?? DEFAULT_CAPTION_PLACEMENT_WIDTH_BY_FORMAT[format]) * width);
  assert.ok(Math.abs(cardWidth - rect.w) <= 1, "visible saved card matches collision width");
  await assertRingHugsCard(page);
}
// Confirms an auto-width placement keeps its content-sized rendering and that the ring hugs that visible card.
async function assertAutoCardGeometry(
  page: StudioPage,
  format: "long" | "reel",
  placement: ReturnType<typeof resolveCaptionPlacement>,
): Promise<void> {
  const width = format === "long" ? 1920 : 1080;
  const rect = captionCardRect(format, width, format === "long" ? 1080 : 1920, placement);
  assert.equal(placement.w, undefined);
  assert.equal(rect.w, DEFAULT_CAPTION_PLACEMENT_WIDTH_BY_FORMAT[format] * width);
  await assertRingHugsCard(page);
}

// Measures visible caption-word ink within its declared card for a lossy mp4 comparison.
function brightBounds(
  rgb: ReturnType<typeof decodeFrame>,
  rect: { x: number; y: number; w: number; h: number },
): number[] | null {
  let left = rgb.width,
    top = rgb.height,
    right = -1,
    bottom = -1;
  for (
    let y = Math.max(0, Math.floor(rect.y));
    y < Math.min(rgb.height, Math.ceil(rect.y + rect.h));
    y++
  )
    for (
      let x = Math.max(0, Math.floor(rect.x));
      x < Math.min(rgb.width, Math.ceil(rect.x + rect.w));
      x++
    ) {
      const i = (y * rgb.width + x) * 3;
      if (Math.max(rgb.data[i], rgb.data[i + 1], rgb.data[i + 2]) < 160)
        continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  return right >= left ? [left, top, right, bottom] : null;
}

journey(
  "J13 captions: move resize scope lock undo reset reload and preview/export in Wide and Reel",
  async (ctx) => {
    const chrome = findChromeBinary();
    if (!chrome) {
      if (process.env.AIDEOS_SMOKE_REQUIRED === "1")
        throw new Error("Chrome required for caption placement");
      return;
    }
    const produced = await runProduction({
      slug: SLUG,
      title: "Caption journey",
      script: SCRIPT,
      ttsBackend: "vcd",
      design: "templates",
      broll: false,
      skipAgent: true,
      stopAfter: "design",
      deviceCaller: null,
    });
    assert.equal(produced.status, "stopped");
    const original = film();
    // A resumed production run must not inherit locks from an earlier journey.
    delete original.captionPlacement;
    for (const shot of original.shots) delete shot.captionPlacement;
    writeFilm(SLUG, original, { owner: true });
    writeFilm(
      "journey-caption-empty",
      { ...original, id: "journey-caption-empty", voiceover: undefined },
      { owner: true },
    );
    const server = await startEditor(getVideosDir());
    const page = await StudioPage.open(chrome);
    try {
      await page.goto(server.url);
      await page.eval(
        `localStorage.setItem('aideos_active_film_id', 'journey-caption-empty')`,
      );
      await page.goto(`${server.url}#cut`);
      await page.reload();
      await page.waitFor(
        `/no voiceover yet/i.test(document.body.innerText)`,
        "empty Edit stage",
      );
      // Open the film with a voice from the Films home, then go to Cut.
      await page.clickButton("Films", { exact: true });
      await page.waitFor(`document.querySelector('[data-testid="films-home"]')`, "the Films home");
      await page.eval(`document.querySelector('[aria-label="${SLUG}"]').click()`);
      await page.waitFor(`document.querySelector('[data-testid="story-editor"]')`, "the film opened in Words");
      await page.clickButton("Cut", { exact: true });
      await page.waitFor(
        `document.querySelector('[data-film-preview]')`,
        "late mounted player",
      );
      await page.waitFor(
        `document.querySelector('audio')?.readyState >= 2`,
        "narration ready",
      );
      await drag(page, 'button[title="Play video"]', 0, 0);
      await page.waitFor(
        `document.querySelector('[data-film-preview]').innerText.includes('00:01')`,
        "player progress",
      );
      const clock = await page.eval<string>(
        `document.querySelector('button[title="Go to end (End)"]').nextElementSibling.textContent`,
      );
      assert.ok(
        !clock.startsWith("0:00:00"),
        "late mounted player must update the timeline playhead",
      );
      await page.clickButton("Pause video");
      await page.clickButton("Go to start");
      await page.waitFor(
        `document.querySelector('input[placeholder^="Ask AI to edit"]')`,
        "AI editor expanded before caption placement",
      );
      const aiPanelPosition = await page.eval<{ position: string; bottom: string; right: string }>(
        `(() => { const style = getComputedStyle(document.querySelector('[data-ai-editor-panel]')); return { position: style.position, bottom: style.bottom, right: style.right }; })()`,
      );
      assert.deepEqual(aiPanelPosition, { position: "absolute", bottom: "16px", right: "16px" });
      for (const format of ["long", "reel"] as const) {
        console.info("[caption-journey] controls", format);
        await page.clickButton(format === "long" ? "Wide" : "Reel", {
          exact: false,
        });
        // Decision 6: a click on the captions selects them (no mode button) and must not start playback.
        await page.waitFor(
          `${previewSelector("[data-caption-object]")}`,
          "caption object in the preview",
        );
        await drag(page, "[data-caption-object]", 0, 0);
        await page.waitFor(
          `${previewSelector("[data-caption-object]")}.getAttribute('aria-pressed') === 'true'`,
          "click selects the captions",
        );
        assert.equal(
          await page.eval(`!!document.querySelector('button[title="Play video"]')`),
          true,
          "clicking the captions selects them and does not start playback",
        );
        assert.equal(
          await page.eval(
            `!!document.querySelector('input[placeholder^="Ask AI to edit"]')`,
          ),
          false,
          "AI panel folds away",
        );
        assert.equal(
          await page.eval(`getComputedStyle(document.querySelector('[data-ai-editor-panel]')).display`),
          "none",
          "AI panel folds away only while the captions are selected",
        );
        const before = resolveCaptionPlacement(film(), format);
        await page.waitFor(
          `${previewSelector("[data-caption-card]")}`,
          "caption before first saved edit",
        );
        const visibleDefaultCard = await readVisibleCard(page);
        await page.clickButton("Lock", { exact: true });
        await saved(page);
        const toolbarLocked = resolveCaptionPlacement(film(), format);
        assert.equal(film().captionPlacement?.[format]?.w, undefined, "Lock leaves auto width unset");
        const lockedCard = await readVisibleCard(page);
        assert.equal(lockedCard.phrase, visibleDefaultCard.phrase, "Lock keeps the same active phrase");
        assert.ok(Math.abs(lockedCard.width - visibleDefaultCard.width) <= 1, "Lock preserves the visible auto-width card");
        await assertAutoCardGeometry(page, format, toolbarLocked);
        await page.clickButton("Default position", { exact: true });
        await saved(page);
        assert.equal(resolveCaptionPlacement(film(), format).source, "default");
        // Move above Reel's action-button strip so a saved w=.86 remains within bounds.
        const moveDy = await page.eval<number>(
          `-${previewSelector("[data-caption-overlay]")}.getBoundingClientRect().height * 0.5`,
        );
        await drag(page, "[data-caption-object]", 0, moveDy);
        await saved(page);
        assert.ok(resolveCaptionPlacement(film(), format).y < before.y);
        assert.equal(film().shots[0].captionPlacement?.[format], undefined, "a drag never writes a shot-only position");
        await page.clickButton("Undo");
        await saved(page);
        assert.equal(resolveCaptionPlacement(film(), format).y, before.y);
        await drag(page, "[data-caption-object]", 0, moveDy);
        await saved(page);
        const moved = resolveCaptionPlacement(film(), format);
        assert.equal(film().captionPlacement?.[format]?.w, undefined, "moving an auto-width caption leaves w unset");
        assert.ok(moved.x !== before.x || moved.y !== before.y);
        await assertAutoCardGeometry(page, format, moved);
        await drag(
          page,
          'button[aria-label="Resize caption right edge"]',
          -35,
          0,
        );
        await saved(page);
        const resizedPlacement = resolveCaptionPlacement(film(), format);
        await assertCardGeometry(page, format, resizedPlacement);
        assert.ok(
          resolveCaptionPlacement(film(), format).w! < DEFAULT_CAPTION_PLACEMENT_WIDTH_BY_FORMAT[format],
          "edge drag narrows the actual card",
        );
        // Decision 4: Lock only protects the captions from agents and rebuilds; the owner can still drag them.
        await page.clickButton("Lock", { exact: true });
        await saved(page);
        const locked = resolveCaptionPlacement(film(), format);
        assert.equal(locked.locked, true);
        await drag(page, "[data-caption-object]", 0, 30);
        await saved(page);
        const draggedWhileLocked = resolveCaptionPlacement(film(), format);
        assert.equal(draggedWhileLocked.locked, true, "the lock survives an owner drag");
        assert.ok(draggedWhileLocked.y !== locked.y, "an owner can still drag locked captions");
        assert.equal(film().shots[0].captionPlacement?.[format], undefined, "no shot-only position appears");
        console.info("[caption-journey] reload", format);
        await page.reload();
        await page.waitFor(
          `document.querySelector('[data-film-preview]')`,
          "reloaded preview",
        );
        if (format === "reel") await page.clickButton("Reel");
        await page.clickButton("Captions", { exact: true });
        await page.waitFor(
          `document.querySelector('[aria-label="Caption placement locked"]')`,
          "persisted lock",
        );
        await page.clickButton("Unlock", { exact: true });
        await saved(page);
        await page.clickButton("Default position", { exact: true });
        await saved(page);
        assert.equal(film().shots[0].captionPlacement?.[format], undefined);
        assert.equal(film().captionPlacement?.[format], undefined);
        // Leave a real placement for the independent native preview/export comparison. A resize now starts from the
        // visible card, so widening keeps a card wide enough for the preview page and the export to wrap identically.
        await drag(page, "[data-caption-object]", 0, -45);
        await saved(page);
        await drag(page, 'button[aria-label="Resize caption right edge"]', 300, 0);
        await saved(page);
        await page.clickButton("Lock", { exact: true });
        await saved(page);
        await page.clickButton("Captions", { exact: true });
        await page.waitFor(
          `document.querySelector('input[placeholder^="Ask AI to edit"]')`,
          "AI editor expansion restored after caption placement",
        );
        console.info("[caption-journey] controls passed", format);
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
      server.stop();
    }

    const exported = openNativeExport(SLUG, ctx.workDir);
    const comparisonServer = await startEditor(getVideosDir());
    const comparison = await StudioPage.open(chrome);
    try {
      for (const composition of ["Long", "Reel"] as const) {
        console.info("[caption-journey] export comparison", composition);
        const size =
          composition === "Long"
            ? { width: 1920, height: 1080 }
            : { width: 1080, height: 1920 };
        await comparison.send("Emulation.setDeviceMetricsOverride", {
          ...size,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await comparison.goto(
          `${comparisonServer.url}journeys/player.html?film=${SLUG}&format=${composition}&frame=45`,
        );
        await comparison.waitFor(
          `document.querySelector('[data-caption-card]') && document.querySelector('canvas[data-stage-frame]')?.getAttribute('data-stage-frame') === '45'`,
          "caption at absolute frame",
        );
        await comparison.eval("document.fonts.ready");
        await comparison.eval(
          "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
        );
        const preview = path.join(
          ctx.workDir,
          `${composition}-caption-preview.png`,
        );
        const output = path.join(
          ctx.workDir,
          `${composition}-caption-export.png`,
        );
        // The canvas's own composition-size pixels: what the preview drew, independent of the page's scroll bar and scale.
        await captureStudioCanvas(comparison, 45, preview);
        exported.still(composition, 45, output);
        ctx.keep(preview);
        ctx.keep(output);
        const mp4 = path.join(ctx.workDir, `${composition}-caption-export.mp4`);
        const format = composition === "Long" ? "long" : "reel";
        const staged = stageNativePackage(film(), format, path.join(ctx.workDir, `native-video-${format}`), { pictureOnly: true });
        execFileSync(nativeRendererBinary(), ["video", staged.irPath, "--package", staged.packageDir, "--format", format, "--out", mp4, "--frames", "45-45", "--threads", "2"], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 });
        ctx.keep(mp4);
        const rect = captionCardRect(
          format,
          size.width,
          size.height,
          resolveCaptionPlacement(film(), format),
        );
        await assertCaptionCardsHugText(comparison, format, false);
        await comparison.goto(
          `${comparisonServer.url}journeys/player.html?film=${SLUG}&format=${composition}&frame=45&autoCaptions=1`,
        );
        await comparison.waitFor(
          `document.querySelector('[data-caption-card]')`,
          "auto-width caption at absolute frame",
        );
        await comparison.eval("document.fonts.ready");
        await assertCaptionCardsHugText(comparison, format, true);
        await comparison.goto(
          `${comparisonServer.url}journeys/player.html?film=${SLUG}&format=${composition}&frame=45`,
        );
        await comparison.waitFor(
          `document.querySelector('[data-caption-card]')`,
          "caption back at absolute frame",
        );
        await comparison.eval("document.fonts.ready");
        const renderedCardWidth = await comparison.eval<number>(
          `document.querySelector('[data-caption-card]').offsetWidth`,
        );
        assert.ok(
          Math.abs(renderedCardWidth - rect.w) <= 1,
          `${composition} visible caption card width differs from its collision rectangle`,
        );
        const score = previewSsim(preview, output);
        assert.ok(score >= PREVIEW_SSIM_MIN, `${composition} preview/export SSIM ${score} is under ${PREVIEW_SSIM_MIN}`);
        const previewBounds = brightBounds(decodeFrame(preview), rect);
        const stillBounds = brightBounds(decodeFrame(output), rect);
        assert.ok(
          previewBounds && stillBounds,
          "caption words must be present in preview and exported PNG",
        );
        for (let i = 0; i < previewBounds.length; i++)
          assert.ok(
            Math.abs(previewBounds[i] - stillBounds[i]) <= 2,
            `${composition} caption PNG box differs by more than 2 px: ${previewBounds.join(",")} vs ${stillBounds.join(",")}`,
          );
        const videoBounds = brightBounds(decodeFrame(mp4), rect);
        assert.ok(
          previewBounds && videoBounds,
          "caption words must be present in preview and mp4",
        );
        for (let i = 0; i < previewBounds.length; i++)
          assert.ok(
            Math.abs(previewBounds[i] - videoBounds[i]) <= 2,
            `${composition} caption mp4 box differs by more than 2 px`,
          );
      }
      assert.deepEqual(comparison.errors, []);
    } finally {
      await comparison.close();
      comparisonServer.stop();
    }
  },
);
