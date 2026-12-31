#!/usr/bin/env bash
# File Description: Show that a drawing with a part name used twice still plays, and that a change which cannot be drawn keeps the picture up with one sentence.
# Inputs and outputs: A copy of hello-scene in AIDEOS_VIDEOS_DIR -> a muted Studio walkthrough on the Xvfb display captured by record.sh.
# Used by: .github/workflows/record-proof.yml.
set -euo pipefail

PORT=4178
CDP=9222
FILM_ID="repeated-names"
FILM_DIR="$AIDEOS_VIDEOS_DIR/$FILM_ID"
cp -R "$AIDEOS_VIDEOS_DIR/hello-scene" "$FILM_DIR"
node - "$FILM_DIR" "$FILM_ID" <<'NODE'
const fs = require("node:fs");
const [dir, id] = process.argv.slice(2);
const film = JSON.parse(fs.readFileSync(`${dir}/film.json`, "utf8").replaceAll("examples/hello-scene/", `videos/${id}/`));
Object.assign(film, { id, title: "Two parts, one name", production: { voice: "off" } });
fs.writeFileSync(`${dir}/film.json`, JSON.stringify(film, null, 2));
const drawing = `${dir}/visuals/nodes.svg`;
fs.writeFileSync(drawing, fs.readFileSync(drawing, "utf8").replace("</svg>", '<g id="node-a"/><g id="node-b"/></svg>'));
NODE

xdotool type --delay 15 -- 'echo "A drawing uses a part name twice; then a change that cannot be drawn"'
xdotool key Return
(cd editor && ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1) >"$RUNNER_TEMP/vite-proof.log" 2>&1 &
SERVER_PID=$!
CHROME_BIN=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
trap 'kill "${CHROME_PID:-}" "$SERVER_PID" 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -sf "http://127.0.0.1:$PORT/api/films" >/dev/null 2>&1 && break; sleep 0.2; done
"$CHROME_BIN" --test-type --no-sandbox --disable-gpu --disable-dev-shm-usage --disable-extensions --mute-audio --no-first-run \
  --no-default-browser-check --password-store=basic --user-data-dir="$RUNNER_TEMP/chrome-proof" --remote-debugging-port="$CDP" \
  --window-position=0,0 --window-size=1280,720 --app="http://127.0.0.1:$PORT/#cut" >/dev/null 2>&1 &
CHROME_PID=$!

node - "$CDP" "$FILM_ID" "$FILM_DIR/visuals/nodes.svg" <<'NODE'
const fs = require("node:fs");
const [cdp, filmId, drawing] = process.argv.slice(2);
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
    throw new Error(`Timed out waiting for ${label}: ${await js("document.body.innerText.slice(0, 500)")}`);
  };
  const click = async (element) => {
    await until(`Boolean(${element})`, element);
    const at = await js(`(() => { const r = (${element}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
  };
  const button = (name) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(name)})`;
  const play = 'document.querySelector(\'button[aria-label="Play video"]\')';
  const ready = 'document.querySelector("[data-film-preview]")?.dataset.previewState === "ready"';

  await send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  // Storage belongs to the Studio's own page, so wait until it is there before choosing the film.
  await until('location.protocol === "http:" && document.readyState === "complete"', "the Studio");
  await js(`localStorage.setItem("aideos_active_film_id", ${JSON.stringify(filmId)}); location.reload()`);
  await wait(500);
  // 1. A drawing that names two parts twice plays.
  await until(ready, "the film");
  await wait(1000);
  await click(play);
  await wait(4000);
  // 2. A change that cannot be drawn: the last picture stays, with one sentence.
  const good = fs.readFileSync(drawing, "utf8");
  fs.writeFileSync(drawing, good.slice(0, 200));
  await js("location.reload()");
  await wait(500);
  await until(`Boolean(${button("Copy details")})`, "the sentence");
  await wait(1500);
  await click(play);
  await wait(3000);
  await click(button("Copy details"));
  await wait(2000);
  // 3. Once the drawing is whole again, Retry clears it.
  fs.writeFileSync(drawing, good);
  await click(button("Retry"));
  await until(`${ready} && !${button("Retry")}`, "the film again");
  await click(play);
  await wait(3000);
  ws.close();
})().catch((error) => { console.error(error); process.exit(1); });
NODE
