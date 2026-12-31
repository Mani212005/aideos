#!/usr/bin/env bash
# File Description: Record a continuous muted Studio walkthrough of Saved Versions (Side Shelf, prefilled save, looking at an older cut, slow Side-by-Side comparison with single-sound switching, phone comparison and bottom sheet, going back with flat auto-checkpoint, and instant Undo).
# Inputs and outputs: Isolated a-coffee-demo fixture in AIDEOS_VIDEOS_DIR -> visible Studio walkthrough on Xvfb display captured by record.sh.
# Used by: .github/workflows/record-proof.yml before publishing the Saved Versions UI PR.
set -euo pipefail

PORT=4177
FILM_ID="a-coffee-demo"
FILM_DIR="$AIDEOS_VIDEOS_DIR/$FILM_ID"
SERVER_LOG="$RUNNER_TEMP/vite-proof.log"
CHROME_PROFILE="$RUNNER_TEMP/chrome-proof-profile"
SERVER_PID=""
CHROME_PID=""

cleanup() {
  [[ -n "$CHROME_PID" ]] && kill "$CHROME_PID" 2>/dev/null || true
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT

# 1. Start Vite immediately in parallel with fixture setup so the Studio comes up as fast as possible.
cp -R "$AIDEOS_VIDEOS_DIR/hello-scene" "$FILM_DIR"
mkdir -p "$FILM_DIR/reel" "$CHROME_PROFILE"
ffmpeg -loglevel error -y -f lavfi -i anullsrc=r=44100:cl=mono -t 10 -c:a pcm_s16le "$FILM_DIR/voiceover.wav" &
ffmpeg -loglevel error -y -f lavfi -i anullsrc=r=44100:cl=mono -t 9 -c:a pcm_s16le "$FILM_DIR/reel/voiceover.wav" &
wait

node - "$FILM_DIR" "$FILM_ID" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const filmDir = process.argv[2];
const filmId = process.argv[3];
const filmPath = path.join(filmDir, "film.json");
const rawText = fs.readFileSync(filmPath, "utf8").replaceAll("examples/hello-scene/", `videos/${filmId}/`);
const film = JSON.parse(rawText);
film.id = filmId;
film.title = "How Coffee Wakes You Up";
film.voiceover = { src: `videos/${filmId}/voiceover.wav`, durationSec: 10 };
fs.writeFileSync(filmPath, JSON.stringify(film, null, 2));

const reel = JSON.parse(JSON.stringify(film));
reel.title = "How Coffee Wakes You Up (Short)";
reel.voiceover = { src: `videos/${filmId}/reel/voiceover.wav`, durationSec: 9 };
if (Array.isArray(reel.shots) && reel.shots.length >= 2) {
  reel.shots = reel.shots.slice(0, 2).map((s) => ({ ...s, dur: 4.5 }));
}
fs.writeFileSync(path.join(filmDir, "reel", "film.json"), JSON.stringify(reel, null, 2));
NODE

(
  cd editor
  AIDEOS_VIDEOS_DIR="$AIDEOS_VIDEOS_DIR" ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1
) >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:$PORT/api/films" >/dev/null 2>&1; then
    break
  fi
  sleep 0.15
done

# 2. Launch a clean muted Chrome window filling the 1280x720 Xvfb display (--test-type suppresses the sandbox banner).
CHROME_BIN=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
"$CHROME_BIN" \
  --test-type \
  --remote-debugging-port=9222 \
  --no-sandbox \
  --disable-gpu \
  --disable-dev-shm-usage \
  --disable-extensions \
  --disable-background-networking \
  --mute-audio \
  --no-first-run \
  --no-default-browser-check \
  --user-data-dir="$CHROME_PROFILE" \
  --window-position=0,0 \
  --window-size=1280,720 \
  --app="http://127.0.0.1:$PORT/#cut" \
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

# 3. Drive the full Studio walkthrough (wide + slow side-by-side + phone view + restore + instant undo).
node - "$CHROME_WIN" <<'NODE'
const { execFileSync } = require("node:child_process");
const chromeWin = process.argv[2];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function connectCdp() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch("http://127.0.0.1:9222/json/list");
      const pages = await res.json();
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
      // Wait for Chrome CDP socket to come up.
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
  const diag = await evalJs(`JSON.stringify({ hash: location.hash, text: document.body.innerText.slice(0, 400) })`).catch(() => "");
  throw new Error(`Timed out waiting for ${label}. Page state: ${diag}`);
}

async function waitForSelector(evalJs, selector, timeoutMs = 15000) {
  return waitForExpr(evalJs, `Boolean(document.querySelector(${JSON.stringify(selector)}))`, selector, timeoutMs);
}

