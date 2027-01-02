/**
 * File Description: Records a real end-to-end one-worker run in a fresh throwaway Studio on macOS: empty film -> script -> script/voice approval -> Film processing screen -> storyboard -> storyboard approval -> pictures, movement, check -> export, plus non-secret ACP session continuity evidence and a commit-stamped proof MP4.
 * Inputs and outputs: CLI flags (--agent, --model, --port, --out) -> proof.mp4 stamped with HEAD SHA and report.json with real work.json and ACP session IDs.
 * Used by: manual Mac proof recording for one-worker mode and seamless accepted-voice-to-ready flow.
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const idx = args.indexOf("--" + name);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
};

const AGENT = arg("agent", "agy");
const MODEL = arg("model", AGENT === "agy" ? "gemini-4-neon" : "opencode/crux-alpha-free");
const VOICE = arg("voice", "other-voice");
const PORT = Number(arg("port", "4193"));
const OUT_DIR = arg("out", "/tmp/aideos-one-worker-real-proof");
const STALL_MS = Number(arg("stall-sec", "240")) * 1000;
const MAX_TOTAL_MS = Number(arg("max-sec", "1200")) * 1000;
const REPO_DIR = process.cwd();

const VIDEOS_DIR = path.join(OUT_DIR, "videos");
const BIN_DIR = path.join(OUT_DIR, "bin");
const FRAMES_DIR = path.join(OUT_DIR, "frames");
const TRACE_FILE = path.join(OUT_DIR, "acp-trace.jsonl");
const FRAME_INDEX = path.join(OUT_DIR, "frames.jsonl");
const CHROME_DIR = path.join(OUT_DIR, "chrome-profile");

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(VIDEOS_DIR, { recursive: true });
fs.mkdirSync(BIN_DIR, { recursive: true });
fs.mkdirSync(FRAMES_DIR, { recursive: true });

function findBinary(name) {
  const candidates = [
    path.join(process.env.HOME || "", ".local/bin", name),
    path.join("/opt/homebrew/bin", name),
    path.join("/usr/local/bin", name),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return name;
}

// Transparent ACP passthrough logger: forwards every byte untouched to the real CLI
// while recording ONLY non-secret ACP session/tool/update metadata (never keys or tokens).
function installWrapper(name) {
  const realBin = findBinary(name);
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const traceFile = ${JSON.stringify(TRACE_FILE)};
const args = process.argv.slice(2);
const isAcp = args[0] === "acp";
const child = spawn(${JSON.stringify(realBin)}, args, { stdio: isAcp ? ["pipe", "pipe", "inherit"] : "inherit" });
if (!isAcp) {
  child.on("exit", (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
  return;
}
const log = (obj) => {
  try { fs.appendFileSync(traceFile, JSON.stringify({ ts: new Date().toISOString(), bin: ${JSON.stringify(name)}, ...obj }) + "\\n"); } catch {}
};
let thoughtLen = 0, msgLen = 0, lastChunkLog = 0;
function inspectLine(dir, line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  let obj;
  try { obj = JSON.parse(trimmed); } catch { return; }
  if (obj.method) {
    if (obj.method === "session/update") {
      const u = obj.params && obj.params.update;
      const kind = u && u.sessionUpdate;
      if (kind === "agent_thought_chunk") {
        thoughtLen += (u.content && u.content.text ? u.content.text.length : 0);
        if (Date.now() - lastChunkLog > 10000) { lastChunkLog = Date.now(); log({ dir, kind: "stream", thoughtLen, msgLen }); }
      } else if (kind === "agent_message_chunk") {
        msgLen += (u.content && u.content.text ? u.content.text.length : 0);
        if (Date.now() - lastChunkLog > 10000) { lastChunkLog = Date.now(); log({ dir, kind: "stream", thoughtLen, msgLen }); }
      } else if (kind === "tool_call" || kind === "tool_call_update") {
        log({ dir, kind, toolCallId: u.toolCallId, title: u.title || u.name || "", status: u.status || "" });
      }
      return;
    }
    const p = obj.params || {};
    log({
      dir,
      id: obj.id,
      method: obj.method,
      ...(p.sessionId ? { sessionId: p.sessionId } : {}),
      ...(p.configId ? { configId: p.configId, value: p.value } : {}),
      ...(p.modeId ? { modeId: p.modeId } : {}),
    });
  } else if (obj.id !== undefined) {
    const r = obj.result || {};
    log({
      dir,
      id: obj.id,
      ...(r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(r.stopReason ? { stopReason: r.stopReason } : {}),
      ...(obj.error ? { error: String(obj.error.message || obj.error).slice(0, 160) } : {}),
    });
  }
}
function tap(stream, dir, dest) {
  let buf = "";
  stream.on("data", (chunk) => {
    dest.write(chunk);
    buf += chunk.toString("utf8");
    const lines = buf.split("\\n");
    buf = lines.pop();
    for (const line of lines) inspectLine(dir, line);
  });
  stream.on("end", () => { if (buf) inspectLine(dir, buf); dest.end(); });
}
tap(process.stdin, "in", child.stdin);
tap(child.stdout, "out", process.stdout);
child.on("exit", (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
`;
  fs.writeFileSync(path.join(BIN_DIR, name), script, { mode: 0o755 });
}

installWrapper("opencode");
installWrapper("agy");

const t0 = Date.now();
const elapsed = () => ((Date.now() - t0) / 1000).toFixed(1);
const log = (msg) => console.log(`[+${elapsed()}s] ${msg}`);
const fmtClock = (sec) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const env = {
  ...process.env,
  PATH: `${BIN_DIR}:/opt/homebrew/bin:${process.env.HOME}/.bun/bin:${process.env.HOME}/.local/bin:${process.env.PATH}`,
  AIDEOS_VIDEOS_DIR: VIDEOS_DIR,
  AIDEOS_NARRATION_CLEANUP: process.env.AIDEOS_NARRATION_CLEANUP || "off",
};

log(`Starting fresh throwaway Studio on 127.0.0.1:${PORT} (agent=${AGENT}, model=${MODEL}, voice=${VOICE})`);
const viteLog = fs.openSync(path.join(OUT_DIR, "vite.log"), "w");
const server = spawn("./node_modules/.bin/vite", ["--port", String(PORT), "--strictPort", "--host", "127.0.0.1"], {
  cwd: path.join(REPO_DIR, "editor"),
  env,
  stdio: ["ignore", viteLog, viteLog],
});

let browser = null;
const cleanup = () => {
  try { browser?.kill(); } catch { /* ignore */ }
  try { server.kill(); } catch { /* ignore */ }
};
process.on("exit", cleanup);
process.on("SIGINT", () => { cleanup(); process.exit(130); });
process.on("SIGTERM", () => { cleanup(); process.exit(143); });

