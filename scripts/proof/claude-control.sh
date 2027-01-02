#!/usr/bin/env bash
# File Description: Real Claude Code (`claude -p`) end-to-end walkthrough of "Use AIDeos from Claude": opens Settings, copies the setup line, verifies Mac-local 401/403 security gates, runs real `claude -p` against the isolated test Studio MCP endpoint to create and inspect a film, sees live `Connected (claude-code)` status, and opens the created film in Studio.
# Stand-in: none
# Inputs and outputs: Isolated test Studio on a dedicated port + real `claude -p` via --mcp-config -> 1280x768 continuous Mac proof recording.
# Used by: scripts/proof/record-mac.mjs for PR #1160 real-Claude proof.
set -euo pipefail

PORT="${PROOF_STUDIO_PORT:-4179}"
CDP_PORT="${PROOF_CDP_PORT:-9222}"
CHROME_BIN="${PROOF_CHROME_BIN:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')}"
CHROME_PROFILE="$RUNNER_TEMP/claude-chrome"
SERVER_LOG="$RUNNER_TEMP/claude-vite.log"
SERVER_PID=""
CHROME_PID=""

cleanup() {
  if [[ -n "$CHROME_PID" ]]; then
    pkill -P "$CHROME_PID" 2>/dev/null || true
    kill "$CHROME_PID" 2>/dev/null || true
  fi
  if [[ -n "$SERVER_PID" ]]; then
    pkill -P "$SERVER_PID" 2>/dev/null || true
    kill "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

mkdir -p "$CHROME_PROFILE" "$AIDEOS_SETTINGS_DIR"

(
  cd editor
  ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1
) >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 80); do
  if curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.15
done

HEADLESS_FLAGS=()
if [[ "${PROOF_MAC:-0}" == "1" ]]; then
  HEADLESS_FLAGS=(--headless=new)
fi

"$CHROME_BIN" \
  "${HEADLESS_FLAGS[@]}" \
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
  "http://127.0.0.1:$PORT/#films" \
  >/dev/null 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 60); do
  targets=$(curl -sf "http://127.0.0.1:$CDP_PORT/json/list" 2>/dev/null || true)
  if [[ "$targets" == *"webSocketDebuggerUrl"* ]]; then
    break
  fi
  sleep 0.15
done

PORT="$PORT" CDP_PORT="$CDP_PORT" node --input-type=module <<'NODE'
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const port = process.env.PORT;
const cdpPort = process.env.CDP_PORT;
const runnerTemp = process.env.RUNNER_TEMP;
const settingsDir = process.env.AIDEOS_SETTINGS_DIR;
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
            if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else resolve(msg.result);
          }
        });
        const send = (method, params = {}) =>
          new Promise((resolve, reject) => {
            const id = ++seq;
            pending.set(id, { resolve, reject });
            ws.send(JSON.stringify({ id, method, params }));
          });
        const js = async (expression) => {
          const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "JS evaluation failed");
          return r.result ? r.result.value : undefined;
        };
        return { ws, send, js };
      }
    } catch {
      // Wait for Chrome CDP socket.
    }
    await wait(120);
  }
  throw new Error("Chrome CDP page did not appear");
}

