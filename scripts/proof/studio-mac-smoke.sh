#!/usr/bin/env bash
# File Description: Short honest Studio walkthrough on macOS verifying the 48 px bottom strip (no overlap with chat box or timeline) and marked wait-only speed-up (proof-wait start/end).
# Stand-in: none
# Inputs and outputs: Isolated hello-scene copy in AIDEOS_VIDEOS_DIR -> 1280x768 Studio recording with 1x real-speed actions and one marked 4x wait segment.
# Used by: scripts/proof/record-mac.mjs verification on fm/honest-proof.
set -euo pipefail

PORT="${PROOF_STUDIO_PORT:-4182}"
CDP_PORT="${PROOF_CDP_PORT:-9222}"
CHROME_BIN="${PROOF_CHROME_BIN:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')}"
CHROME_PROFILE="$RUNNER_TEMP/smoke-chrome"
SERVER_LOG="$RUNNER_TEMP/smoke-vite.log"
SERVER_PID=""
CHROME_PID=""

cleanup() {
  if [[ -n "$CHROME_PID" ]]; then
    kill "$CHROME_PID" 2>/dev/null || true
    pkill -P "$CHROME_PID" 2>/dev/null || true
  fi
  if [[ -n "$SERVER_PID" ]]; then
    pkill -P "$SERVER_PID" 2>/dev/null || true
    kill "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

mkdir -p "$CHROME_PROFILE"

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
  "http://127.0.0.1:$PORT/?film=hello-scene#cut" \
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
const port = process.env.PORT;
const cdpPort = process.env.CDP_PORT;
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
          }, 10000);
          pending.set(id, {
            resolve: (v) => { clearTimeout(timer); resolve(v); },
            reject: (e) => { clearTimeout(timer); reject(e); },
          });
          ws.send(JSON.stringify({ id, method, params }));
        });
        const evalJs = async (expression) => {
          const r = await send("Runtime.evaluate", { expression, returnByValue: true });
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
      if (await evalJs(`Boolean(document.querySelector('[data-testid="film-chat"]'))`).catch(() => false)) break;
      await wait(150);
    }
    // 1x real speed (~4s): shows Hello Scene with bottom-left chat box, model button & timeline uncovered above the 48px strip.
    await evalJs(`document.querySelector('button[aria-label*="Play" i], button[title*="Play" i]')?.click()`);
    await wait(4000);

    // Marked wait stretch: 8s real time plays at 4x (~2s video) with yellow "Speed: 4x (waiting)" badge in the bottom strip.
    proofWait("start", "4");
    await wait(8000);
    proofWait("end");

    // Back to 1x real speed (~4s): speed badge disappears immediately, opens Script tab cleanly.
    await evalJs(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Script')?.click()`);
    await wait(4000);

    // Verify no email address leaks onto the page under --keep-home.
    const emailLeak = await evalJs(`/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i.test(document.body?.innerText || '')`);
    if (emailLeak) throw new Error("Account email address appeared on the recorded Studio page.");
  } finally {
    ws.close();
  }
})();
NODE
