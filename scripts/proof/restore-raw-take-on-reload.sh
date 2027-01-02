#!/usr/bin/env bash
# File Description: Continuous proof demo for #1168: records a synthetic microphone take on the Script page, shows the saved raw take in the footer, leaves Script and reloads the browser, reopens Script to show the exact raw take restored with Record again and Use this take, then clicks Use this take to process it.
# Stand-in: microphone input is a synthetic tone
# Inputs and outputs: Isolated hello-scene copy in AIDEOS_VIDEOS_DIR -> Chrome CDP session on PROOF_CDP_PORT.
# Used by: scripts/proof/record-mac.mjs (`node scripts/proof/record-mac.mjs scripts/proof/restore-raw-take-on-reload.sh out/proof.mp4`).
set -euo pipefail

WORK_BASE="${RUNNER_TEMP:-$(mktemp -d "${TMPDIR:-/tmp}/aideos-proof-1168-XXXXXX")}"
WORK="$WORK_BASE/proof-1168"
mkdir -p "$WORK"
if [[ -z "${AIDEOS_VIDEOS_DIR:-}" ]]; then
  export AIDEOS_VIDEOS_DIR="$WORK/videos"
  mkdir -p "$AIDEOS_VIDEOS_DIR"
  cp -R examples/hello-scene "$AIDEOS_VIDEOS_DIR/hello-scene"
fi

PORT="${PROOF_STUDIO_PORT:-4185}"
CDP_PORT="${PROOF_CDP_PORT:-9222}"
CHROME_BIN="${PROOF_CHROME_BIN:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')}"
CHROME_PROFILE="$WORK/chrome-profile"
SERVER_LOG="$WORK/studio-vite.log"
SERVER_PID=""
CHROME_PID=""

if [[ -z "${AIDEOS_RENDER_BIN:-}" && -x "$PWD/native/target/release/aideos-render" ]]; then
  export AIDEOS_RENDER_BIN="$PWD/native/target/release/aideos-render"
fi

cleanup() {
  if [[ -n "${PROOF_WAIT_FILE:-}" ]]; then proof-wait end 2>/dev/null || true; fi
  [[ -n "$CHROME_PID" ]] && kill "$CHROME_PID" 2>/dev/null || true
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
  if [[ -z "${RUNNER_TEMP:-}" ]]; then rm -rf "$WORK_BASE"; fi
}
trap cleanup EXIT

mkdir -p "$CHROME_PROFILE"
cat > "$AIDEOS_VIDEOS_DIR/hello-scene/script.md" <<'SCRIPT'
[NARRATION]
The harbour is quiet before dawn.

[NARRATION]
A brass lamp glows above the pier.
SCRIPT

(
  cd editor
  ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1
) >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 120); do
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
  --no-first-run \
  --no-default-browser-check \
  --user-data-dir="$CHROME_PROFILE" \
  --window-position=0,0 \
  --window-size=1280,720 \
  "http://127.0.0.1:$PORT/?film=hello-scene#script" \
  >/dev/null 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 80); do
  targets=$(curl -sf "http://127.0.0.1:$CDP_PORT/json/list" 2>/dev/null || true)
  if [[ "$targets" == *"webSocketDebuggerUrl"* ]]; then
    break
  fi
  sleep 0.15
done

bun - "$CDP_PORT" <<'WALK'
const [cdpPort] = process.argv.slice(2);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
      const target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (target?.webSocketDebuggerUrl) {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.addEventListener("open", resolve, { once: true });
          ws.addEventListener("error", reject, { once: true });
        });
        let seq = 0;
        const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
        ws.addEventListener("message", (ev) => {
          const msg = JSON.parse(String(ev.data)) as { id?: number; error?: { message: string }; result?: unknown };
          if (msg.id && pending.has(msg.id)) {
            const p = pending.get(msg.id)!;
            pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message));
            else p.resolve(msg.result);
          }
        });
        const send = (method: string, params: Record<string, unknown> = {}) =>
          new Promise<Record<string, unknown>>((resolve, reject) => {
            const id = ++seq;
            const timer = setTimeout(() => {
              if (pending.delete(id)) reject(new Error(`CDP ${method} timed out`));
            }, 15000);
            pending.set(id, {
              resolve: (v) => { clearTimeout(timer); resolve(v as Record<string, unknown>); },
              reject: (e) => { clearTimeout(timer); reject(e); },
            });
            ws.send(JSON.stringify({ id, method, params }));
          });
        const evalJs = async <T = unknown>(expression: string): Promise<T> => {
          const r = await send("Runtime.evaluate", { expression, returnByValue: true }) as { exceptionDetails?: { text?: string }; result?: { value: T } };
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "JS error");
          return r.result?.value as T;
        };
        const waitFor = async (expr: string, label: string, timeoutMs = 20000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (await evalJs<boolean>(`Boolean(${expr})`).catch(() => false)) return;
            await wait(120);
          }
          throw new Error(`Timed out waiting for ${label}`);
        };
        const clickText = async (label: string) => {
          const ok = await evalJs<boolean>(`(() => {
            const b = Array.from(document.querySelectorAll('button')).find((el) => el.textContent?.trim() === ${JSON.stringify(label)} && !el.disabled);
            if (!b) return false;
            b.click();
            return true;
          })()`);
          if (!ok) throw new Error(`Button "${label}" not found`);
        };
        return { ws, send, evalJs, waitFor, clickText };
      }
    } catch { /* retry */ }
    await wait(120);
  }
  throw new Error("CDP page did not appear");
}

