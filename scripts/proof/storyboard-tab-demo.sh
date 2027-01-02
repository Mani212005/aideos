#!/usr/bin/env bash
# File Description: Real-model Studio walkthrough proving the Script / Storyboard / Film top-bar switch, empty/drawing/review/approved storyboard states, no auto-jumping while on Script or Film, quiet new-item tab mark, voice-off wish wording without mentioning a voice, and clean example-film loading.
# Stand-in: none
# Inputs and outputs: Isolated test Studio with real Gemini Neon (agy, gemini-4-neon, low) -> 1280x768 proof recording via scripts/proof/record-mac.mjs.
# Used by: PR B (fm/storyboard-tab) real-model proof recording with scripts/proof/record-mac.mjs.
set -euo pipefail

PORT="${PROOF_STUDIO_PORT:-4184}"
CDP_PORT="${PROOF_CDP_PORT:-9222}"
CHROME_BIN="${PROOF_CHROME_BIN:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')}"
TMP_BASE="${RUNNER_TEMP:-$(mktemp -d)}"
CHROME_PROFILE="$TMP_BASE/sb-tab-chrome"
VIDEOS_DIR="$TMP_BASE/videos"
STATE_DIR="$TMP_BASE/state"
SERVER_LOG="$TMP_BASE/sb-tab-vite.log"
SERVER_PID=""
CHROME_PID=""

cleanup() {
  if [[ -n "$CHROME_PID" ]]; then
    kill "$CHROME_PID" 2>/dev/null || true
    pkill -P "$CHROME_PID" 2>/dev/null || true
  fi
  if [[ -n "$SERVER_PID" ]]; then
    pkill -P "$SERVER_PID" 2>/dev/null || true
    kill "$SERVER_PID" 2>/dev/null || true
  fi
  if [[ -z "${RUNNER_TEMP:-}" ]]; then
    rm -rf "$TMP_BASE" 2>/dev/null || true
  fi
}
trap cleanup EXIT

mkdir -p "$CHROME_PROFILE" "$VIDEOS_DIR" "$STATE_DIR"

(
  cd editor
  AIDEOS_VIDEOS_DIR="$VIDEOS_DIR" \
  AIDEOS_STATE_DIR="$STATE_DIR" \
  ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1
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
  "http://127.0.0.1:$PORT/#films" \
  >/dev/null 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 60); do
  targets=$(curl -sf "http://127.0.0.1:$CDP_PORT/json/list" 2>/dev/null || true)
  if [[ "$targets" == *"webSocketDebuggerUrl"* ]]; then
    break
  fi
  sleep 0.15
done

