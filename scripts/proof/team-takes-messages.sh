#!/usr/bin/env bash
# File Description: Show that what the owner writes while the team works is taken and reaches the Lead at its next step.
# Inputs and outputs: hello-scene in AIDEOS_VIDEOS_DIR and a stand-in maker -> a muted Studio walkthrough on the Xvfb display captured by record.sh.
# Used by: .github/workflows/record-proof.yml.
set -euo pipefail

CDP=9222
WORK="$RUNNER_TEMP/team-proof"
mkdir -p "$WORK/bin"
cat >"$WORK/studio.ts" <<'TS'
// A Studio with a stand-in maker that stays at work while the file "hold" is there.
import fs from "node:fs";
import path from "node:path";
const [repo, work] = process.argv.slice(2);
const { startEditor } = require(path.join(repo, "backend/testSupport/studioDriver"));
const fake = require(path.join(repo, "backend/testSupport/fakeClaude"));
const bin = path.join(work, "bin"), claude = path.join(bin, "claude");
fake.installFakeClaude(bin);
const mark = 'say({ type: "stream_event", event: { type: "message_start" } });';
const stays = `${mark}
  while (fs.existsSync(path.join(__dirname, "hold"))) await wait(100);
  return finish(prompt.includes("wrote while the team was working") ? "I read what you added and did it." : "Done.");`;
fs.writeFileSync(claude, fs.readFileSync(claude, "utf8").replace(mark, stays));
fake.onlyFakeClaude(bin);
fs.writeFileSync(path.join(bin, "hold"), "");
startEditor(process.env.AIDEOS_VIDEOS_DIR, path.join(repo, "editor")).then((server: { url: string; stop: () => void }) => {
  fs.writeFileSync(path.join(work, "url"), server.url);
  process.on("SIGTERM", () => { server.stop(); process.exit(0); });
  setInterval(() => {}, 1000);
});
TS

xdotool type --delay 10 -- 'echo "The team is at work and you write to it: the message is taken and read at its next step"'
xdotool key Return
npx tsx "$WORK/studio.ts" "$PWD" "$WORK" >"$RUNNER_TEMP/studio-proof.log" 2>&1 &
SERVER_PID=$!
CHROME_BIN=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
trap 'kill "${CHROME_PID:-}" "$SERVER_PID" 2>/dev/null || true' EXIT
for _ in $(seq 1 100); do [ -s "$WORK/url" ] && break; sleep 0.2; done
"$CHROME_BIN" --test-type --no-sandbox --disable-gpu --disable-dev-shm-usage --disable-extensions --mute-audio --no-first-run \
  --no-default-browser-check --password-store=basic --user-data-dir="$RUNNER_TEMP/chrome-proof" --remote-debugging-port="$CDP" \
  --window-position=0,0 --window-size=1280,720 --app="$(cat "$WORK/url")#cut" >/dev/null 2>&1 &
CHROME_PID=$!

node - "$CDP" "$WORK/bin/hold" <<'NODE'
const fs = require("node:fs");
const [cdp, hold] = process.argv.slice(2);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

(async () => {
  let target;
  for (let i = 0; i < 200 && !target; i++) {
    target = await fetch(`http://127.0.0.1:${cdp}/json/list`).then((r) => r.json()).then((l) => l.find((p) => p.type === "page")).catch(() => null);
    if (!target) await wait(150);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => { ws.onopen = done; ws.onerror = fail; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => { const m = JSON.parse(String(data)); pending.get(m.id)?.(m.result ?? {}); };
  const send = (method, params = {}) => new Promise((done) => { pending.set(++seq, done); ws.send(JSON.stringify({ id: seq, method, params })); });
  const js = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
  const until = async (expression, label) => {
    for (let i = 0; i < 100; i++) { if (await js(expression)) return; await wait(150); }
    throw new Error(`Timed out waiting for ${label}: ${await js("document.body.innerText.slice(0, 600)")}`);
  };
  const field = 'document.querySelector("[data-testid=chat-field]")';
  const write = async (words) => {
    await until(`Boolean(${field}) && !${field}.disabled`, "the field");
    await js(`${field}.focus()`);
    for (const letter of words) { await send("Input.insertText", { text: letter }); await wait(20); }
    await wait(500);
    for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  };
  const chat = 'document.querySelector("[data-testid=film-chat]").innerText';

  // Storage belongs to the Studio's own page, so wait until it is there before choosing the film.
  await until('location.protocol === "http:" && document.readyState === "complete"', "the Studio");
  await js('localStorage.setItem("aideos_active_film_id", "hello-scene"); location.hash = "#cut"; location.reload()');
  await wait(1500);
  await write("Let the team make the dots move slower");
  await until(`${chat}.includes("Stop all")`, "the team at work");
  await wait(2500);
  await write("Also keep the title on screen longer");
  await until('Boolean(document.querySelector("[data-testid=chat-team-unread]"))', "the message being taken");
  await wait(4000);
  fs.rmSync(hold);
  await until(`!document.querySelector("[data-testid=chat-team-unread]") && ${chat}.includes("I read what you added")`, "the Lead reading it");
  await wait(4000);
  ws.close();
})().catch((error) => { console.error(error); process.exit(1); });
NODE
