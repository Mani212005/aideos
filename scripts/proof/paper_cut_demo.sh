#!/usr/bin/env bash
# File Description: Show the Paper Cut raw-clip flow inside the existing Studio pages (StartBox drop + consent, PaperPage inline struck-through cuts + Needs your ear filter + PaperCutBar As cut / As filmed + Keep it, and existing Film page Wide and Tall) using made-up silent footage only.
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

# 1. Create a tiny 100% muted made-up test clip (color bars, no speech/audio) for dropping in StartBox.
DEMO_CLIP="$HOME/made-up-clip.mp4"
ffmpeg -v error -y -f lavfi -i "testsrc2=size=640x360:rate=24:duration=8" -c:v libx264 -pix_fmt yuv420p -an "$DEMO_CLIP"

# 2. Seed a clean raw-clip film (paper-cut-sample, no scene/design yet, silent WAV placeholders, zero voice) so the demo shows inline cuts, Needs your ear, As cut / As filmed, Keep it, #1113's FilmProcessingScreen, and Watch the rough draft in Wide and Tall.
SAMPLE="$AIDEOS_VIDEOS_DIR/paper-cut-sample"
mkdir -p "$SAMPLE/raw-clip" "$SAMPLE/assets/demo1234"
cp "$DEMO_CLIP" "$SAMPLE/assets/demo1234/master.mp4"
ffmpeg -v error -y -f lavfi -i "anullsrc=r=48000:cl=mono" -t 8 -c:a pcm_s16le "$SAMPLE/raw-clip/raw.wav"
ffmpeg -v error -y -f lavfi -i "anullsrc=r=48000:cl=mono" -t 6 -c:a pcm_s16le "$SAMPLE/raw-clip/master.wav"
cp "$SAMPLE/raw-clip/master.wav" "$SAMPLE/voiceover.wav"
cat > "$SAMPLE/film.json" <<'JSON'
{
  "schemaVersion": "1.0.0",
  "id": "paper-cut-sample",
  "title": "Paper Cut Sample",
  "fps": 30,
  "accent": "#635BFF",
  "theme": { "background": "paper-white", "fontFamily": "geist", "accent": "#635BFF" },
  "chapters": ["Paper Cut Sample"],
  "canvas": {
    "nodes": [
      { "id": "clip", "label": "Paper Cut Sample", "x": -200, "y": -100, "w": 230, "h": 70 },
      { "id": "end", "label": "End", "x": 160, "y": -100, "w": 230, "h": 70 }
    ],
    "edges": [{ "from": "clip", "to": "end", "dashed": false }]
  },
  "shots": [
    { "id": "shot-1", "ch": "Paper Cut Sample", "dur": 5, "look": "clip", "move": "cut", "stage": "none", "drift": false, "zoom": 1, "scriptText": "Every morning we check the lamp.", "blocks": [] },
    { "id": "shot-2", "ch": "Paper Cut Sample", "dur": 5, "look": "end", "move": "cut", "stage": "none", "drift": false, "zoom": 1, "scriptText": "Look at the glass in the hall.", "blocks": [] }
  ],
  "videoClips": [
    { "id": "vc-1", "src": "videos/paper-cut-sample/assets/demo1234/master.mp4", "position": 0, "start": 0, "end": 4, "sourceDuration": 4, "width": 640, "height": 360, "fit": "cover", "opacity": 1, "volume": 1, "muted": true }
  ],
  "captions": "bottom",
  "voiceover": { "src": "videos/paper-cut-sample/voiceover.wav", "durationSec": 6, "voice": "own-clip" }
}
JSON
cat > "$SAMPLE/raw-clip/cutlist.json" <<'JSON'
{
  "schema": "aideos.raw-clip-cutlist/1",
  "filmId": "paper-cut-sample",
  "title": "Paper Cut Sample",
  "assetId": "demo1234",
  "assetMasterRel": "assets/demo1234/master.mp4",
  "originalName": "made-up-clip.mp4",
  "width": 640,
  "height": 360,
  "rawDurationSec": 8,
  "cleanedDurationSec": 6,
  "noSpeech": false,
  "badSound": false,
  "veryLong": false,
  "words": [
    { "word": "Every", "start": 0.2, "end": 0.5 },
    { "word": "morning", "start": 0.5, "end": 0.9 },
    { "word": "we", "start": 0.9, "end": 1.1 },
    { "word": "Every", "start": 1.5, "end": 1.8 },
    { "word": "morning", "start": 1.8, "end": 2.2 },
    { "word": "we", "start": 2.2, "end": 2.4 },
    { "word": "check", "start": 2.4, "end": 2.8 },
    { "word": "the", "start": 2.8, "end": 3.0 },
    { "word": "lamp.", "start": 3.0, "end": 3.5 },
    { "word": "Look", "start": 4.2, "end": 4.5 },
    { "word": "at", "start": 4.5, "end": 4.7 },
    { "word": "the", "start": 4.7, "end": 4.9 },
    { "word": "glass", "start": 4.9, "end": 5.3 },
    { "word": "in", "start": 5.3, "end": 5.5 },
    { "word": "the", "start": 5.5, "end": 5.7 },
    { "word": "room.", "start": 5.7, "end": 6.1 },
    { "word": "Look", "start": 6.3, "end": 6.6 },
    { "word": "at", "start": 6.6, "end": 6.8 },
    { "word": "the", "start": 6.8, "end": 7.0 },
    { "word": "glass", "start": 7.0, "end": 7.4 },
    { "word": "in", "start": 7.4, "end": 7.6 },
    { "word": "the", "start": 7.6, "end": 7.75 },
    { "word": "hall.", "start": 7.75, "end": 7.95 }
  ],
  "cuts": [
    {
      "id": "cut-1",
      "kind": "retake",
      "start": 0.2,
      "end": 1.3,
      "outputSec": 0.2,
      "text": "Every morning we",
      "reason": "Replaced by a later complete reading.",
      "flagged": false,
      "status": "cut"
    },
    {
      "id": "cut-2",
      "kind": "pause",
      "start": 3.5,
      "end": 4.2,
      "outputSec": 2.4,
      "text": "(0.7s pause)",
      "reason": "Shortened long pause.",
      "flagged": false,
      "status": "cut"
    },
    {
      "id": "cut-3",
      "kind": "retake",
      "start": 4.2,
      "end": 6.1,
      "outputSec": 2.7,
      "text": "Look at the glass in the room.",
      "keptText": "Look at the glass in the hall.",
      "reason": "Possible repeated line with word differences; both kept for your ear.",
      "flagged": true,
      "status": "kept"
    }
  ],
  "keptSegments": [
    { "start": 0, "end": 0.2, "outputStart": 0, "outputEnd": 0.2, "crossfadeSec": 0 },
    { "start": 1.3, "end": 3.5, "outputStart": 0.2, "outputEnd": 2.4, "crossfadeSec": 0.025 },
    { "start": 4.2, "end": 8.0, "outputStart": 2.4, "outputEnd": 6.2, "crossfadeSec": 0.025 }
  ],
  "rawAudioUrl": "/api/raw-clip/audio/paper-cut-sample/raw.wav",
  "masterAudioUrl": "/api/raw-clip/audio/paper-cut-sample/master.wav",
  "updatedAt": "2026-12-30T00:00:00.000Z"
}
JSON

