#!/usr/bin/env bash
# File Description: Record the live work view and unified plain errors in an isolated local Studio: types a real request in the chat box to a real free OpenCode model (no account) under "All jobs", shows live thinking, a real failed MCP command (red X) with inline Command/Answer inspection, a real succeeding command (green tick), a real Stop, and a prepared failed run showing matching plain guidance on both chat (one Go on button) and storyboard (Try again) with Show details.
# Inputs and outputs: Optional output MP4 path (default out/proof-live-view.mp4) -> commit-stamped 10-60s H.264 yuv420p MP4 recorded at 1x real speed from the Studio viewport only.
# Used by: PR #1165 proof recording (Mac or Linux).
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
HEAD_SHA="$(git rev-parse HEAD)"
OUT_MP4="${1:-$ROOT/out/proof-live-view.mp4}"
mkdir -p "$(dirname "$OUT_MP4")"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/aideos-proof-live.XXXXXX")"
server=""
cleanup() {
  if [ -n "$server" ]; then
    kill "$server" 2>/dev/null || true
    wait "$server" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# Find opencode BEFORE replacing HOME so standard install dirs are found, without reading user config.
OPENCODE_BIN="$(command -v opencode || true)"
if [ -z "$OPENCODE_BIN" ]; then
  for candidate in "$HOME/.local/bin/opencode" "$HOME/.opencode/bin/opencode" /opt/homebrew/bin/opencode /usr/local/bin/opencode; do
    if [ -x "$candidate" ]; then
      OPENCODE_BIN="$candidate"
      break
    fi
  done
fi

export HOME="$WORK/home"
export XDG_CONFIG_HOME="$WORK/xdg-config"
export XDG_DATA_HOME="$WORK/xdg-data"
export AIDEOS_VIDEOS_DIR="$WORK/videos"
export AIDEOS_CHANNELS_DIR="$WORK/channels"
export AIDEOS_DISABLE_AUTO_OPEN=1
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$AIDEOS_VIDEOS_DIR" "$AIDEOS_CHANNELS_DIR"

if [ -z "$OPENCODE_BIN" ]; then
  curl -fsSL https://opencode.ai/install | bash -s -- --no-modify-path >"$WORK/opencode-install.log" 2>&1
  OPENCODE_BIN="$HOME/.opencode/bin/opencode"
fi
export PATH="$(dirname "$OPENCODE_BIN"):$PATH"

# Find Chrome binary (macOS or Linux).
CHROME_BIN="${CHROME_BIN:-}"
if [ -z "$CHROME_BIN" ]; then
  for candidate in \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "$(command -v google-chrome || true)" \
    "$(command -v chromium || true)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      CHROME_BIN="$candidate"
      break
    fi
  done
fi
if [ -z "$CHROME_BIN" ]; then
  echo "Chrome binary not found." >&2
  exit 1
fi

cp -R "$ROOT/examples/hello-scene" "$AIDEOS_VIDEOS_DIR/live-demo"
cp -R "$ROOT/examples/hello-scene" "$AIDEOS_VIDEOS_DIR/error-demo"

bun -e '
import fs from "node:fs";
import path from "node:path";
import { enableStoryboardGate, beginStoryboardDraw, recordStoryboardFailure } from "./backend/storyboard/storyboardStore";

const dir = process.env.AIDEOS_VIDEOS_DIR!;
const model = "opencode/deepseek-v4.1-flash-free";
const soloSeat = { agent: "opencode", model };
const soloTeam = {
  team: {
    orchestrator: soloSeat,
    script: soloSeat,
    pictures: soloSeat,
    flow: soloSeat,
    review: soloSeat,
  },
};

for (const [id, title] of [["live-demo", "Live Model Work"], ["error-demo", "Plain Error Check"]]) {
  const file = path.join(dir, id, "film.json");
  const film = JSON.parse(fs.readFileSync(file, "utf8"));
  film.id = id;
  film.title = title;
  if (id === "error-demo") {
    film.shots = [];
    film.production = { ...(film.production ?? {}), voice: "off" };
    fs.writeFileSync(
      path.join(dir, id, "script.md"),
      [
        "A wooden desk sits in warm morning sun.",
        "Two hands fold a square of crisp cream paper.",
        "Wings open into a clean origami crane.",
        "The crane rests beside a cup of tea.",
      ].join("\n"),
    );
  }
  fs.writeFileSync(file, JSON.stringify(film, null, 2));
  fs.writeFileSync(path.join(dir, id, "team.json"), JSON.stringify(soloTeam, null, 2));
}

const rawFailure = [
  "Wave 1 worked: scenes 4 through 8 saved cleanly, and scene 9 hit a text-validator failure due to clobbering.",
  "stopped: the agent ran past its time limit or went silent",
].join("\n");

fs.writeFileSync(
  path.join(dir, "error-demo", "work.json"),
  JSON.stringify(
    [
      {
        id: "solo-err-1",
        job: "orchestrator",
        solo: true,
        seat: soloSeat,
        state: "failed",
        what: "Draw the storyboard pictures for this film.",
        startedAt: "2027-01-02T10:00:00.000Z",
        endedAt: "2027-01-02T10:02:14.000Z",
        result: rawFailure,
      },
    ],
    null,
    2,
  ),
);

enableStoryboardGate("error-demo");
beginStoryboardDraw("error-demo", "long", 4);
recordStoryboardFailure("error-demo", "long", rawFailure);
'

PORT=4193
(cd "$ROOT/editor" && exec ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1) >"$WORK/vite.log" 2>&1 &
server=$!
curl --retry 25 --retry-connrefused --retry-delay 1 --max-time 5 -fsS "http://127.0.0.1:$PORT/" >/dev/null

# Enable OpenCode and wait for its model check so the solo worker runs on the real free OpenCode model.
curl -fsS -X PUT -H 'Content-Type: application/json' -H "Origin: http://127.0.0.1:$PORT" -H 'X-Aideos-Studio: 1' \
  -d '{"enabled":true}' "http://127.0.0.1:$PORT/api/connections/opencode" >/dev/null
curl -fsS -X POST -H "Origin: http://127.0.0.1:$PORT" -H 'X-Aideos-Studio: 1' \
  "http://127.0.0.1:$PORT/api/connections/opencode/check" >/dev/null

FRAMES_DIR="$WORK/frames"
mkdir -p "$FRAMES_DIR"

CHROME_BIN="$CHROME_BIN" HEAD_SHA="$HEAD_SHA" ORIGIN="http://127.0.0.1:$PORT" WORK_DIR="$WORK" FRAMES_DIR="$FRAMES_DIR" node --input-type=module <<'NODE'
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

const ORIGIN = process.env.ORIGIN;
const WORK_DIR = process.env.WORK_DIR;
const FRAMES_DIR = process.env.FRAMES_DIR;

const browser = spawn(process.env.CHROME_BIN, [
  "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-extensions",
  "--mute-audio", "--no-first-run", "--no-default-browser-check", "--password-store=basic",
  "--user-data-dir=" + path.join(WORK_DIR, "chrome"), "--remote-debugging-pipe",
  "--window-size=1280,720", ORIGIN + "/?film=live-demo#cut",
], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
process.on("exit", () => browser.kill());

let id = 0;
let sessionId;
let buffer = "";
const pending = new Map();
browser.stdio[4].setEncoding("utf8").on("data", (data) => {
  const messages = (buffer + data).split("\0");
  buffer = messages.pop();
  for (const raw of messages) {
    if (!raw) continue;
    const message = JSON.parse(raw);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  }
});
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const mid = ++id;
    const timer = setTimeout(() => {
      pending.delete(mid);
      reject(Error("CDP timeout on " + method));
    }, 25000);
    pending.set(mid, (message) => {
      clearTimeout(timer);
      if (message.error) reject(Error(message.error.message));
      else resolve(message.result);
    });
    browser.stdio[3].write(JSON.stringify({ id: mid, method, params, sessionId }) + "\0");
  });
}

