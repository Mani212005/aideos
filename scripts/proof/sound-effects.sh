#!/usr/bin/env bash
# File Description: Record a continuous Studio walkthrough of real Mixkit sound effects: fetching real library recordings from their true Mixkit URLs, auditioning, placing, moving, setting volume, removing, undoing, and measuring the real aideos-encode production mix at each effect's moment.
# Stand-in: voiceover spoken by macOS say (real Mixkit sound effects fetched from their true URLs)
# Inputs and outputs: Isolated sfx-demo fixture in AIDEOS_VIDEOS_DIR -> continuous Studio walkthrough and live native mix measurement captured on Chrome CDP.
# Used by: scripts/proof/record-mac.mjs before publishing PR #1169.
set -euo pipefail

PORT="${PROOF_STUDIO_PORT:-4178}"
CDP_PORT="${PROOF_CDP_PORT:-9222}"
CHROME_BIN="${PROOF_CHROME_BIN:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')}"
FILM_ID="sfx-demo"
FILM_DIR="$AIDEOS_VIDEOS_DIR/$FILM_ID"
SERVER_LOG="$RUNNER_TEMP/vite-sfx-proof.log"
CHROME_PROFILE="$RUNNER_TEMP/chrome-sfx-proof"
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

# Spoken voiceover (macOS say, normalized to -16 LUFS like production narration; real Mixkit foley recordings are fetched untouched from src/dl/audio/library.json).
if command -v say >/dev/null 2>&1; then
  say -r 165 -o "$RUNNER_TEMP/voiceover.aiff" \
    "A tiny scene film: one persistent stage. Each beat transforms what is already there. Your videos live in the videos folder, outside git."
  ffmpeg -loglevel error -y -i "$RUNNER_TEMP/voiceover.aiff" -af "loudnorm=I=-16:TP=-2:LRA=7" -ar 48000 -ac 1 -c:a pcm_s16le "$FILM_DIR/voiceover.wav"
  rm -f "$RUNNER_TEMP/voiceover.aiff"
else
  echo "macOS say is required to record the spoken voiceover without synthesized tones." >&2
  exit 1
fi

VO_DUR=$(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "$FILM_DIR/voiceover.wav")
FILM_DIR="$FILM_DIR" FILM_ID="$FILM_ID" VO_DUR="$VO_DUR" node <<'NODE'
const fs = require("node:fs");
const path = require("node:path");

const filmDir = process.env.FILM_DIR;
const filmId = process.env.FILM_ID;
const voDur = Math.max(8, Number(process.env.VO_DUR) || 10);
const filmPath = path.join(filmDir, "film.json");
const rawText = fs.readFileSync(filmPath, "utf8").replaceAll("examples/hello-scene/", `videos/${filmId}/`);
const film = JSON.parse(rawText);
film.id = filmId;
film.title = "Sound Effects Walkthrough";
film.voiceover = { src: `videos/${filmId}/voiceover.wav`, durationSec: Number(voDur.toFixed(2)) };
delete film.soundtrack;
fs.writeFileSync(filmPath, JSON.stringify(film, null, 2));
NODE

# Run Studio against the real committed src/dl/audio/library.json (no override, no fake URLs).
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
  --autoplay-policy=no-user-gesture-required \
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

if [[ "${PROOF_MAC:-0}" != "1" ]] && command -v xdotool >/dev/null 2>&1; then
  CHROME_WIN=$(timeout 5 xdotool search --sync --onlyvisible --class 'chrome|chromium' 2>/dev/null | tail -1 || true)
  if [[ -n "$CHROME_WIN" ]]; then
    xdotool windowmove "$CHROME_WIN" 0 0 windowsize "$CHROME_WIN" 1280 720 windowactivate "$CHROME_WIN" 2>/dev/null || true
  fi
fi

# Resolve a built native aideos-render / aideos-encode binary so the production mix is measured live.
RENDER_BIN="${AIDEOS_RENDER_BIN:-}"
if [[ -z "$RENDER_BIN" ]]; then
  for cand in \
    "$PWD/native/target/release/aideos-render" \
    "$PWD/native/target/debug/aideos-render"; do
    if [[ -f "$cand" && -x "$cand" ]]; then
      RENDER_BIN="$cand"
      break
    fi
  done