const baseUrl = `http://127.0.0.1:${PORT}`;
let serverReady = false;
for (let i = 0; i < 60; i++) {
  try {
    const res = await fetch(baseUrl + "/api/connections");
    if (res.ok) { serverReady = true; break; }
  } catch { /* retry */ }
  await wait(250);
}
if (!serverReady) throw new Error("Throwaway Studio did not start on port " + PORT);
log("Throwaway Studio is ready.");

const connRes = await fetch(baseUrl + "/api/connections").then((r) => r.json());
const conn = (connRes.connections || []).find((c) => c.id === AGENT);
log(`Connection ${AGENT}: state=${conn?.state}, enabled=${conn?.enabled}`);
if (!conn || conn.state !== "connected") {
  throw new Error(`Agent ${AGENT} is not connected in Studio (state=${conn?.state})`);
}

const filmId = "paper-airplane-physics";
const createRes = await fetch(baseUrl + "/api/projects/new", {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: baseUrl },
  body: JSON.stringify({
    id: filmId,
    title: "Paper Airplane Physics",
    script: "",
    autoCompile: false,
    vision: {
      channel: "none",
      voice: VOICE,
      feeling: "curious and amazed at everyday physics",
      audience: "general curious viewers",
      style: "clean warm paper editorial illustration",
      music: "none",
      shape: "20 seconds, wide",
      extra: "Keep it tight: 3 crisp scenes explaining lift, drag, and center of gravity.",
    },
  }),
});
const createBody = await createRes.json();
if (!createRes.ok) throw new Error("Failed to create film: " + JSON.stringify(createBody));
log(`Created empty film "${filmId}" via POST /api/projects/new`);

