#!/usr/bin/env bash
# File Description: Continuous proof demo for #1150 and #1171: attaches uneven-word-timing recordings in Wide and Short, plays both with word-synced captions, measures per-word timing diffs, and runs a real free OpenCode model in chat to add an overlay visibly at 00:01 and then undo it back to exact original bytes.
# Inputs and outputs: Optional output MP4 path -> continuous 10-60s H.264 yuv420p MP4 stamped with HEAD and a permanent stand-in banner.
# Used by: local Mac proof recording (`AIDEOS_RENDER_BIN=... bash scripts/proof/captions-and-agent-undo.sh out.mp4`).
set -euo pipefail

OUT_MP4="${1:-}"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/aideos-proof-1150-XXXXXX")
TMPHOME="$WORK/home"
VIDEOS="$WORK/videos"
mkdir -p "$TMPHOME/.aideos" "$VIDEOS"
cp -R examples/hello-scene "$VIDEOS/hello-scene"
echo '{"enabled":{"opencode":true}}' > "$TMPHOME/.aideos/connections.json"
export PATH="$HOME/.opencode/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
SHA=$(git rev-parse HEAD)

cleanup() {
  rm -rf "$WORK"
}
trap cleanup EXIT

cat >"$WORK/run.ts" <<'TS'
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const [repo, work, videosDir, outMp4, sha] = process.argv.slice(2);
const { chromeForJourney, startEditor, StudioPage } = await import(path.join(repo, "backend/testSupport/studioDriver.ts"));
const { encodeWav } = await import(path.join(repo, "backend/pcm.ts"));
const { sha256File } = await import(path.join(repo, "backend/sha256.ts"));
const { captionWordsForFilm } = await import(path.join(repo, "src/dl/captionsParser.ts"));

const filmDir = path.join(videosDir, "hello-scene");
const wideLine1 = "Slowly the lantern wakes above the quiet pier.";
const wideLine2 = "Wait until the silver tide turns homeward tonight.";
fs.writeFileSync(path.join(filmDir, "script.md"), `## Opening\n\n[NARRATION]\n${wideLine1}\n\n## Ending\n\n[NARRATION]\n${wideLine2}\n`);
const shortLine = "Slowly the lantern wakes then rushes across the pier.";
fs.mkdirSync(path.join(filmDir, "reel"), { recursive: true });
fs.writeFileSync(path.join(filmDir, "reel", "script.md"), `## Short\n\n[NARRATION]\n${shortLine}\n`);

const writeTake = (takeId: string, spec: Array<[string, number, number]>, totalSec: number) => {
  const dir = path.join(filmDir, "voice-booth", "takes", takeId);
  fs.mkdirSync(dir, { recursive: true });
  const sr = 48000;
  const samples = new Float32Array(Math.round(totalSec * sr));
  for (const [, s, e] of spec) {
    for (let i = Math.round(s * sr); i < Math.min(samples.length, Math.round(e * sr)); i++) {
      samples[i] = 0.25 * Math.sin((2 * Math.PI * 240 * i) / sr);
    }
  }
  const master = path.join(dir, "master.wav");
  fs.writeFileSync(master, encodeWav(samples, sr));
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording", state: "processed", createdAt: new Date().toISOString() }));
  const words = spec.map(([w, start, end]) => ({ word: w.replace(/[^a-zA-Z]/g, "").toLowerCase(), punctuated_word: w, start, end }));
  fs.writeFileSync(path.join(dir, "words.json"), JSON.stringify({ masterSha256: sha256File(master), words }));
  return words;
};

const wideId = "long-20270102T070000Z-aaaa11";
const shortId = "short-20270102T070001Z-bbbb22";
const wideWords = writeTake(wideId, [
  ["Slowly", 0.2, 2.2], ["the", 2.25, 2.45], ["lantern", 2.5, 2.75], ["wakes", 2.8, 3.05],
  ["above", 3.1, 3.35], ["the", 3.4, 3.6], ["quiet", 3.65, 3.95], ["pier.", 4.0, 4.4],
  ["Wait", 4.8, 6.8], ["until", 6.9, 7.2], ["the", 7.25, 7.45], ["silver", 7.5, 7.85],
  ["tide", 7.9, 8.25], ["turns", 8.3, 8.65], ["homeward", 8.7, 9.1], ["tonight.", 9.15, 9.6],
], 10.0);
const shortWords = writeTake(shortId, [
  ["Slowly", 0.2, 2.2], ["the", 2.25, 2.45], ["lantern", 2.5, 2.75], ["wakes", 2.8, 3.05],
  ["then", 3.1, 3.35], ["rushes", 3.4, 3.7], ["across", 3.75, 4.1], ["the", 4.15, 4.35], ["pier.", 4.4, 4.8],
], 5.2);

