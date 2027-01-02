#!/usr/bin/env bash
# File Description: Continuous proof demo for #1168: records a synthetic microphone take on the Script page, shows the saved raw take in the footer, reloads the page to prove the exact raw take returns with Record again and Use this take, then clicks Use this take and processes it.
# Inputs and outputs: Output MP4 path -> continuous 10-60s H.264 yuv420p MP4 stamped with HEAD.
# Used by: local Mac proof recording (`bash scripts/proof/restore-raw-take-on-reload.sh out.mp4`).
set -euo pipefail

OUT_MP4="${1:-}"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/aideos-proof-1168-XXXXXX")
TMPHOME="$WORK/home"
VIDEOS="$WORK/videos"
mkdir -p "$TMPHOME" "$VIDEOS"
cp -R examples/hello-scene "$VIDEOS/hello-scene"
export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
SHA=$(git rev-parse HEAD)

trap 'rm -rf "$WORK"' EXIT

cat >"$WORK/run.ts" <<'TS'
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const [repo, work, videosDir, outMp4, sha] = process.argv.slice(2);
const { chromeForJourney, startEditor, StudioPage } = await import(path.join(repo, "backend/testSupport/studioDriver.ts"));

const filmDir = path.join(videosDir, "hello-scene");
fs.writeFileSync(
  path.join(filmDir, "script.md"),
  "[NARRATION]\nThe harbour is quiet before dawn.\n\n[NARRATION]\nA brass lamp glows above the pier.\n",
);

const chrome = chromeForJourney("proof #1168");
if (!chrome) throw new Error("Chrome not found");
const server = await startEditor(videosDir, path.join(repo, "editor"));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let page: InstanceType<typeof StudioPage> | undefined;
let recording = false;
const framesDir = path.join(work, "frames");
fs.mkdirSync(framesDir, { recursive: true });
const frameTimes: Array<{ file: string; at: number }> = [];
let recordLoop: Promise<void> | undefined;

try {
  page = await StudioPage.open(chrome);
  await page.goto(`${server.url}/?film=hello-scene#script`);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="pp-record-btn"]'))`, "Script page Record button");
  await page.eval(`document.querySelector('[data-testid="pp-settings-btn"]').click()`);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="pp-settings-popover"]'))`, "Settings popover");
  await page.clickButton("Set speed");
  await page.eval(`document.querySelector('button[aria-label="Close settings"]').click()`);

  // Synthetic WebAudio tone stream as stand-in microphone input (never uses real mic or owner voice).
  await page.eval(`(() => {
    AnalyserNode.prototype.getFloatTimeDomainData = (samples) => samples.fill(0.05);
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const tone = context.createOscillator();
      tone.frequency.value = 260;
      const gain = context.createGain();
      gain.gain.value = 0.2;
      const output = context.createMediaStreamDestination();
      tone.connect(gain);
      gain.connect(output);
      tone.start();
      await context.resume();
      return output.stream;
    };
  })()`);
  await wait(300);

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
          frameTimes.push({ file, at });
        } catch {
          if (!recording) break;
        }
        const elapsed = Date.now() - at;
        if (elapsed < 120) await wait(120 - elapsed);
      }
    })();
  }

  mark("Script page open before recording");
  await wait(1200);

  mark("Start synthetic recording");
  await page.key("r");
  await page.waitFor(`Boolean(document.querySelector('[data-testid="pp-rec-timer"]')?.innerText.match(/0:0[2-9]/))`, "recording timer >= 0:02");
  mark("Stop recording");
  await page.clickButton("Stop", { exact: true });

  const rawWait = `Boolean(document.querySelector('[data-testid="pp-use-this-take"]') && /voice-booth\\/audio\\/.*\\/raw\\.wav$/.test(document.querySelector('[data-testid="pp-take-bar"] audio')?.getAttribute('src') || ''))`;
  await page.waitFor(rawWait, "raw take bar before reload");
  const beforeSrc = await page.eval<string>(`document.querySelector('[data-testid="pp-take-bar"] audio')?.getAttribute('src') ?? ""`);
  mark(`Raw take saved before reload: ${beforeSrc}`);
  await wait(2000);

  // Leave Script -> full browser reload -> reopen Script so reload and unmount are unmistakably visible.
  mark("Leave Script and reload browser");
  await page.clickButton("Film", { exact: true });
  await page.waitFor(`location.hash === "#cut"`, "Film page");
  await wait(1200);
  await page.reload();
  await page.waitFor(`Boolean(document.querySelector('a, button'))`, "reloaded Studio");
  await page.clickButton("Script", { exact: true });
  await page.waitFor(rawWait, "raw take bar restored after reload");
  const afterSrc = await page.eval<string>(`document.querySelector('[data-testid="pp-take-bar"] audio')?.getAttribute('src') ?? ""`);
  mark(`Raw take restored after reload: ${afterSrc} (same=${beforeSrc === afterSrc})`);
  if (beforeSrc !== afterSrc) throw new Error(`Take mismatch after reload: ${beforeSrc} vs ${afterSrc}`);
  await wait(2400);

  mark("Click Use this take");
  await page.eval(`document.querySelector('[data-testid="pp-use-this-take"]').click()`);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="pp-use-take"]'))`, "processed take bar");
  mark("Processed take ready with Use for Hello Scene");
  await wait(2200);

  recording = false;
  await recordLoop;
  mark("Recording stopped");

  if (outMp4) {
    const listPath = path.join(work, "frames.txt");
    const lines: string[] = [];
    for (let i = 0; i < frameTimes.length; i++) {
      const durMs = i + 1 < frameTimes.length ? Math.max(40, frameTimes[i + 1].at - frameTimes[i].at) : 250;
      lines.push(`file '${frameTimes[i].file}'`);
      lines.push(`duration ${(durMs / 1000).toFixed(3)}`);
    }
    lines.push(`file '${frameTimes[frameTimes.length - 1].file}'`);
    fs.writeFileSync(listPath, lines.join("\n") + "\n");

    const badgeDataUrl = await page!.eval<string>(`(() => {
      const label = "Stand-in: microphone input is a synthetic tone";
      const c = document.createElement("canvas");
      const ctx = c.getContext("2d");
      const font = "600 15px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif";
      ctx.font = font;
      const padX = 12, padY = 6;
      const tw = Math.ceil(ctx.measureText(label).width);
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
      ctx.fillText(label, padX, c.height / 2 + 0.5);
      return c.toDataURL("image/png");
    })()`);
    const badgePng = path.join(work, "badge-standin.png");
    fs.writeFileSync(badgePng, Buffer.from(badgeDataUrl.replace(/^data:image\/png;base64,/, ""), "base64"));

    fs.mkdirSync(path.dirname(path.resolve(outMp4)), { recursive: true });
    execFileSync("ffmpeg", [
      "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listPath, "-i", badgePng,
      "-filter_complex", "[0:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2[base];[base][1:v]overlay=14:58,format=yuv420p[out]",
      "-map", "[out]",
      "-r", "15", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
      "-movflags", "+faststart", "-metadata", `comment=${sha}`,
      path.resolve(outMp4),
    ], { stdio: "inherit" });
    console.log(`WROTE_MP4: ${path.resolve(outMp4)} (${frameTimes.length} frames)`);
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
