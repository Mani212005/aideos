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
trap 'kill "$server" 2>/dev/null || true' EXIT
xdotool type --delay 25 -- '# Make a brand for Compass Club and see it on a new film.'
xdotool key Return
curl --retry 12 --retry-connrefused --retry-delay 1 --max-time 10 -fsS http://127.0.0.1:4177/ >/dev/null
node --input-type=module <<'NODE'
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
// Talk to this Chrome over its own pipes, without a second port or a discovery request.
const browser = spawn("google-chrome", [
  "--test-type", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-extensions",
  "--mute-audio", "--no-first-run", "--no-default-browser-check", "--password-store=basic",
  "--user-data-dir=" + process.env.RUNNER_TEMP + "/book-chrome", "--remote-debugging-pipe",
  "--window-position=0,0", "--window-size=1280,720", "--app=http://127.0.0.1:4177/#films",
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
  page = targetInfos.find(t => t.type === "page" && t.url.includes("127.0.0.1:4177"));
  if (!page) await wait(100);
}
if (!page) throw Error(JSON.stringify(await send("Target.getTargets")));
({ sessionId } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true }));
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
await until("!!document.querySelector('[aria-label=Story]')");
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
browser.kill();
NODE
