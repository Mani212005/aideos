#!/usr/bin/env bash
# File Description: Show the Paper Cut raw-clip flow inside the existing Studio pages (StartBox drop + consent, PaperPage inline struck-through cuts + PaperCutBar As cut / As filmed + Keep it + Cut it, and existing Film page Wide and Tall) using made-up silent footage only.
# Inputs and outputs: Clean Linux checkout -> continuous muted H.264 proof video on Xvfb.
# Used by: record-proof.yml for PR 3 (Paper Cut in-place raw-clip flow).
set -euo pipefail

PORT=4181
CDP_PORT=9235

CHROME_BIN=""
for bin in "${AIDEOS_CHROME_PATH:-}" /usr/bin/google-chrome /usr/bin/chromium /usr/bin/chromium-browser; do
  if [[ -n "$bin" && -x "$bin" ]]; then
    CHROME_BIN="$bin"
    break
  fi
done
[[ -n "$CHROME_BIN" ]] || { echo "No Chrome binary found" >&2; exit 1; }

# Draw one silent presenter. The test supplies the timed words instead of synthesising a voice.
DEMO_CLIP="$HOME/The lighthouse.mp4"
node --input-type=module <<'JS'
import sharp from "sharp";
import fs from "node:fs";
const lines = [
  "Every morning the keeper",
  "Every morning the keeper climbs the tower.",
  "She looks for cracks in the glass.",
  "She checks the brass handle on the door.",
  "A lighthouse looks like a single bright lamp from the shore.",
  "Inside the tower the light is only part of the story.",
  "Heavy glass rings bend the light into one narrow beam.",
  "The rings turn slowly above a pool of polished metal.",
  "From a boat that moving beam looks like a flash.",
  "Count the seconds between two flashes on the water.",
  "Every tower along this coast has its own pattern.",
  "Two short flashes tell the captain where the harbour begins.",
  "One long flash marks a line of rocks below the surface.",
  "By sunrise the keeper can finally turn the lamp off."
];
let t = .4;
const transcript = lines.flatMap((line, i) => {
  const words = line.split(" ").map(word => {
    const start = t;
    t += .43;
    return {word, start, end: t - .04};
  });
  t += i === 2 || i === 6 ? 1.9 : .55;
  return words;
});
if (t > 68) throw Error(String(t));
fs.writeFileSync(process.env.HOME+"/words.json", JSON.stringify(transcript));
for (let i=0;i<24;i++) {
  const open = [2,4,8,6,3,1,2,6][i%8];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="768" height="432" viewBox="0 0 768 432">
    <rect width="768" height="432" fill="#f8e7bc"/>
    <circle cx="575" cy="116" r="66" fill="#f7aa67"/>
    <path fill="#80bfb9" d="M0 262 Q135 220 327 263 T768 250 V432H0Z"/>
    <path fill="#426c81" d="M0 312 Q162 259 362 312 T768 292 V432H0Z"/>
    <path fill="#254760" d="M0 347 L180 315 348 377 768 339 V432H0Z"/>
    <g transform="translate(140 160)" stroke="#243954" stroke-width="5" stroke-linejoin="round">
      <path fill="#fff6d8" d="M-19 0H19L32 163H-32Z"/><path fill="#e06348" stroke="none" d="M-20 38H20L24 82H-24Z"/>
      <path fill="#ffd66f" d="M-18 0V-37H18V0Z"/><path fill="#b84b37" d="M-29 -37L0 -59 29 -37Z"/>
    </g>
    <g stroke="#292139" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">
      <path fill="#39293c" d="M282 280 Q248 10 388 32 Q520 20 490 300 L456 346H312Z"/>
      <path fill="#ee7950" d="M236 444Q234 330 354 304H418Q534 330 534 444Z"/>
      <path fill="#e59b76" d="M351 250V312Q384 360 417 312V250Z"/>
      <ellipse cx="384" cy="174" rx="91" ry="112" fill="#ffc19a"/>
      <path fill="#39293c" d="M288 169Q262 20 395 42 Q504 50 479 181Q435 158 411 93 Q365 144 288 169Z"/>
      <path fill="none" d="M321 163q15 -10 30 -4M413 159q15 -6 30 4M381 185l-6 25 11 2"/>
      <g fill="none"><circle cx="339" cy="185" r="33"/><circle cx="428" cy="185" r="33"/><path d="M372 183Q384 177 395 183"/></g>
      <g fill="#292139"><ellipse cx="339" cy="184" rx="4" ry="${i===19?1:8}"/><ellipse cx="427" cy="184" rx="4" ry="${i===19?1:8}"/></g>
      <path fill="#9d4149" d="M364 233Q384 238 404 233Q384 ${238+open*3} 364 233Z"/>
      <path fill="#fff4d9" d="M349 299L384 334 350 370 312 319Z M418 299L384 334 418 370 456 319Z"/>
    </g>
  </svg>`;
  await sharp(Buffer.from(svg)).png().toFile(process.env.HOME + '/face' + i + '.png');
}
JS
ffmpeg -v error -y -framerate 12 -i "$HOME/face%d.png" -c:v libx264 -preset veryfast -pix_fmt yuv420p "$HOME/mouth.mp4"
ffmpeg -v error -y -stream_loop -1 -i "$HOME/mouth.mp4" -f lavfi -i "anullsrc=r=48000:cl=mono" -t 68 -c:v copy -c:a aac "$DEMO_CLIP"

# Use the same upload route with the supplied transcript only on this disposable Studio.
cat > .paper-demo.ts <<'TS'
import fs from "node:fs";
import { handleRawClipRoute } from "./backend/server/routes/rawClip";
const transcript = JSON.parse(fs.readFileSync(process.env.HOME + "/words.json", "utf8"));
async function run() {
  const { createServer } = await import("./editor/node_modules/vite/dist/node/index.js");
  const server = await createServer({ root: "editor", server: { host: "127.0.0.1", port: 4181, strictPort: true },
    plugins: [{ name: "timed-words", enforce: "pre", configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";
        if (!/^\/api\/raw-clip\/(start\?|jobs\/)/.test(url)) return next();
        handleRawClipRoute(req, res, url, { transcript, serveFile: () => {},
          sendJson: (r, status, data) => { r.writeHead(status, {"Content-Type":"application/json"}); r.end(JSON.stringify(data)); }
        });
      });
    }}] });
  await server.listen();
}
run();
TS
node_modules/.bin/tsx .paper-demo.ts >/tmp/studio-proof.log 2>&1 &
STUDIO_PID=$!
CHROME_PID=""
cleanup() {
  [ -n "$CHROME_PID" ] && kill "$CHROME_PID" 2>/dev/null || true
  kill "$STUDIO_PID" 2>/dev/null || true
}
trap 'tail -20 /tmp/studio-proof.log; cleanup' EXIT

"$CHROME_BIN" \
  --no-sandbox \
  --mute-audio \
  --disable-infobars \
  --disable-gpu \
  --disable-dev-shm-usage \
  --disable-extensions \
  --password-store=basic \
  --no-first-run \
  --no-default-browser-check \
  --window-size=1280,720 \
  --window-position=0,0 \
  --remote-debugging-port="$CDP_PORT" \
  --user-data-dir="$HOME/chrome-proof" \
  "about:blank" >/tmp/chrome-proof.log 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 80); do
  if curl -sf "http://127.0.0.1:$PORT/" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

node --input-type=module - "$DEMO_CLIP" <<'EOF'
const clipPath = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitCdp() {
  for (let i = 0; i < 160; i++) {
    try {
      const res = await fetch("http://127.0.0.1:9235/json/list");
      const list = await res.json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(150);
  }
  throw new Error("Chrome page did not open");
}

const ws = new WebSocket(await waitCdp());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) rej(new Error(m.error.message));
    else res(m.result);
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const mid = ++id;
  pending.set(mid, { res, rej });
  ws.send(JSON.stringify({ id: mid, method, params }));
});
const evalJs = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result?.value;
};
const waitFor = async (sel, ms = 14000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await evalJs(`Boolean(document.querySelector(${JSON.stringify(sel)}))`)) return;
    await sleep(120);
  }
  throw new Error("Timed out waiting for " + sel);
};

await send("DOM.enable");
await send("Page.navigate", { url: "http://127.0.0.1:4181/#films" });

// Dismiss First-start onboarding ("Later") if shown.
await waitFor('[data-testid="films-home"]', 20000);
for (let i = 0; i < 20; i++) {
  const clicked = await evalJs(`(() => {
    const b = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === 'Later');
    if (b) { b.click(); return true; }
    return false;
  })()`);
  if (clicked) break;
  await sleep(120);
}
await waitFor('[data-testid="start-drop-clip-btn"]');
await sleep(1200);

// 1. Attach made-up clip in existing StartBox ("Drop a video of yourself") + tick consent + Start.
const doc = await send("DOM.getDocument", { depth: -1 });
const inputNode = await send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: '[data-testid="start-drop-clip-input"]' });
await send("DOM.setFileInputFiles", { nodeId: inputNode.nodeId, files: [clipPath] });
await waitFor('[data-testid="start-clip-card"]');
await sleep(1200);
await evalJs(`document.querySelector('[data-testid="start-clip-consent"]').click()`);
await sleep(900);
await evalJs(`document.querySelector('[data-testid="start-submit-btn"]').click()`);
await waitFor('[data-testid="clip-progress"]');
await waitFor('[data-testid="paper-cut-view"]', 24000);
await waitFor('[data-testid="pp-cut-chip"]');
await sleep(1600);

// Select the struck-through cut slip -> switch As filmed -> click Keep it (one click restores cut).
await evalJs(`document.querySelector('[data-testid="pp-cut-chip"]')?.click()`);
await sleep(1100);
await evalJs(`document.querySelector('[data-testid="pp-cut-mode-raw"]')?.click()`);
await sleep(1100);
await evalJs(`document.querySelector('[data-testid="pp-cut-toggle"]')?.click()`);
await sleep(1600);

const expectToggle = async (label) => {
  for (let i=0;i<45;i++) {
    if (await evalJs(`document.querySelector('[data-testid="pp-cut-toggle"]')?.textContent.trim() === "${label}"`)) return;
    await sleep(100);
  }
  throw Error("Expected " + label + ": " + await evalJs("document.body.innerText.slice(-700)"));
};
await expectToggle("Cut it");
await evalJs(`document.querySelector('[data-testid="pp-cut-mode-cut"]').click()`);
await sleep(700);
await evalJs(`document.querySelector('[data-testid="pp-cut-toggle"]').click()`);
await expectToggle("Keep it");
await sleep(1400);

// 3. Click "Open film" -> existing Film page (#1113 processing screen, no second one), then "Watch the rough draft" in Wide and Tall.
await evalJs(`document.querySelector('[data-testid="pp-open-film"]')?.click()`);
await waitFor('[data-testid="film-processing-screen"]', 10000);
await sleep(1600);
await evalJs(`document.querySelector('[data-testid="watch-rough-draft"]')?.click()`);
await waitFor('[data-film-preview][data-preview-state="ready"]');
await sleep(1900);
await evalJs(`document.querySelector('[aria-label="Tall, for Reels and Shorts"]').click()`);
await waitFor('[data-testid="watch-rough-draft"]');
await evalJs(`document.querySelector('[data-testid="watch-rough-draft"]').click()`);
await waitFor('[data-film-preview][data-preview-state="ready"]');
await sleep(2100);
ws.close();
EOF
