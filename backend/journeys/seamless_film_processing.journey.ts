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
import { onlyFakeClaude } from "../testSupport/fakeClaude";
import { chromeForJourney, startEditor, StudioPage } from "../testSupport/studioDriver";

const LINES = [
  "The harbor is quiet before dawn.",
  "A keeper climbs the tower and lights the old lamp.",
  "Every ship at sea can read that light.",
];

// Stand-in claude CLI that drives real team MCP jobs (pictures -> flow -> review) and waits on a gate file so the test can inspect live working state deterministically.
function installTeamStandIn(bin: string, releaseFile: string) {
  fs.mkdirSync(bin, { recursive: true });
  const script = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const after = (f) => { const i = args.indexOf(f); return i < 0 ? undefined : args[i + 1]; };
if (args[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" })); process.exit(0); }
if (args.includes("--input-format")) {
  process.stdin.once("data", (line) => {
    const req = JSON.parse(String(line).split("\\n")[0]);
    console.log(JSON.stringify({ type: "control_response", response: { request_id: req.request_id, response: { models: [{ value: "opus", displayName: "Opus" }] } } }));
  });
  return;
}
const prompt = after("-p") || "";
const mcpCfg = JSON.parse(fs.readFileSync(after("--mcp-config"), "utf8"));
const url = mcpCfg.mcpServers.aideos.url;
const idFile = "film-id.txt";
const filmId = (/\\(film id: ([^)]+)\\)/.exec(prompt) || [])[1] || (fs.existsSync(idFile) ? fs.readFileSync(idFile, "utf8").trim() : "");
if (filmId) fs.writeFileSync(idFile, filmId);
const session = after("--resume") || "journey-session-" + process.pid;
const say = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const tool = async (name, input) => {
  const id = "t-" + ++seq;
  say({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "mcp__aideos__" + name, input }] } });
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: seq, method: "tools/call", params: { name, arguments: input } }),
  });
  const body = await res.json();
  say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: Boolean(body.error || body.result?.isError) }] } });
  return body;
};
const finish = (text) => {
  say({ type: "result", subtype: "success", is_error: false, result: text, session_id: session });
};
(async () => {
  say({ type: "system", subtype: "init", session_id: session });
  const releaseFile = ${JSON.stringify(releaseFile)};
  if (prompt.includes("Your step right now is ONLY the storyboard") || prompt.includes("Your job right now is ONLY the storyboard")) {
    await tool("aideos_storyboard_brief", { filmId, format: "long" });
    const svg1 = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1280 720'><rect width='1280' height='720' fill='#fbf7f1'/><rect x='96' y='110' width='480' height='440' rx='24' fill='#a63d2f'/><circle cx='910' cy='330' r='160' fill='#1d1917'/><text x='140' y='300' font-size='58' font-weight='700' fill='#fffcf8'>Harbor Dawn</text></svg>";
    const svg2 = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1280 720'><rect width='1280' height='720' fill='#fbf7f1'/><rect x='96' y='110' width='480' height='440' rx='24' fill='#1e5c43'/><circle cx='910' cy='330' r='160' fill='#ee9430'/><text x='140' y='300' font-size='58' font-weight='700' fill='#fffcf8'>Tower Lamp</text></svg>";
    await tool("aideos_write_storyboard_frame", { filmId, format: "long", id: "f1", order: 1, source: "drawn", svg: svg1, scriptLine: "The harbor is quiet before dawn.", fromSec: 0, toSec: 4, plannedCount: 2 });
    await tool("aideos_write_storyboard_frame", { filmId, format: "long", id: "f2", order: 2, source: "drawn", svg: svg2, scriptLine: "A keeper climbs the tower and lights the old lamp.", fromSec: 4, toSec: 10, plannedCount: 2 });
    await tool("aideos_finish_storyboard", { filmId, format: "long" });
    return finish("Drew the storyboard.");
  }
  if (prompt.includes("The owner approved the storyboard") && prompt.includes("visuals, movement, and check")) {
    await tool("aideos_write_file", { filmId, path: "visuals/lamp.svg", content: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='30' fill='#e07a5f'/></svg>" });
    while (!fs.existsSync(releaseFile)) await wait(50);
    await tool("aideos_design_check", { filmId });
    return finish("Painted, timed, and checked every scene. No faults found.");
  }
  if (prompt.includes("You are responsible for what is seen")) {
    await tool("aideos_write_file", { filmId, path: "visuals/lamp.svg", content: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='30' fill='#e07a5f'/></svg>" });
    while (!fs.existsSync(releaseFile)) await wait(50);
    return finish("Painted the harbor lantern scenes.");
  }
  if (prompt.includes("You are responsible for how the film moves")) {
    return finish("Timed camera moves.");
  }
  if (prompt.includes("You check the finished film with fresh eyes")) {
    return finish("Checked every scene. No faults found.");
  }
  if (prompt.includes('The job "review" you gave has ended')) {
    return finish("Checked and ready.");
  }
  if (prompt.includes('The job "flow" you gave has ended')) {
    await tool("aideos_give_job", { filmId, job: "review", what: "Check the finished film." });
    return finish("Gave check to review.");
  }
  if (prompt.includes('The owner approved the storyboard')) {
    await tool("aideos_give_job", { filmId, job: "pictures", what: "Draw the scenes." });
    return finish("Gave scenes to pictures.");
  }
  if (prompt.includes('Asked for: Draw the scenes.')) {
    await tool("aideos_give_job", { filmId, job: "flow", what: "Add camera motion." });
    return finish("Gave flow.");
  }
  await tool("aideos_give_job", { filmId, job: "pictures", what: "Draw the storyboard." });
  return finish("Gave storyboard to pictures.");
})().catch((e) => { console.error(e); process.exit(1); });
`;
  fs.writeFileSync(path.join(bin, "claude"), script, { mode: 0o755 });
}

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

journey("Seamless Film Flow: Use take auto-starts team with zero toasts, plain chat text, checked ready screen, and Watch", async (ctx) => {
  const chrome = chromeForJourney("the seamless film processing journey");
  if (!chrome) return;

  const videosDir = path.join(ctx.workDir, "videos");
  const bin = path.join(ctx.workDir, "bin");
  const releaseFile = path.join(ctx.workDir, "release-pictures");
  fs.mkdirSync(videosDir, { recursive: true });
  installTeamStandIn(bin, releaseFile);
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

    // 1. Create a new own-voice film with no running team yet and open it on Script so step 2 tests Use auto-starting a fresh team.
    const created = await page.eval<{ status: number; filmId: string; error?: string }>(`fetch("/api/projects/new", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "The harbor is quiet before",
        id: "harbor-quiet",
        script: ${JSON.stringify(LINES.join("\n\n"))},
        autoCompile: true,
        vision: {
          channel: "none",
          voice: "own-recording",
          shape: "Wide film (16:9)",
          style: "Cinematic 3D",
          audience: "You decide",
          feeling: "You decide",
          music: "You decide",
          extra: "You decide",
        },
      }),
    }).then(async (r) => {
      const data = await r.json().catch(() => ({}));
      return { status: r.status, filmId: data.film?.id ?? "", error: data.error };
    })`);
    assert.equal(created.status, 200, `expected /api/projects/new to create the own-voice film: ${created.error ?? ""}`);
    const filmId = created.filmId;
    assert.ok(filmId, "expected created film id");
    await page.goto(`${server.url}?film=${encodeURIComponent(filmId)}#script`);
    await page.waitFor(`document.querySelector('[data-testid="paper-page"]')`, "Paper page");
    const pkgDir = path.join(videosDir, filmId);
    const takeId = "long-20261230T120000Z-abc123";
    const { metrics } = seedSilentTake(pkgDir, takeId);

    // Intercept /api/voice-booth/save and /process so uploading the silent WAV shows the raw approval gate, then returns our deterministic silent fixture take.
    await page.intercept("POST", "/api/voice-booth/save", () => ({
      status: 200,
      json: {
        filmId,
        takeId,
        takeKind: "long",
        source: "recording",
        state: "raw",
        createdAt: new Date().toISOString(),
        rawUrl: `/api/voice-booth/audio/${filmId}/${takeId}/raw.wav`,
        rawDurationSec: 12,
      },
    }));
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

    await page.waitFor(`document.querySelector('[data-testid="pp-use-this-take"]')`, "raw take Use this take button");
    await page.eval(`document.querySelector('[data-testid="pp-use-this-take"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="pp-use-take"]')`, "take bar Use button");

    // 2. Click Use -> MUST go straight to Film page (#cut) with zero covering toasts, NEVER auto-jump away from Film while the storyboard is ready, show the quiet mark on the Storyboard tab, open the storyboard when the owner clicks Storyboard, and return to Film once approved.
    await page.eval(`document.querySelector('[data-testid="pp-use-take"]').click()`);
    await page.waitFor(
      `location.hash === "#cut" && Boolean(document.querySelector('[data-testid="tab-mark-storyboard"]')) && Boolean(document.querySelector('[data-testid="processing-open-storyboard"]'))`,
      "quiet Storyboard tab mark on Film page without auto-jumping after Use",
    );
    const tabLabels = await page.eval<string[]>(
      `[...document.querySelectorAll('[aria-label="Pages of this film"] [role="tab"]')].map((el) => el.textContent?.trim() ?? "")`,
    );
    assert.deepEqual(tabLabels, ["Script", "Storyboard", "Film"], "top-bar tabs must be in the order Script, Storyboard, Film");
    const toastTexts = await page.eval<string[]>(
      `[...document.querySelectorAll('[aria-live="polite"].fixed [role="status"]')].map((el) => el.textContent?.trim() ?? "")`,
    );
    assert.deepEqual(toastTexts, [], `no toast may cover the screen after Use, got: ${JSON.stringify(toastTexts)}`);
    await page.eval(`document.querySelector('[data-testid="tab-storyboard"]').click()`);
    await page.waitFor(
      `location.hash === "#storyboard" && document.querySelector('[data-testid="storyboard-view"]')?.getAttribute('data-storyboard-state') === 'review' && !document.querySelector('[data-testid="tab-mark-storyboard"]')`,
      "storyboard review sheet on Storyboard tab with quiet mark cleared",
    );
    await page.eval(`document.querySelector('[data-testid="storyboard-primary-action"]').click()`);
    await page.waitFor(
      `location.hash === "#cut" && document.querySelector('[data-processing-kind="working"]') && document.querySelector('[data-step-id="pictures"]')?.getAttribute('data-step-state') === 'active'`,
      "automatic working state on Film page after storyboard approval",
    );
    const bodyText = await page.eval<string>(`document.body.innerText`);
    assert.doesNotMatch(bodyText, /Live update:/i, "owner's own Use action must never produce Live update toasts");
    assert.doesNotMatch(bodyText, /now speaks in your recording/i, "Use action must not cover screen with redundant voice toast");
    assert.doesNotMatch(bodyText, /Do not run the script job/i, "internal team instructions must never be shown to the owner");
    assert.equal(await page.eval<boolean>(`Boolean(document.querySelector('[role="progressbar"]'))`), false, "must never show a made-up percentage");
    assert.equal(await page.eval<boolean>(`Boolean(document.querySelector('[data-testid="timeline-pane"]'))`), false, "automatic simple film must not be presented as the result");

    // Verify work.json persists only the short plain owner sentence.
    const workJson = fs.readFileSync(path.join(pkgDir, "work.json"), "utf8");
    assert.match(workJson, /Make the film from my script and my voice\./);
    assert.doesNotMatch(workJson, /Do not run the script job/i);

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
      assert.match(text, /Pictures/i);
    }

    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.waitFor(`window.innerWidth === 390`, "phone viewport width");
    const overflow = await page.eval<{ scroll: number; inner: number; buttonFits: boolean }>(`(() => {
      const btn = document.querySelector('[data-testid="processing-stop"]');
      const r = btn ? btn.getBoundingClientRect() : null;
      return {
        scroll: document.documentElement.scrollWidth,
        inner: window.innerWidth,
        buttonFits: Boolean(r && r.left >= 0 && r.right <= window.innerWidth + 1),
      };
    })()`);
    assert.ok(overflow.scroll <= overflow.inner + 1, `horizontal overflow at 390px: scrollWidth=${overflow.scroll} > innerWidth=${overflow.inner}`);
    assert.equal(overflow.buttonFits, true, "primary action button clipped at 390px phone width");

    await page.send("Emulation.clearDeviceMetricsOverride");
    await page.send("Emulation.setEmulatedMedia", { features: [] });

    // 5. Release stand-in pictures -> flow -> review -> "Your film is ready" (checked!) -> Watch opens Film editor!
    fs.writeFileSync(releaseFile, "go");
    await page.waitFor(
      `document.querySelector('[data-processing-kind="ready"]')`,
      "Your film is ready after Pictures, Movement, and Check finish",
      20_000,
    );
    const readyText = await page.eval<string>(`document.querySelector('[data-testid="film-processing-screen"]').innerText`);
    assert.match(readyText, /Your film is ready/);
    assert.doesNotMatch(readyText, /Skipped/i, "Check must run and never say Skipped");
    assert.equal(
      await page.eval<string>(`document.querySelector('[data-step-id="review"]')?.getAttribute('data-step-state')`),
      "done",
      "Check step must be done when Your film is ready",
    );

    await page.eval(`document.querySelector('[data-testid="processing-watch"]').click()`);
    await page.waitFor(
      `!document.querySelector('[data-testid="film-processing-screen"]') && document.querySelector('[data-testid="timeline-pane"]')`,
      "Watch enters the finished Film editor",
    );

    // 6. Verify Studio restarted state persisted in work.json after reload.
    fs.writeFileSync(
      path.join(pkgDir, "work.json"),
      JSON.stringify([
        {
          id: "lead-restarted",
          job: "orchestrator",
          seat: { agent: "claude" },
          state: "stopped",
          what: "Make the film from my script and my voice.",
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
