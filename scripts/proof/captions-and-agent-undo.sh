#!/usr/bin/env bash
# File Description: Continuous proof demo for #1150 and #1171: saves and processes uneven-word-timing takes in Wide and Short, plays both with word-synced captions, measures per-word timing diffs, and runs a real Gemini model (gemini-4-carbon) in chat to add "Harbor Dawn" visibly at 00:01 and then undo it back to exact original bytes.
# Stand-in: the voice recording is test tones
# Inputs and outputs: Isolated hello-scene copy in AIDEOS_VIDEOS_DIR -> Chrome CDP session on PROOF_CDP_PORT with marked proof-wait stretches around remote model turns.
# Used by: scripts/proof/record-mac.mjs (`PROOF_TIMEOUT_SEC=1200 node scripts/proof/record-mac.mjs --keep-home scripts/proof/captions-and-agent-undo.sh out/proof.mp4`).
set -euo pipefail

WORK_BASE="${RUNNER_TEMP:-$(mktemp -d "${TMPDIR:-/tmp}/aideos-proof-1150-XXXXXX")}"
WORK="$WORK_BASE/proof-1150"
mkdir -p "$WORK"
if [[ -z "${AIDEOS_VIDEOS_DIR:-}" ]]; then
  export AIDEOS_VIDEOS_DIR="$WORK/videos"
  mkdir -p "$AIDEOS_VIDEOS_DIR"
  cp -R examples/hello-scene "$AIDEOS_VIDEOS_DIR/hello-scene"
fi

PORT="${PROOF_STUDIO_PORT:-$(node -e 'const n=require("node:net"),s=n.createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')}"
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

mkdir -p "$CHROME_PROFILE" "${HOME}/.aideos"
echo '{"enabled":{"agy":true,"opencode":true}}' > "${HOME}/.aideos/connections.json"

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

# Prepare Wide and Short scripts, save+process test-tone takes via real Voice Booth routes, and verify OpenCode and Gemini readiness BEFORE opening Chrome so the film starts cleanly.
bun - "$PWD" "$AIDEOS_VIDEOS_DIR" "http://127.0.0.1:$PORT" <<'SETUP'
import fs from "node:fs";
import path from "node:path";

const [repo, videosDir, baseUrl] = process.argv.slice(2);
const { encodeWav } = await import(path.join(repo, "backend/pcm.ts"));
const { sha256File } = await import(path.join(repo, "backend/sha256.ts"));
const { captionWordsForFilm } = await import(path.join(repo, "src/dl/captionsParser.ts"));

const origin = new URL(baseUrl).origin;
const filmDir = path.join(videosDir, "hello-scene");
const wideLine1 = "Slowly the lantern wakes above the quiet pier.";
const wideLine2 = "Wait until the silver tide turns homeward tonight.";
fs.writeFileSync(path.join(filmDir, "script.md"), `## Opening\n\n[NARRATION]\n${wideLine1}\n\n## Ending\n\n[NARRATION]\n${wideLine2}\n`);
const shortLine = "Slowly the lantern wakes then rushes across the pier.";
fs.mkdirSync(path.join(filmDir, "reel"), { recursive: true });
fs.writeFileSync(path.join(filmDir, "reel", "script.md"), `## Short\n\n[NARRATION]\n${shortLine}\n`);