const { ws, send, js } = await connect();
try {
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

  async function until(expression, timeoutMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await js(expression).catch(() => false)) return;
      await wait(150);
    }
    throw new Error(`${expression} missing on ${await js("document.body?.innerText || ''").catch(() => "")}`);
  }

  const button = (name) =>
    `[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent.trim()) === ${JSON.stringify(name)} && !b.disabled)`;

  async function click(target) {
    await until(`Boolean(${target})`);
    await js(`${target}.scrollIntoView({block:"center"})`);
    await wait(300);
    const pos = await js(`(() => { const b = ${target}.getBoundingClientRect(); return { x:b.x+b.width/2, y:b.y+b.height/2 }; })()`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, ...pos, button: "left", clickCount: 1 });
    }
    await wait(450);
  }

  // 1. Open Settings -> "Use AIDeos from Claude" and copy the setup command.
  await until("!!document.querySelector('[aria-label=Settings]')");
  await wait(900);
  if (await js(`Boolean(${button("Later")})`)) await click(button("Later"));
  await click(button("Settings"));
  await until("!!document.querySelector('[data-testid=claude-control-section]')");
  await js("document.querySelector('[data-testid=claude-control-section]').scrollIntoView({block:'center'})");
  await wait(1400);
  await click("document.querySelector('[data-testid=claude-control-copy]')");
  await wait(1100);

  // 2. Verify Mac-local security gates (no secret over HTTP, 401 without key, 403 with browser Origin).
  const statusRes = await fetch(`http://127.0.0.1:${port}/api/mcp/studio/status`, { headers: { "Sec-Fetch-Site": "same-origin" } });
  const status = await statusRes.json();
  const secret = fs.readFileSync(path.join(settingsDir, "studio-mcp-key"), "utf8").trim();
  if (JSON.stringify(status).includes(secret)) throw new Error("Status endpoint leaked the raw secret over HTTP");
  const mcpPost = (payload, extra = {}) =>
    fetch(`http://127.0.0.1:${port}/api/mcp/studio`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...extra },
      body: JSON.stringify(payload),
    });
  const unauth = await mcpPost({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  if (unauth.status !== 401) throw new Error(`Expected 401 without key, got ${unauth.status}`);
  const browserBlocked = await mcpPost(
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    { Authorization: `Bearer ${secret}`, Origin: `http://127.0.0.1:${port}` },
  );
  if (browserBlocked.status !== 403) throw new Error(`Expected 403 for browser origin, got ${browserBlocked.status}`);

  // 3. Connect REAL `claude -p` to the isolated test Studio MCP endpoint and create a film.
  const mcpConfigPath = path.join(runnerTemp, "claude-mcp.json");
  fs.writeFileSync(
    mcpConfigPath,
    JSON.stringify({
      mcpServers: {
        aideos: {
          type: "http",
          url: `http://127.0.0.1:${port}/api/mcp/studio`,
          headers: { Authorization: `Bearer ${secret}` },
        },
      },
    }),
    { mode: 0o600 },
  );

  const prompt = [
    "You are connected to a test AIDeos Studio via the aideos MCP server.",
    '1. Call aideos_start_film with slug "ocean-currents-proof", title "Ocean Currents",',
    '   script "Warm water flows north on the surface.\\n\\nCold salty water sinks near the poles and returns along the floor.",',
    '   channel "none", voice "no-voice", shape "30 seconds, wide 16:9", and startTeam false.',
    '2. Then call aideos_film_status with slug "ocean-currents-proof".',
    "3. Reply in one short sentence with the created film slug and what waits for the owner in Studio.",
  ].join("\n");

  proofWait("start", "4");
  const claudeResult = await new Promise((resolve, reject) => {
    const child = spawn(
      "claude",
      [
        "-p",
        prompt,
        "--mcp-config", mcpConfigPath,
        "--strict-mcp-config",
        "--permission-mode", "bypassPermissions",
        "--allowedTools", "mcp__aideos__*",
        "--no-session-persistence",
        "--model", "haiku",
      ],
      { cwd: runnerTemp, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += String(d); });
    child.stderr.on("data", (d) => { err += String(d); });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve({ out: out.trim(), err: err.trim() });
      else reject(new Error(`claude -p exited with code ${code}: ${err || out}`));
    });
  });
  console.log("Real claude -p reply:", claudeResult.out);

  // Wait for Settings to display live Connected (claude-code) from the real Claude Code process.
  await until('document.querySelector("[data-testid=claude-control-status]")?.textContent?.includes("Connected (claude-code)")', 15000);
  proofWait("end");
  await wait(2400);

  // 4. Return to Films, verify "Ocean Currents" created by real claude -p, and open its Script tab.
  await click(button("Back to films"));
  await until('document.body.innerText.includes("Ocean Currents")', 15000);
  await wait(2000);
  await click(`document.querySelector('[data-film="ocean-currents-proof"]')`);
  await until('location.search.includes("ocean-currents-proof")', 15000);
  await wait(1200);
  await click(button("Script"));
  await until('document.body.innerText.includes("Warm water flows north")', 15000);
  await wait(2600);

  // Verify no owner email leaks onto the recorded page under --keep-home.
  const emailLeak = await js(`/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i.test(document.body?.innerText || '')`);
  if (emailLeak) throw new Error("Account email address appeared on the recorded Studio page.");
} finally {
  ws.close();
}
NODE