const { ws, send, evalJs, waitFor, clickText } = await connect();
const startAt = Date.now();
const mark = (msg: string) => console.log(`[${((Date.now() - startAt) / 1000).toFixed(1)}s] ${msg}`);

try {
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await waitFor(`document.querySelector('[data-testid="pp-record-btn"]')`, "Script page Record button", 30000);
  await evalJs(`document.querySelector('[data-testid="pp-settings-btn"]')?.click()`);
  await waitFor(`document.querySelector('[data-testid="pp-settings-popover"]')`, "Settings popover");
  await clickText("Set speed");
  await evalJs(`document.querySelector('button[aria-label="Close settings"]')?.click()`);

  // Synthetic WebAudio tone stream as stand-in microphone input (never uses real mic or owner voice).
  await evalJs(`(() => {
    AnalyserNode.prototype.getFloatTimeDomainData = (samples) => samples.fill(0.05);
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const tone = context.createOscillator();
      tone.frequency.value = 260;
      const gain = context.createGain();
      gain.gain.value = 0.2;
      const output = context.createMediaStreamDestination();
      tone.connect(gain);
      gain.connect(output);
      tone.start();
      await context.resume();
      return output.stream;
    };
  })()`);
  await wait(1200);

  mark("Start synthetic recording");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "r", text: "r", code: "KeyR" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "r", code: "KeyR" });
  await waitFor(`document.querySelector('[data-testid="pp-rec-timer"]')?.innerText.match(/0:0[2-9]/)`, "recording timer >= 0:02");
  mark("Stop recording");
  await clickText("Stop");

  const rawWait = `document.querySelector('[data-testid="pp-use-this-take"]') && /voice-booth\\/audio\\/.*\\/raw\\.wav$/.test(document.querySelector('[data-testid="pp-take-bar"] audio')?.getAttribute('src') || '')`;
  await waitFor(rawWait, "raw take bar before reload");
  const beforeSrc = await evalJs<string>(`document.querySelector('[data-testid="pp-take-bar"] audio')?.getAttribute('src') ?? ""`);
  mark(`Raw take saved before reload: ${beforeSrc}`);
  await wait(2000);

  mark("Leave Script and reload browser");
  await clickText("Film");
  await waitFor(`location.hash === "#cut"`, "Film page");
  await wait(1200);
  await send("Page.reload", {});
  await wait(800);
  await waitFor(`document.querySelector('a, button')`, "reloaded Studio");
  await clickText("Script");
  await waitFor(rawWait, "raw take bar restored after reload");
  const afterSrc = await evalJs<string>(`document.querySelector('[data-testid="pp-take-bar"] audio')?.getAttribute('src') ?? ""`);
  mark(`Raw take restored after reload: ${afterSrc} (same=${beforeSrc === afterSrc})`);
  if (beforeSrc !== afterSrc) throw new Error(`Take mismatch after reload: ${beforeSrc} vs ${afterSrc}`);
  await wait(2200);

  mark("Click Use this take");
  await evalJs(`document.querySelector('[data-testid="pp-use-this-take"]')?.click()`);
  await waitFor(`document.querySelector('[data-testid="pp-use-take"]')`, "processed take bar");
  mark("Processed take ready with Use for Hello Scene");
  await wait(2000);
} finally {
  ws.close();
}
WALK
