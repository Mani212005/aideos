#!/usr/bin/env node
/**
 * File Description: Record a test Studio proof video on macOS directly from Chrome CDP (never capturing the host desktop or owner's Studio), burning the Stand-in line, commit SHA (mac), and marked speed label into the picture while keeping temporary files tiny.
 * Inputs and outputs: Committed scenario script path and optional output MP4 path -> continuous 1280x720 H.264 MP4 stamped with HEAD and truthful Mac metadata.
 * Used by: Contributors recording feature proofs locally on macOS before running `node scripts/proof/pr.mjs open`.
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { checkScenarioSource } from "./scenario.mjs";

const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 10;
const MAX_REAL_SPEED_SEC = 58;
const COMPRESSED_TARGET_SEC = 48;

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trimEnd();
}

function findChrome() {
  const candidates = [
    process.env.PROOF_CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw Error("Chrome was not found. Install Google Chrome or set PROOF_CHROME_BIN.");
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Renders a crisp transparent 1280x720 RGBA PNG overlay using headless Chrome (works even when ffmpeg lacks drawtext). */
async function renderBannerPng(chromeBin, tmpDir, outPng, { sha = "", standIn = "", speedLabel = "" }) {
  const profileDir = path.join(tmpDir, `banner-chrome-${Date.now()}`);
  const cdpPort = await findFreePort();
  const bottomLeft = sha && standIn
    ? `<div class="bl">
      <div class="pill standin">Stand-in: ${escapeHtml(standIn)}</div>
      <div class="pill sha">aideos  ${escapeHtml(sha)}  (mac)</div>
    </div>`
    : "";
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:${WIDTH}px;height:${HEIGHT}px;background:transparent;overflow:hidden;font-family:Menlo,"SF Mono","Courier New",monospace;}
    .bl{position:fixed;left:16px;bottom:14px;display:flex;flex-direction:column;gap:6px;align-items:flex-start;max-width:${WIDTH - 32}px;}
    .pill{background:rgba(0,0,0,0.85);color:#fff;padding:5px 10px;border-radius:4px;white-space:pre-wrap;word-break:break-word;line-height:1.25;}
    .standin{font-size:15px;}
    .sha{font-size:17px;}
    .tr{position:fixed;right:16px;top:14px;background:rgba(0,0,0,0.85);color:#fde047;padding:5px 10px;border-radius:4px;font-size:15px;}
  </style></head><body>
    ${speedLabel ? `<div class="tr">${escapeHtml(speedLabel)}</div>` : ""}
    ${bottomLeft}
  </body></html>`;

  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      `--window-size=${WIDTH},${HEIGHT}`,
      `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    ],
    { stdio: "ignore" },
  );

  let ws;
  try {
    let page;
    for (let i = 0; i < 60; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) break;
      } catch {
        // Wait for Chrome CDP socket.
      }
      await wait(80);
    }
    if (!page) throw Error("Could not render proof banner PNG via Chrome.");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
    await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    await wait(80);
    const { data } = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
    fs.writeFileSync(outPng, Buffer.from(data, "base64"));
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { proc.kill("SIGTERM"); } catch { /* ignore */ }
    await wait(120);
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
}