const makeTake = async (takeKind: "long" | "short", spec: Array<[string, number, number]>, totalSec: number) => {
  const sr = 48000;
  const samples = new Float32Array(Math.round(totalSec * sr));
  // Continuous soft carrier keeps duration intact through pause shortening; words carry a stronger tone.
  for (let i = 0; i < samples.length; i++) {
    samples[i] = 0.08 * Math.sin((2 * Math.PI * 190 * i) / sr);
  }
  for (const [, s, e] of spec) {
    for (let i = Math.round(s * sr); i < Math.min(samples.length, Math.round(e * sr)); i++) {
      samples[i] = 0.28 * Math.sin((2 * Math.PI * 260 * i) / sr);
    }
  }
  const wav = encodeWav(samples, sr);
  const saveRes = await fetch(`${baseUrl}/api/voice-booth/save`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ filmId: "hello-scene", takeKind, audioBase64: wav.toString("base64"), mimeType: "audio/wav" }),
  });
  if (!saveRes.ok) throw new Error(`save ${takeKind} failed: ${saveRes.status} ${await saveRes.text()}`);
  const { takeId } = (await saveRes.json()) as { takeId: string };

  const procRes = await fetch(`${baseUrl}/api/voice-booth/process`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ filmId: "hello-scene", takeKind, takeId, useWhisper: false }),
  });
  const procText = await procRes.text();
  if (!procRes.ok) throw new Error(`process ${takeKind} failed: ${procRes.status} ${procText}`);

  const takeDir = path.join(filmDir, "voice-booth", "takes", takeId);
  const master = path.join(takeDir, "master.wav");
  if (!fs.existsSync(master)) {
    const entries = fs.existsSync(takeDir) ? fs.readdirSync(takeDir) : [];
    throw new Error(`master.wav missing after process (${procRes.status}): entries=${JSON.stringify(entries)} body=${procText.slice(0, 300)}`);
  }
  const words = spec.map(([w, start, end]) => ({ word: w.replace(/[^a-zA-Z]/g, "").toLowerCase(), punctuated_word: w, start, end }));
  fs.writeFileSync(path.join(takeDir, "words.json"), JSON.stringify({ masterSha256: sha256File(master), words }));

  const attachRes = await fetch(`${baseUrl}/api/voice-booth/attach`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ filmId: "hello-scene", takeId }),
  });
  if (!attachRes.ok) throw new Error(`attach ${takeId} failed: ${attachRes.status} ${await attachRes.text()}`);
  return words;
};

const wideWords = await makeTake("long", [
  ["Slowly", 0.2, 2.2], ["the", 2.25, 2.45], ["lantern", 2.5, 2.75], ["wakes", 2.8, 3.05],
  ["above", 3.1, 3.35], ["the", 3.4, 3.6], ["quiet", 3.65, 3.95], ["pier.", 4.0, 4.4],
  ["Wait", 4.8, 6.8], ["until", 6.9, 7.2], ["the", 7.25, 7.45], ["silver", 7.5, 7.85],
  ["tide", 7.9, 8.25], ["turns", 8.3, 8.65], ["homeward", 8.7, 9.1], ["tonight.", 9.15, 9.6],
], 10.0);

const shortWords = await makeTake("short", [
  ["Slowly", 0.2, 2.2], ["the", 2.25, 2.45], ["lantern", 2.5, 2.75], ["wakes", 2.8, 3.05],
  ["then", 3.1, 3.35], ["rushes", 3.4, 3.7], ["across", 3.75, 4.1], ["the", 4.15, 4.35], ["pier.", 4.4, 4.8],
], 5.2);

const measure = (label: string, filmPath: string, expected: typeof wideWords) => {
  const film = JSON.parse(fs.readFileSync(filmPath, "utf8"));
  const caps = captionWordsForFilm(film);
  const diffs = expected.map((w, i) => {
    const c = caps[i];
    const expMs = Math.round(w.start * 1000);
    const actMs = c ? Math.round((c.startFrame / film.fps) * 1000) : -1;
    const frameDiff = c ? c.startFrame - Math.round(w.start * film.fps) : 999;
    return { word: w.punctuated_word, diffMs: actMs - expMs, frameDiff };
  });
  const maxF = Math.max(...diffs.map((d) => Math.abs(d.frameDiff)));
  const maxMs = Math.max(...diffs.map((d) => Math.abs(d.diffMs)));
  console.log(`${label}: ${caps.length}/${expected.length} words, maxFrameDiff=${maxF}, maxMsDiff=${maxMs}ms`);
  console.log(diffs.map((d) => `${d.word}:${d.diffMs}ms`).join(" "));
  if (caps.length !== expected.length || maxF !== 0) throw new Error(`${label} caption sync mismatch`);
};
measure("WIDE", path.join(filmDir, "film.json"), wideWords);
measure("SHORT", path.join(filmDir, "reel", "film.json"), shortWords);

