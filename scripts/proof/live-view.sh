#!/usr/bin/env bash
# File Description: Record the live work view and unified plain errors in a fresh Studio: a real free OpenCode model (no account) running as a solo worker under "All jobs" with live thinking, real aideos commands, inline command inspection, a real Stop, and matching plain error guidance on both chat and storyboard sides.
# Inputs and outputs: Fresh Studio with hello-scene copies and freshly installed OpenCode free model -> continuous real-speed walkthrough for record-proof.yml.
# Used by: record-proof.yml on PR #1165.
set -euo pipefail

# Install OpenCode into the runner's clean empty HOME in the background while preparing films.
install_pid=""
if ! command -v opencode >/dev/null 2>&1; then
  xdotool type --delay 10 -- '# Installing OpenCode (free model, no account) and starting Studio...'
  xdotool key Return
  (curl -fsSL https://opencode.ai/install | bash -s -- --no-modify-path >"$RUNNER_TEMP/opencode-install.log" 2>&1) &
  install_pid=$!
fi

cp -R "$AIDEOS_VIDEOS_DIR/hello-scene" "$AIDEOS_VIDEOS_DIR/live-demo"
cp -R "$AIDEOS_VIDEOS_DIR/hello-scene" "$AIDEOS_VIDEOS_DIR/error-demo"

node --import tsx -e '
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
  if (id === "error-demo") film.production = { ...(film.production ?? {}), voice: "off" };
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

enableStoryboardGate("error-demo", "long");
beginStoryboardDraw("error-demo", "long", 4);
recordStoryboardFailure("error-demo", "long", rawFailure);
'

if [ -n "$install_pid" ]; then
  wait "$install_pid"
fi
export PATH="$HOME/.opencode/bin:$PATH"
command -v opencode >/dev/null 2>&1

(cd editor && exec ./node_modules/.bin/vite --port 4179 --strictPort --host 127.0.0.1) >"$RUNNER_TEMP/live-view-vite.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
curl --retry 20 --retry-connrefused --retry-delay 1 --max-time 5 -fsS http://127.0.0.1:4179/ >/dev/null

# Enable OpenCode so the solo worker runs on the real free OpenCode model.
curl -fsS -X PUT -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:4179' -H 'X-Aideos-Studio: 1' \
  -d '{"enabled":true}' http://127.0.0.1:4179/api/connections/opencode >/dev/null
curl -fsS -X POST -H 'Origin: http://127.0.0.1:4179' -H 'X-Aideos-Studio: 1' \
  http://127.0.0.1:4179/api/connections/opencode/check >/dev/null

node --input-type=module <<'NODE'
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

const ORIGIN = "http://127.0.0.1:4179";
const browser = spawn("google-chrome", [
  "--test-type", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-extensions",
  "--mute-audio", "--no-first-run", "--no-default-browser-check", "--password-store=basic",
  "--user-data-dir=" + process.env.RUNNER_TEMP + "/live-view-chrome", "--remote-debugging-pipe",
  "--window-position=0,0", "--window-size=1280,720", "--app=" + ORIGIN + "/?film=live-demo#cut",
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
    const message = JSON.parse(raw);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  }
});
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    pending.set(++id, (message) => (message.error ? reject(Error(message.error.message)) : resolve(message.result)));
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}

let page;
for (let i = 0; i < 60 && !page; i++) {
  const { targetInfos } = await send("Target.getTargets");
  page = targetInfos.find((t) => t.type === "page" && t.url.includes("127.0.0.1:4179"));
  if (!page) await wait(100);
}
if (!page) throw Error("Chrome page target not found");
({ sessionId } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true }));
const js = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;

async function until(expression, maxMs = 10000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    try {
      if (await js(expression)) return true;
    } catch {
      // Transient reload.
    }
    await wait(150);
  }
  return false;
}

await until('document.querySelector(\'[data-testid="film-chat"]\') !== null', 10000);

// 1. Start a REAL solo worker turn using the real free OpenCode model (opencode/deepseek-v4.1-flash-free).
await js(`fetch("/api/films/live-demo/work", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Aideos-Studio": "1" },
  body: JSON.stringify({ text: "Call aideos_get_film to inspect this film, then give me a two-sentence summary of its scenes." })
})`);

// Wait for solo worker card ("All jobs") and real thinking + at least one completed command (bounded at 15s).
await until(`(() => {
  const feed = document.querySelector('[data-testid="live-activity-feed"]');
  if (!feed) return false;
  const hasThought = feed.querySelector('[data-testid="live-thought-block"]') !== null;
  const doneCmd = feed.querySelector('[data-testid="live-command-row"][data-status="done"]') !== null;
  const card = document.querySelector('[data-testid="team-card"]');
  const settled = card && card.getAttribute("data-team-state") !== "working" && card.getAttribute("data-team-state") !== "waiting";
  return (hasThought && doneCmd) || settled;
})()`, 15000);
await wait(1500);

// Click a real command row to expand its real Command + Answer inline.
const expanded = await js(`(() => {
  const btn = document.querySelector('[data-testid="live-command-toggle"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`);
if (expanded) await wait(2000);

// 2. Show a real Stop: press Stop if still working, else kick off a follow-up and press Stop.
const stoppedNow = await js(`(() => {
  const btn = [...document.querySelectorAll('[data-testid="team-card"] button')].find((b) => b.innerText.trim() === "Stop");
  if (!btn) return false;
  btn.click();
  return true;
})()`);
if (!stoppedNow) {
  await js(`fetch("/api/films/live-demo/work", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Aideos-Studio": "1" },
    body: JSON.stringify({ text: "List every shot in detail." })
  })`);
  await until('[...document.querySelectorAll(\'[data-testid="team-card"] button\')].some((b) => b.innerText.trim() === "Stop")', 4000);
  await wait(800);
  await js(`[...document.querySelectorAll('[data-testid="team-card"] button')].find((b) => b.innerText.trim() === "Stop")?.click()`);
}
await wait(1500);

// 3. Open error-demo to show matching plain errors on BOTH chat (with Go on inside the box) and storyboard (with Try again beside it).
await js('window.location.assign("http://127.0.0.1:4179/?film=error-demo#cut")');
await until('document.querySelector(\'[data-testid="plain-error-box"]\') !== null && document.querySelector(\'[data-testid="storyboard-view"]\') !== null', 8000);
await wait(2200);

// Click "Show details" to prove raw text stays one click away.
await js('document.querySelector(\'[data-testid="plain-error-details-toggle"]\')?.click()');
await wait(2200);

browser.kill();
NODE
