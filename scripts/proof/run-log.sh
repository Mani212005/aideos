#!/usr/bin/env bash
# File Description: Real-model walkthrough for the lasting per-film run log and `aideos runs <film>` timing command: types a real request in Studio's chat box to a real connected model, lets it run aideos_edit_context and write videos/log-demo/runs/run-log.jsonl, then runs `aideos runs log-demo` on that real log and shows the exact terminal output on screen.
# Stand-in: none
# Inputs and outputs: Isolated hello-scene copy in AIDEOS_VIDEOS_DIR + real connected model -> Studio run + real `aideos runs log-demo` timing table visible in the recorded Chrome tab.
# Used by: scripts/proof/record-mac.mjs on PR #1167.
set -euo pipefail

PORT="${PROOF_STUDIO_PORT:-4184}"
CDP_PORT="${PROOF_CDP_PORT:-9222}"
CHROME_BIN="${PROOF_CHROME_BIN:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')}"
WORK_TMP="${RUNNER_TEMP:-$(mktemp -d "${TMPDIR:-/tmp}/aideos-proof-log.XXXXXX")}"
CHROME_PROFILE="$WORK_TMP/run-log-chrome"
SERVER_LOG="$WORK_TMP/run-log-vite.log"
SERVER_PID=""
CHROME_PID=""

cleanup() {
  [[ -n "$CHROME_PID" ]] && kill "$CHROME_PID" 2>/dev/null || true
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT

mkdir -p "$CHROME_PROFILE"

cp -R "$AIDEOS_VIDEOS_DIR/hello-scene" "$AIDEOS_VIDEOS_DIR/log-demo"

bun -e '
import fs from "node:fs";
import path from "node:path";

const dir = process.env.AIDEOS_VIDEOS_DIR!;
const file = path.join(dir, "log-demo", "film.json");
const film = JSON.parse(fs.readFileSync(file, "utf8"));
film.id = "log-demo";
film.title = "Run Log Check";
fs.writeFileSync(file, JSON.stringify(film, null, 2));
'

(
  cd editor
  ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1
) >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 80); do
  if curl -sf "http://127.0.0.1:$PORT/api/films" >/dev/null 2>&1; then
    break
  fi
  sleep 0.15
done

