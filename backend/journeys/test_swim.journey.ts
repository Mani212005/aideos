/**
 * File Description: End-to-end Studio journey for Test Swim: confirms Film | Script tabs and no Check page, verifies workspace comment popups close when Test Swim or Settings open, keeps chat moment frozen and restores playhead on close (except after "Go to"), tests clean stop and Export starting while a swim runs, verifies "Looking at the pictures" with no fake countdown during agent review, tests "Go to 0:05", direct team fix without losing typed chat text, "Changed" staleness, re-run, reload persistence without touching acceptance.json, and Settings theme toggle.
 * Inputs and outputs: isolated copy of scene-blueprint (10s, 300 frames, named blueprint-ground.svg) with synthetic voiceover/soundtrack and fake local Claude CLI -> verified Studio UI, SSE progress, export pre-emption, agent review, team fix, stale detection, and Settings with zero browser errors.
 * Used by: The test:journeys suite and CI journey shards.
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { encodeWav } from "../pcm";
import { onlyFakeClaude } from "../testSupport/fakeClaude";
import { journey, REPO_ROOT } from "./harness";
import { chromeForJourney, startEditor, StudioPage } from "../testSupport/studioDriver";

const FIXTURE_PKG = path.join(REPO_ROOT, "backend/testSupport/fixtures/packages/scene-blueprint");

function seedDeliverableFilm(workDir: string, slug: string): void {
  const pkgDir = path.join(workDir, slug);
  fs.cpSync(FIXTURE_PKG, pkgDir, { recursive: true });
  fs.rmSync(path.join(pkgDir, "design"), { recursive: true, force: true });

  // Rename placeholder visuals/canvas.svg -> visuals/blueprint-ground.svg so deliveryGround accepts it as an authored ground.
  const oldBg = path.join(pkgDir, "visuals", "canvas.svg");
  const newBg = path.join(pkgDir, "visuals", "blueprint-ground.svg");
  if (fs.existsSync(oldBg)) fs.renameSync(oldBg, newBg);

  // Point soundtrack at the synthetic test library items prepared by fixtureVideosDir so CI needs no cached mp3s.
  const libPath = process.env.AIDEOS_AUDIO_LIBRARY;
  assert.ok(libPath && fs.existsSync(libPath), "AIDEOS_AUDIO_LIBRARY must be set by harness");
  const libRaw = fs.readFileSync(libPath);
  const lib = JSON.parse(libRaw.toString("utf8")) as { items: Array<{ id: string; sha256: string }> };
  const libHash = crypto.createHash("sha256").update(libRaw).digest("hex");
  const music = lib.items.find((i) => i.id === "test-music-a");
  const sfx = lib.items.find((i) => i.id === "test-sfx-card");
  assert.ok(music && sfx, "synthetic test-music-a and test-sfx-card must exist");

  // Copy synthetic audio cache into workDir/.audio-library so the worker finds it under workDir.
  const srcCache = path.join(path.dirname(libPath), "files");
  const dstCache = path.join(workDir, ".audio-library");
  fs.mkdirSync(dstCache, { recursive: true });
  for (const name of fs.readdirSync(srcCache)) {
    const dst = path.join(dstCache, name);
    if (!fs.existsSync(dst)) fs.copyFileSync(path.join(srcCache, name), dst);
  }

  const rawFilm = fs
    .readFileSync(path.join(pkgDir, "film.json"), "utf8")
    .replaceAll("videos/scene-blueprint/visuals/canvas.svg", `videos/${slug}/visuals/blueprint-ground.svg`)
    .replaceAll("videos/scene-blueprint/", `videos/${slug}/`);
  const film = JSON.parse(rawFilm) as Record<string, unknown>;
  const dur = 10;

  // Generate matching spoken-level voiceover WAV (-15.5 LUFS) so native render and loudness checks pass.
  const sampleRate = 24000;
  const samples = new Float32Array(Math.round(sampleRate * dur));
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / sampleRate;
    samples[i] = 0.25 * Math.sin(2 * Math.PI * 1000 * t);
  }
  const wavBuf = encodeWav(samples, sampleRate);
  fs.writeFileSync(path.join(pkgDir, "voiceover.wav"), wavBuf);
  const speechSource = crypto.createHash("sha256").update(wavBuf).digest("hex");

  film.id = slug;
  const scene = film.scene as Record<string, unknown> | undefined;
  if (scene) {
    scene.sceneId = slug;
    scene.audioSource = `videos/${slug}/voiceover.wav`;
    scene.audioDurationMs = dur * 1000;
  }
  film.production = { cta: "off", narrationRate: 1, tempo: "free", narrator: "other" };
  film.voiceover = {
    src: `videos/${slug}/voiceover.wav`,
    volume: 1,
    speed: 1,
    version: "1",
    durationSec: dur,
    voice: "macos-daniel",
  };
  film.captionPlacement = { long: { x: 0.5, y: 0.85, locked: false } };
  film.captions = [
    "WEBVTT",
    "",
    "00:00:00.000 --> 00:00:02.900",
    "One rack holds the work.",
    "",
    "00:00:03.100 --> 00:00:06.900",
    "Three servers share the work.",
    "",
    "00:00:07.100 --> 00:00:09.900",
    "Each tile moves to a shelf.",
    "",
  ].join("\n");
  film.soundtrack = {
    library: libHash,
    sections: [
      {
        role: "explain",
        item: music.id,
        sha256: music.sha256,
        from: 0,
        to: dur,
        offsetSec: 0,
        crossfadeSec: 2,
        sourceChannels: 1,
        volume: 0.12,
        duckUnderVoiceover: true,
      },
    ],
    speech: [{ startSec: 0.01, endSec: dur - 0.02 }],
    speechSource,
    narrationPeakDb: -10.5,
    mix: {
      targetLufs: -16,
      duckDb: -18,
      transitionDuckDb: 0,
      pauseGainDb: -10,
      musicOnlyGainDb: -8,
      maxTruePeakDb: -1,
      masterGainDb: 0,
      effectCutsFrom: "played",
      effectStart: "onset",
    },
    sfx: [
      {
        item: sfx.id,
        sha256: sfx.sha256,
        timeSec: 3.1,
        gainDb: -8,
        event: "visual-event",
        volume: 1,
      },
    ],
    quiet: [],
    credits: [],
  };

  fs.writeFileSync(path.join(pkgDir, "film.json"), JSON.stringify(film, null, 2));
}

function installJourneyFakeClaude(binDir: string, pkgDir: string): string {
  const stateFile = path.join(binDir, "journey-claude-state.json");
  fs.writeFileSync(stateFile, JSON.stringify({ fixed: false, fixedByPictures: false }));
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("2.1.0 (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "journey@example.com" }));
  process.exit(0);
}
const promptIdx = args.indexOf("-p");
const prompt = promptIdx >= 0 ? (args[promptIdx + 1] || "") : "";
const stateFile = ${JSON.stringify(stateFile)};
const pkgDir = ${JSON.stringify(pkgDir)};
const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}
async function say(lines, stepMs = 120) {
  emit({ type: "system", subtype: "init", session_id: "journey-session-1" });
  emit({ type: "stream_event", event: { type: "message_start" } });
  for (const line of lines) {
    await new Promise((r) => setTimeout(r, stepMs));
    emit({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: line + "\\n" } } });
  }
  await new Promise((r) => setTimeout(r, stepMs));
  emit({ type: "result", is_error: false, result: lines.join("\\n") });
}

(async () => {
  if (/Inspect the 24 stills/i.test(prompt)) {
    if (!state.fixed) {
      await say([
        "OK 0:02 Blueprint grid and rack read cleanly",
        "PROBLEM 0:05 The server rack indicator looks too dim against the blueprint",
      ], 600);
    } else {
      await say([
        "OK 0:02 Blueprint grid and rack read cleanly",
        "OK 0:05 The server rack indicator now shines clearly against the blueprint",
      ], 250);
    }
  } else if (/Fix this from the test swim/i.test(prompt)) {
    const isPicturesJob = /the look and the drawings in visuals/i.test(prompt);
    const svgPath = path.join(pkgDir, "visuals", "rack.svg");
    if (fs.existsSync(svgPath)) {
      const cur = fs.readFileSync(svgPath, "utf8");
      fs.writeFileSync(svgPath, cur + "\\n<!-- indicator brightened -->\\n");
    }
    state.fixed = true;
    state.fixedByPictures = isPicturesJob;
    fs.writeFileSync(stateFile, JSON.stringify(state));
    await say([
      "I brightened the server rack indicator at 0:05 so it stands out clearly.",
    ], 120);
  } else {
    await say(["Ready."], 50);
  }
})();
`;
  fs.writeFileSync(path.join(binDir, "claude"), script, { mode: 0o755 });
  return stateFile;
}

journey("Test Swim: popups hidden, chat moment & playhead preserved, export while running, agent look without countdown, Go to, team fix, stale, All clear, reload, Settings", async ({ workDir }) => {
  const chrome = chromeForJourney("the Test Swim journey");
  if (!chrome) return;
  const slug = "swim-demo";
  seedDeliverableFilm(workDir, slug);

  // Isolate from real AI CLIs and user HOME while preserving ffmpeg/ffprobe for native rendering.
  const bin = path.join(workDir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const tool of ["ffmpeg", "ffprobe"]) {
    const found = pathDirs.map((d) => path.join(d, tool)).find((f) => fs.existsSync(f));
    if (found && !fs.existsSync(path.join(bin, tool))) fs.symlinkSync(fs.realpathSync(found), path.join(bin, tool));
  }
  const claudeStateFile = installJourneyFakeClaude(bin, path.join(workDir, slug));
  const restoreEnv = onlyFakeClaude(bin);

  // Seed isolated HOME/.aideos so our fake Claude is connected for both review and pictures seats.
  const aideosDir = path.join(process.env.HOME!, ".aideos");
  fs.mkdirSync(aideosDir, { recursive: true });
  fs.writeFileSync(
    path.join(aideosDir, "connections.json"),
    JSON.stringify({ schema: "aideos.connections/1", enabled: { claude: true, codex: false, agy: false, opencode: false }, started: true }),
  );
  fs.writeFileSync(
    path.join(aideosDir, "team.json"),
    JSON.stringify({
      schema: "aideos.team/1",
      orchestrator: { agent: "claude", model: "claude-sonnet-4-6" },
      script: { agent: "claude", model: "claude-sonnet-4-6" },
      pictures: { agent: "claude", model: "claude-sonnet-4-6" },
      flow: { agent: "claude", model: "claude-sonnet-4-6" },
      review: { agent: "claude", model: "claude-sonnet-4-6" },
    }),
  );

  const server = await startEditor(workDir);
  let page: StudioPage | undefined;
  try {
    page = await StudioPage.open(chrome);
    await page.goto(`${server.url}?film=${slug}#cut`);

    // 1. Script | Storyboard | Film tabs are always visible in the header, Check page is gone, Test swim sits beside Export.
    await page.waitFor(`document.querySelector('[data-testid="header-test-swim"]')`, "Test swim header button");
    const tabLabels = await page.eval<string[]>(`[...document.querySelectorAll('[aria-label="Pages of this film"] [role="tab"]')].map(el => el.textContent.trim())`);
    assert.deepEqual(tabLabels, ["Script", "Storyboard", "Film"]);

    // 2. Open a timeline comment popup -> opening Test Swim must immediately dismiss it, and the start screen on a fresh Mac omits made-up time.
    await page.eval(`document.querySelector('[data-testid="timeline-pane"] button[data-from]')?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="comment-card"]')`, "timeline comment popup opened", 5000);
    // Record the chat moment before Test Swim opens (scene 1 at 0:00 -> jump to scene 2 at 0:03 so restore is unmistakably verified).
    await page.eval(`document.querySelectorAll('[data-testid="timeline-pane"] button[data-from]')[1]?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]')?.innerText?.includes("At 0:03")`, "chat at 0:03 before swim", 5000);
    await page.clickButton("Test swim");
    await page.waitFor(`document.querySelector('[data-testid="start-test-swim"]')`, "Start test swim button");
    const commentCardDuringSwim = await page.eval<boolean>(`Boolean(document.querySelector('[data-testid="comment-card"]'))`);
    assert.equal(commentCardDuringSwim, false, "opening Test Swim must dismiss any open timeline comment popup");
    const startText = await page.eval<string>(`document.querySelector('[data-testid="test-swim-overlay"]').innerText`);
    assert.doesNotMatch(startText, /\babout\s+\d+/i, "start screen without saved Mac timing must not invent a time");

    // 3. Start -> verify running -> chat moment stays frozen at 0:03 -> Stop cleanly -> Close restores playhead to 0:03.
    await page.clickButton("Start test swim");
    await page.waitFor(`document.querySelector('[data-testid="test-swim-running"]')`, "running Test Swim view", 15000);
    const chatDuringSwim = await page.eval<string>(`document.querySelector('[data-testid="film-chat"]')?.innerText ?? ""`);
    assert.match(chatDuringSwim, /At 0:03/, "Test Swim must not change the chat moment");
    await page.clickButton("Stop", { exact: true });
    await page.waitFor(`document.body.innerText.includes("Test swim stopped")`, "clean stopped message", 15000);

    // 4. Export while a Test Swim is running: header Export opens the Export panel and starts an export immediately, then cancels cleanly.
    await page.clickButton("Run test swim");
    await page.waitFor(`document.querySelector('[data-testid="test-swim-running"]')`, "running Test Swim before export", 15000);
    await page.eval(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === "Export")?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="test-swim-export"]')`, "Export panel while Test Swim runs", 5000);
    await page.eval(`[...document.querySelectorAll('[data-testid="test-swim-export"] button')].find(b => b.textContent?.trim() === "Export")?.click()`);
    await page.waitFor(`[...document.querySelectorAll('[data-testid="test-swim-export"] button')].some(b => b.textContent?.trim() === "Start")`, "Export Start confirm button", 5000);
    await page.eval(`[...document.querySelectorAll('[data-testid="test-swim-export"] button')].find(b => b.textContent?.trim() === "Start")?.click()`);
    await page.waitFor(`[...document.querySelectorAll('[data-testid="test-swim-export"] button')].some(b => b.textContent?.trim() === "Cancel")`, "active Export Cancel button", 10000);
    await page.eval(`[...document.querySelectorAll('[data-testid="test-swim-export"] button')].find(b => b.textContent?.trim() === "Cancel")?.click()`);
    await page.waitFor(`[...document.querySelectorAll('[data-testid="test-swim-export"] button')].some(b => b.textContent?.trim() === "Back to test swim")`, "Back to test swim button", 10000);
    await page.clickButton("Back to test swim");

    // 5. Open "See the checks" via the fish, observe agent look ("Looking at the pictures", no countdown), and land on Problems.
    await page.waitFor(`Boolean(document.querySelector('[data-testid="test-swim-running"], [data-testid="test-swim-agent-chat"], [data-testid="test-swim-problems"]'))`, "active swim after export cancel", 15000);
    const stillRunning = await page.eval<boolean>(`Boolean(document.querySelector('[data-testid="test-swim-running"]'))`);
    if (stillRunning) {
      await page.eval(`document.querySelector('.ts-fish-btn')?.click()`);
      await page.waitFor(`document.body.innerText.includes("See the checks")`, "See the checks popover", 5000);
      await page.clickButton("See the checks");
      await page.waitFor(`document.querySelector('[data-testid="test-swim-inside"]')`, "See the checks view", 5000);
    }
    await page.waitFor(`document.querySelector('[data-testid="test-swim-agent-chat"]')`, "agent stills chat phase", 90000);
    const agentHeading = await page.eval<string>(`document.querySelector('[data-testid="test-swim-inside-heading"]')?.textContent?.trim() ?? ""`);
    const agentHeaderPill = await page.eval<string>(`document.querySelector('[data-testid="header-test-swim"]')?.textContent?.trim() ?? ""`);
    assert.equal(agentHeading, "Looking at the pictures", "agent look must show 'Looking at the pictures' without a fake countdown");
    assert.equal(agentHeaderPill, "Looking at the pictures", "header pill must show 'Looking at the pictures' during agent look");

    await page.waitFor(`document.querySelector('[data-testid="test-swim-problems"]')`, "Problems screen with agent visual finding", 30000);
    const selectAgentProblem = async (): Promise<string> => {
      for (let tries = 0; tries < 6; tries += 1) {
        const text = await page!.eval<string>(`document.querySelector('[data-testid="test-swim-problems"]').innerText`);
        if (/server rack indicator/i.test(text)) return text;
        const hasNext = await page!.eval<boolean>(`Boolean(document.querySelector('[aria-label="Next problem"]'))`);
        if (!hasNext) return text;
        await page!.eval(`document.querySelector('[aria-label="Next problem"]').click()`);
        await new Promise((r) => setTimeout(r, 150));
      }
      return page!.eval<string>(`document.querySelector('[data-testid="test-swim-problems"]').innerText`);
    };
    const problemText = await selectAgentProblem();
    assert.match(problemText, /server rack indicator/i);
    // Problem card must NOT repeat the title word for word in a grey detail line.
    const repeatedSubCount = await page.eval<number>(`document.querySelectorAll('[data-testid="test-swim-problems"] .ts-sub').length`);
    assert.equal(repeatedSubCount, 0, "problem card must omit grey detail line when it repeats the title");

    // Closing the overlay without clicking "Go to" restores the owner's playhead back to 0:03!
    await page.eval(`document.querySelector('[data-testid="test-swim-problems"] [aria-label="Close"]')?.click()`);
    await page.waitFor(`!document.querySelector('[data-testid="test-swim-problems"]')`, "overlay closed via Close", 5000);
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]')?.innerText?.includes("At 0:03")`, "playhead restored to 0:03 on Close", 5000);

    // 6. Re-open Problems -> "Go to 0:05" moves playhead AND chat to 0:05!
    await page.eval(`document.querySelector('[data-testid="header-test-swim"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="test-swim-problems"]')`, "Problems screen re-opened for Go to", 5000);
    await selectAgentProblem();
    await page.clickButton("Go to 0:05");
    await page.waitFor(`!document.querySelector('[data-testid="test-swim-problems"]')`, "overlay closed after Go to", 5000);
    await page.waitFor(`document.querySelector('[data-testid="film-chat"]')?.innerText?.includes("At 0:05")`, "preview and chat sought to 0:05", 5000);

    // 7. Type draft words in chat composer, re-open Test Swim, click "Let Pictures fix it" -> sends directly to Pictures without losing typed text.
    const chatOpen = await page.eval<boolean>(`Boolean(document.querySelector('[data-testid="chat-field"]'))`);
    if (!chatOpen) {
      await page.eval(`[...document.querySelectorAll('header button')].find(b => b.getAttribute('title')?.startsWith('Talk to'))?.click()`);
      await page.waitFor(`document.querySelector('[data-testid="chat-field"]')`, "chat composer field", 5000);
    }
    await page.eval(`(() => {
      const el = document.querySelector('[data-testid="chat-field"]');
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      set.call(el, 'keep my unsent note');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await page.eval(`document.querySelector('[data-testid="header-test-swim"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="test-swim-problems"]')`, "Problems screen re-opened", 5000);
    await selectAgentProblem();
    await page.clickButton("Let Pictures fix it");
    await page.waitFor(
      `document.querySelector('[data-testid="film-chat"]')?.innerText?.includes("brightened the server rack indicator")`,
      "Pictures team fix reply in FilmChat",
      25000,
    );
    const draftAfterFix = await page.eval<string>(`document.querySelector('[data-testid="chat-field"]')?.value ?? ""`);
    assert.equal(draftAfterFix, "keep my unsent note", "sending a fix to the team must never overwrite typed chat words");
    const claudeState = JSON.parse(fs.readFileSync(claudeStateFile, "utf8")) as { fixed: boolean; fixedByPictures: boolean };
    assert.equal(claudeState.fixed, true);
    assert.equal(claudeState.fixedByPictures, true, "fix request must go directly to the Pictures seat");

    // 8. Because Pictures changed visuals/rack.svg, header Test Swim says "Changed" and overlay shows "Changed since the check".
    await page.waitFor(
      `document.querySelector('[data-testid="header-test-swim"]')?.textContent?.trim() === "Changed"`,
      "Changed header pill after film edit",
      10000,
    );
    await page.eval(`document.querySelector('[data-testid="header-test-swim"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="test-swim-stale-badge"]')`, "Changed since the check badge", 5000);

    // 9. Re-run Test Swim -> fixed agent issue is gone -> acceptance.json untouched -> survives reload.
    await page.clickButton("Run test swim again");
    await page.waitFor(
      `Boolean(document.querySelector('[data-testid="test-swim-passed"], [data-testid="test-swim-problems"]'))`,
      "finished view after re-run",
      90000,
    );
    const afterTestId = await page.eval<string>(
      `document.querySelector('[data-testid="test-swim-passed"], [data-testid="test-swim-problems"]').getAttribute('data-testid')`,
    );
    if (afterTestId === "test-swim-passed") {
      const passedText = await page.eval<string>(`document.querySelector('[data-testid="test-swim-passed"]').innerText`);
      assert.match(passedText, /Ready to go out/);
    } else {
      const remaining = await selectAgentProblem();
      assert.doesNotMatch(remaining, /server rack indicator/i, "fixed agent problem must not reappear after re-run");
    }
    const headerAfter = await page.eval<string>(`document.querySelector('[data-testid="header-test-swim"]')?.textContent?.trim() ?? ""`);
    assert.equal(fs.existsSync(path.join(workDir, slug, "acceptance.json")), false, "Test Swim must never write acceptance.json");

    await page.reload();
    await page.waitFor(`document.querySelector('[data-testid="header-test-swim"]')`, "header after reload");
    await page.waitFor(
      `document.querySelector('[data-testid="header-test-swim"]')?.textContent?.trim() === ${JSON.stringify(headerAfter)}`,
      "restored header pill after reload",
      10000,
    );
    await page.eval(`document.querySelector('[data-testid="header-test-swim"]').click()`);
    await page.waitFor(`document.querySelector('[data-testid="${afterTestId}"]')`, "restored state after reload", 10000);

    // 10. Close overlay, open a timeline comment popup, then open Settings -> popup must disappear and theme tabs stay uncovered!
    await page.eval(`document.querySelector('[data-testid="${afterTestId}"] [aria-label="Close"]')?.click()`);
    await page.waitFor(`!document.querySelector('[data-testid="${afterTestId}"]')`, "overlay closed before Settings", 5000);
    await page.eval(`document.querySelector('[data-testid="timeline-pane"] button[data-from]')?.click()`);
    await page.waitFor(`document.querySelector('[data-testid="comment-card"]')`, "timeline comment popup before Settings", 5000);
    await page.clickButton("Settings");
    await page.waitFor(`document.querySelector('[data-testid="studio-settings"]')`, "Settings page");
    const commentCardOverSettings = await page.eval<boolean>(`Boolean(document.querySelector('[data-testid="comment-card"]'))`);
    assert.equal(commentCardOverSettings, false, "opening Settings must dismiss every timeline comment popup");
    const settingsText = await page.eval<string>(`document.querySelector('[data-testid="studio-settings"]').innerText`);
    assert.match(settingsText, /YouTube channel/);
    assert.match(settingsText, /Team & subscriptions/);
    assert.match(settingsText, /Appearance/);
    await page.eval(`[...document.querySelectorAll('[data-testid="studio-settings"] [role="tab"]')].find(el => el.textContent.trim() === "Porcelain")?.click()`);
    await page.waitFor(`document.documentElement.dataset.theme === "light" || !document.documentElement.classList.contains("dark")`, "Porcelain theme applied", 5000);
    assert.deepEqual(page.errors, [], "zero browser errors");
  } finally {
    await page?.close();
    server.stop();
    restoreEnv();
  }
});