const ocCheck = await fetch(`${baseUrl}/api/connections/opencode/check`, { method: "POST", headers: { origin } });
const ocJson = (await ocCheck.json()) as { connection?: { state?: string; message?: string } };
console.log(`OPENCODE_CHECK: state=${ocJson.connection?.state} message=${ocJson.connection?.message ?? ""}`);
if (ocJson.connection?.state === "problem") throw new Error(`OpenCode probe returned problem: ${ocJson.connection?.message}`);

const agyCheck = await fetch(`${baseUrl}/api/connections/agy/check`, { method: "POST", headers: { origin } });
if (!agyCheck.ok) throw new Error(`agy check failed: ${agyCheck.status}`);
await fetch(`${baseUrl}/api/connections/agy`, {
  method: "PUT",
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify({ enabled: true }),
});
await fetch(`${baseUrl}/api/agent`, {
  method: "POST",
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify({ agent: "agy", model: "gemini-4-carbon" }),
});
SETUP

"$CHROME_BIN" \
  --headless=new \
  --mute-audio \
  --use-mock-keychain \
  --password-store=basic \
  --test-type \
  --remote-debugging-port="$CDP_PORT" \
  --no-sandbox \
  --disable-gpu \
  --disable-dev-shm-usage \
  --disable-extensions \
  --disable-background-networking \
  --no-first-run \
  --no-default-browser-check \
  --user-data-dir="$CHROME_PROFILE" \
  --window-position=0,0 \
  --window-size=1280,720 \
  "http://127.0.0.1:$PORT/?film=hello-scene#cut" \
  >/dev/null 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 80); do
  targets=$(curl -sf "http://127.0.0.1:$CDP_PORT/json/list" 2>/dev/null || true)
  if [[ "$targets" == *"webSocketDebuggerUrl"* ]]; then
    break
  fi
  sleep 0.15
done

bun - "$CDP_PORT" "$AIDEOS_VIDEOS_DIR" <<'WALK'
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const [cdpPort, videosDir] = process.argv.slice(2);
const filmPath = path.join(videosDir, "hello-scene", "film.json");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fileSha = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex").slice(0, 12);
const proofWait = (...args: string[]) => {
  if (process.env.PROOF_WAIT_FILE) execFileSync("proof-wait", args, { stdio: "inherit" });
};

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

