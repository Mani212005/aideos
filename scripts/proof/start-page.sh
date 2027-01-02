#!/usr/bin/env bash
# File Description: Real-model Mac proof demo for the conversational start page: launches an isolated Studio with a real free OpenCode model (zero stand-ins), walks through pasting a finished script, skipping length, choosing Wide, No voice, Clean diagrams, and Auto mode, clicks "Make the film", and records the real model building and checking the film all the way to the Export stop.
# Inputs and outputs: Optional OUT_MP4 and OPENCODE_MODEL env vars -> continuous H.264 MP4 proof stamped with HEAD, showing real elapsed time and speed label during model waits.
# Used by: Author on Mac to produce and verify PR proof for the conversational start page.
set -euo pipefail

OUT_MP4="${OUT_MP4:-${TMPDIR:-/tmp}/start-page-real-proof.mp4}"
OPENCODE_MODEL="${OPENCODE_MODEL:-opencode/big-pickle}"
REAL_OPENCODE="${REAL_OPENCODE:-$(command -v opencode)}"
export OUT_MP4 OPENCODE_MODEL REAL_OPENCODE

bun - <<'EOF'
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createBrand } from "./backend/channels/brands.ts";
import { environment } from "./backend/env.ts";
import { freePort } from "./backend/freePort.ts";
import { findChromeBinary } from "./backend/scene/chromeBinary.ts";
import { startEditor, waitForHttp } from "./backend/testSupport/studioDriver.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const outMp4 = process.env.OUT_MP4!;
const model = process.env.OPENCODE_MODEL!;
const realOpencode = process.env.REAL_OPENCODE!;
const headSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

const FINISHED_SCRIPT = [
  "A compass needle is a tiny bar magnet balanced on a sharp metal pin so it can spin freely in any direction without friction.",
  "Deep beneath the ocean floor, churning liquid iron turns our whole planet into one giant magnet, gently pulling every compass needle straight toward the north pole.",
].join("\n\n");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-proof-start-real-"));
const videosDir = path.join(tmp, "videos");
const channelsDir = path.join(tmp, "channels");
const tmpHome = path.join(tmp, "home");
const shimBin = path.join(tmp, "bin");
const framesDir = path.join(tmp, "frames");
fs.mkdirSync(videosDir, { recursive: true });
fs.mkdirSync(channelsDir, { recursive: true });
fs.mkdirSync(path.join(tmpHome, ".aideos"), { recursive: true });
fs.mkdirSync(shimBin, { recursive: true });
fs.mkdirSync(framesDir, { recursive: true });

// Pass --standalone on non-acp subcommands so an already-running host OpenCode daemon port is never touched.
// Always executes the real opencode binary and real free model with zero mocking or stand-ins.
fs.writeFileSync(
  path.join(shimBin, "opencode"),
  `#!/bin/sh\nif [ "$1" = "acp" ]; then\n  exec "${realOpencode}" "$@"\nelse\n  exec "${realOpencode}" --standalone "$@"\nfi\n`,
  { mode: 0o755 },
);
fs.writeFileSync(
  path.join(tmpHome, ".aideos", "connections.json"),
  JSON.stringify({ enabled: { claude: false, codex: false, agy: false, opencode: true } }, null, 2),
);
fs.writeFileSync(
  path.join(tmpHome, ".aideos", "agent.json"),
  JSON.stringify({ agent: "opencode", model }, null, 2),
);

const prevHome = process.env.HOME;
const prevPath = process.env.PATH;
const prevChannels = environment.AIDEOS_CHANNELS_DIR;
process.env.HOME = tmpHome;
process.env.PATH = `${shimBin}:${prevPath ?? ""}`;
environment.AIDEOS_CHANNELS_DIR = channelsDir;
createBrand({ displayName: "North Star", brand: { look: "cinematic-3d" } });
createBrand({ displayName: "Chalk Lab", brand: {} });

