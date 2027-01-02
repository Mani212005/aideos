#!/usr/bin/env bash
# File Description: Record the Mix panel in Studio at wide (1280x720) and narrow (900x720) widths to verify the trimmed copy ("No music.", "No sound effects.", no helper lines) and panel layout.
# Stand-in: voiceover spoken by macOS say
# Inputs and outputs: Isolated hello-scene copy in AIDEOS_VIDEOS_DIR -> continuous Chrome CDP session showing the Mix panel at wide and narrow widths.
# Used by: scripts/proof/record-mac.mjs for Mix panel UI verification.
set -euo pipefail

PORT="${PROOF_STUDIO_PORT:-4182}"
CDP_PORT="${PROOF_CDP_PORT:-9222}"
CHROME_BIN="${PROOF_CHROME_BIN:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')}"
FILM_ID="mix-panel-demo"
FILM_DIR="$AIDEOS_VIDEOS_DIR/$FILM_ID"
SERVER_LOG="$RUNNER_TEMP/vite-mix-proof.log"
CHROME_PROFILE="$RUNNER_TEMP/chrome-mix-proof"
SERVER_PID=""
CHROME_PID=""

cleanup() {
  if [[ -n "$CHROME_PID" ]]; then
    pkill -P "$CHROME_PID" 2>/dev/null || true
    kill "$CHROME_PID" 2>/dev/null || true
  fi
  if [[ -n "$SERVER_PID" ]]; then
    pkill -P "$SERVER_PID" 2>/dev/null || true
    kill "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

cp -R "$AIDEOS_VIDEOS_DIR/hello-scene" "$FILM_DIR"
mkdir -p "$CHROME_PROFILE"

say -r 165 -o "$RUNNER_TEMP/voiceover.aiff" "A tiny scene film: one persistent stage. Each beat transforms what is already there."
ffmpeg -loglevel error -y -i "$RUNNER_TEMP/voiceover.aiff" -ar 48000 -ac 1 -c:a pcm_s16le "$FILM_DIR/voiceover.wav"
rm -f "$RUNNER_TEMP/voiceover.aiff"
VO_DUR=$(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "$FILM_DIR/voiceover.wav")

FILM_DIR="$FILM_DIR" FILM_ID="$FILM_ID" VO_DUR="$VO_DUR" node <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const filmPath = path.join(process.env.FILM_DIR, "film.json");
const film = JSON.parse(fs.readFileSync(filmPath, "utf8").replaceAll("examples/hello-scene/", `videos/${process.env.FILM_ID}/`));
film.id = process.env.FILM_ID;
film.title = "Mix Panel Check";
film.voiceover = { src: `videos/${process.env.FILM_ID}/voiceover.wav`, durationSec: Number((Number(process.env.VO_DUR) || 5).toFixed(2)) };
delete film.soundtrack;
fs.writeFileSync(filmPath, JSON.stringify(film, null, 2));
NODE

(
  cd editor
  AIDEOS_VIDEOS_DIR="$AIDEOS_VIDEOS_DIR" ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1
) >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 80); do
  if curl -sf "http://127.0.0.1:$PORT/api/films" >/dev/null 2>&1; then
    break
  fi
  sleep 0.15
done

HEADLESS_FLAGS=()
if [[ "${PROOF_MAC:-0}" == "1" ]]; then
  HEADLESS_FLAGS=(--headless=new)
fi

"$CHROME_BIN" \
  "${HEADLESS_FLAGS[@]}" \
  --test-type \
  --remote-debugging-port="$CDP_PORT" \
  --no-sandbox \
  --disable-gpu \
  --disable-dev-shm-usage \
  --disable-extensions \
  --disable-background-networking \
  --mute-audio \
  --use-mock-keychain \
  --password-store=basic \
  --no-first-run \
  --no-default-browser-check \
  --user-data-dir="$CHROME_PROFILE" \
  --window-position=0,0 \
  --window-size=1280,720 \
  "http://127.0.0.1:$PORT/?film=$FILM_ID#cut" \
  >/dev/null 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 60); do
  targets=$(curl -sf "http://127.0.0.1:$CDP_PORT/json/list" 2>/dev/null || true)
  if [[ "$targets" == *"webSocketDebuggerUrl"* ]]; then
    break
  fi
  sleep 0.15