async function clickSelector(send, evalJs, selector) {
  await waitForSelector(evalJs, selector);
  const info = await evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    const covered = Boolean(hit && !el.contains(hit) && hit !== el);
    return { x, y, w: r.width, h: r.height, covered };
  })()`);
  if (!info || info.w <= 0 || info.h <= 0) throw new Error(`Missing visible box for ${selector}`);
  if (info.covered) {
    await evalJs(`document.querySelector(${JSON.stringify(selector)})?.click()`);
    return;
  }
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: info.x, y: info.y });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: info.x, y: info.y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: info.x, y: info.y, button: "left", clickCount: 1 });
}

function resizeWindow(x, y, w, h) {
  if (!chromeWin) return;
  try {
    execFileSync("xdotool", ["windowmove", chromeWin, String(x), String(y), "windowsize", chromeWin, String(w), String(h)], { timeout: 3000 });
  } catch {
    // Best-effort resize on Xvfb.
  }
}

(async () => {
  const { ws, send, evalJs } = await connectCdp();
  try {
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: "light" }],
    });

    // Wait for Film stage to be ready and preview drawn.
    await waitForExpr(
      evalJs,
      `Boolean(document.querySelector('[data-film-host]')) && Boolean(document.querySelector('[data-testid="header-versions-btn"]')) && !document.querySelector('fieldset[disabled]')`,
      "Studio film stage ready",
      20000,
    );
    await wait(900);

    // 1. Open Saved Versions Side Shelf (shows empty state and free space).
    await clickSelector(send, evalJs, '[data-testid="header-versions-btn"]');
    await waitForSelector(evalJs, '[data-testid="versions-shelf"]');
    await wait(1200);

    // 2. Save a named version from the prefilled box.
    await clickSelector(send, evalJs, '[data-testid="versions-open-save"]');
    await waitForSelector(evalJs, '[data-testid="versions-name-input"]');
    await wait(700);
    await evalJs(`(() => {
      const input = document.querySelector('[data-testid="versions-name-input"]');
      if (input) { input.focus(); input.select(); }
    })()`);
    await send("Input.insertText", { text: "Before bright look" });
    await wait(500);
    await clickSelector(send, evalJs, '[data-testid="versions-confirm-save"]');
    await waitForSelector(evalJs, '[data-testid^="version-select-"]');
    await wait(1400);

    // 3. Change the live film to a bright paper-white look via the Studio save API (Current film thumbnail follows).
    await evalJs(`(async () => {
      const cur = await (await fetch("/api/films/a-coffee-demo")).json();
      const next = structuredClone(cur.film);
      next.title = "How Coffee Wakes You Up (Bright Cut)";
      next.theme = { background: "paper-white", fontFamily: "geist", accent: "#186044" };
      if (Array.isArray(next.shots) && next.shots[0] && Array.isArray(next.shots[0].blocks) && next.shots[0].blocks[0]) {
        next.shots[0].blocks[0].text = "Bright new look";
      }
      const res = await fetch("/api/films/a-coffee-demo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ film: next, baseRev: cur.rev }),
      });
      if (!res.ok) throw new Error("Save failed: " + res.status);
    })()`);
    await wait(1600);

    // 4. Look at the older dark version (warm bar, only "Looking" on card).
    await clickSelector(send, evalJs, '[data-testid^="version-select-"]');
    await waitForSelector(evalJs, '[data-testid="version-preview-banner"]');
    await wait(1700);

    // 5. Open Side-by-Side Comparison from the banner and dwell slowly so the owner can judge it.
    await clickSelector(send, evalJs, '[data-testid="banner-compare-btn"]');
    await waitForSelector(evalJs, '[data-testid="version-compare-stage"]');
    await wait(2400);

    // 6. Play both in lockstep slowly, switch from Old sound to Today sound, then pause.
    await clickSelector(send, evalJs, '[data-testid="compare-play-btn"]');
    await wait(3400);
    await clickSelector(send, evalJs, '[data-testid="compare-sound-now-badge"]');
    await wait(3200);
    await clickSelector(send, evalJs, '[data-testid="compare-play-btn"]');
    await wait(1500);

    // 7. Show the Phone view (390x720) of Side-by-Side Comparison (stacked Old above Today) and bottom sheet.
    resizeWindow(445, 0, 390, 720);
    await wait(400);
    await evalJs(`document.querySelector('button[aria-label="Close saved versions"]')?.click()`);
    await wait(2600);
    await clickSelector(send, evalJs, '[data-testid="banner-back-to-now"]');
    await wait(400);
    await clickSelector(send, evalJs, '[data-testid="header-versions-btn"]');
    await wait(2400);

    // 8. Return to wide 1280x720, look at the old cut, go back to it (flat auto name, one notice, no Live update), and instant Undo.
    resizeWindow(0, 0, 1280, 720);
    await wait(500);
    await clickSelector(send, evalJs, '[data-testid^="version-select-"]');
    await waitForSelector(evalJs, '[data-testid="banner-restore-btn"]');
    await wait(900);
    await clickSelector(send, evalJs, '[data-testid="banner-restore-btn"]');
    await wait(2500);

    // Instant Undo from the header (no "This can't be reverted" dialog, flat "Before undo, HH:MM" copy kept).
    await clickSelector(send, evalJs, 'button[aria-label="Undo"]');
    await wait(2500);
  } finally {
    ws.close();
  }
})();
NODE
