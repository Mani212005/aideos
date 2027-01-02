#!/usr/bin/env bash
# File Description: Paste an invented 16-scene plain script in the Start box and start a film without hitting the old 12-chapter or 24-node schema limits.
# Inputs and outputs: A fresh Studio and an invented 16-scene script -> a continuous muted walkthrough.
# Used by: record-proof.yml in the runner's private display.
set -euo pipefail

(cd editor && exec ./node_modules/.bin/vite --port 4178 --strictPort --host 127.0.0.1) >"$RUNNER_TEMP/long-script-vite.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
xdotool type --delay 25 -- '# Paste a 16-scene script and start the film (previously failed with Invalid film: chapters <= 12).'
xdotool key Return
curl --retry 12 --retry-connrefused --retry-delay 1 --max-time 10 -fsS http://127.0.0.1:4178/ >/dev/null
node --input-type=module <<'NODE'
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

// Talk to Chrome over its own pipes without extra ports.
const browser = spawn("google-chrome", [
  "--test-type", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-extensions",
  "--mute-audio", "--no-first-run", "--no-default-browser-check", "--password-store=basic",
  "--user-data-dir=" + process.env.RUNNER_TEMP + "/long-script-chrome", "--remote-debugging-pipe",
  "--window-position=0,0", "--window-size=1280,720", "--app=http://127.0.0.1:4178/#films",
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
  page = targetInfos.find(t => t.type === "page" && t.url.includes("127.0.0.1:4178"));
  if (!page) await wait(100);
}
if (!page) throw Error(JSON.stringify(await send("Target.getTargets")));
({ sessionId } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true }));
const js = async expression => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
async function until(expression) {
  for (let i = 0; i < 100; i++) {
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
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...pos, button: "left", clickCount: 1 });
  await wait(600);
}
async function pick(selector, value) {
  await until(`Boolean(${field(selector)}) && [...${field(selector)}.options].some(o => o.value === "${value}")`);
  await js(`(() => { const s=${field(selector)}; s.scrollIntoView({block:"nearest"}); s.focus(); s.value="${value}"; s.dispatchEvent(new Event("change",{bubbles:true})); })()`);
  await wait(700);
}

await until("!!document.querySelector('[aria-label=Story]')");
await wait(1000);
if (await js(`Boolean(${button("Later")})`)) await click(button("Later"));

const paragraphs = Array.from({ length: 16 }, (_, i) =>
  `Part ${i + 1} explains how the coastal signal tower guides ships safely through thick evening fog and rough autumn currents.`
);
await click(field("[aria-label=Story]"));
await send("Input.insertText", { text: paragraphs.join("\n\n") });
await wait(1200);

await pick("#vision-channel", "none");
await pick("#vision-voice", "no-voice");
await wait(600);
await click(button("Start"));

// Wait until the new 16-scene film opens cleanly on the Script stage (no Invalid film error).
await until('[...document.querySelectorAll("textarea")].some(t => t.value.includes("Part 16 explains")) && !document.body.innerText.includes("Invalid film")');
await wait(1800);

// Scroll to show the 16th scene preserved word for word.
await js(`(() => {
  const scrollers = [...document.querySelectorAll('*')].filter(el => el.scrollHeight > el.clientHeight + 100);
  for (const el of scrollers) el.scrollTop = el.scrollHeight;
})()`);
await wait(1800);

// Switch to Film stage and open the rough draft to show all 16 chapters compiled cleanly.
await click(button("Film"));
await wait(1200);
if (await js(`Boolean(${button("Watch the rough draft")})`)) {
  await click(button("Watch the rough draft"));
}
await wait(3500);
browser.kill();
NODE