done

CDP_PORT="$CDP_PORT" node <<'NODE'
const cdpPort = process.env.CDP_PORT;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const target = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
      if (target) {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((res, rej) => {
          ws.addEventListener("open", res, { once: true });
          ws.addEventListener("error", rej, { once: true });
        });
        let seq = 0;
        const pending = new Map();
        ws.addEventListener("message", (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.id && pending.has(msg.id)) {
            const p = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message));
            else p.resolve(msg.result ?? {});
          }
        });
        const send = (method, params = {}) =>
          new Promise((resolve, reject) => {
            const id = ++seq;
            pending.set(id, { resolve, reject });
            ws.send(JSON.stringify({ id, method, params }));
          });
        const evalJs = async (expression) => {
          const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "JS error");
          return r.result?.value;
        };
        return { ws, send, evalJs };
      }
    } catch {}
    await wait(150);
  }
  throw new Error("Chrome CDP target did not appear");
}

async function waitFor(evalJs, expr, label, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evalJs(expr)) return;
    await wait(150);
  }
  const txt = await evalJs(`(document.body?.innerText || "").slice(0, 400)`).catch(() => ""); throw new Error(`Timed out waiting for ${label}; url=${await evalJs("location.href").catch(()=>"")} text=${JSON.stringify(txt)}`);
}

async function clickEl(send, evalJs, findExpr) {
  const info = await evalJs(`(() => {
    const el = ${findExpr};
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
  if (!info || info.w <= 0 || info.h <= 0) throw new Error(`Missing clickable element: ${findExpr}`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: info.x, y: info.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: info.x, y: info.y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: info.x, y: info.y, button: "left", clickCount: 1 });
}

(async () => {
  const { ws, send, evalJs } = await connect();
  try {
    // 1. Wide layout (1280x720, xl:static docked Mix panel).
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await waitFor(
      evalJs,
      `Boolean(document.querySelector('[data-film-host]')) || Array.from(document.querySelectorAll('button')).some((b) => ['Later', 'Watch the rough draft'].includes(b.textContent?.trim() || ''))`,
      "Studio screen",
    );
    if (await evalJs(`Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Later')`)) {
      await clickEl(send, evalJs, `Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Later')`);
      await wait(400);
    }
    if (await evalJs(`Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'Watch the rough draft')`)) {
      await clickEl(send, evalJs, `Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Watch the rough draft')`);
    }
    await waitFor(evalJs, `Boolean(document.querySelector('[data-film-host]'))`, "Studio stage");
    await wait(800);

    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Music')`);
    await wait(350);
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('button, [role="menuitem"]')).find((b) => b.textContent?.includes('Music and sound effects'))`);
    await waitFor(evalJs, `Boolean(document.querySelector('aside[aria-label="Soundtrack mix"]'))`, "Mix panel");

    const text = await evalJs(`document.querySelector('aside[aria-label="Soundtrack mix"]')?.innerText || ''`);
    if (text.includes("Music and effects stay under the narration")) throw new Error("Removed Mix intro helper line is still present");
    if (text.includes("Ask your agent to add a soundtrack")) throw new Error("Removed Music empty helper line is still present");
    if (!text.includes("No music.")) throw new Error(`Expected 'No music.' in Mix panel, got: ${text}`);
    if (!text.includes("No sound effects.")) throw new Error(`Expected 'No sound effects.' in Mix panel, got: ${text}`);
    await wait(2200);

    // Open Add effect picker at wide to verify clean layout without helper text.
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('aside[aria-label="Soundtrack mix"] button')).find((b) => b.textContent?.includes('Add effect'))`);
    await waitFor(evalJs, `Boolean(document.querySelector('[data-testid="sfx-library-picker"]'))`, "SFX picker");
    await wait(1600);

    // 2. Narrow layout (900x720, overlay Mix panel below xl breakpoint).
    await send("Emulation.setDeviceMetricsOverride", { width: 900, height: 720, deviceScaleFactor: 1, mobile: false });
    await wait(1600);
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('aside[aria-label="Soundtrack mix"] button')).find((b) => b.textContent?.includes('Add effect'))`);
    await wait(1800);

    // Return to wide cleanly.
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await wait(1000);
  } finally {
    ws.close();
  }
})();
NODE
