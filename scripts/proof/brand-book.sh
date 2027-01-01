#!/usr/bin/env bash
# File Description: Make a brand in Settings, choose it on a new film and see the closing frame.
# Inputs and outputs: A fresh Studio, a compass logo and an invented story to a muted walkthrough.
# Used by: record-proof.yml in the runner's private display.
set -euo pipefail

export AIDEOS_CHANNELS_DIR="$RUNNER_TEMP/brand-book"
mkdir -p "$AIDEOS_CHANNELS_DIR"
cat >"$RUNNER_TEMP/compass.svg" <<'SVG'
<svg width="180" height="180" viewBox="0 0 180 180" xmlns="http://www.w3.org/2000/svg"><circle cx="90" cy="90" r="82" fill="#f7f2e8"/><circle cx="90" cy="90" r="67" stroke="#203a43" stroke-width="4" fill="none"/><path d="M90 12v20M90 148v20M12 90h20M148 90h20" stroke="#203a43" stroke-width="6"/><path d="M126 43 102 102 78 78Z" fill="#c95b3c"/><path d="M54 137 102 102 78 78Z" fill="#203a43"/><circle cx="90" cy="90" r="6" fill="#f7f2e8"/></svg>
SVG
(cd editor && exec ./node_modules/.bin/vite --port 4177 --strictPort --host 127.0.0.1) >"$RUNNER_TEMP/brand-vite.log" 2>&1 &
server=$!
trap 'kill "$server" "${browser:-}" 2>/dev/null || true' EXIT
xdotool type --delay 25 -- '# Make a brand for Compass Club and see it on a new film.'
xdotool key Return
curl --retry 12 --retry-connrefused --retry-delay 1 --max-time 10 -fsS http://127.0.0.1:4177/ >/dev/null
chrome=$(command -v google-chrome || command -v chromium)
"$chrome" --test-type --no-sandbox --disable-gpu --disable-dev-shm-usage --disable-extensions --mute-audio --no-first-run \
  --no-default-browser-check --password-store=basic --user-data-dir="$RUNNER_TEMP/book-chrome" --remote-debugging-port=9222 \
  --window-position=0,0 --window-size=1280,720 --app=http://127.0.0.1:4177/#films >/dev/null 2>&1 &
browser=$!
node --input-type=module <<'NODE'
import { setTimeout as wait } from "node:timers/promises";
let tab;
for (let i = 0; i < 60 && !tab; i++) {
  const tabs = await fetch("http://127.0.0.1:9222/json/list").then(r => r.json()).catch(() => []);
  tab = tabs.find(page => page.type === "page");
  if (!tab) await wait(100);
}
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let id = 0;
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    ws.onmessage = e => {
      const message = JSON.parse(e.data);
      if (message.id === id) message.error ? reject(Error(message.error.message)) : resolve(message.result);
    };
    ws.send(JSON.stringify({ id: ++id, method, params }));
  });
}
const js = async expression => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
async function until(expression) {
  for (let i = 0; i < 75; i++) {
    if (await js(expression)) return;
    await wait(120);
  }
  throw Error(expression + " missing on " + await js("document.body.innerText"));
}
const button = name => `[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent.trim()) === "${name}" && !b.disabled)`;
const field = selector => `document.querySelector('${selector}')`;
async function click(target) {
  await until(`Boolean(${target})`);
  await js(`${target}.scrollIntoView({block:"nearest"})`);
  await wait(350);
  const pos = await js(`(() => { const b = ${target}.getBoundingClientRect(); return { x:b.x+b.width/2, y:b.y+b.height/2 }; })()`);
  for (const type of ["mouseMoved","mousePressed","mouseReleased"]) await send("Input.dispatchMouseEvent",{ type, ...pos, button:"left", clickCount:1 });
  await wait(600);
}
async function write(selector, text) {
  await click(field(selector));
  await js(`${field(selector)}.select()`);
  for (const letter of text) {
    await send("Input.insertText", { text: letter });
    await wait(40);
  }
}
async function pick(selector, value) {
  await until(`[...${field(selector)}.options].some(o=>o.value==="${value}")`);
  await js(`(() => { const s=${field(selector)}; s.scrollIntoView({block:"nearest"}); s.focus(); s.value="${value}"; s.dispatchEvent(new Event("change",{bubbles:true})); })()`);
  await wait(850);
}
await until("document.querySelector('[aria-label=Story]')");
await wait(1200);
if (await js(`Boolean(${button("Later")})`)) await click(button("Later"));
await click(button("Settings"));
await click(button("Brand book"));
await write(".bb-name", "Compass Club");
await write(".bb-headline", "See you on the trail");
await write(".bb-handle", "@compassclub");
const { root } = await send("DOM.getDocument");
const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: ".bb input[type=file]" });
await send("DOM.setFileInputFiles", { nodeId, files: [process.env.RUNNER_TEMP + "/compass.svg"] });
await wait(900);
await write('[aria-label="Accent hex"]', "#e77644");
await pick(".bb-type label:first-child select", "Source Serif 4");
await pick(".bb-columns select", "kokoro-af_bella");
await write(".bb-columns textarea", "waypoint");
await click(button("Save brand"));
await until('document.body.innerText.includes("Saved for new films")');
await wait(1200);
await click(button("Back to Settings"));
await click(button("Back to films"));
await write("[aria-label=Story]", "A compass needle points north. Here is how to read one.");
await pick("#vision-channel", "compass-club");
await pick("#vision-voice", "no-voice");
await click(button("Start"));
await click(button("Film"));
await click(button("Watch the rough draft"));
await click(field('[title="Every film ends with this card"]'));
await wait(4800);
ws.close();
NODE