const seat = MODEL ? { agent: AGENT, model: MODEL } : { agent: AGENT };
fs.writeFileSync(
  path.join(VIDEOS_DIR, filmId, "team.json"),
  JSON.stringify(
    {
      team: { orchestrator: seat, script: seat, pictures: seat, flow: seat, review: seat },
      stops: { afterScript: true, beforeExport: true },
    },
    null,
    2,
  ),
);
log(`Pinned per-film team.json to single model in every seat: ${JSON.stringify(seat)}`);

const chromeBin = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
browser = spawn(
  chromeBin,
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-extensions",
    "--mute-audio",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${CHROME_DIR}`,
    "--remote-debugging-pipe",
    "--window-size=1280,720",
    `${baseUrl}/?film=${filmId}#cut`,
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
);

let cdpId = 0;
let sessionId;
let cdpBuf = "";
const pending = new Map();
browser.stdio[4].setEncoding("utf8").on("data", (data) => {
  const parts = (cdpBuf + data).split("\0");
  cdpBuf = parts.pop();
  for (const raw of parts) {
    if (!raw) continue;
    const msg = JSON.parse(raw);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  }
});
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    pending.set(++cdpId, (msg) => (msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)));
    browser.stdio[3].write(JSON.stringify({ id: cdpId, method, params, sessionId }) + "\0");
  });
}

let page;
for (let i = 0; i < 60 && !page; i++) {
  const { targetInfos } = await send("Target.getTargets");
  page = targetInfos.find((t) => t.type === "page" && t.url.includes(`127.0.0.1:${PORT}`));
  if (!page) await wait(150);
}
if (!page) throw new Error("Chrome page did not open");
({ sessionId } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true }));
await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

const js = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true })).result?.value;

const headSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
let frameNum = 0;
const framesMeta = [];
async function setStamp(text) {
  try {
    await js(`(() => {
      let el = document.getElementById("aideos-proof-stamp");
      if (!el) {
        el = document.createElement("div");
        el.id = "aideos-proof-stamp";
        Object.assign(el.style, {
          position: "fixed", left: "12px", bottom: "10px", zIndex: "2147483647",
          padding: "5px 10px", borderRadius: "6px", background: "rgba(18,18,22,0.84)",
          color: "#ffffff", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          fontSize: "14px", fontWeight: "700", letterSpacing: "0.02em", pointerEvents: "none",
        });
        document.body.appendChild(el);
      }
      el.textContent = ${JSON.stringify(text)};
    })()`);
  } catch { /* ignore transient navigation */ }
}

async function snap(phase, waiting = false) {
  try {
    const tNow = Number(elapsed());
    await setStamp(waiting ? `16x wait  |  real +${fmtClock(tNow)}  |  ${headSha.slice(0, 12)}` : `1x real  |  real +${fmtClock(tNow)}  |  ${headSha.slice(0, 12)}`);
    const { data } = await send("Page.captureScreenshot", { format: "jpeg", quality: 85 });
    const name = `f_${String(++frameNum).padStart(5, "0")}.jpg`;
    fs.writeFileSync(path.join(FRAMES_DIR, name), Buffer.from(data, "base64"));
    const meta = { file: name, tSec: tNow, phase, waiting };
    framesMeta.push(meta);
    fs.appendFileSync(FRAME_INDEX, JSON.stringify(meta) + "\n");
  } catch { /* ignore transient capture error */ }
}

