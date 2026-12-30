#!/usr/bin/env bash
# File Description: Show all four front-page AI Studio arrow links, their hover motion, and clicking into the Studio.
# Inputs and outputs: Local Studio on a dedicated port in Chrome -> continuous video proof for the PR.
# Used by: record-proof.yml via gh workflow run.
set -euo pipefail

PORT=4173
CDP_PORT=9222
PROFILE=$(mktemp -d "${RUNNER_TEMP:-/tmp}/front-proof-chrome.XXXXXX")
VITE_LOG="${RUNNER_TEMP:-/tmp}/front-proof-vite.log"

cleanup() {
  kill "${CHROME_PID:-}" "${VITE_PID:-}" 2>/dev/null || true
  wait "${CHROME_PID:-}" "${VITE_PID:-}" 2>/dev/null || true
  rm -rf "$PROFILE" 2>/dev/null || true
}
trap cleanup EXIT

CHROME=""
for bin in "${AIDEOS_CHROME_PATH:-}" /usr/bin/google-chrome /usr/bin/chromium /usr/bin/chromium-browser; do
  if [[ -n "$bin" && -x "$bin" ]]; then
    CHROME="$bin"
    break
  fi
done
[[ -n "$CHROME" ]] || { echo "No Chrome binary found" >&2; exit 1; }

node editor/node_modules/vite/bin/vite.js editor --host 127.0.0.1 --port "$PORT" --strictPort >"$VITE_LOG" 2>&1 &
VITE_PID=$!

xdotool type --delay 18 -- 'echo "Request: rename Explore more to AI Studio with arrow, open Studio"'
xdotool key Return

for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:$PORT/" >/dev/null 2>&1; then
    break
  fi
  sleep 0.25
done

"$CHROME" \
  --no-sandbox \
  --disable-gpu \
  --disable-dev-shm-usage \
  --no-first-run \
  --no-default-browser-check \
  --disable-extensions \
  --mute-audio \
  --password-store=basic \
  --window-position=0,0 \
  --window-size=1280,720 \
  --remote-debugging-port="$CDP_PORT" \
  --user-data-dir="$PROFILE" \
  "http://127.0.0.1:$PORT/" >/dev/null 2>&1 &
CHROME_PID=$!

node --input-type=module - "$CDP_PORT" <<'EOF'
import { execFileSync } from "node:child_process";

const port = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let wsUrl = "";
for (let i = 0; i < 80; i++) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (res.ok) {
      const list = await res.json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    }
  } catch {
    // Chrome debugger not ready yet.
  }
  await sleep(200);
}
if (!wsUrl) throw new Error("Chrome DevTools target did not appear");

const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = reject;
});

let nextId = 1;
const pending = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(String(event.data));
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg.result ?? {});
    pending.delete(msg.id);
  }
};

const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  return r.result?.value;
};

const waitFor = async (expression, label, timeoutMs = 15000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await evaluate(expression)) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const screenCenter = async (selector) => {
  const pt = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const topChrome = Math.max(0, window.outerHeight - window.innerHeight);
    return {
      x: Math.round(window.screenX + r.left + r.width / 2),
      y: Math.round(window.screenY + topChrome + r.top + r.height / 2),
      vx: Math.round(r.left + r.width / 2),
      vy: Math.round(r.top + r.height / 2),
    };
  })()`);
  if (!pt) throw new Error(`Missing element ${selector}`);
  return pt;
};

const hover = async (selector, dwellMs = 1400) => {
  const pt = await screenCenter(selector);
  try {
    execFileSync("xdotool", ["mousemove", "--sync", String(pt.x), String(pt.y)], { stdio: "ignore" });
  } catch {
    // Fall back to CDP mouse move if X11 focus differs.
  }
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.vx, y: pt.vy });
  await sleep(dwellMs);
  return pt;
};

await waitFor(`location.pathname === "/front/" && document.querySelector('a.open')?.textContent?.trim() === "AI Studio"`, "front page");
try {
  const wid = execFileSync("xdotool", ["search", "--onlyvisible", "--class", "chrome"], { encoding: "utf8" })
    .trim()
    .split("\n")
    .filter(Boolean)
    .pop();
  if (wid) execFileSync("xdotool", ["windowmove", wid, "0", "0", "windowsize", wid, "1280", "720", "windowactivate", wid], { stdio: "ignore" });
} catch {
  // Window is already visible at 0,0.
}

// 1. Show header AI Studio pill and hover its arrow.
await sleep(1600);
await hover("header a.open", 1800);

// 2. Scroll to "Take it home" and hover its AI Studio pill.
await evaluate(`document.querySelector("#get").scrollIntoView({ behavior: "smooth", block: "center" })`);
await sleep(1500);
await hover("#get a.go:not(.alt)", 1800);

// 3. Scroll to "Good night" and footer, hover both AI Studio links.
await evaluate(`document.querySelector("#night").scrollIntoView({ behavior: "smooth", block: "end" })`);
await sleep(1500);
await hover("#night .say a.go", 1600);
await hover("footer a[href*='#films']", 1600);

// 4. Click the footer AI Studio link to arrive in the real local Studio (#films).
const target = await screenCenter("footer a[href*='#films']");
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: target.vx, y: target.vy, button: "left", clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: target.vx, y: target.vy, button: "left", clickCount: 1 });
await waitFor(`location.pathname === "/" && location.hash === "#films" && !!document.querySelector('[data-testid="films-home"]')`, "Studio Films view");
await sleep(3000);

ws.close();
EOF