# Start Vite directly and launch Chrome in parallel.
node editor/node_modules/vite/bin/vite.js editor --host 127.0.0.1 --port "$PORT" --strictPort >/tmp/studio-proof.log 2>&1 &
STUDIO_PID=$!
CHROME_PID=""
cleanup() {
  [ -n "$CHROME_PID" ] && kill "$CHROME_PID" 2>/dev/null || true
  kill "$STUDIO_PID" 2>/dev/null || true
}
trap cleanup EXIT

"$CHROME_BIN" \
  --no-sandbox \
  --mute-audio \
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
await waitFor('[data-testid="paper-cut-view"]', 20000);
await sleep(1600);

// 2. Open paper-cut-sample's existing Script page to show inline struck-through cuts, Needs your ear filter, As cut / As filmed, and Keep it.
await send("Page.navigate", { url: "http://127.0.0.1:4181/?film=paper-cut-sample#script" });
await waitFor('[data-testid="paper-cut-view"]', 15000);
await sleep(1800);

// Select the struck-through cut slip -> switch As filmed -> click Keep it (one click restores cut).
await evalJs(`document.querySelector('[data-testid="pp-cut-chip"]')?.click()`);
await sleep(1100);
await evalJs(`document.querySelector('[data-testid="pp-cut-mode-raw"]')?.click()`);
await sleep(1100);
await evalJs(`document.querySelector('[data-testid="pp-cut-toggle"]')?.click()`);
await sleep(1600);

// Toggle "Needs your ear" filter to show flagged repeat with kept reading.
await evalJs(`document.querySelector('[data-testid="pp-filter-ear"]')?.click()`);
await sleep(1600);

// 3. Click "Open film" -> existing Film page (#1113 processing screen, no second one), then "Watch the rough draft" in Wide and Tall.
await evalJs(`document.querySelector('[data-testid="pp-open-film"]')?.click()`);
await waitFor('[data-testid="film-processing-screen"]', 10000);
await sleep(1600);
await evalJs(`document.querySelector('[data-testid="watch-rough-draft"]')?.click()`);
await sleep(1800);
await evalJs(`document.querySelector('[aria-label="Tall, for Reels and Shorts"]')?.click()`);
await sleep(500);
await evalJs(`document.querySelector('[data-testid="watch-rough-draft"]')?.click()`);
await sleep(1800);
await evalJs(`document.querySelector('[aria-label="Wide"]')?.click()`);
await sleep(1200);
ws.close();
EOF
