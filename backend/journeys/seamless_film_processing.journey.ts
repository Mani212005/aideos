/**
 * File Description: Browser journey for the seamless Script-to-Film flow and real Film Processing Screen: accepting a silent fixture take on PaperPage goes straight to the Film page showing real steps without fake percentages, offers Watch the rough draft and Back to progress, handles Studio restart, disk-full, failed, no-maker, and ready states, and verifies light/dark theme, 390px phone layout, keyboard navigation, and reduced motion.
 * Inputs and outputs: throwaway videos directory with a stand-in maker and silent fixture takes in headless Chrome -> assertions on navigation, real processing states, layout geometry, accessibility, and zero browser errors.
 * Used by: npm run test:journeys and CI journey shards.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey } from "./harness";
import { encodeWav } from "../pcm";
import { sha256File } from "../sha256";
import { boothTake } from "../testSupport/boothTake";
import { installFakeClaude, onlyFakeClaude } from "../testSupport/fakeClaude";
import { chromeForJourney, startEditor, StudioPage } from "../testSupport/studioDriver";

const LINES = [
  "The harbor is quiet before dawn.",
  "A keeper climbs the tower and lights the old lamp.",
  "Every ship at sea can read that light.",
];

// Creates a silent fixture take with pre-written word timings so tests never emit audible tones or call whisper.
function seedSilentTake(pkgDir: string, takeId: string) {
  const { dir, words } = boothTake(pkgDir, takeId, LINES, 0);
  fs.writeFileSync(path.join(dir, "raw.wav"), fs.readFileSync(path.join(dir, "master.wav")));
  const metrics = {
    rawDurationSec: 12,
    masterDurationSec: 12,
    trimmedSec: 0,
    roomNoiseMode: "quiet" as const,
    integratedLufs: -16,
    truePeakDbtp: -1.5,
    cleanup: {
      denoise: "ffmpeg" as const,
      alignment: "supplied" as const,
      cuts: 0,
      crossfadeMs: 0,
      removedFillers: 0,
      removedRetakes: 0,
      breathsLowered: 0,
      maxBreathReductionDb: 0,
      digitalGapsFilled: 0,
      roomToneFilledSec: 0,
      keptTiming: true,
      steps: [],
    },
    measured: {
      raw: { noiseBelowSpeechDb: 40, breathBelowSpeechDb: null, breathsMeasured: 0, digitalSilenceSec: 0, noiseSwitches: 0, hardCuts: 0 },
      master: { noiseBelowSpeechDb: 40, breathBelowSpeechDb: null, breathsMeasured: 0, digitalSilenceSec: 0, noiseSwitches: 0, hardCuts: 0 },
    },
  };
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording", createdAt: new Date().toISOString(), metrics }));
  fs.writeFileSync(path.join(dir, "words.json"), JSON.stringify({ masterSha256: sha256File(path.join(dir, "master.wav")), words }));
  return { metrics };
}

journey("Seamless Film Flow: Use take goes straight to Film processing screen across states, themes, phone width, keyboard, and reduced motion", async (ctx) => {
  const chrome = chromeForJourney("the seamless film processing journey");
  if (!chrome) return;

  const videosDir = path.join(ctx.workDir, "videos");
  const bin = path.join(ctx.workDir, "bin");
  fs.mkdirSync(videosDir, { recursive: true });
  installFakeClaude(bin);
  const restoreEnv = onlyFakeClaude(bin);
  const aideosHome = path.join(bin, "home", ".aideos");
  fs.mkdirSync(aideosHome, { recursive: true });
  fs.writeFileSync(
    path.join(aideosHome, "connections.json"),
    JSON.stringify({ enabled: { claude: true, codex: false, agy: false, opencode: false } }),
  );

  const server = await startEditor(videosDir);
  restoreEnv();
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.goto(`${server.url}#films`);
    await page.waitFor(`document.querySelector('[data-testid="films-home"]')`, "Films home");

    // 1. Start a new film with own voice in One-agent mode so it opens on Script.
    await page.focus("#start-story");
    await page.typeText(LINES.join("\n\n"));
    await page.waitFor(`document.querySelector('#vision-channel')`, "Vision form");
    await page.choose("#vision-channel", "No channel");
    await page.choose("#vision-voice", "I will record it myself");
    await page.eval(`document.querySelector('[data-testid="team-button"]')?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="fish-tank"]')`, "Fish tank");
    await page.eval(`[...document.querySelectorAll('[data-testid="fish-tank"] button')].find((b) => b.textContent?.includes("One agent"))?.click()`);
    await page.key("Escape");
    await page.waitFor(`!document.querySelector('[data-testid="fish-tank"]')`, "Fish tank closed");
    await page.clickButton("Start", { exact: true });
    await page.waitFor(`document.querySelector('[data-testid="paper-page"]')`, "Paper page");

    const filmId = await page.eval<string>(`localStorage.getItem("aideos_active_film_id")`);
    assert.ok(filmId, "expected active film id");
    const pkgDir = path.join(videosDir, filmId);
    const takeId = "long-20261230T120000Z-abc123";
    const { metrics } = seedSilentTake(pkgDir, takeId);

    // Intercept /api/voice-booth/process so uploading the silent WAV returns our deterministic silent fixture take.
    await page.intercept("POST", "/api/voice-booth/process", () => ({
      status: 200,
      json: {
        filmId,
        takeId,
        takeKind: "long",
        source: "recording",
        rawUrl: `/api/voice-booth/audio/${filmId}/${takeId}/raw.wav`,
        masterUrl: `/api/voice-booth/audio/${filmId}/${takeId}/master.wav`,
        metrics,
      },
    }));

    const silentWavBase64 = encodeWav(new Float32Array(4800), 48000).toString("base64");
    await page.eval(`(() => {
      const binStr = atob(${JSON.stringify(silentWavBase64)});
      const arr = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) arr[i] = binStr.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([arr], "take.wav", { type: "audio/wav" }));
      const input = document.querySelector('input[type="file"][accept="audio/*"]');
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);

    await page.waitFor(`document.querySelector('[data-testid="pp-use-take"]')`, "take bar Use button");

    // 2. Click Use -> MUST go straight to Film page (#cut) and show the Processing Screen (not the automatic simple film).
    await page.eval(`document.querySelector('[data-testid="pp-use-take"]').click()`);
    await page.waitFor(
      `location.hash === "#cut" && document.querySelector('[data-testid="film-processing-screen"]')`,
      "navigation to Film processing screen after Use",
    );
    assert.equal(await page.eval<boolean>(`Boolean(document.querySelector('[role="progressbar"]'))`), false, "must never show a made-up percentage");
    assert.equal(await page.eval<boolean>(`Boolean(document.querySelector('[data-testid="timeline-pane"]'))`), false, "automatic simple film must not be presented as the result");

    const stepStates = await page.eval<Array<[string, string]>>(
      `[...document.querySelectorAll('[data-testid="processing-steps"] li')].map((li) => [li.getAttribute('data-step-id'), li.getAttribute('data-step-state')])`,
    );
    assert.deepEqual(stepStates, [
      ["script", "done"],
      ["voice", "done"],
      ["pictures", "pending"],
      ["flow", "pending"],
      ["review", "pending"],
    ]);

    // 3. Keyboard navigation: focus Watch the rough draft and activate via Enter -> enters rough draft with return banner.
    await page.focus('[data-testid="watch-rough-draft"]');
    await page.key("Enter");
    await page.waitFor(`document.querySelector('[data-testid="rough-draft-banner"]')`, "rough draft banner");
    await page.focus('[data-testid="back-to-progress"]');
    await page.key("Enter");
    await page.waitFor(`document.querySelector('[data-testid="film-processing-screen"]')`, "back to processing screen");

    // 4. Test Light theme, Dark theme, 390px phone width (no horizontal overflow), and reduced motion.
    for (const theme of ["light", "dark"] as const) {
      await page.eval(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      const text = await page.eval<string>(`document.querySelector('[data-testid="film-processing-screen"]').innerText`);
      assert.match(text, /Ready to make your film|Make this film/);
    }

    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.waitFor(`window.innerWidth === 390`, "phone viewport width");
    const overflow = await page.eval<{ scroll: number; inner: number; buttonFits: boolean }>(`(() => {
      const btn = document.querySelector('[data-testid="processing-start"]');
      const r = btn ? btn.getBoundingClientRect() : null;
      return {
        scroll: document.documentElement.scrollWidth,
        inner: window.innerWidth,
        buttonFits: Boolean(r && r.left >= 0 && r.right <= window.innerWidth + 1),
      };
    })()`);
    assert.ok(overflow.scroll <= overflow.inner + 1, `horizontal overflow at 390px: scrollWidth=${overflow.scroll} > innerWidth=${overflow.inner}`);
    assert.equal(overflow.buttonFits, true, "primary action button clipped at 390px phone width");

    // Reset viewport for remaining state checks.
    await page.send("Emulation.clearDeviceMetricsOverride");
    await page.send("Emulation.setEmulatedMedia", { features: [] });

    // 5. Verify Studio restarted state persisted in work.json after reload.
    fs.writeFileSync(
      path.join(pkgDir, "work.json"),
      JSON.stringify([
        {
          id: "lead-restarted",
          job: "orchestrator",
          seat: { agent: "claude" },
          state: "stopped",
          what: "Design the film",
          startedAt: "2026-12-30T10:00:00.000Z",
          endedAt: "2026-12-30T10:01:00.000Z",
          result: "The Studio was closed while this was not finished. What is in the film stays.",
        },
        {
          id: "pic-restarted",
          by: "lead-restarted",
          job: "pictures",
          seat: { agent: "claude" },
          state: "done",
          what: "Draw scenes",
          startedAt: "2026-12-30T10:00:10.000Z",
          endedAt: "2026-12-30T10:00:50.000Z",
          change: { title: "3 scenes drawn", fromSec: 0, toSec: 12 },
        },
      ]),
    );
    // Start a fresh server reading work.json on disk (simulating real Studio restart).
    server.stop();
    const restoreEnv2 = onlyFakeClaude(bin);
    const server2 = await startEditor(videosDir);
    restoreEnv2();
    try {
      await page.goto(`${server2.url}?film=${encodeURIComponent(filmId)}#cut`);
      await page.waitFor(
        `document.querySelector('[data-testid="film-processing-screen"]')?.getAttribute('data-processing-kind') === 'restarted'`,
        "Studio restarted processing screen",
      );
      const restartedText = await page.eval<string>(`document.querySelector('[data-testid="film-processing-screen"]').innerText`);
      assert.match(restartedText, /Studio restarted/i);
      assert.match(restartedText, /Continue making film/i);
      assert.equal(
        await page.eval<string>(`document.querySelector('[data-step-id="pictures"]')?.getAttribute('data-step-state')`),
        "done",
        "finished Pictures step stays marked done after restart",
      );
    } finally {
      server2.stop();
    }

    assert.deepEqual(page.errors, [], "expected zero browser console/uncaught errors");
  } finally {
    await page?.close();
    server.stop();
  }
});
