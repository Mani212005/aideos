#!/usr/bin/env bash
# File Description: Record a continuous Studio walkthrough of sound effects: picking a real recorded foley effect, auditioning it, placing it at a moment, moving it, setting its volume, removing it, and undoing.
# Inputs and outputs: Isolated sfx-demo fixture and local audio cache in AIDEOS_VIDEOS_DIR -> visible Studio walkthrough on Xvfb display captured by record.sh.
# Used by: .github/workflows/record-proof.yml before publishing the sound-effects PR.
set -euo pipefail

PORT=4178
FILM_ID="sfx-demo"
FILM_DIR="$AIDEOS_VIDEOS_DIR/$FILM_ID"
CACHE_DIR="$AIDEOS_VIDEOS_DIR/.audio-library"
LIB_OVERRIDE="$RUNNER_TEMP/sfx-library.json"
SERVER_LOG="$RUNNER_TEMP/vite-sfx-proof.log"
CHROME_PROFILE="$RUNNER_TEMP/chrome-sfx-proof"
SERVER_PID=""
CHROME_PID=""

cleanup() {
  [[ -n "$CHROME_PID" ]] && kill "$CHROME_PID" 2>/dev/null || true
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT

cp -R "$AIDEOS_VIDEOS_DIR/hello-scene" "$FILM_DIR"
mkdir -p "$CACHE_DIR" "$CHROME_PROFILE"
ffmpeg -loglevel error -y -f lavfi -i anullsrc=r=44100:cl=mono -t 10 -c:a pcm_s16le "$FILM_DIR/voiceover.wav"

node - "$FILM_DIR" "$FILM_ID" "$CACHE_DIR" "$LIB_OVERRIDE" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const [, , filmDir, filmId, cacheDir, libOverride] = process.argv;
const filmPath = path.join(filmDir, "film.json");
const rawText = fs.readFileSync(filmPath, "utf8").replaceAll("examples/hello-scene/", `videos/${filmId}/`);
const film = JSON.parse(rawText);
film.id = filmId;
film.title = "Sound Effects Walkthrough";
film.voiceover = { src: `videos/${filmId}/voiceover.wav`, durationSec: 10 };
delete film.soundtrack;
fs.writeFileSync(filmPath, JSON.stringify(film, null, 2));

const committed = JSON.parse(fs.readFileSync(path.join(process.cwd(), "src/dl/audio/library.json"), "utf8"));
const items = committed.items.map((item, idx) => {
  if (item.kind === "sfx" && item.foley === true && item.licence.attribution === null) {
    const wavPath = path.join(cacheDir, `${item.id}.wav`);
    const dur = Math.min(0.8, Math.max(0.25, item.durationSec || 0.4));
    const hz = 420 + (idx % 7) * 90;
    execFileSync("ffmpeg", [
      "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", `sine=frequency=${hz}:duration=${dur}:sample_rate=44100`,
      "-af", "volume=-14dB,afade=t=out:st=0.05:d=0.2",
      "-c:a", "pcm_s16le", wavPath,
    ]);
    const buf = fs.readFileSync(wavPath);
    return {
      ...item,
      url: `https://example.com/proof/${item.id}.wav`,
      archivePath: undefined,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
      bytes: buf.length,
      durationSec: dur,
    };
  }
  return item;
});
fs.writeFileSync(libOverride, JSON.stringify({ ...committed, items }, null, 2));
NODE

(
  cd editor
  AIDEOS_VIDEOS_DIR="$AIDEOS_VIDEOS_DIR" AIDEOS_AUDIO_LIBRARY="$LIB_OVERRIDE" \
    ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1
) >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 80); do
  if curl -sf "http://127.0.0.1:$PORT/api/films" >/dev/null 2>&1; then
    break
  fi
  sleep 0.15
done

CHROME_BIN=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
"$CHROME_BIN" \
  --test-type \
  --remote-debugging-port=9222 \
  --no-sandbox \
  --disable-gpu \
  --disable-dev-shm-usage \
  --disable-extensions \
  --disable-background-networking \
  --autoplay-policy=no-user-gesture-required \
  --mute-audio \
  --no-first-run \
  --no-default-browser-check \
  --user-data-dir="$CHROME_PROFILE" \
  --window-position=0,0 \
  --window-size=1280,720 \
  --app="http://127.0.0.1:$PORT/?film=$FILM_ID#cut" \
  >/dev/null 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:9222/json/list" | grep -q "webSocketDebuggerUrl"; then
    break
  fi
  sleep 0.15
done

CHROME_WIN=$(timeout 5 xdotool search --sync --onlyvisible --class 'chrome|chromium' 2>/dev/null | tail -1 || true)
if [[ -n "$CHROME_WIN" ]]; then
  xdotool windowmove "$CHROME_WIN" 0 0 windowsize "$CHROME_WIN" 1280 720 windowactivate "$CHROME_WIN" 2>/dev/null || true