# Pick the first real connected maker already signed in on this machine (prefer Claude/Codex/Gemini over rate-limited free pools).
PORT="$PORT" node <<'PICK'
const port = process.env.PORT;
const headers = { "Content-Type": "application/json", Origin: `http://127.0.0.1:${port}`, "X-Aideos-Studio": "1" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  for (let i = 0; i < 40; i++) {
    const res = await fetch(`http://127.0.0.1:${port}/api/connections`);
    const { connections } = await res.json();
    const ready = ["claude", "codex", "agy", "opencode"]
      .map((id) => connections.find((c) => c.id === id))
      .find((c) => c && c.state === "connected");
    if (ready) {
      await fetch(`http://127.0.0.1:${port}/api/connections/${ready.id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ enabled: true }),
      });
      console.log("Using connected real maker:", ready.id);
      return;
    }
    await sleep(300);
  }
  console.log("Proceeding with default Studio maker state.");
})();
PICK

# Always keep Chrome headless, muted, and using mock keychain (never disturb the owner's screen or keychain).
"$CHROME_BIN" \
  --headless=new \
  --test-type \
  --remote-debugging-port="$CDP_PORT" \
  --no-sandbox \
  --disable-gpu \
  --disable-dev-shm-usage \
  --disable-extensions \
  --disable-background-networking \
  --mute-audio \
  --use-mock-keychain \
  --password-store=basic \
  --no-first-run \
  --no-default-browser-check \
  --user-data-dir="$CHROME_PROFILE" \
  --window-position=0,0 \
  --window-size=1280,720 \
  "http://127.0.0.1:$PORT/?film=log-demo#cut" \
  >/dev/null 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 60); do
  targets=$(curl -sf "http://127.0.0.1:$CDP_PORT/json/list" 2>/dev/null || true)
  if [[ "$targets" == *"webSocketDebuggerUrl"* ]]; then
    break
  fi
  sleep 0.15
done

PORT="$PORT" CDP_PORT="$CDP_PORT" node <<'NODE'
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const cdpPort = process.env.CDP_PORT;
const videosDir = process.env.AIDEOS_VIDEOS_DIR;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const proofWait = (...args) => {
  if (process.env.PROOF_WAIT_FILE) execFileSync("proof-wait", args, { stdio: "inherit" });
};

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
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
        const send = (method, params = {}) => new Promise((resolve, reject) => {
          const id = ++seq;
          const timer = setTimeout(() => {
            if (pending.delete(id)) reject(new Error(`CDP ${method} timed out`));
          }, 15000);
          pending.set(id, {
            resolve: (v) => { clearTimeout(timer); resolve(v); },
            reject: (e) => { clearTimeout(timer); reject(e); },
          });
          ws.send(JSON.stringify({ id, method, params }));
        });
        const evalJs = async (expression) => {
          const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "JS error");
          return r.result ? r.result.value : undefined;
        };
        return { ws, send, evalJs };
      }
    } catch { /* wait */ }
    await wait(120);
  }
  throw new Error("CDP page did not appear");
}

(async () => {
  const { ws, send, evalJs } = await connect();
  try {
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    for (let i = 0; i < 60; i++) {
      if (await evalJs(`Boolean(document.querySelector('[data-testid="chat-field"]'))`).catch(() => false)) break;
      await wait(150);
    }
    await wait(900);

    // 1. Type a real request in Studio's chat box and click Send so the real model runs aideos_edit_context and writes run-log.jsonl.
    const prompt = 'Call aideos_edit_context with { slug: "log-demo" } and reply in one short sentence with the scene count.';
    await evalJs(`document.querySelector('[data-testid="chat-field"]')?.focus()`);
    for (let i = 0; i < prompt.length; i += 10) {
      await send("Input.insertText", { text: prompt.slice(i, i + 10) });
      await wait(30);
    }
    for (let i = 0; i < 30; i++) {
      const enabled = await evalJs(`(() => {
        const b = document.querySelector('form button[type="submit"]');
        return Boolean(b && !b.disabled);
      })()`).catch(() => false);
      if (enabled) break;
      await wait(150);
    }
    await wait(300);
    await evalJs(`document.querySelector('form button[type="submit"]')?.click()`);

    // Wait for the real model to finish and write run_end to videos/log-demo/runs/run-log.jsonl.
    const logPath = path.join(videosDir, "log-demo", "runs", "run-log.jsonl");
    let waitMarked = false;
    const started = Date.now();
    const deadline = started + 120000;
    while (Date.now() < deadline) {
      const logContent = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
      if (logContent.includes('"type":"run_end"')) break;
      if (!waitMarked && Date.now() - started > 4500) {
        proofWait("start", "4");
        waitMarked = true;
      }
      await wait(250);
    }
    if (waitMarked) proofWait("end");
    if (!fs.existsSync(logPath)) throw new Error("Expected real run-log.jsonl at " + logPath);
    await wait(2200);

    // 2. Run the real `aideos runs log-demo` CLI commands against the real generated run-log.jsonl.
    const runTable = execFileSync(
      process.execPath,
      ["scripts/run.mjs", "backend/cli.ts", "runs", "log-demo"],
      { env: process.env, encoding: "utf8" },
    );
    const runJson = execFileSync(
      process.execPath,
      ["scripts/run.mjs", "backend/cli.ts", "runs", "log-demo", "--json"],
      { env: process.env, encoding: "utf8" },
    );
    const rawLines = fs.readFileSync(logPath, "utf8").trim().split("\n");
    const jsonExcerpt = runJson.split("\n").slice(0, 22).join("\n");

    // Verify no email leaks before showing the output.
    const combined = runTable + "\n" + jsonExcerpt;
    if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(combined)) {
      throw new Error("Email address found in CLI output.");
    }

    // Display the exact real CLI output right on screen inside the recorded viewport so every timing figure is readable.
    await evalJs(`(() => {
      const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const panel = document.createElement("div");
      panel.id = "__run_log_terminal";
      panel.style.cssText = "position:fixed;inset:24px;z-index:2147483640;background:#141312;color:#f3efe9;border:1px solid #3a3530;border-radius:12px;padding:20px 24px;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;overflow:auto;box-shadow:0 20px 50px rgba(0,0,0,0.55);";
      panel.innerHTML =
        '<div style="color:#a89f94;margin-bottom:10px;font-weight:600;">Real CLI output on videos/log-demo/runs/run-log.jsonl (' + ${rawLines.length} + ' JSONL lines written by real model run)</div>' +
        '<div style="color:#8cd49c;margin-bottom:4px;">$ aideos runs log-demo</div>' +
        '<pre style="margin:0 0 16px 0;white-space:pre-wrap;color:#f7f4ef;">' + esc(${JSON.stringify(runTable.trim())}) + '</pre>' +
        '<div style="color:#8cd49c;margin-bottom:4px;">$ aideos runs log-demo --json (top lines)</div>' +
        '<pre style="margin:0;white-space:pre-wrap;color:#d6cfc5;">' + esc(${JSON.stringify(jsonExcerpt)}) + '</pre>';
      document.body.appendChild(panel);
    })()`);
    await wait(5500);
  } finally {
    ws.close();
  }
})();
NODE