PORT="$PORT" CDP_PORT="$CDP_PORT" node <<'NODE'
const { execFileSync } = require("node:child_process");
const port = process.env.PORT;
const cdpPort = process.env.CDP_PORT;
const base = `http://127.0.0.1:${port}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const proofWait = (...args) => {
  if (process.env.PROOF_WAIT_FILE) execFileSync("proof-wait", args, { stdio: "inherit" });
};

const SCRIPT = [
  "High above the poles, streams of charged particles from the Sun collide with Earth's invisible magnetic shield.",
  "Magnetic field lines funnel those particles down toward the north and south polar skies.",
  "When fast electrons strike oxygen atoms high in the atmosphere, they release shimmering curtains of emerald green light.",
  "Deeper down, collisions with nitrogen add violet and crimson borders that ripple silently across the arctic night.",
].join("\n\n");

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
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
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
          }
        });
        const send = (method, params = {}) => new Promise((resolve, reject) => {
          const id = ++seq;
          const timer = setTimeout(() => {
            if (pending.delete(id)) reject(new Error(`CDP ${method} timed out`));
          }, 15000);
          pending.set(id, {
            resolve: (v) => { clearTimeout(timer); resolve(v); },
            reject: (e) => { clearTimeout(timer); reject(e); },
          });
          ws.send(JSON.stringify({ id, method, params }));
        });
        const evalJs = async (expression) => {
          const r = await send("Runtime.evaluate", { expression, returnByValue: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || "JS error");
          return r.result ? r.result.value : undefined;
        };
        const waitFor = async (expr, label, timeoutMs = 30000) => {
          const end = Date.now() + timeoutMs;
          while (Date.now() < end) {
            if (await evalJs(expr).catch(() => false)) return;
            await wait(150);
          }
          const diag = await evalJs(`JSON.stringify({ href: location.href, text: (document.body?.innerText || '').slice(0, 300) })`).catch(() => "");
          throw new Error(`Timed out waiting for: ${label} (${diag})`);
        };
        return { ws, send, evalJs, waitFor };
      }
    } catch { /* wait */ }
    await wait(120);
  }
  throw new Error("CDP page did not appear");
}

(async () => {
  const { ws, send, evalJs, waitFor } = await connect();
  let slug = "northern-lights";
  try {
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

    // 1. Connect real Gemini Neon (agy, gemini-4-neon, low) through Studio's normal connection route.
    const connRes = await fetch(`${base}/api/connections/agy/check`, {
      method: "POST",
      headers: { Origin: base, "Sec-Fetch-Site": "same-origin" },
    });
    const connData = await connRes.json();
    if (connData?.connection?.state !== "connected") {
      throw new Error(`Gemini Neon not connected: ${JSON.stringify(connData)}`);
    }
    const agentRes = await fetch(`${base}/api/agent`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: base, "Sec-Fetch-Site": "same-origin" },
      body: JSON.stringify({ agent: "agy", model: "gemini-4-neon", effort: "low" }),
    });
    if (!agentRes.ok) throw new Error(`PUT /api/agent failed: ${agentRes.status}`);

    // Dismiss first-run welcome if shown and verify zero Vite error overlay on fresh Start page with example film.
    await wait(800);
    await evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => /start with gemini|later/i.test(b.textContent || ''));
      if (btn) btn.click();
    })()`);
    await waitFor(`Boolean(document.querySelector('#start-story'))`, "Start page ready", 15000);
    const hasOverlay = await evalJs(`Boolean(document.querySelector('vite-error-overlay'))`);
    if (hasOverlay) throw new Error("Unexpected Vite error overlay on Start page with read-only example film");
    await wait(2000);

    // 2. Create a voice-off 4-scene film and open it on Script (#script).
    const createRes = await fetch(`${base}/api/projects/new`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base, "Sec-Fetch-Site": "same-origin" },
      body: JSON.stringify({
        id: slug,
        slug,
        title: "How Northern Lights Glow",
        script: SCRIPT,
        vision: {
          channel: "none",
          voice: "no-voice",
          feeling: "Clear and curious science explainer",
          audience: "General curious viewers",
          style: "Clean illustrated diagrams on deep night sky",
          music: "No music",
          shape: "Wide, 16:9",
          extra: "Draw 4 clear scenes matching the 4 paragraphs.",
        },
      }),
    });
    const createText = await createRes.text();
    if (!createRes.ok) throw new Error(`POST /api/projects/new failed: ${createRes.status} ${createText}`);
    const created = JSON.parse(createText);
    slug = created.film?.id || created.id || created.slug || slug;

    await send("Page.navigate", { url: `${base}/?film=${encodeURIComponent(slug)}#script` });
    await wait(500);
    await waitFor(
      `location.hash === '#script' && document.querySelectorAll('[aria-label="Pages of this film"] [role="tab"]').length === 3`,
      "Top-bar Script / Storyboard / Film switch",
      20000,
    );
    const tabLabels = await evalJs(`[...document.querySelectorAll('[aria-label="Pages of this film"] [role="tab"]')].map((e) => e.textContent?.trim() || '')`);
    if (JSON.stringify(tabLabels) !== JSON.stringify(["Script", "Storyboard", "Film"])) {
      throw new Error(`Unexpected top-bar tabs: ${JSON.stringify(tabLabels)}`);
    }
    await wait(2000);

    // 3. Click Storyboard tab -> shows clean empty board (one sentence + Draw storyboard button).
    await evalJs(`document.querySelector('[data-testid="tab-storyboard"]')?.click()`);
    await waitFor(`location.hash === '#storyboard' && Boolean(document.querySelector('[data-testid="storyboard-draw-empty"]'))`, "Empty storyboard state", 15000);
    await wait(2500);

    // 4. Press "Draw storyboard" -> voice-off wish in chat does NOT mention a voice!
    await evalJs(`document.querySelector('[data-testid="storyboard-draw-empty"]')?.click()`);
    await waitFor(`Boolean(document.querySelector('[data-testid="storyboard-stop"]')) || document.querySelector('[data-testid="storyboard-view"]')?.getAttribute('data-storyboard-state') === 'drawing'`, "Drawing started", 15000);
    await wait(1800);

    // Switch to Script while Gemini Neon draws -> MUST NOT auto-jump back to Storyboard!
    await evalJs(`document.querySelector('[data-testid="tab-script"]')?.click()`);
    await waitFor(`location.hash === '#script'`, "Back on Script tab", 10000);

    proofWait("start", "8");
    const drawDeadline = Date.now() + 240000;
    let reachedReview = false;
    while (Date.now() < drawDeadline) {
      const currentHash = await evalJs(`location.hash`);
      if (currentHash !== "#script") {
        throw new Error(`Screen jumped away from #script to ${currentHash} while model drew storyboard!`);
      }
      const sb = await (await fetch(`${base}/api/films/${slug}/storyboard?format=long`)).json();
      if (sb?.stop?.state === "review") {
        reachedReview = true;
        break;
      }
      await wait(1000);
    }
    proofWait("end");
    if (!reachedReview) throw new Error("Real model did not finish storyboard within 240s");

    // 5. Still on Script with quiet mark on Storyboard tab! Also check Film tab stays calm with Open storyboard.
    await waitFor(`location.hash === '#script' && Boolean(document.querySelector('[data-testid="tab-mark-storyboard"]'))`, "Quiet mark on Storyboard tab while on Script", 10000);
    await wait(2200);
    await evalJs(`document.querySelector('[data-testid="tab-cut"]')?.click()`);
    await waitFor(`location.hash === '#cut' && Boolean(document.querySelector('[data-testid="tab-mark-storyboard"]'))`, "Quiet mark on Storyboard tab while on Film", 10000);
    await wait(2200);

    // Verify voice-off chat wording never says "my voice".
    const chatText = await evalJs(`document.querySelector('[data-testid="film-chat"]')?.innerText || ''`);
    if (/from my script and my voice/i.test(chatText)) {
      throw new Error("Voice-off film chat wrongly mentioned 'and my voice'");
    }

    // 6. Click Storyboard tab -> review board opens, quiet mark clears, each picture shows number + time + spoken words.
    await evalJs(`document.querySelector('[data-testid="tab-storyboard"]')?.click()`);
    await waitFor(`location.hash === '#storyboard' && document.querySelector('[data-testid="storyboard-view"]')?.getAttribute('data-storyboard-state') === 'review' && !document.querySelector('[data-testid="tab-mark-storyboard"]')`, "Review board open and quiet mark cleared", 15000);
    await wait(3000);

    // 7. Approve ("Yes, make the film") -> moves to Film (#cut), then click Storyboard again to show Approved board!
    await evalJs(`document.querySelector('[data-testid="storyboard-primary-action"]')?.click()`);
    await waitFor(`location.hash === '#cut'`, "Returned to Film tab after approval", 15000);
    await wait(2000);
    await evalJs(`document.querySelector('[data-testid="tab-storyboard"]')?.click()`);
    await waitFor(`location.hash === '#storyboard' && document.querySelector('[data-testid="storyboard-view"]')?.getAttribute('data-storyboard-state') === 'approved'`, "Approved storyboard reachable on Storyboard tab", 15000);
    await wait(2500);

    // Stop any continuing background filming cleanly before closing.
    const workData = await (await fetch(`${base}/api/films/${slug}/work`)).json();
    for (const w of workData?.work ?? []) {
      if (w.state === "working" || w.state === "waiting" || w.state === "needs_you") {
        await fetch(`${base}/api/films/${slug}/work/${w.id}/stop`, {
          method: "POST",
          headers: { Origin: base, "Sec-Fetch-Site": "same-origin" },
        }).catch(() => {});
      }
    }

    // Verify no account email address leaked onto the recorded page.
    const emailLeak = await evalJs(`/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i.test(document.body?.innerText || '')`);
    if (emailLeak) throw new Error("Account email address appeared on the recorded Studio page.");
  } finally {
    ws.close();
  }
})();
NODE