fi

node - <<'NODE'
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function connectCdp() {
  for (let i = 0; i < 60; i++) {
    try {
      const pages = await (await fetch("http://127.0.0.1:9222/json/list")).json();
      const target = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
      if (target) {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.addEventListener("open", resolve, { once: true });
          ws.addEventListener("error", reject, { once: true });
        });
        let seq = 0;
        const pending = new Map();
        ws.addEventListener("message", (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else resolve(msg.result);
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
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "JS evaluation failed");
          return r.result ? r.result.value : undefined;
        };
        return { ws, send, evalJs };
      }
    } catch {
      // Wait for Chrome CDP socket.
    }
    await wait(150);
  }
  throw new Error("Chrome CDP page target did not appear");
}

async function waitForExpr(evalJs, expr, label, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evalJs(expr)) return;
    await wait(120);
  }
  throw new Error(`Timed out waiting for ${label}`);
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
  const { ws, send, evalJs } = await connectCdp();
  try {
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-film-host]'))`, "Studio film stage", 20000);
    await wait(1200);

    // 1. Open Mix panel via Music row menu.
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Music')`);
    await wait(400);
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('button, [role="menuitem"]')).find((b) => b.textContent?.includes('Music and sound effects'))`);
    await waitForExpr(evalJs, `Boolean(document.querySelector('aside[aria-label="Soundtrack mix"]'))`, "Mix panel");
    await wait(1000);

    // 2. Open real-recordings sound effects picker, set 3.00s, audition Air woosh, and place it.
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('aside[aria-label="Soundtrack mix"] button')).find((b) => b.textContent?.includes('Add effect'))`);
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-testid="sfx-library-picker"]'))`, "SFX picker");
    await wait(900);
    await evalJs(`(() => {
      const input = document.querySelector('#add-sfx-time');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '3.00');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await clickEl(send, evalJs, `document.querySelector('button[aria-label="Preview Air woosh"]')`);
    await wait(900);
    await clickEl(send, evalJs, `document.querySelector('[data-sfx-pick="whoosh-soft"]')`);
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-testid="sfx-row-0"]'))`, "placed SFX row 0");
    await wait(1100);

    // 3. Place a second real recording (Typewriter soft click) at 5.50s.
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('aside[aria-label="Soundtrack mix"] button')).find((b) => b.textContent?.includes('Add effect'))`);
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-testid="sfx-library-picker"]'))`, "SFX picker 2");
    await evalJs(`(() => {
      const input = document.querySelector('#add-sfx-time');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '5.50');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await wait(500);
    await clickEl(send, evalJs, `document.querySelector('[data-sfx-pick="typewriter-click"]')`);
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-testid="sfx-row-1"]'))`, "placed SFX row 1");
    await wait(1100);

    // 4. Move Air woosh from 3.00s to 2.25s with Enter.
    await evalJs(`(() => {
      const input = document.querySelector('#sfx-time-0');
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '2.25');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await waitForExpr(evalJs, `document.querySelector('[data-testid="sfx-row-0"]')?.textContent?.includes('0:02') && document.querySelector('#sfx-time-0')?.value === '2.25'`, "moved row 0");
    await wait(1000);

    // 5. Lower Typewriter soft click volume to 45%.
    await evalJs(`(() => {
      const slider = document.querySelector('input[name="sfx-volume-1"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(slider, '0.45');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    })()`);
    await waitForExpr(evalJs, `document.querySelector('[data-testid="sfx-row-1"] output')?.textContent === '45%'`, "row 1 volume 45%");
    await wait(1100);

    // 6. Remove Air woosh, then Undo ("Remove sound effect") to bring it back.
    await clickEl(send, evalJs, `document.querySelector('[data-testid="sfx-row-0"] button[aria-label^="Remove "]')`);
    await waitForExpr(evalJs, `!document.querySelector('[data-testid="sfx-row-1"]') && document.querySelector('[data-testid="sfx-row-0"]')?.textContent?.includes('Typewriter soft click')`, "removed row 0");
    await wait(1100);
    await clickEl(send, evalJs, `document.querySelector('button[aria-label="Undo"]')`);
    await waitForExpr(evalJs, `document.body.innerText.includes('Undo "Remove sound effect"?')`, "undo confirmation dialog");
    await wait(600);
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent?.trim() === 'Undo')`);
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-testid="sfx-row-1"]')) && document.querySelector('#sfx-time-0')?.value === '2.25'`, "undo restored row 0");
    await wait(1400);
  } finally {
    ws.close();
  }
})();
NODE
