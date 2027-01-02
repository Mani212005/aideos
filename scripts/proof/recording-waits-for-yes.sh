#!/usr/bin/env bash
# File Description: Show that a recording waits for user approval before processing: raw take is saved on disk, playable with Use this take and Record again, and only cleans with visible steps after Use this take.
# Inputs and outputs: a made-up film from hello-scene and two silent WAV takes -> a muted Studio walkthrough on the Xvfb display captured by record.sh.
# Used by: .github/workflows/record-proof.yml.
set -euo pipefail

CDP=9222
WORK="$RUNNER_TEMP/recording-waits-proof"
mkdir -p "$WORK"
cat >"$WORK/studio.ts" <<'TS'
import fs from "node:fs";
import path from "node:path";
const [repo, work] = process.argv.slice(2);
const load = (file: string) => require(path.join(repo, file));
const { startEditor } = load("backend/testSupport/studioDriver");
const { encodeWav } = load("backend/pcm");

const videosDir = process.env.AIDEOS_VIDEOS_DIR!;
const folder = path.join(videosDir, "hello-scene");
fs.writeFileSync(
  path.join(folder, "script.md"),
  "[NARRATION]\nThe harbour is quiet before the first boat arrives.\n\n[NARRATION]\nA brass lamp glows softly above the stone pier.\n",
);

const sr = 16000;
const samples = new Float32Array(sr * 3);
for (let i = 0; i < samples.length; i++) {
  const t = i / sr;
  if ((t >= 0.3 && t <= 1.2) || (t >= 1.6 && t <= 2.5)) {
    samples[i] = 0.2 * Math.sin(2 * Math.PI * 260 * t);
  }
}
fs.writeFileSync(path.join(work, "take.b64"), encodeWav(samples, sr).toString("base64"));

startEditor(videosDir, path.join(repo, "editor")).then((server: { url: string; stop: () => void }) => {
  fs.writeFileSync(path.join(work, "url"), server.url);
  process.on("SIGTERM", () => {
    server.stop();
    process.exit(0);
  });
  setInterval(() => {}, 1000);
});
TS

xdotool type --delay 10 -- 'echo "Recording stops -> raw take saved -> Use this take or Record again -> visible processing steps"'
xdotool key Return
npx tsx "$WORK/studio.ts" "$PWD" "$WORK" >"$RUNNER_TEMP/studio-proof.log" 2>&1 &
SERVER_PID=$!
CHROME_BIN=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
trap 'kill "${CHROME_PID:-}" "$SERVER_PID" 2>/dev/null || true' EXIT
for _ in $(seq 1 100); do [ -s "$WORK/url" ] && break; sleep 0.2; done
"$CHROME_BIN" --test-type --no-sandbox --disable-gpu --disable-dev-shm-usage --disable-extensions --mute-audio --no-first-run \
  --no-default-browser-check --password-store=basic --user-data-dir="$RUNNER_TEMP/chrome-proof" --remote-debugging-port="$CDP" \
  --window-position=0,0 --window-size=1280,720 --app="$(cat "$WORK/url")#script" >/dev/null 2>&1 &
CHROME_PID=$!

node - "$CDP" "$WORK/take.b64" <<'NODE'
const fs = require("node:fs");
const [cdp, b64Path] = process.argv.slice(2);
const wavB64 = fs.readFileSync(b64Path, "utf8").trim();
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

(async () => {
  let target;
  for (let i = 0; i < 200 && !target; i++) {
    target = await fetch(`http://127.0.0.1:${cdp}/json/list`)
      .then((r) => r.json())
      .then((l) => l.find((p) => p.type === "page"))
      .catch(() => null);
    if (!target) await wait(150);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    ws.onopen = done;
    ws.onerror = fail;
  });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(String(data));
    pending.get(m.id)?.(m.result ?? {});
  };
  const send = (method, params = {}) =>
    new Promise((done) => {
      pending.set(++seq, done);
      ws.send(JSON.stringify({ id: seq, method, params }));
    });
  const js = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
  const until = async (expression, label) => {
    for (let i = 0; i < 150; i++) {
      if (await js(expression)) return;
      await wait(150);
    }
    throw new Error(`Timed out waiting for ${label}: ${await js("document.body.innerText.slice(0, 600)")}`);
  };
  const upload = async (name) => {
    await js(`(() => {
      const input = document.querySelector('input[type="file"][accept="audio/*"]');
      const bytes = Uint8Array.from(atob(${JSON.stringify(wavB64)}), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], ${JSON.stringify(name)}, { type: "audio/wav" }));
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
  };

  await until('location.protocol === "http:" && document.readyState === "complete"', "Studio page");
  await js('localStorage.setItem("aideos_active_film_id", "hello-scene"); location.hash = "#script"; location.reload()');
  await until('Boolean(document.querySelector("[data-testid=pp-record-btn]"))', "Paper Page Record button");
  await wait(2000);

  // Take 1: saved raw first -> user sees Raw take with Use this take / Record again (nothing processed yet).
  await upload("take-1.wav");
  await until('Boolean(document.querySelector("[data-testid=pp-use-this-take]"))', "Raw take review bar");
  await wait(3500);

  // Record again leaves Take 1 raw on disk and returns to Record.
  await js('document.querySelector("[data-testid=pp-record-again]").click()');
  await until('Boolean(document.querySelector("[data-testid=pp-record-btn]"))', "Record button after Record again");
  await wait(1500);

  // Take 2: saved raw -> user clicks Use this take -> visible processing steps -> Studio Master review bar.
  await upload("take-2.wav");
  await until('Boolean(document.querySelector("[data-testid=pp-use-this-take]"))', "Second raw take review bar");
  await wait(2500);
  await js('document.querySelector("[data-testid=pp-use-this-take]").click()');
  await until('Boolean(document.querySelector("[data-testid=pp-cleaning-steps]") || document.querySelector("[data-testid=pp-use-take]"))', "Processing steps or processed take bar");
  await until('Boolean(document.querySelector("[data-testid=pp-use-take]"))', "Processed take review bar");
  await wait(4500);
  ws.close();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
NODE