async function hold(ms, phase, waiting = false, stepMs = 500) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await snap(phase, waiting);
    await wait(Math.min(stepMs, Math.max(80, end - Date.now())));
  }
}

async function clickButtonByText(text) {
  const clicked = await js(`(() => {
    const btns = [...document.querySelectorAll("button")];
    const b = btns.find((el) => el.offsetParent !== null && !el.disabled && el.innerText.trim() === ${JSON.stringify(text)});
    if (!b) return false;
    b.scrollIntoView({ block: "center" });
    b.click();
    return true;
  })()`);
  return Boolean(clicked);
}

for (let i = 0; i < 60; i++) {
  if (await js('document.body.innerText.includes("Paper Airplane Physics")')) break;
  await wait(250);
}
await hold(1500, "empty-film-ready", false);

const WISH = "Write a crisp 3-scene script explaining why a paper airplane glides instead of dropping straight down (lift, drag, center of gravity), then make the storyboard, visuals, movement, and check the finished film.";
const startWorkRes = await fetch(`${baseUrl}/api/films/${filmId}/work`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: baseUrl },
  body: JSON.stringify({ text: WISH }),
});
if (!startWorkRes.ok) throw new Error("Failed to start team work: " + (await startWorkRes.text()));
log("Started one-worker run from empty film via POST /api/films/:id/work.");
await hold(2000, "work-started", false);

const milestones = {
  agent: AGENT,
  model: MODEL,
  voice: VOICE,
  startedAt: new Date().toISOString(),
  stopsClicked: [],
  stalled: false,
  stallReason: null,
  quotaHit: false,
  finalState: null,
  finalElapsedSec: null,
};

let lastWorkDigest = "";
let lastTraceSize = 0;
let lastProgressAt = Date.now();
const startTime = Date.now();
let stopCount = 0;