let page;
for (let i = 0; i < 60 && !page; i++) {
  const { targetInfos } = await send("Target.getTargets");
  page = targetInfos.find((t) => t.type === "page" && t.url.includes("127.0.0.1:"));
  if (!page) await wait(100);
}
if (!page) throw Error("Chrome page target not found");
({ sessionId } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true }));
await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
const js = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;

// Stamp commit SHA and stand-in note on every document from start to end of the recording.
const stampScript = `(() => {
  const apply = () => {
    if (!document.body || document.getElementById("__aideos_proof_stamp")) return;
    const wrap = document.createElement("div");
    wrap.id = "__aideos_proof_stamp";
    wrap.style.cssText = "position:fixed;left:10px;right:10px;bottom:8px;z-index:2147483647;display:flex;justify-content:space-between;align-items:center;gap:12px;pointer-events:none;font:600 13px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;";
    const left = document.createElement("span");
    left.textContent = "aideos  " + ${JSON.stringify(process.env.HEAD_SHA)};
    left.style.cssText = "background:rgba(0,0,0,0.82);color:#fff;padding:4px 8px;border-radius:4px;";
    const right = document.createElement("span");
    right.textContent = "Stand-in: the failed run at the end is a prepared example";
    right.style.cssText = "background:rgba(0,0,0,0.84);color:#fff;padding:4px 8px;border-radius:4px;font-family:-apple-system,BlinkMacSystemFont,sans-serif;";
    wrap.append(left, right);
    document.body.appendChild(wrap);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply);
  else apply();
  setInterval(apply, 250);
})();`;
await send("Page.enable");
await send("Page.addScriptToEvaluateOnNewDocument", { source: stampScript });
await js(stampScript);