const chrome = chromeForJourney("proof #1150");
if (!chrome) throw new Error("Chrome not found");
const server = await startEditor(videosDir, path.join(repo, "editor"));
const origin = new URL(server.url).origin;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fileSha = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 12);

let page: InstanceType<typeof StudioPage> | undefined;
let recording = false;
const framesDir = path.join(work, "frames");
fs.mkdirSync(framesDir, { recursive: true });
const frameTimes: Array<{ file: string; at: number; fast?: boolean }> = [];
let fastWait = false;
let recordLoop: Promise<void> | undefined;

try {
  // Attach Wide & Short recordings and measure per-word diff before opening browser.
  for (const takeId of [wideId, shortId]) {
    const res = await fetch(new URL("/api/voice-booth/attach", server.url), {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ filmId: "hello-scene", takeId }),
    });
    if (!res.ok) throw new Error(`attach ${takeId} failed: ${res.status} ${await res.text()}`);
  }
  const measure = (label: string, filmPath: string, expected: typeof wideWords) => {
    const film = JSON.parse(fs.readFileSync(filmPath, "utf8"));
    const caps = captionWordsForFilm(film);
    const diffs = expected.map((w, i) => {
      const c = caps[i];
      const expMs = Math.round(w.start * 1000);
      const actMs = c ? Math.round((c.startFrame / film.fps) * 1000) : -1;
      const frameDiff = c ? c.startFrame - Math.round(w.start * film.fps) : 999;
      return { word: w.punctuated_word, diffMs: actMs - expMs, frameDiff };
    });
    const maxF = Math.max(...diffs.map((d) => Math.abs(d.frameDiff)));
    const maxMs = Math.max(...diffs.map((d) => Math.abs(d.diffMs)));
    console.log(`${label}: ${caps.length}/${expected.length} words, maxFrameDiff=${maxF}, maxMsDiff=${maxMs}ms`);
    console.log(diffs.map((d) => `${d.word}:${d.diffMs}ms`).join(" "));
    if (caps.length !== expected.length || maxF !== 0) throw new Error(`${label} mismatch`);
  };
  measure("WIDE", path.join(filmDir, "film.json"), wideWords);
  measure("SHORT", path.join(filmDir, "reel", "film.json"), shortWords);

  // Check and select real free OpenCode model before starting the camera roll so connection status is cleanly Ready.
  await fetch(new URL("/api/connections/opencode/check", server.url), { method: "POST", headers: { origin } });
  await fetch(new URL("/api/connections/opencode", server.url), {
    method: "PUT",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ enabled: true }),
  });
  await fetch(new URL("/api/agent", server.url), {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ agent: "opencode", model: "opencode/deepseek-v4.1-flash-free" }),
  });

  page = await StudioPage.open(chrome);
  await page.goto(`${server.url}/?film=hello-scene#cut`);
  await page.waitFor(`Boolean(document.querySelector('button[aria-label="Play video"]:not(:disabled)'))`, "Wide preview ready");
  await page.waitFor(`document.querySelector('[data-testid="film-chat"]')?.getAttribute('data-maker-state') === 'ready'`, "OpenCode ready");

  // Seek slider takes frames (30 fps), NOT seconds; assert the displayed clock matches before continuing.
  const seekToSec = async (sec: number, expectedClock: string) => {
    const frame = Math.round(sec * 30);
    await page!.eval(`(() => {
      const s = document.querySelector('input[aria-label="Seek"]');
      if (!s) throw new Error("Seek slider missing");
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(s, String(${frame}));
      s.dispatchEvent(new Event("input", { bubbles: true }));
      s.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await page!.waitFor(
      `(document.querySelector('[data-film-controls] span')?.textContent || '').trim().startsWith(${JSON.stringify(expectedClock)})`,
      `clock at ${expectedClock} (frame ${frame})`,
      8000,
    );
  };
  await seekToSec(0, "00:00");
  await wait(250);

  const recStart = Date.now();
  const mark = (label: string) => console.log(`[${((Date.now() - recStart) / 1000).toFixed(1)}s] ${label}`);
  if (outMp4) {
    recording = true;
    recordLoop = (async () => {
      let n = 0;
      while (recording) {
        const at = Date.now();
        try {
          const buf = await page!.screenshot("body");
          const file = path.join(framesDir, `f-${String(n++).padStart(5, "0")}.png`);
          fs.writeFileSync(file, buf);
          frameTimes.push({ file, at, fast: fastWait });
        } catch {
          if (!recording) break;
        }
        const elapsed = Date.now() - at;
        if (elapsed < 120) await wait(120 - elapsed);
      }
    })();
  }

  // 1. Wide playback with uneven captions: "Slowly" holds 2.0s, then "the lantern wakes above" steps rapidly.
  mark("Wide play start");
  await page.eval(`document.querySelector('button[aria-label="Play video"]')?.click()`);
  await wait(4200);
  await page.eval(`document.querySelector('button[aria-label="Pause video"]')?.click()`);
  mark("Wide pause");
  await wait(300);

  // 2. Switch to Tall (Short) and play from 0:00 with uneven captions.
  mark("Switch to Tall");
  await page.clickButton("Tall", { exact: true });
  await page.waitFor(`document.body.innerText.includes("Watch the rough draft") || Boolean(document.querySelector('button[aria-label="Play video"]:not(:disabled)'))`, "Tall view");
  if (await page.eval<boolean>(`document.body.innerText.includes("Watch the rough draft")`)) {
    await page.clickButton("Watch the rough draft");
  }
  await page.waitFor(`Boolean(document.querySelector('button[aria-label="Play video"]:not(:disabled)'))`, "Tall preview ready");
  await seekToSec(0, "00:00");
  await wait(250);
  mark("Tall play start");
  await page.eval(`document.querySelector('button[aria-label="Play video"]')?.click()`);
  await wait(4200);
  await page.eval(`document.querySelector('button[aria-label="Pause video"]')?.click()`);
  mark("Tall pause");
  await wait(300);

  // 3. Back to Wide at 00:01 (frame 36) -> real free OpenCode adds "Harbor Dawn" visibly in the picture, then undoes it.
  mark("Back to Wide at 00:01 for OpenCode edit + undo");
  await page.clickButton("Wide", { exact: true });
  await page.waitFor(`Boolean(document.querySelector('button[aria-label="Play video"]:not(:disabled)'))`, "Wide return");
  await seekToSec(1.2, "00:01");
  await wait(600);

  const filmPath = path.join(filmDir, "film.json");
  const hashBefore = fileSha(filmPath);

  const sendViaComposer = async (text: string, expectedCount: number) => {
    await page!.eval(`(() => {
      const ta = document.querySelector('[data-testid="film-chat"] textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(ta, ${JSON.stringify(text)});
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await wait(150);
    await page!.eval(`document.querySelector('[data-testid="film-chat"] button[aria-label="Send"]')?.click()`);
    fastWait = true;
    try {
      await page!.waitFor(
        `document.querySelectorAll('[data-chat-state="answered"]').length >= ${expectedCount}`,
        `chat turn ${expectedCount} answered`,
        60000,
      );
    } finally {
      fastWait = false;
    }
  };

  mark("Send Turn 1 to real free OpenCode");
  await sendViaComposer("Add a short text overlay saying 'Harbor Dawn' in scene 1 at 0.5s to 2.5s.", 1);
  const hashAfterChange = fileSha(filmPath);
  const hasHarborDawn = fs.readFileSync(filmPath, "utf8").toLowerCase().includes("harbor dawn");
  mark(`Turn 1 done: before=${hashBefore} after=${hashAfterChange} changed=${hashAfterChange !== hashBefore} hasHarborDawn=${hasHarborDawn}`);
  if (hashAfterChange === hashBefore) throw new Error("Turn 1 did not change film.json");
  if (!hasHarborDawn) throw new Error("Turn 1 did not add 'Harbor Dawn' to film.json");
  // Wait for preview reload after chat edit, seek firmly to 1.2s (00:01, frame 36), and verify the clock stays at 00:01.
  await wait(800);
  await seekToSec(1.2, "00:01");
  await wait(800);
  await seekToSec(1.2, "00:01");
  await wait(2000);

  mark("Send Turn 2 undo to real free OpenCode");
  await sendViaComposer("Undo your last change so the film is back to how it was before.", 2);
  const hashAfterUndo = fileSha(filmPath);
  const hasContradiction = await page.eval<boolean>(`document.body.innerText.includes("The film did not change.")`);
  const hasProblem = await page.eval<boolean>(`document.body.innerText.toLowerCase().includes("has a problem")`);
  mark(`Turn 2 done: before=${hashBefore} afterUndo=${hashAfterUndo} exactMatch=${hashAfterUndo === hashBefore} contradiction=${hasContradiction} problem=${hasProblem}`);
  if (hashAfterUndo !== hashBefore) throw new Error(`Turn 2 did not restore exact bytes: ${hashBefore} vs ${hashAfterUndo}`);
  if (hasContradiction) throw new Error("Chat must not show 'The film did not change.' on a pure undo turn");
  if (hasProblem) throw new Error("Model button must not show 'has a problem' when OpenCode is working");
  await wait(800);
  await seekToSec(1.2, "00:01");
  await wait(800);
  await seekToSec(1.2, "00:01");
  await wait(2200);

  recording = false;
  await recordLoop;
  mark("Recording stopped");

  if (outMp4) {
    if (frameTimes.length < 10) throw new Error(`Too few frames captured: ${frameTimes.length}`);
    // Build ffmpeg concat list, compressing long model-wait stretches at 4x with an on-screen speed label.
    const listPath = path.join(work, "frames.txt");
    const lines: string[] = [];
    const fastRanges: Array<[number, number]> = [];
    let videoTime = 0;
    let fastStart: number | null = null;
    for (let i = 0; i < frameTimes.length; i++) {
      const rawMs = i + 1 < frameTimes.length ? Math.max(40, frameTimes[i + 1].at - frameTimes[i].at) : 250;
      const isFast = Boolean(frameTimes[i].fast);
      const durSec = (isFast ? Math.max(40, rawMs / 4) : rawMs) / 1000;
      if (isFast && fastStart === null) fastStart = videoTime;
      if (!isFast && fastStart !== null) {
        fastRanges.push([fastStart, videoTime]);
        fastStart = null;
      }
      lines.push(`file '${frameTimes[i].file}'`);
      lines.push(`duration ${durSec.toFixed(3)}`);
      videoTime += durSec;
    }
    if (fastStart !== null) fastRanges.push([fastStart, videoTime]);
    lines.push(`file '${frameTimes[frameTimes.length - 1].file}'`);
    fs.writeFileSync(listPath, lines.join("\n") + "\n");

    // Render crisp overlay badge PNGs via browser canvas so ffmpeg needs no libfreetype/drawtext.
    const renderBadge = async (label: string, outPath: string) => {
      const dataUrl = await page!.eval<string>(`(() => {
        const c = document.createElement("canvas");
        const ctx = c.getContext("2d");
        const font = "600 15px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
        ctx.font = font;
        const padX = 12, padY = 6;
        const tw = Math.ceil(ctx.measureText(${JSON.stringify(label)}).width);
        c.width = tw + padX * 2;
        c.height = 18 + padY * 2;
        ctx.fillStyle = "rgba(15, 17, 21, 0.86)";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
        ctx.lineWidth = 1;
        ctx.strokeRect(0.5, 0.5, c.width - 1, c.height - 1);
        ctx.font = font;
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.fillText(${JSON.stringify(label)}, padX, c.height / 2 + 0.5);
        return c.toDataURL("image/png");
      })()`);
      fs.writeFileSync(outPath, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ""), "base64"));
    };
    const standinPng = path.join(work, "badge-standin.png");
    const speedPng = path.join(work, "badge-speed.png");
    await renderBadge("Stand-in: the voice recording is test tones", standinPng);
    await renderBadge("4x while waiting for model", speedPng);

    const ffArgs = ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listPath, "-i", standinPng];
    let filterComplex = "[0:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2[base];[base][1:v]overlay=W-w-14:H-h-12";
    if (fastRanges.length > 0) {
      ffArgs.push("-i", speedPng);
      const enableExpr = fastRanges.map(([a, b]) => `between(t,${a.toFixed(2)},${b.toFixed(2)})`).join("+");
      filterComplex += `[v1];[v1][2:v]overlay=14:H-h-12:enable='${enableExpr}',format=yuv420p[out]`;
    } else {
      filterComplex += ",format=yuv420p[out]";
    }
    fs.mkdirSync(path.dirname(path.resolve(outMp4)), { recursive: true });
    execFileSync("ffmpeg", [
      ...ffArgs,
      "-filter_complex", filterComplex, "-map", "[out]",
      "-r", "15", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
      "-movflags", "+faststart", "-metadata", `comment=${sha}`,
      path.resolve(outMp4),
    ], { stdio: "inherit" });
    console.log(`WROTE_MP4: ${path.resolve(outMp4)} (${frameTimes.length} frames, ~${videoTime.toFixed(1)}s, fastRanges=${JSON.stringify(fastRanges)})`);
  }
} finally {
  recording = false;
  await recordLoop?.catch(() => {});
  await page?.close();
  server.stop();
}
TS

if [ -z "${AIDEOS_RENDER_BIN:-}" ] && [ -x "$PWD/native/target/release/aideos-render" ]; then
  export AIDEOS_RENDER_BIN="$PWD/native/target/release/aideos-render"
fi
HOME="$TMPHOME" bun "$WORK/run.ts" "$PWD" "$WORK" "$VIDEOS" "$OUT_MP4" "$SHA"