while (Date.now() - startTime < MAX_TOTAL_MS) {
  const workResp = await fetch(`${baseUrl}/api/films/${filmId}/work`).then((r) => r.json()).catch(() => ({ work: [] }));
  const works = workResp.work || [];
  const lead = works[0];
  const traceSize = fs.existsSync(TRACE_FILE) ? fs.statSync(TRACE_FILE).size : 0;

  const digest = lead
    ? `${lead.state}|${lead.now || ""}|${lead.question || ""}|${lead.readyToExport || ""}|${lead.storyboard?.state || ""}|${lead.check?.state || ""}|${lead.checked || ""}`
    : "none";
  if (digest !== lastWorkDigest || traceSize !== lastTraceSize) {
    if (digest !== lastWorkDigest) log(`WORK: ${digest} (entries=${works.length}, solo=${lead?.solo})`);
    lastWorkDigest = digest;
    lastTraceSize = traceSize;
    lastProgressAt = Date.now();
  }

  await snap(lead?.now || lead?.state || "working", lead?.state === "working");

  if (!lead) {
    await wait(1000);
    continue;
  }

  if (lead.state === "waiting" && /allowance|quota|usage limit/i.test(lead.now || "")) {
    milestones.quotaHit = true;
    milestones.stallReason = lead.now;
    log(`QUOTA HIT: ${lead.now}`);
    await hold(2000, "quota-hit", false);
    break;
  }

  if (lead.state === "done" || lead.state === "failed" || lead.state === "stopped") {
    milestones.finalState = lead.state;
    milestones.finalElapsedSec = Number(elapsed());
    log(`FINAL WORK STATE: ${lead.state} (result=${(lead.result || "").slice(0, 180)})`);
    await hold(3500, `finished-${lead.state}`, false);
    break;
  }

  if (lead.state === "needs_you") {
    stopCount++;
    log(`OWNER STOP #${stopCount}: script=${Boolean(lead.script)} storyboard=${Boolean(lead.storyboard)} readyToExport=${Boolean(lead.readyToExport)} q="${(lead.question || "").slice(0, 120)}"`);
    await hold(2500, `stop-${stopCount}-waiting`, false);

    if (lead.script) {
      if (await clickButtonByText("Read the words")) {
        log("Clicked 'Read the words'");
        await hold(1800, "script-page-open", false);
        if (await clickButtonByText("Yes, go on")) {
          log("Clicked 'Yes, go on' on camera (building scenes + voice + resuming same session)");
          milestones.stopsClicked.push({ stop: "script-and-voice", atSec: Number(elapsed()) });
          // Wait while voiceover generates and page returns to Film processing screen
          for (let w = 0; w < 60; w++) {
            await snap("making-voice", true);
            const alertText = await js('document.querySelector(\'[data-testid="words-page"] [role="alert"]\')?.innerText?.trim() || ""').catch(() => "");
            if (alertText) {
              milestones.stalled = true;
              milestones.stallReason = `WordsPage error: ${alertText}`;
              log(`WORDS PAGE ERROR: ${alertText}`);
              break;
            }
            const cur = await fetch(`${baseUrl}/api/films/${filmId}/work`).then((r) => r.json()).catch(() => ({ work: [] }));
            if (cur.work?.[0]?.state !== "needs_you") break;
            await wait(1000);
          }
          if (milestones.stalled) break;
          await hold(2000, "after-voice-accepted", false);
        }
      } else if (await clickButtonByText("Go on")) {
        log("Clicked 'Go on' for script on camera");
        milestones.stopsClicked.push({ stop: "script", atSec: Number(elapsed()) });
        await hold(1500, "script-approved", false);
      }
    } else if (lead.storyboard) {
      if (!(await js('document.body.innerText.includes("Yes, make the film")'))) {
        if (await clickButtonByText("Open storyboard")) {
          log("Clicked 'Open storyboard'");
          await hold(2000, "storyboard-open", false);
        }
      }
      if (await clickButtonByText("Yes, make the film")) {
        log("Clicked 'Yes, make the film' on camera");
        milestones.stopsClicked.push({ stop: "storyboard", atSec: Number(elapsed()) });
        await hold(1800, "storyboard-approved", false);
      }
    } else if (lead.readyToExport) {
      log("At Before-Export stop ('Your film is ready' / 'Have a look'). Clicking 'Leave it like this' on camera.");
      await hold(3000, "before-export-stop", false);
      if (await clickButtonByText("Leave it like this")) {
        log("Clicked 'Leave it like this' on camera");
        milestones.stopsClicked.push({ stop: "before-export", atSec: Number(elapsed()) });
        await hold(2500, "wish-settled-done", false);
      }
    } else {
      log(`General question from worker: ${lead.question}`);
      await fetch(`${baseUrl}/api/films/${filmId}/work/${lead.id}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: baseUrl },
        body: JSON.stringify({ text: "You decide, go ahead and finish." }),
      });
      milestones.stopsClicked.push({ stop: "question", atSec: Number(elapsed()) });
      await hold(1000, "question-answered", false);
    }
    lastProgressAt = Date.now();
    continue;
  }

  if (Date.now() - lastProgressAt > STALL_MS) {
    milestones.stalled = true;
    milestones.stallReason = `No work state or ACP wire activity for ${Math.round(STALL_MS / 1000)}s while in "${lead.now || lead.state}"`;
    log(`STALL DETECTED: ${milestones.stallReason}`);
    await hold(1500, "stalled", false);
    break;
  }

  await wait(2500);
}

// Export the finished film if it completed
let exportedMp4 = null;
let exportError = null;
if (milestones.finalState === "done") {
  log("Triggering real export via POST /api/export...");
  await clickButtonByText("Watch").catch(() => false);
  await hold(2000, "watching-editor", false);
  const expStart = await fetch(`${baseUrl}/api/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({ filmId, format: "long", force: true }),
  }).then(async (r) => ({ ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) }));
  log(`POST /api/export -> ${expStart.status}: ${JSON.stringify(expStart.body).slice(0, 220)}`);
  if (expStart.ok) {
    const expDeadline = Date.now() + 240_000;
    while (Date.now() < expDeadline) {
      await wait(2500);
      await snap("exporting", true);
      const st = await fetch(`${baseUrl}/api/export/status`).then((r) => r.json()).catch(() => ({}));
      const job = st.job || st;
      if (job?.status === "done" || job?.state === "done") {
        exportedMp4 = job.outputPath || job.outPath || job.file || null;
        log(`EXPORT DONE: ${exportedMp4 || JSON.stringify(job).slice(0, 200)}`);
        break;
      }
      if (job?.status === "failed" || job?.state === "failed" || job?.status === "error") {
        exportError = job.error || JSON.stringify(job).slice(0, 200);
        log(`EXPORT FAILED: ${exportError}`);
        break;
      }
    }
  } else {
    exportError = JSON.stringify(expStart.body).slice(0, 220);
  }
  if (!exportedMp4) {
    for (const d of [path.join(VIDEOS_DIR, filmId, "out"), path.join(VIDEOS_DIR, filmId)]) {
      if (!fs.existsSync(d)) continue;
      const found = fs.readdirSync(d).find((f) => f.endsWith(".mp4"));
      if (found) { exportedMp4 = path.join(d, found); break; }
    }
  }
  await hold(2000, "after-export", false);
}