async function waitForCdpPage(cdpPort, isScenarioDone) {
  while (!isScenarioDone()) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      // Scenario has not launched Chrome yet.
    }
    await wait(120);
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const scenarioArg = args[0];
  const outArg = args[1] || "out/proof.mp4";
  if (!scenarioArg || scenarioArg === "-h" || scenarioArg === "--help") {
    console.log("Usage: node scripts/proof/record-mac.mjs <scripts/proof/scenario.sh> [out/proof.mp4]");
    console.log("Records a test Studio Chrome tab on macOS with the Stand-in line, commit SHA (mac), and speed label burned in.");
    process.exit(scenarioArg ? 0 : 2);
  }

  const root = git("rev-parse", "--show-toplevel");
  const scenarioAbs = path.resolve(scenarioArg);
  const scenarioRel = path.relative(root, scenarioAbs).replaceAll(path.sep, "/");
  try {
    git("ls-files", "--error-unmatch", "--", scenarioRel);
  } catch (error) {
    throw Error(`Commit ${scenarioRel} first so the recording points to a tracked scenario script.`, { cause: error });
  }
  try {
    git("diff", "--exit-code", "HEAD");
  } catch (error) {
    throw Error("Commit your changes first (working tree differs from HEAD) so the film matches the stamped commit.", { cause: error });
  }

  const sha = git("rev-parse", "HEAD");
  const source = fs.readFileSync(scenarioAbs, "utf8");
  const { standIn } = checkScenarioSource(source, { file: scenarioRel });
  const chromeBin = findChrome();
  const cdpPort = await findFreePort();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-proof-mac-"));
  const homeDir = path.join(tmpDir, "home");
  const videosDir = path.join(homeDir, "videos");
  const settingsDir = path.join(homeDir, ".aideos", "settings");
  const channelsDir = path.join(homeDir, ".aideos", "channels");
  fs.mkdirSync(videosDir, { recursive: true });
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.mkdirSync(channelsDir, { recursive: true });
  fs.cpSync(path.join(root, "examples", "hello-scene"), path.join(videosDir, "hello-scene"), { recursive: true });

  const bannerPng = path.join(tmpDir, "banner.png");
  const rawMp4 = path.join(tmpDir, "raw.mp4");
  const outMp4 = path.resolve(outArg);
  fs.mkdirSync(path.dirname(outMp4), { recursive: true });

  let scenarioProc;
  let ffmpegProc;
  let ws;
  let pumpTimer;

  try {
    await renderBannerPng(chromeBin, tmpDir, bannerPng, { sha, standIn, speedLabel: "" });

    const env = {
      ...process.env,
      HOME: homeDir,
      RUNNER_TEMP: tmpDir,
      AIDEOS_VIDEOS_DIR: videosDir,
      AIDEOS_SETTINGS_DIR: settingsDir,
      AIDEOS_CHANNELS_DIR: channelsDir,
      XDG_CONFIG_HOME: path.join(homeDir, ".config"),
      XDG_DATA_HOME: path.join(homeDir, ".local", "share"),
      XDG_STATE_HOME: path.join(homeDir, ".local", "state"),
      XDG_CACHE_HOME: path.join(homeDir, ".cache"),
      PROOF_MAC: "1",
      PROOF_CDP_PORT: String(cdpPort),
      PROOF_CHROME_BIN: chromeBin,
      PATH: `${path.join(root, "bin")}:${process.env.PATH ?? ""}`,
    };

    const timeoutSec = Number(process.env.PROOF_TIMEOUT_SEC || 180);
    let timedOut = false;
    let scenarioDone = false;
    let scenarioExit = null;
    scenarioProc = spawn("bash", ["-eu", scenarioAbs], { cwd: root, env, stdio: "inherit" });
    const scenarioTimer = setTimeout(() => {
      timedOut = true;
      try { scenarioProc.kill("SIGTERM"); } catch { /* ignore */ }
    }, timeoutSec * 1000);
    const scenarioFinished = new Promise((resolve, reject) => {
      scenarioProc.on("error", (err) => { clearTimeout(scenarioTimer); reject(err); });
      scenarioProc.on("exit", (code, signal) => {
        clearTimeout(scenarioTimer);
        scenarioDone = true;
        scenarioExit = { code, signal };
        resolve(scenarioExit);
      });
    });

    // Attach to the scenario's Chrome CDP page as soon as it opens (never captures the host desktop).
    const page = await waitForCdpPage(cdpPort, () => scenarioDone);
    if (!page) {
      await scenarioFinished;
      throw Error(
        `Scenario ${scenarioRel} exited before opening Chrome on PROOF_CDP_PORT=${cdpPort}. Launch Chrome with --remote-debugging-port=\${PROOF_CDP_PORT:-9222}.`,
      );
    }

    ffmpegProc = spawn(
      "ffmpeg",
      [
        "-loglevel", "error", "-nostdin", "-y",
        "-f", "image2pipe", "-vcodec", "mjpeg", "-framerate", String(FPS), "-i", "-",
        "-i", bannerPng,
        "-filter_complex", `[0:v]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black[bg];[bg][1:v]overlay=0:0,scale=in_range=full:out_range=tv,format=yuv420p[v]`,
        "-map", "[v]",
        "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-color_range", "tv", "-movflags", "+faststart",
        rawMp4,
      ],
      { stdio: ["pipe", "ignore", "inherit"] },
    );
    ffmpegProc.stdin.on("error", () => { /* ignore EPIPE if ffmpeg exits early */ });
    const ffmpegDone = new Promise((resolve, reject) => {
      ffmpegProc.on("error", reject);
      ffmpegProc.on("exit", (code) => (code === 0 ? resolve() : reject(Error(`ffmpeg exited with code ${code}`))));
    });

    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });

    let seq = 0;
    let latestFrame = null;
    let framesWritten = 0;
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === "Page.screencastFrame") {
        latestFrame = Buffer.from(msg.params.data, "base64");
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ id: ++seq, method: "Page.screencastFrameAck", params: { sessionId: msg.params.sessionId } }));
        }
      }
    });
    ws.send(JSON.stringify({ id: ++seq, method: "Page.enable" }));
    ws.send(JSON.stringify({ id: ++seq, method: "Emulation.setDeviceMetricsOverride", params: { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false } }));
    ws.send(JSON.stringify({ id: ++seq, method: "Page.startScreencast", params: { format: "jpeg", quality: 82, maxWidth: WIDTH, maxHeight: HEIGHT, everyNthFrame: 1 } }));

    pumpTimer = setInterval(() => {
      if (!latestFrame || !ffmpegProc.stdin.writable) return;
      ffmpegProc.stdin.write(latestFrame);
      framesWritten++;
    }, Math.round(1000 / FPS));

    const result = await scenarioFinished;
    // Hold the final frame for 0.8s so the ending state stays readable.
    await wait(800);
    clearInterval(pumpTimer);
    pumpTimer = null;
    try { ws.close(); } catch { /* ignore */ }
    ffmpegProc.stdin.end();
    await ffmpegDone;

    if (timedOut) {
      throw Error(`Scenario ${scenarioRel} timed out after ${timeoutSec}s.`);
    }

    if (result.code !== 0) {
      throw Error(`Scenario ${scenarioRel} failed with exit code ${result.code ?? result.signal}.`);
    }
    if (framesWritten < 10) {
      throw Error(`Captured only ${framesWritten} frame(s) from Chrome on port ${cdpPort}.`);
    }

    // Refuse if the scenario modified tracked files while running.
    try {
      git("diff", "--exit-code", "HEAD");
    } catch (error) {
      throw Error("Scenario modified tracked files during recording.", { cause: error });
    }

    const duration = Number(
      execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", rawMp4], { encoding: "utf8" }).trim(),
    );

    if (duration > MAX_REAL_SPEED_SEC) {
      const factor = (duration / COMPRESSED_TARGET_SEC).toFixed(2);
      const speedLabel = `Speed: ${factor}x (real wait compressed from ${Math.round(duration)}s)`;
      const speedBannerPng = path.join(tmpDir, "banner-speed.png");
      await renderBannerPng(chromeBin, tmpDir, speedBannerPng, { speedLabel });
      const metaDesc = JSON.stringify({ source: "mac", demo: scenarioRel, standIn, speed: `${factor}x` });
      execFileSync("ffmpeg", [
        "-loglevel", "error", "-nostdin", "-y",
        "-i", rawMp4,
        "-i", speedBannerPng,
        "-filter_complex", `[0:v]setpts=PTS/${factor}[fast];[fast][1:v]overlay=0:0,scale=in_range=full:out_range=tv,format=yuv420p[v]`,
        "-map", "[v]", "-r", String(FPS),
        "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-color_range", "tv", "-movflags", "+faststart",
        "-metadata", `comment=${sha}`,
        "-metadata", `description=${metaDesc}`,
        outMp4,
      ], { stdio: "inherit" });
    } else {
      const metaDesc = JSON.stringify({ source: "mac", demo: scenarioRel, standIn });
      execFileSync("ffmpeg", [
        "-loglevel", "error", "-nostdin", "-y",
        "-i", rawMp4,
        "-c", "copy", "-movflags", "+faststart",
        "-metadata", `comment=${sha}`,
        "-metadata", `description=${metaDesc}`,
        outMp4,
      ], { stdio: "inherit" });
    }

    execFileSync("node", [path.join(root, "scripts/proof/pr.mjs"), "inspect", outMp4], { cwd: root, stdio: "inherit" });
    console.log(`Saved Mac proof recording to ${outMp4}`);
  } finally {
    if (pumpTimer) clearInterval(pumpTimer);
    try { ws?.close(); } catch { /* ignore */ }
    try { scenarioProc?.kill("SIGTERM"); } catch { /* ignore */ }
    try { ffmpegProc?.stdin?.end(); } catch { /* ignore */ }
    await wait(250);
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