async function until(expression, maxMs = 15000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    try {
      if (await js(expression)) return true;
    } catch {
      // Transient reload.
    }
    await wait(120);
  }
  return false;
}

// Wait until live-demo chat input is ready BEFORE starting the recording (0s empty screen).
await until('document.querySelector(\'[data-testid="chat-field"]\') !== null', 15000);
await wait(1000);

// Real-time 1x viewport frame capture loop.
const frames = [];
let recording = true;
let frameIdx = 0;
const captureLoop = (async () => {
  while (recording) {
    const started = Date.now();
    try {
      const { data } = await send("Page.captureScreenshot", { format: "jpeg", quality: 88 });
      const file = path.join(FRAMES_DIR, `f_${String(++frameIdx).padStart(5, "0")}.jpg`);
      fs.writeFileSync(file, Buffer.from(data, "base64"));
      frames.push({ file, ts: Date.now() });
    } catch {
      // Skip transient frame during navigation.
    }
    const spent = Date.now() - started;
    if (spent < 120) await wait(120 - spent);
  }
})();

async function typeAndSend(promptText) {
  await js(`(() => {
    const el = document.querySelector('[data-testid="chat-field"]');
    if (!el) throw Error("chat-field missing");
    el.focus();
  })()`);
  for (let i = 0; i < promptText.length; i += 10) {
    await send("Input.insertText", { text: promptText.slice(i, i + 10) });
    await wait(30);
  }
  await wait(300);
  await js(`(() => {
    const btn = document.querySelector('form button[type="submit"]');
    if (!btn || btn.disabled) throw Error("Send button disabled");
    btn.click();
  })()`);
}

// 1. Type a real request in the chat box and click Send to run the real free OpenCode model under "All jobs".
await typeAndSend(
  'Let the team first call aideos_edit_context with { filmId: "live-demo" } to test input validation, then call aideos_edit_context with { slug: "live-demo" } and reply in one short sentence with the scene count.',
);

