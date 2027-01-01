#!/usr/bin/env bash
# File Description: Show that a film of both shapes with only the Short recorded makes the Short and keeps the wide film waiting for its own recording.
# Inputs and outputs: a made-up film from a fixture, one silent Short take and a stand-in maker -> a muted Studio walkthrough on the Xvfb display captured by record.sh.
# Used by: .github/workflows/record-proof.yml.
set -euo pipefail

CDP=9222
WORK="$RUNNER_TEMP/wide-waits-proof"
mkdir -p "$WORK/bin"
cat >"$WORK/studio.ts" <<'TS'
// A made-up film wanted in both shapes with only its Short recorded, and a Studio with a stand-in maker.
import fs from "node:fs";
import path from "node:path";
const [repo, work] = process.argv.slice(2);
const load = (file: string) => require(path.join(repo, file));
const { startEditor } = load("backend/testSupport/studioDriver");
const fake = load("backend/testSupport/fakeClaude");
const { loadFixtureFilm } = load("backend/testSupport/fixtureFilms");
const { voiceWav } = load("backend/testSupport/designedFilm");
const { writeFilm } = load("backend/pipeline/filmStore");
const { sha256File } = load("backend/sha256");
const folder = path.join(process.env.AIDEOS_VIDEOS_DIR!, "lantern");
const LONG = ["The orchard wakes when the first cart rolls in.", "A gardener lifts one lantern above the oldest tree.", "Every neighbour can find the gate by that light."];
const SHORT = ["The orchard wakes with one cart.", "One lantern shows every neighbour the gate."];
const script = (lines: string[]) => lines.map((line, i) => `## Scene ${i + 1}\n\n[NARRATION]\n${line}\n`).join("\n");

const { scene: _s, design: _d, voiceover: _v, chapters, ...plain } = loadFixtureFilm("fixture-canvas-a");
fs.mkdirSync(path.join(folder, "reel"), { recursive: true });
writeFilm("lantern", {
  ...plain, id: "lantern", title: "The Lantern Orchard", chapters: chapters.slice(0, 1),
  production: { ...plain.production, narrator: "owner", formats: ["long", "reel"] },
  shots: LONG.map((text, i) => ({ id: `shot-${i + 1}`, dur: 5, look: plain.canvas.nodes[0].id, move: i === 0 ? "cut" : "pan", stage: "frame", zoom: 1, drift: true, scriptText: text, blocks: [{ c: "TextReveal", text, size: "headline" }] })),
}, { owner: false, baseRev: null });
fs.writeFileSync(path.join(folder, "script.md"), script(LONG));
fs.writeFileSync(path.join(folder, "reel/script.md"), script(SHORT));

// The Short's recording: silence, with made-up word timings.
const takeId = "short-20270101T090000Z-aaa111", dir = path.join(folder, "voice-booth/takes", takeId), master = path.join(dir, "master.wav");
let clock = 0.3;
const words = SHORT.flatMap((line) => {
  const out = line.split(" ").map((word, i) => ({ word, start: clock + i * 0.5, end: clock + i * 0.5 + 0.45 }));
  clock = out[out.length - 1].end + 0.6;
  return out;
});
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(master, voiceWav(clock));
fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify({ takeId, source: "recording", createdAt: "2027-01-01T09:00:00.000Z", metrics: { masterDurationSec: clock } }));
fs.writeFileSync(path.join(dir, "words.json"), JSON.stringify({ masterSha256: sha256File(master), words }));

const bin = path.join(work, "bin");
fake.installFakeClaude(bin);
const claude = path.join(bin, "claude"), mark = 'say({ type: "stream_event", event: { type: "message_start" } });';
fs.writeFileSync(claude, fs.readFileSync(claude, "utf8").replace(mark, `${mark}\n  return finish("Done.");`));
fake.onlyFakeClaude(bin);
startEditor(process.env.AIDEOS_VIDEOS_DIR, path.join(repo, "editor")).then((server: { url: string; stop: () => void }) => {
  fs.writeFileSync(path.join(work, "url"), server.url);
  process.on("SIGTERM", () => { server.stop(); process.exit(0); });
  setInterval(() => {}, 1000);
});
TS

xdotool type --delay 10 -- 'echo "Wide film and Short wanted, only the Short recorded: the Short is made, the wide film waits"'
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

node - "$CDP" <<'NODE'
const [cdp] = process.argv.slice(2);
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
  const text = "document.body.innerText";
  const press = (label) => js(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "${label}").click()`);

  // Storage belongs to the Studio's own page, so wait until it is there before choosing the film.
  await until('location.protocol === "http:" && document.readyState === "complete"', "the Studio");
  await js('localStorage.setItem("aideos_active_film_id", "lantern"); location.hash = "#cut"; location.reload()');
  await wait(2000);
  await write("Let the team make my film");
  await until(`${text}.includes("Use it and go on")`, "the recording being offered");
  await wait(3000);
  await press("Use it and go on");
  await until(`${text}.includes("The wide film waits for your recording") && ${text}.includes("Make the Short from my script")`, "the Short being made and the wide film waiting");
  await wait(5000);
  await press("Record it");
  await until(`${text}.includes("Full film") && ${text}.includes("I record it")`, "the recording page");
  await wait(4000);
  ws.close();
})().catch((error) => { console.error(error); process.exit(1); });
NODE