console.log("[start-page-proof] Starting isolated Studio with real model:", model);
const server = await startEditor(videosDir);
process.env.HOME = prevHome;
process.env.PATH = prevPath;
if (prevChannels === undefined) delete environment.AIDEOS_CHANNELS_DIR;
else environment.AIDEOS_CHANNELS_DIR = prevChannels;

const chrome = findChromeBinary();
if (!chrome) throw new Error("Chrome binary not found");
const debugPort = await freePort();
const profile = path.join(tmp, "chrome-profile");
const browser = spawn(
  chrome,
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--window-position=0,0",
    "--window-size=1280,720",
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${debugPort}`,
    "about:blank",
  ],
  { stdio: "ignore", detached: true },
);

let ws: WebSocket | undefined;
let nextId = 1;
const pending = new Map<number, (v: any) => void>();
const send = (method: string, params: Record<string, unknown> = {}) =>
  new Promise<any>((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    ws!.send(JSON.stringify({ id, method, params }));
  });
const evalJs = async <T = any>(expression: string): Promise<T> => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r?.exceptionDetails) {
    throw new Error(`JS error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  }
  return r?.result?.value as T;
};
const waitFor = async (expr: string, label: string, timeoutMs = 25_000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await evalJs<boolean>(`Boolean(${expr})`)) return;
    await sleep(120);
  }
  const body = await evalJs<string>(`(document.body?.innerText ?? "").replace(/\\s+/g, " ").slice(0, 240)`);
  throw new Error(`Timed out waiting for ${label}; page: ${body}`);
};
const setReactInput = async (selector: string, value: string) => {
  await evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("Missing " + ${JSON.stringify(selector)});
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
};
const clickSel = async (selector: string) => {
  await waitFor(`document.querySelector(${JSON.stringify(selector)})`, selector);
  await evalJs(`document.querySelector(${JSON.stringify(selector)}).click()`);
};

const frameLog: Array<{ file: string; elapsedSec: number; phase: "start" | "work" | "done" }> = [];
let phase: "start" | "work" | "done" = "start";
let stopLoop = false;
let filmId = "";
let finalWork: any = null;