// Collect real evidence from work.json, storyboard.json, and acp-trace.jsonl
const workJsonPath = path.join(VIDEOS_DIR, filmId, "work.json");
const savedWork = fs.existsSync(workJsonPath) ? JSON.parse(fs.readFileSync(workJsonPath, "utf8")) : [];
const sbPath = path.join(VIDEOS_DIR, filmId, "storyboard", "long", "storyboard.json");
const savedSb = fs.existsSync(sbPath) ? JSON.parse(fs.readFileSync(sbPath, "utf8")) : null;
const screenText = await js("document.body.innerText").catch(() => "");

const traceLines = fs.existsSync(TRACE_FILE)
  ? fs.readFileSync(TRACE_FILE, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
  : [];
// Separate worker session events from startup probe sessions (worker sessions are the ones that receive session/prompt)
const promptSessionIds = [...new Set(traceLines.filter((e) => e.bin === AGENT && e.method === "session/prompt" && e.sessionId).map((e) => e.sessionId))];
const workerSessionTurns = traceLines.filter(
  (e) => e.bin === AGENT && (e.method === "session/new" || e.method === "session/resume" || e.method === "session/prompt") && (!e.sessionId || promptSessionIds.includes(e.sessionId)),
);

const proofMp4 = path.join(OUT_DIR, "proof.mp4");

// Build a continuous 10-55s commit-stamped H.264 proof video (no ffmpeg drawtext required; badges are stamped in-frame).
if (framesMeta.length >= 6) {
  const concatLines = [];
  const totalNonWait = framesMeta.filter((f) => !f.waiting).length;
  const totalWait = framesMeta.filter((f) => f.waiting).length;
  // Target ~38s for the Studio run (leaving room to append 6s of the real exported film)
  const nonWaitDur = Math.min(0.45, Math.max(0.22, 22 / Math.max(1, totalNonWait)));
  const waitDur = Math.min(0.16, Math.max(0.05, 15 / Math.max(1, totalWait)));

  const listPath = path.join(OUT_DIR, "concat.txt");
  for (let i = 0; i < framesMeta.length; i++) {
    const f = framesMeta[i];
    const dur = f.waiting ? waitDur : nonWaitDur;
    const src = path.join(FRAMES_DIR, f.file);
    concatLines.push(`file '${src}'`, `duration ${dur.toFixed(3)}`);
  }
  concatLines.push(`file '${path.join(FRAMES_DIR, framesMeta[framesMeta.length - 1].file)}'`);
  fs.writeFileSync(listPath, concatLines.join("\n") + "\n");

  const rawVideo = path.join(OUT_DIR, "studio-run.mp4");
  execFileSync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "concat", "-safe", "0", "-i", listPath,
    "-vf", "scale=1280:720,format=yuv420p",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-r", "24",
    "-an", rawVideo,
  ]);

  if (exportedMp4 && fs.existsSync(exportedMp4)) {
    const tailClip = path.join(OUT_DIR, "exported-tail.mp4");
    execFileSync("ffmpeg", [
      "-y", "-v", "error", "-i", exportedMp4, "-t", "6",
      "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,format=yuv420p",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-r", "24",
      "-an", tailClip,
    ]);
    const joinList = path.join(OUT_DIR, "join.txt");
    fs.writeFileSync(joinList, `file '${rawVideo}'\nfile '${tailClip}'\n`);
    execFileSync("ffmpeg", [
      "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", joinList,
      "-c", "copy", "-movflags", "+faststart", "-metadata", `comment=${headSha}`, proofMp4,
    ]);
    fs.rmSync(tailClip, { force: true });
    fs.rmSync(rawVideo, { force: true });
  } else {
    execFileSync("ffmpeg", [
      "-y", "-v", "error", "-i", rawVideo,
      "-c", "copy", "-movflags", "+faststart", "-metadata", `comment=${headSha}`, proofMp4,
    ]);
    fs.rmSync(rawVideo, { force: true });
  }
  // Free disk immediately: remove raw frames and chrome profile once MP4 is encoded
  fs.rmSync(FRAMES_DIR, { recursive: true, force: true });
  fs.rmSync(CHROME_DIR, { recursive: true, force: true });
}