const seekToSec = async (sec: number, expectedClock: string) => {
  const frame = Math.round(sec * 30);
  await evalJs(`(() => {
    const s = document.querySelector('input[aria-label="Seek"]');
    if (!s) throw new Error("Seek slider missing");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(s, String(${frame}));
    s.dispatchEvent(new Event("input", { bubbles: true }));
    s.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(
    `(document.querySelector('[data-film-controls] span')?.textContent || '').trim().startsWith(${JSON.stringify(expectedClock)})`,
    `clock at ${expectedClock} (frame ${frame})`,
    8000,
  );
};

const sendChat = async (text: string, expectedAnswered: number) => {
  await evalJs(`(() => {
    const ta = document.querySelector('[data-testid="film-chat"] textarea');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await wait(150);
  await evalJs(`document.querySelector('[data-testid="film-chat"] button[aria-label="Send"]')?.click()`);
  proofWait("start", "8");
  try {
    const deadline = Date.now() + 240000;
    let lastLog = Date.now();
    while (Date.now() < deadline) {
      const state = await evalJs<{ answered: number; failed: number; workingText: string }>(`(() => ({
        answered: document.querySelectorAll('[data-chat-state="answered"]').length,
        failed: document.querySelectorAll('[data-chat-state="failed"]').length,
        workingText: (document.querySelector('[data-chat-state="working"]')?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140),
      }))()`).catch(() => ({ answered: 0, failed: 0, workingText: "" }));
      if (state.answered >= expectedAnswered) return;
      if (state.failed > 0) {
        const errText = await evalJs<string>(`(document.querySelector('[data-chat-state="failed"]')?.textContent || '').trim()`);
        throw new Error(`chat turn ${expectedAnswered} failed: ${errText}`);
      }
      if (Date.now() - lastLog > 15000) {
        mark(`waiting turn ${expectedAnswered}: ${state.workingText || "(idle)"}`);
        lastLog = Date.now();
      }
      await wait(150);
    }
    throw new Error(`Timed out waiting for chat turn ${expectedAnswered} answered`);
  } finally {
    proofWait("end");
  }
};

try {
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await waitFor(`document.querySelector('button[aria-label="Play video"]:not(:disabled)')`, "Wide preview ready", 30000);
  await waitFor(`document.querySelector('[data-testid="film-chat"]')?.getAttribute('data-maker-state') === 'ready'`, "Gemini ready", 20000);
  await seekToSec(0, "00:00");
  await wait(400);

  // 1. Wide playback with uneven captions.
  mark("Wide play start");
  await evalJs(`document.querySelector('button[aria-label="Play video"]')?.click()`);
  await wait(4200);
  await evalJs(`document.querySelector('button[aria-label="Pause video"]')?.click()`);
  mark("Wide pause");
  await wait(300);

  // 2. Tall (Short) playback with uneven captions.
  mark("Switch to Tall");
  await clickText("Tall");
  await waitFor(`document.body.innerText.includes("Watch the rough draft") || document.querySelector('button[aria-label="Play video"]:not(:disabled)')`, "Tall view");
  if (await evalJs<boolean>(`document.body.innerText.includes("Watch the rough draft")`)) {
    await clickText("Watch the rough draft");
  }
  await waitFor(`document.querySelector('button[aria-label="Play video"]:not(:disabled)')`, "Tall preview ready");
  await seekToSec(0, "00:00");
  await wait(300);
  mark("Tall play start");
  await evalJs(`document.querySelector('button[aria-label="Play video"]')?.click()`);
  await wait(4200);
  await evalJs(`document.querySelector('button[aria-label="Pause video"]')?.click()`);
  mark("Tall pause");
  await wait(300);

  // 3. Back to Wide at 00:01 (frame 36) -> real Gemini (gemini-4-carbon) adds "Harbor Dawn" visibly, then undoes it.
  mark("Back to Wide at 00:01");
  await clickText("Wide");
  await waitFor(`document.querySelector('button[aria-label="Play video"]:not(:disabled)')`, "Wide return");
  await seekToSec(1.2, "00:01");
  await wait(600);

  const hashBefore = fileSha(filmPath);
  mark("Send Turn 1 to real Gemini");
  await sendChat("Add a short text overlay saying 'Harbor Dawn' in scene 1 at 0.5s to 2.5s.", 1);
  const hashAfterChange = fileSha(filmPath);
  const hasHarborDawn = fs.readFileSync(filmPath, "utf8").toLowerCase().includes("harbor dawn");
  mark(`Turn 1 done: before=${hashBefore} after=${hashAfterChange} hasHarborDawn=${hasHarborDawn}`);
  if (hashAfterChange === hashBefore || !hasHarborDawn) throw new Error("Turn 1 did not add Harbor Dawn");
  await wait(800);
  await seekToSec(1.2, "00:01");
  await wait(800);
  await seekToSec(1.2, "00:01");
  await wait(2200);

  mark("Send Turn 2 undo to real Gemini");
  await sendChat("Undo your last change so the film is back to how it was before.", 2);
  const hashAfterUndo = fileSha(filmPath);
  const hasContradiction = await evalJs<boolean>(`document.body.innerText.includes("The film did not change.")`);
  const hasProblem = await evalJs<boolean>(`document.body.innerText.toLowerCase().includes("has a problem")`);
  const emailLeak = await evalJs<boolean>(`/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i.test(document.body?.innerText || '')`);
  mark(`Turn 2 done: before=${hashBefore} afterUndo=${hashAfterUndo} exactMatch=${hashAfterUndo === hashBefore} contradiction=${hasContradiction} problem=${hasProblem}`);
  if (hashAfterUndo !== hashBefore) throw new Error(`Turn 2 did not restore exact bytes: ${hashBefore} vs ${hashAfterUndo}`);
  if (hasContradiction) throw new Error("Chat must not show 'The film did not change.' on a pure undo turn");
  if (hasProblem) throw new Error("Model button must not show 'has a problem'");
  if (emailLeak) throw new Error("Account email leaked onto the Studio page");
  await wait(800);
  await seekToSec(1.2, "00:01");
  await wait(800);
  await seekToSec(1.2, "00:01");
  await wait(2200);
} finally {
  ws.close();
}
WALK