try {
  await waitForHttp(`http://127.0.0.1:${debugPort}/json/version`, 20_000);
  const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
  const page = targets.find((t) => t.type === "page")!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((res) => (ws!.onopen = () => res()));
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id !== undefined) {
      pending.get(msg.id)?.(msg.result);
      pending.delete(msg.id);
    }
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

  await send("Page.navigate", { url: `${server.url}#films` });
  await waitFor(`document.querySelector("#start-story")`, "Start box");

  // Wait for real OpenCode connection probe, then select the free model via PUT /api/agent.
  const connDeadline = Date.now() + 45_000;
  let connected = false;
  while (Date.now() < connDeadline) {
    const res = await fetch(`${server.url}api/connections`);
    const data = (await res.json()) as { connections?: Array<{ id: string; state: string; models?: Array<{ id: string }> }> };
    const oc = data.connections?.find((c) => c.id === "opencode");
    if (oc?.state === "connected" && (oc.models?.length ?? 0) > 0) {
      connected = true;
      break;
    }
    await sleep(1500);
  }
  if (!connected) throw new Error("OpenCode did not connect");

  const putStatus = await evalJs<number>(`fetch("/api/agent", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent: "opencode", model: ${JSON.stringify(model)} }),
  }).then((r) => r.status)`);
  if (putStatus !== 200) throw new Error(`PUT /api/agent failed with ${putStatus}`);

  await send("Page.reload");
  await waitFor(`document.querySelector("#start-story")`, "Start box after reload");
  await sleep(600);

  const startAt = Date.now();
  let seq = 0;
  const captureLoop = (async () => {
    while (!stopLoop) {
      const t0 = Date.now();
      try {
        const { data } = await send("Page.captureScreenshot", { format: "jpeg", quality: 86 });
        const file = path.join(framesDir, `f-${String(++seq).padStart(5, "0")}.jpg`);
        fs.writeFileSync(file, Buffer.from(data, "base64"));
        frameLog.push({ file, elapsedSec: (Date.now() - startAt) / 1000, phase });
      } catch {
        break;
      }
      const interval = phase === "work" ? 600 : 125;
      const waitMs = interval - (Date.now() - t0);
      if (waitMs > 0) await sleep(waitMs);
    }
  })();

  await sleep(800);
  await setReactInput("#start-story", FINISHED_SCRIPT);
  await sleep(900);
  await clickSel(`[data-testid="start-submit-btn"]`);

  await waitFor(`document.querySelector("[data-testid=start-shape-wide]")`, "Shape cards");
  await sleep(900);
  await clickSel(`[data-testid="start-shape-wide"]`);
  await sleep(500);
  await clickSel(`[data-testid="start-continue-btn"]`);

  // Pasted finished script skips length straight to voice.
  await waitFor(`document.querySelector("[data-testid=start-voice-none]")`, "Voice cards");
  await sleep(900);
  await clickSel(`[data-testid="start-voice-none"]`);

  await waitFor(`document.querySelector("[data-testid=start-channel-none]")`, "Channel cards");
  await sleep(800);
  await clickSel(`[data-testid="start-channel-none"]`);

  await waitFor(`document.querySelector("[data-testid=start-look-clean]")`, "Look cards");
  await sleep(800);
  await clickSel(`[data-testid="start-look-clean"]`);

  await waitFor(`document.querySelector("[data-testid=start-guess-ok-btn]")`, "Defaults card");
  await sleep(800);
  await clickSel(`[data-testid="start-guess-ok-btn"]`);

  await waitFor(`document.querySelector("[data-testid=start-mode-auto]")`, "Mode cards");
  await sleep(1100);
  await clickSel(`[data-testid="start-mode-auto"]`);

  await waitFor(`document.querySelector("[data-testid=start-order-card]")`, "Order card");
  await sleep(1600);

  phase = "work";
  const makeAt = Date.now();
  await clickSel(`[data-testid="start-make-film-btn"]`);
  await waitFor(`location.hash === "#cut" || location.hash === "#script"`, "Film stage");
  filmId = await evalJs<string>(`localStorage.getItem("aideos_active_film_id") || ""`);
  console.log("[start-page-proof] Created film:", filmId);

  const deadline = Date.now() + 12 * 60 * 1000;
  let lastSummary = "";
  while (Date.now() < deadline) {
    const res = await fetch(`${server.url}api/films/${encodeURIComponent(filmId)}/work`);
    const data = (await res.json()) as { work?: Array<any> };
    const w = data.work?.[0];
    const summary = w
      ? `${w.state} | solo=${w.solo} | readyToExport=${w.readyToExport} | now=${w.now ?? ""} | check=${w.check ? `${w.check.state}:${w.check.waits ?? (w.check.faults?.length ?? 0)}` : "-"} | q=${(w.question ?? "").slice(0, 120)}`
      : "(no work)";
    if (summary !== lastSummary) {
      console.log(`[start-page-proof +${((Date.now() - makeAt) / 1000).toFixed(1)}s] ${summary}`);
      lastSummary = summary;
    }
    if (w && (w.state === "needs_you" || w.state === "done" || w.state === "failed" || w.state === "stopped")) {
      finalWork = w;
      break;
    }
    if (w && w.state === "waiting" && (/waits for space/i.test(w.now ?? "") || (w.alternatives && w.alternatives.length > 0))) {
      finalWork = w;
      break;
    }
    await sleep(1500);
  }

  phase = "done";
  await sleep(3500);
  stopLoop = true;
  await captureLoop;

  const workSec = Number(((Date.now() - makeAt) / 1000).toFixed(1));
  console.log(`[start-page-proof] Ended after ${workSec}s:`, JSON.stringify(finalWork, null, 2));
  if (!finalWork || finalWork.state !== "needs_you" || !finalWork.readyToExport) {
    throw new Error(`Real model run did not reach Export stop: ${JSON.stringify(finalWork)}`);
  }

  // Encode continuous H.264 MP4 with real elapsed clock + speed label during the real model wait.
  const startFrames = frameLog.filter((f) => f.phase === "start");
  const workFrames = frameLog.filter((f) => f.phase === "work");
  const doneFrames = frameLog.filter((f) => f.phase === "done");

  const startDurSec = startFrames.length > 1 ? startFrames[startFrames.length - 1].elapsedSec - startFrames[0].elapsedSec : 8;
  const doneDurSec = doneFrames.length > 1 ? doneFrames[doneFrames.length - 1].elapsedSec - doneFrames[0].elapsedSec : 3.5;
  const targetWorkSec = Math.max(10, Math.min(26, 48 - startDurSec - doneDurSec));
  const speedFactor = Math.max(1, Math.round(workSec / targetWorkSec));
  const workFrameDur = workFrames.length > 0 ? targetWorkSec / workFrames.length : 0.1;

  const fontFile = fs.existsSync("/System/Library/Fonts/Menlo.ttc")
    ? "/System/Library/Fonts/Menlo.ttc"
    : "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf";
  const renderedDir = path.join(tmp, "rendered");
  fs.mkdirSync(renderedDir, { recursive: true });
  const concatLines: string[] = [];
  let videoClock = 0;

  const writeSeg = (frames: typeof frameLog, fixedDur: number | null, label: string) => {
    const segStartVideoSec = videoClock;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const next = frames[i + 1];
      const dur = fixedDur ?? Math.max(0.05, Math.min(0.35, next ? next.elapsedSec - f.elapsedSec : 0.15));
      const stamped = path.join(renderedDir, path.basename(f.file));
      const mm = Math.floor(f.elapsedSec / 60);
      const ss = String(Math.floor(f.elapsedSec % 60)).padStart(2, "0");
      const barText = `${model}  |  real time ${mm}:${ss}  |  ${label}  |  ${headSha.slice(0, 8)}`;
      const escaped = barText.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "");
      execFileSync("ffmpeg", [
        "-loglevel", "error", "-y", "-i", f.file,
        "-vf", `drawbox=x=0:y=ih-34:w=iw:h=34:color=black@0.82:t=fill,drawtext=fontfile=${fontFile}:text='${escaped}':fontcolor=white:fontsize=15:x=14:y=ih-24`,
        stamped,
      ]);
      concatLines.push(`file '${stamped}'`);
      concatLines.push(`duration ${dur.toFixed(4)}`);
      videoClock += dur;
    }
    return segStartVideoSec;
  };

  const tStart = writeSeg(startFrames, null, "1x real time");
  const tWork = writeSeg(workFrames, workFrameDur, speedFactor > 1 ? `${speedFactor}x wait (real model)` : "1x real time");
  const tDone = writeSeg(doneFrames, null, "1x real time (Export stop)");
  if (doneFrames.length > 0) {
    concatLines.push(`file '${path.join(renderedDir, path.basename(doneFrames[doneFrames.length - 1].file))}'`);
  }

  const concatPath = path.join(tmp, "concat.txt");
  fs.writeFileSync(concatPath, concatLines.join("\n") + "\n");
  fs.mkdirSync(path.dirname(path.resolve(outMp4)), { recursive: true });
  execFileSync(
    "ffmpeg",
    [
      "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", concatPath,
      "-an",
      "-vf", "scale=in_range=pc:out_range=tv,format=yuv420p",
      "-color_range", "tv",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "24",
      "-movflags", "+faststart", "-crf", "22",
      "-metadata", `comment=${headSha}`,
      outMp4,
    ],
    { stdio: "inherit" },
  );
  console.log(
    `[start-page-proof] DONE: ${outMp4} | video=${videoClock.toFixed(1)}s | start=${tStart.toFixed(1)}s | make=${tWork.toFixed(1)}s | exportStop=${tDone.toFixed(1)}s | realWorkSec=${workSec}s | speed=${speedFactor}x`,
  );
} finally {
  try { ws?.close(); } catch {}
  try { process.kill(-browser.pid!, "SIGKILL"); } catch {}
  await server.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
EOF
node scripts/proof/pr.mjs inspect "$OUT_MP4"