const report = {
  ...milestones,
  headSha,
  proofMp4: fs.existsSync(proofMp4) ? proofMp4 : null,
  workEntriesCount: savedWork.length,
  givenJobsCount: savedWork.filter((w) => Boolean(w.by)).length,
  workSummary: savedWork.map((w) => ({
    id: w.id,
    job: w.job,
    solo: w.solo,
    seat: w.seat,
    state: w.state,
    startedAt: w.startedAt,
    endedAt: w.endedAt,
    readyToExport: w.readyToExport,
    checked: w.checked,
    check: w.check,
    result: w.result,
  })),
  storyboardFramesCount: savedSb?.frames?.length ?? 0,
  storyboardState: savedSb?.state ?? null,
  exportedMp4,
  exportError,
  workerPromptSessionIds: promptSessionIds,
  workerSessionTurns,
  totalFramesCaptured: frameNum,
  filmPageContainsChecked: screenText.includes("Checked"),
  filmPageContainsNotCheckedYet: screenText.includes("Not checked yet"),
};

fs.writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2));
console.log("=== REAL PROOF REPORT ===");
console.log(JSON.stringify({
  agent: report.agent,
  model: report.model,
  voice: report.voice,
  headSha: report.headSha,
  proofMp4: report.proofMp4,
  finalState: report.finalState,
  finalElapsedSec: report.finalElapsedSec,
  stalled: report.stalled,
  quotaHit: report.quotaHit,
  stallReason: report.stallReason,
  stopsClicked: report.stopsClicked,
  workEntriesCount: report.workEntriesCount,
  givenJobsCount: report.givenJobsCount,
  workerPromptSessionIds: report.workerPromptSessionIds,
  storyboardFramesCount: report.storyboardFramesCount,
  storyboardState: report.storyboardState,
  exportedMp4: report.exportedMp4,
  exportError: report.exportError,
  totalFramesCaptured: report.totalFramesCaptured,
}, null, 2));

cleanup();
