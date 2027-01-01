#!/usr/bin/env bash
# File Description: Drag a fixture film onto a day, then collect and play its video in Post it.
# Inputs and outputs: The isolated recording runner and two silent fixture videos -> muted Studio walkthrough.
# Used by: record-proof.yml.
set -euo pipefail
: "${RUNNER_TEMP:?}" "${AIDEOS_VIDEOS_DIR:?}"
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted ]] || exit 2
xdotool type --delay 20 -- 'echo "Plan a film on the calendar and prepare its files for YouTube. Post nothing."'
xdotool key Return

# Use the store tests' tiny video and receipt pattern, with pictures drawn by Studio itself.
node --import tsx - <<'JS'
const {writeFixtureFilm} = require("./backend/testSupport/writeFixtureFilm");
const {loadFixtureFilm} = require("./backend/testSupport/fixtureFilms");
const {filmFolder, defaults, saveDraft} = require("./backend/posting/store");
const path = require("node:path"), fs = require("node:fs");
for (const [letter, title, words] of [
  ["a", "Inside a GPU", "How do thousands of tiny cores work together to draw a picture?"],
  ["b", "The Memory Wall", "A computer can only work as fast as its memory can feed it."],
  ["c", "How Attention Works", "What does a model notice when it reads a sentence?"],
]) {
  const id = "story-" + letter;
  const {voiceover, captions, scene, design, ...base} = loadFixtureFilm("fixture-canvas-" + letter);
  writeFixtureFilm(id, {
    ...base, id, title, chapters: [title], subtitles: false,
    production: {music:"off", sfx:"off", voice:"off", cta:"off", captions:"off", timeSource:{kind:"shots", seconds:[10]}},
    shots: [{id:"scene-1", ch:title, dur:10, look:base.canvas.nodes[0].id, move:"cut", stage:"frame",
      zoom:1, drift:false, scriptText:words, blocks:[{c:"TextReveal", text:title, size:"headline"}]}],
  });
  if (letter === "c") fs.writeFileSync(path.join(filmFolder(id), "posts.json"), "{broken");
  if (letter === "b") {
    const at = new Date();
    at.setDate(10);
    saveDraft(id, crypto.randomUUID(), 0, {...defaults(id), at:at.toISOString(), platform:"linkedin", format:"long"});
  }
}
JS
(cd editor && exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 48328 --strictPort) >"$RUNNER_TEMP/posting-vite.log" 2>&1 &
server=$!
trap 'kill "$server" "${chrome:-}" 2>/dev/null || true' EXIT
curl --retry 10 --retry-connrefused --retry-delay 1 --max-time 10 -fsS http://127.0.0.1:48328/api/health
browser=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
"$browser" --password-store=basic --disable-background-networking --test-type --no-sandbox --disable-gpu --disable-dev-shm-usage --no-first-run --mute-audio \
  --no-default-browser-check --user-data-dir="$RUNNER_TEMP/posting-chrome" --remote-debugging-port=9222 \
  --window-position=0,0 --window-size=1280,720 --app="http://127.0.0.1:48328/#films" >"$RUNNER_TEMP/posting-chrome.log" 2>&1 &
chrome=$!
node --import tsx - <<'JS'
const {filmFolder}=require("./backend/posting/store")
const {readFilm}=require("./backend/pipeline/filmStore")
const {renderFilmHash}=require("./backend/renderFilmHash")
const {sha256File}=require("./backend/sha256")
const {execFileSyncBounded}=require("./backend/proc")
const fs=require("node:fs"),path=require("node:path")
for(const id of ["story-a","story-b"]){
  const dir=path.join(filmFolder(id),"renders")
  fs.mkdirSync(dir,{recursive:true})
  const file=path.join(dir,"long.mp4")
  const picture=path.join(dir,"frame.jpg")
  execFileSyncBounded("curl",["--max-time","10","-fsS","http://127.0.0.1:48328/api/preview/picture?film="+id,"-o",picture])
  execFileSyncBounded("ffmpeg",["-loglevel","error","-y","-loop","1","-framerate","12","-i",picture,"-t","10","-vf","fade=t=out:st=9:d=1","-pix_fmt","yuv420p","-threads","1",file])
  fs.writeFileSync(file+".render.json",JSON.stringify({filmId:id,renderer:"native",profile:"final",output:{format:"long"},filmHash:renderFilmHash(readFilm(id)),outputHash:sha256File(file),gate:{schema:"aideos.export-gate/1",format:"long",finished:true}}))
}
JS

# Locate the controls in Chrome, then use the mouse on the private display, including the drag.
node --input-type=module - <<'JS'
import {execFileSync} from "node:child_process";
import {setTimeout as pause} from "node:timers/promises";
const mouse = (...args) => execFileSync("xdotool", args.map(String), {timeout: 2000});
let page;
while (!page) {
  const tabs = await fetch("http://127.0.0.1:9222/json/list").then(r => r.json()).catch(() => []);
  page = tabs.find(tab => tab.type === "page" && tab.url.includes("48328"));
  if (!page) await pause(100);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(done => ws.onopen = done);
let id = 0;
function read(expression) {
  return new Promise(done => {
    ws.onmessage = ({data}) => {
      const m = JSON.parse(data);
      if (m.id === id) done(m.result?.result?.value);
    };
    ws.send(JSON.stringify({id: ++id, method:"Runtime.evaluate", params:{expression, returnByValue:true}}));
  });
}
const button = label => `[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "${label}")`;
const find = selector => `document.querySelector('${selector}')`;
async function center(expr) {
  for (let n = 0; n < 60; ++n) {
    const position = await read(`(() => {
      const el = ${expr};
      if (!el || el.disabled) return;
      el.scrollIntoView({block:"nearest"});
      const box = el.getBoundingClientRect();
      return [Math.round(box.x + box.width/2), Math.round(box.y + box.height/2 + outerHeight - innerHeight)];
    })()`);
    if (position) return position;
    await pause(100);
  }
  throw Error(expr + " missing. " + await read("document.body.innerText.slice(-800)"));
}
async function click(expr, delay = 1200) {
  mouse("mousemove", ...await center(expr));
  await pause(250);
  mouse("click", 1);
  await pause(delay);
}
await center(button("Calendar"));
if (await read(`Boolean(${button("Later")})`)) await click(button("Later"));
await click(button("Calendar"), 700);
await read('document.querySelector("[aria-label=\\\"Films view\\\"]").scrollIntoView({block:"start",behavior:"smooth"})');
await pause(1700);
const from = await center(find('[aria-label="Choose Inside a GPU"]'));
const to = await center('document.querySelectorAll("button[aria-label^=\\\"Plan a post for\\\"]")[6]');
mouse("mousemove", ...from, "mousedown", 1);
for (let i = 1; i <= 20; i++) {
  mouse("mousemove", ...from.map((a,j) => Math.round(a + (to[j]-a)*i/20)));
  await pause(45);
}
mouse("mouseup", 1);
await pause(2000);
await click(button("Save reminder"), 1800);
await click(find('[aria-label^="Inside a GPU · YouTube"]'));
await click(button("Export"), 2100);
await click(find('[aria-label="Post it"] button.bg-sunken'), 2200);
await click(button("Prepare wide video"), 1800);
await click(find('[aria-label="Copy title"]'));
await click(find("dialog video"), 3000);
ws.close();
JS