// Wait for live thinking + failed command + succeeded command.
await until('document.querySelector(\'[data-testid="team-card"]\') !== null', 8000);
let expandedFailed = false;
const liveDeadline = Date.now() + 26000;
while (Date.now() < liveDeadline) {
  const state = await js(`(() => {
    const feed = document.querySelector('[data-testid="live-activity-feed"]');
    const failedRow = feed?.querySelector('[data-testid="live-command-row"][data-status="failed"]');
    const doneRow = feed?.querySelector('[data-testid="live-command-row"][data-status="done"]');
    const hasThought = feed?.querySelector('[data-testid="live-thought-block"]') !== null;
    const card = document.querySelector('[data-testid="team-card"]');
    const cardState = card?.getAttribute("data-team-state") || "";
    const settled = cardState !== "" && cardState !== "working" && cardState !== "waiting";
    return { hasFailed: Boolean(failedRow), hasDone: Boolean(doneRow), hasThought, settled };
  })()`);

  if (state?.hasFailed && !expandedFailed) {
    expandedFailed = await js(`(() => {
      const row = document.querySelector('[data-testid="live-command-row"][data-status="failed"]');
      const btn = row?.querySelector('[data-testid="live-command-toggle"]');
      if (!row || !btn) return false;
      btn.click();
      row.scrollIntoView({ block: "start" });
      return true;
    })()`);
  }
  if (state?.settled || (state?.hasFailed && state?.hasDone && state?.hasThought)) {
    // Scroll the failed command row (with its red X and MCP validation error) cleanly into view, then show the green tick below.
    await js(`(() => {
      const row = document.querySelector('[data-testid="live-command-row"][data-status="failed"]');
      row?.scrollIntoView({ block: "start" });
    })()`);
    await wait(2400);
    await js(`(() => {
      const row = document.querySelector('[data-testid="live-command-row"][data-status="done"]');
      row?.scrollIntoView({ block: "end" });
    })()`);
    await wait(1600);
    break;
  }
  await wait(200);
}

// 2. Real Stop: click Stop if still running, else type a follow-up in the chat box, send, and click Stop.
const stoppedNow = await js(`(() => {
  const btn = [...document.querySelectorAll('[data-testid="team-card"] button')].find((b) => b.innerText.trim() === "Stop");
  if (!btn) return false;
  btn.click();
  return true;
})()`);
if (!stoppedNow) {
  await typeAndSend("Let the team write a detailed breakdown of every scene.");
  await until('[...document.querySelectorAll(\'[data-testid="team-card"] button\')].some((b) => b.innerText.trim() === "Stop")', 6000);
  await wait(1200);
  await js(`[...document.querySelectorAll('[data-testid="team-card"] button')].find((b) => b.innerText.trim() === "Stop")?.click()`);
}
await wait(1600);

// 3. Open the prepared failed run example (error-demo) to show matching plain guidance on both chat (one Go on) and storyboard (Try again).
await js('window.location.assign(location.origin + "/?film=error-demo#cut")');
await until('document.querySelector(\'[data-testid="plain-error-box"]\') !== null && document.querySelector(\'[data-testid="storyboard-view"]\') !== null', 10000);
await wait(2600);

// Click "Show details" to show raw text one click away.
await js('document.querySelector(\'[data-testid="plain-error-details-toggle"]\')?.click()');
await wait(2600);

recording = false;
await captureLoop;
browser.kill();

if (frames.length < 5) throw Error("Too few frames captured: " + frames.length);
const lines = [];
for (let i = 0; i < frames.length; i++) {
  const dur = i < frames.length - 1 ? Math.max(0.04, (frames[i + 1].ts - frames[i].ts) / 1000) : 0.5;
  lines.push(`file '${frames[i].file}'`);
  lines.push(`duration ${dur.toFixed(3)}`);
}
lines.push(`file '${frames[frames.length - 1].file}'`);
fs.writeFileSync(path.join(FRAMES_DIR, "concat.txt"), lines.join("\n") + "\n");
console.log(`Captured ${frames.length} frames over ${((frames[frames.length - 1].ts - frames[0].ts) / 1000).toFixed(1)}s`);
NODE

# Encode real-time H.264 yuv420p MP4 stamped with commit SHA metadata.
ffmpeg -y -v error -f concat -safe 0 -i "$FRAMES_DIR/concat.txt" \
  -vf "format=yuv420p" -r 24 -c:v libx264 -preset fast -crf 23 -pix_fmt yuv420p -movflags +faststart \
  -metadata "comment=${HEAD_SHA}" \
  "$OUT_MP4"

node "$ROOT/scripts/proof/pr.mjs" inspect "$OUT_MP4"
