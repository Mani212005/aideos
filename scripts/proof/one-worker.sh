#!/usr/bin/env bash
# File Description: Show the one-worker card (one fish, one model, no Lead or split jobs) alongside a saved multi-model team film in a fresh Studio.
# Inputs and outputs: Fresh Studio with two invented films (one-worker and multi-model team) -> continuous muted walkthrough.
# Used by: record-proof.yml in the runner's private display.
set -euo pipefail

cp -R "$AIDEOS_VIDEOS_DIR/hello-scene" "$AIDEOS_VIDEOS_DIR/solo-worker-demo"
cp -R "$AIDEOS_VIDEOS_DIR/hello-scene" "$AIDEOS_VIDEOS_DIR/multi-team-demo"
node --input-type=module -e '
import fs from "node:fs";
import path from "node:path";
const dir = process.env.AIDEOS_VIDEOS_DIR;

for (const [id, title] of [["solo-worker-demo", "Solo Worker Film"], ["multi-team-demo", "Multi-Model Team Film"]]) {
  const file = path.join(dir, id, "film.json");
  const film = JSON.parse(fs.readFileSync(file, "utf8"));
  film.id = id;
  film.title = title;
  fs.writeFileSync(file, JSON.stringify(film, null, 2));
}

fs.writeFileSync(path.join(dir, "solo-worker-demo", "work.json"), JSON.stringify([
  {
    id: "solo-1",
    job: "orchestrator",
    solo: true,
    seat: { agent: "opencode", model: "opencode/crux-alpha-free" },
    state: "done",
    what: "Make the film from my script and voice.",
    startedAt: "2027-01-02T10:00:00.000Z",
    endedAt: "2027-01-02T10:04:12.000Z",
    result: "Script, storyboard, visuals, movement, and check finished in one session.",
    readyToExport: true,
  },
], null, 2));

fs.writeFileSync(path.join(dir, "multi-team-demo", "team.json"), JSON.stringify({
  team: {
    orchestrator: { agent: "claude", model: "opus" },
    script: { agent: "claude", model: "sonnet" },
    pictures: { agent: "agy", model: "gemini-4-neon" },
    flow: { agent: "claude", model: "sonnet" },
    review: { agent: "codex", model: "gpt-6.3-astra" },
  },
}, null, 2));

fs.writeFileSync(path.join(dir, "multi-team-demo", "work.json"), JSON.stringify([
  {
    id: "lead-1",
    job: "orchestrator",
    seat: { agent: "claude", model: "opus" },
    state: "done",
    what: "Make the film with different models for each role.",
    startedAt: "2027-01-02T10:00:00.000Z",
    endedAt: "2027-01-02T10:06:30.000Z",
    result: "All team jobs completed.",
    readyToExport: true,
  },
  { id: "j-script", job: "script", by: "lead-1", seat: { agent: "claude", model: "sonnet" }, state: "done", what: "Write script", startedAt: "2027-01-02T10:00:10.000Z", endedAt: "2027-01-02T10:01:00.000Z", result: "Script saved." },
  { id: "j-pic", job: "pictures", by: "lead-1", seat: { agent: "agy", model: "gemini-4-neon" }, state: "done", what: "Draw scenes", startedAt: "2027-01-02T10:01:05.000Z", endedAt: "2027-01-02T10:04:00.000Z", result: "Scenes drawn." },
  { id: "j-flow", job: "flow", by: "lead-1", seat: { agent: "claude", model: "sonnet" }, state: "done", what: "Animate camera", startedAt: "2027-01-02T10:04:05.000Z", endedAt: "2027-01-02T10:05:30.000Z", result: "Camera set." },
  { id: "j-rev", job: "review", by: "lead-1", seat: { agent: "codex", model: "gpt-6.3-astra" }, state: "done", what: "Check film", startedAt: "2027-01-02T10:05:35.000Z", endedAt: "2027-01-02T10:06:25.000Z", result: "Passed check." },
], null, 2));
'

(cd editor && exec ./node_modules/.bin/vite --port 4179 --strictPort --host 127.0.0.1) >"$RUNNER_TEMP/one-worker-vite.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
xdotool type --delay 25 -- '# One chosen model shows one worker card; different models keep the 5-fish team card.'
xdotool key Return
curl --retry 12 --retry-connrefused --retry-delay 1 --max-time 10 -fsS http://127.0.0.1:4179/ >/dev/null

node --input-type=module <<'NODE'
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

const browser = spawn("google-chrome", [
  "--test-type", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-extensions",
  "--mute-audio", "--no-first-run", "--no-default-browser-check", "--password-store=basic",
  "--user-data-dir=" + process.env.RUNNER_TEMP + "/one-worker-chrome", "--remote-debugging-pipe",
  "--window-position=0,0", "--window-size=1280,720", "--app=http://127.0.0.1:4179/?film=solo-worker-demo#cut",
], { stdio: ["ignore", "ignore", "inherit", "pipe", "pipe"] });
process.on("exit", () => browser.kill());

let id = 0, sessionId, buffer = "";
const pending = new Map();
browser.stdio[4].setEncoding("utf8").on("data", data => {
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
    pending.set(++id, message => message.error ? reject(Error(message.error.message)) : resolve(message.result));
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}

let page;
for (let i = 0; i < 60 && !page; i++) {
  const { targetInfos } = await send("Target.getTargets");
  page = targetInfos.find(t => t.type === "page" && t.url.includes("127.0.0.1:4179"));
  if (!page) await wait(100);
}
if (!page) throw Error(JSON.stringify(await send("Target.getTargets")));
({ sessionId } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true }));
const js = async expression => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
async function until(expression) {
  for (let i = 0; i < 100; i++) {
    try {
      if (await js(expression)) return;
    } catch {
      // Transient navigation reload.
    }
    await wait(120);
  }
  throw Error(expression + " missing on " + await js("document.body.innerText"));
}

// 1. Show the one-worker card: 1 centered fish, "All jobs", single model, no 5-fish split.
await until('document.querySelector(\'[data-testid="team-card"][data-team-mode="solo"]\') !== null');
await wait(6000);

// 2. Open the saved multi-model team film to confirm the 5-fish team card still opens cleanly.
await js('window.location.assign("http://127.0.0.1:4179/?film=multi-team-demo#cut")');
await wait(800);
await until('document.querySelector(\'[data-testid="team-card"][data-team-mode="team"]\') !== null');
await wait(6000);

browser.kill();
NODE