fi

cat <<'TS' > "$RUNNER_TEMP/run-sfx.ts"
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const repoRoot = process.cwd();

const cdpPort = process.env.CDP_PORT!;
const filmId = process.env.FILM_ID!;
const filmDir = process.env.FILM_DIR!;
const videosDir = process.env.AIDEOS_VIDEOS_DIR!;
const runnerTemp = process.env.RUNNER_TEMP!;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const proofWait = (...args: string[]) => {
  if (process.env.PROOF_WAIT_FILE) execFileSync("proof-wait", args, { stdio: "inherit" });
};

async function connectCdp() {
  for (let i = 0; i < 60; i++) {
    try {
      const pages = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
      const target = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
      if (target?.webSocketDebuggerUrl) {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise<void>((resolve, reject) => {
          ws.addEventListener("open", () => resolve(), { once: true });
          ws.addEventListener("error", reject, { once: true });
        });
        let seq = 0;
        const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
        ws.addEventListener("message", (ev) => {
          const msg = JSON.parse(String(ev.data)) as { id?: number; error?: { message?: string }; result?: Record<string, unknown> };
          if (msg.id && pending.has(msg.id)) {
            const p = pending.get(msg.id)!;
            pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else p.resolve(msg.result ?? {});
          }
        });
        const send = (method: string, params: Record<string, unknown> = {}) =>
          new Promise<Record<string, unknown>>((resolve, reject) => {
            const id = ++seq;
            pending.set(id, { resolve, reject });
            ws.send(JSON.stringify({ id, method, params }));
          });
        const evalJs = async <T = unknown>(expression: string): Promise<T> => {
          const r = (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })) as {
            exceptionDetails?: { text?: string };
            result?: { value?: T };
          };
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "JS evaluation failed");
          return r.result?.value as T;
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

async function waitForExpr(evalJs: <T>(expr: string) => Promise<T>, expr: string, label: string, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evalJs<boolean>(expr)) return;
    await wait(150);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function clickEl(
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>,
  evalJs: <T>(expr: string) => Promise<T>,
  findExpr: string,
) {
  const info = await evalJs<{ x: number; y: number; w: number; h: number } | null>(`(() => {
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

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function maxDb(values: number[], fromSec: number, toSec: number, windowSec = 0.05): number {
  const i0 = Math.max(0, Math.floor(fromSec / windowSec));
  const i1 = Math.min(values.length, Math.ceil(toSec / windowSec));
  let best = -Infinity;
  for (let i = i0; i < i1; i++) {
    if (values[i] > best) best = values[i];
  }
  return best;
}

function sliceTruePeakDb(file: string, startSec: number, durSec: number): number {
  const res = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-i", file, "-af", `atrim=start=${startSec}:duration=${durSec},asetpts=PTS-STARTPTS,ebur128=peak=true`, "-f", "null", "-"],
    { encoding: "utf8" },
  );
  const matches = [...(res.stderr ?? "").matchAll(/Peak:\s+(-?\d+(?:\.\d+)?)\s+dBFS/g)];
  return matches.length ? Number(matches[matches.length - 1][1]) : -Infinity;
}

function fmtDb(v: number): string {
  return Number.isFinite(v) ? `${v.toFixed(1)} dB` : "-inf dB (silent)";
}

(async () => {
  const { filmSchema } = await import(path.join(repoRoot, "src/dl/schema.ts"));
  const { levels, mixFilmAudioNatively, mixStemNatively } = await import(path.join(repoRoot, "backend/review/music.ts"));
  const { effectHeardAt, measureStemFiles, voiceLevel } = await import(path.join(repoRoot, "backend/exportGate/sound.ts"));
  const { ws, send, evalJs } = await connectCdp();
  try {
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-film-host]'))`, "Studio film stage", 25000);
    await wait(1200);

    // 1. Open Mix panel via Music row menu.
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Music')`);
    await wait(400);
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('button, [role="menuitem"]')).find((b) => b.textContent?.includes('Music and sound effects'))`);
    await waitForExpr(evalJs, `Boolean(document.querySelector('aside[aria-label="Soundtrack mix"]'))`, "Mix panel");
    await wait(1000);

    // 2. Open real-recordings sound effects picker, set 3.00s, audition Air woosh (real Mixkit fetch), and place it.
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('aside[aria-label="Soundtrack mix"] button')).find((b) => b.textContent?.includes('Add effect'))`);
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-testid="sfx-library-picker"]'))`, "SFX picker");
    await wait(800);
    await evalJs(`(() => {
      const input = document.querySelector('#add-sfx-time');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '3.00');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    // Audition triggers real fetch from https://assets.mixkit.co/active_storage/sfx/1489/1489.wav + SHA-256 verification.
    await clickEl(send, evalJs, `document.querySelector('button[aria-label="Preview Air woosh"]')`);
    await waitForExpr(evalJs, `!document.querySelector('button[aria-label="Preview Air woosh"]')?.disabled`, "Air woosh fetched", 30000);
    await wait(1000);
    await clickEl(send, evalJs, `document.querySelector('[data-sfx-pick="whoosh-soft"]')`);
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-testid="sfx-row-0"]'))`, "placed SFX row 0", 30000);
    await wait(1100);

    // 3. Place a second real Mixkit recording (Typewriter soft click) at 5.50s.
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
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-testid="sfx-row-1"]'))`, "placed SFX row 1", 30000);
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

    // 5. Lower Typewriter soft click volume to 45%, then Undo back to default 75% so both defaults are measured in the mix.
    await evalJs(`(() => {
      const slider = document.querySelector('input[name="sfx-volume-1"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(slider, '0.45');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    })()`);
    await waitForExpr(evalJs, `document.querySelector('[data-testid="sfx-row-1"] output')?.textContent === '45%'`, "row 1 volume 45%");
    await wait(900);
    await clickEl(send, evalJs, `document.querySelector('button[aria-label="Undo"]')`);
    await waitForExpr(evalJs, `document.body.innerText.includes('Undo "Set sound effect volume"?')`, "undo volume dialog");
    await wait(500);
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent?.trim() === 'Undo')`);
    await waitForExpr(evalJs, `document.querySelector('[data-testid="sfx-row-1"] output')?.textContent === '75%'`, "row 1 restored to 75%");
    await wait(900);

    // 6. Remove Air woosh, then Undo ("Remove sound effect") to bring it back.
    await clickEl(send, evalJs, `document.querySelector('[data-testid="sfx-row-0"] button[aria-label^="Remove "]')`);
    await waitForExpr(evalJs, `!document.querySelector('[data-testid="sfx-row-1"]') && document.querySelector('[data-testid="sfx-row-0"]')?.textContent?.includes('Typewriter soft click')`, "removed row 0");
    await wait(1000);
    await clickEl(send, evalJs, `document.querySelector('button[aria-label="Undo"]')`);
    await waitForExpr(evalJs, `document.body.innerText.includes('Undo "Remove sound effect"?')`, "undo confirmation dialog");
    await wait(600);
    await clickEl(send, evalJs, `Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => b.textContent?.trim() === 'Undo')`);
    await waitForExpr(evalJs, `Boolean(document.querySelector('[data-testid="sfx-row-1"]')) && document.querySelector('#sfx-time-0')?.value === '2.25'`, "undo restored row 0");
    await wait(1200);

    // 7. Verify the real fetched Mixkit files on disk and measure the real aideos-encode production audio mix.
    proofWait("start", "4");
    const lib = JSON.parse(fs.readFileSync(path.join(process.cwd(), "src/dl/audio/library.json"), "utf8")) as {
      items: Array<{ id: string; title: string; url: string; sha256: string; bytes: number }>;
    };
    const whooshItem = lib.items.find((i) => i.id === "whoosh-soft")!;
    const clickItem = lib.items.find((i) => i.id === "typewriter-click")!;
    const cacheDir = path.join(videosDir, ".audio-library");
    const whooshPath = path.join(cacheDir, "whoosh-soft.wav");
    const clickPath = path.join(cacheDir, "typewriter-click.wav");
    const whooshSha = sha256File(whooshPath);
    const clickSha = sha256File(clickPath);
    if (whooshSha !== whooshItem.sha256) throw new Error(`whoosh-soft SHA mismatch: ${whooshSha} !== ${whooshItem.sha256}`);
    if (clickSha !== clickItem.sha256) throw new Error(`typewriter-click SHA mismatch: ${clickSha} !== ${clickItem.sha256}`);

    const savedFilm = filmSchema.parse(JSON.parse(fs.readFileSync(path.join(filmDir, "film.json"), "utf8")));
    const mixWork = path.join(runnerTemp, "mix-measure");
    fs.mkdirSync(mixWork, { recursive: true });
    const effectsWav = path.join(mixWork, "effects.wav");
    const voiceWav = path.join(mixWork, "voice.wav");
    const musicWav = path.join(mixWork, "music.wav");
    const fullMixWav = path.join(mixWork, "full-mix.wav");
    await mixStemNatively(savedFilm, "long", "effects", effectsWav, mixWork);
    await mixStemNatively(savedFilm, "long", "narration", voiceWav, mixWork);
    await mixStemNatively(savedFilm, "long", "music", musicWav, mixWork);
    await mixFilmAudioNatively(savedFilm, "long", fullMixWav, mixWork);

    // Measure 50 ms RMS (> 150 Hz, matching the export gate) and true peak of the real stems and full mix.
    const stems = await measureStemFiles({ voice: voiceWav, music: musicWav, effects: effectsWav });
    const voiceMed = voiceLevel(stems) ?? -20;
    const sfxLevels = stems.effectsDb;
    const fullLevels = await levels(fullMixWav, 2400, { highpassHz: 150 });
    const quietBefore = maxDb(sfxLevels, 0.0, 1.8);
    const atWhoosh = maxDb(sfxLevels, 2.2, 3.2);
    const quietBetween = maxDb(sfxLevels, 4.6, 5.2);
    const atClick = maxDb(sfxLevels, 5.4, 6.0);
    const fullAtWhoosh = maxDb(fullLevels, 2.2, 3.2);
    const fullAtClick = maxDb(fullLevels, 5.4, 6.0);
    const whooshTP = sliceTruePeakDb(effectsWav, 2.2, 1.2);
    const clickTP = sliceTruePeakDb(effectsWav, 5.4, 0.6);
    const whooshHeard = effectHeardAt(stems, 2.25);
    const clickHeard = effectHeardAt(stems, 5.5);
    if (!whooshHeard) throw new Error(`Expected Air woosh at 2.25s to be heard in production mix (${atWhoosh.toFixed(1)} dB vs voice ${voiceMed.toFixed(1)} dB)`);
    if (!clickHeard) throw new Error(`Expected Typewriter soft click at 5.50s to be heard in production mix (${atClick.toFixed(1)} dB vs voice ${voiceMed.toFixed(1)} dB)`);
    if (quietBefore > -80) throw new Error(`Expected silent effects bus before 1.8s, got ${quietBefore} dB`);
    proofWait("end");

    console.log(
      `Measured production mix (aideos-encode --mix-wav, 50 ms RMS >150 Hz): voice median=${fmtDb(voiceMed)}, ` +
      `quiet[0.0-1.8s]=${fmtDb(quietBefore)}, ` +
      `whoosh-soft[2.25s]=${fmtDb(atWhoosh)} (TP ${fmtDb(whooshTP)}, heard=${whooshHeard}, full=${fmtDb(fullAtWhoosh)}), ` +
      `quiet[4.6-5.2s]=${fmtDb(quietBetween)}, ` +
      `typewriter-click[5.50s]=${fmtDb(atClick)} (TP ${fmtDb(clickTP)}, heard=${clickHeard}, full=${fmtDb(fullAtClick)})`,
    );

    const whooshPct = Math.round(((savedFilm.soundtrack?.sfx?.[0]?.volume ?? 0.75) as number) * 100);
    const clickPct = Math.round(((savedFilm.soundtrack?.sfx?.[1]?.volume ?? 0.75) as number) * 100);
    // 8. Show the verified Mixkit files + measured aideos-encode production mix right in the recorded tab (visible in the picture).
    const summaryHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{margin:0;background:#111318;color:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;padding:36px 48px;}
      h1{margin:0 0 8px;font-size:24px;color:#fff;}
      .sub{color:#9ca3af;font-size:14px;margin:0 0 24px;}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:20px;}
      .card{background:#191d26;border:1px solid #2b3240;border-radius:10px;padding:18px 20px;}
      h2{margin:0 0 12px;font-size:15px;color:#93c5fd;text-transform:uppercase;letter-spacing:.04em;}
      table{width:100%;border-collapse:collapse;font-size:13px;}
      td,th{padding:7px 8px;border-bottom:1px solid #262c38;text-align:left;vertical-align:top;}
      th{color:#9ca3af;font-weight:500;}
      code{font-family:Menlo,"SF Mono",monospace;font-size:12px;color:#e5e7eb;}
      .ok{color:#4ade80;font-weight:600;}
      .dim{color:#9ca3af;}
    </style></head><body>
      <h1>Production Audio Mix Verification (${filmId})</h1>
      <p class="sub">Real Mixkit foley files fetched untouched from src/dl/audio/library.json and mixed through aideos-encode --mix-wav against -16 LUFS narration (voice median 50 ms RMS: ${fmtDb(voiceMed)}).</p>
      <div class="grid">
        <div class="card">
          <h2>1. Real Library Files Fetched &amp; Verified</h2>
          <table>
            <tr><th>Effect</th><th>True Mixkit URL &amp; SHA-256</th></tr>
            <tr>
              <td><b>Air woosh</b><br><span class="dim">${whooshItem.bytes.toLocaleString()} bytes</span></td>
              <td><code>${whooshItem.url}</code><br><span class="ok">SHA-256 match:</span> <code>${whooshSha.slice(0, 20)}...</code></td>
            </tr>
            <tr>
              <td><b>Typewriter soft click</b><br><span class="dim">${clickItem.bytes.toLocaleString()} bytes</span></td>
              <td><code>${clickItem.url}</code><br><span class="ok">SHA-256 match:</span> <code>${clickSha.slice(0, 20)}...</code></td>
            </tr>
          </table>
        </div>
        <div class="card">
          <h2>2. Measured aideos-encode --mix-wav (50 ms RMS &gt; 150 Hz)</h2>
          <table>
            <tr><th>Window</th><th>50 ms RMS</th><th>True peak</th><th>vs voice</th></tr>
            <tr><td>0:00 - 0:01.8 (before)</td><td class="dim">${fmtDb(quietBefore)}</td><td class="dim">-</td><td class="dim">voice only</td></tr>
            <tr><td><b>0:02.25 Air woosh (${whooshPct}%)</b></td><td class="ok">${fmtDb(atWhoosh)}</td><td>${fmtDb(whooshTP)}</td><td class="ok">${(atWhoosh - voiceMed).toFixed(1)} dB (heard)</td></tr>
            <tr><td>0:04.6 - 0:05.2 (between)</td><td class="dim">${fmtDb(quietBetween)}</td><td class="dim">-</td><td class="dim">voice only</td></tr>
            <tr><td><b>0:05.50 Typewriter click (${clickPct}%)</b></td><td class="ok">${fmtDb(atClick)}</td><td>${fmtDb(clickTP)}</td><td class="ok">${(atClick - voiceMed).toFixed(1)} dB (heard)</td></tr>
          </table>
        </div>
      </div>
    </body></html>`;
    await send("Page.navigate", { url: `data:text/html;charset=utf-8,${encodeURIComponent(summaryHtml)}` });
    await wait(4500);
  } finally {
    ws.close();
  }
})();
TS
PORT="$PORT" CDP_PORT="$CDP_PORT" FILM_ID="$FILM_ID" FILM_DIR="$FILM_DIR" AIDEOS_RENDER_BIN="$RENDER_BIN" \
  ./node_modules/.bin/tsx "$RUNNER_TEMP/run-sfx.ts"
