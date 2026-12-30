#!/usr/bin/env bash
# File Description: Show the dedicated Ear-check on cuts switch (off by default) in Studio Settings and Paper Settings, syncing on and off without leaving the existing Studio pages.
# Inputs and outputs: Clean Linux checkout with hello-scene -> real Studio interaction recorded on Xvfb.
# Used by: record-proof.yml for the PR 2 ear-check switch proof video.
set -euo pipefail

PORT=4179
CDP_PORT=9233
export AIDEOS_SETTINGS_DIR="$HOME/aideos-settings"
mkdir -p "$AIDEOS_SETTINGS_DIR"

# Start Studio on a dedicated port (never 3001 or 3003).
(cd editor && npx vite --host 127.0.0.1 --port "$PORT" --strictPort >/tmp/studio-proof.log 2>&1) &
STUDIO_PID=$!
CHROME_PID=""
cleanup() {
  [ -n "$CHROME_PID" ] && kill "$CHROME_PID" 2>/dev/null || true
  kill "$STUDIO_PID" 2>/dev/null || true
}
trap cleanup EXIT

for _ in $(seq 1 40); do
  if curl -sf "http://127.0.0.1:$PORT/api/voice-booth/ear-check" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

# Open muted Chrome full-frame over the Xvfb display.
CHROME_BIN=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
"$CHROME_BIN" \
  --no-sandbox \
  --mute-audio \
  --no-first-run \
  --no-default-browser-check \
  --disable-gpu \
  --window-size=1280,720 \
  --window-position=0,0 \
  --remote-debugging-port="$CDP_PORT" \
  --user-data-dir="$HOME/chrome-proof" \
  "http://127.0.0.1:$PORT/?film=hello-scene" >/tmp/chrome-proof.log 2>&1 &
CHROME_PID=$!

# Drive real clicks via Chrome DevTools Protocol so every step is readable and deterministic.
node - <<'EOF'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitCdp() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch("http://127.0.0.1:9233/json/list");
      const list = await res.json();
      const page = list.find((t) => t.type === "page" && t.url.includes("127.0.0.1:4179"));
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(300);
  }
  throw new Error("Chrome page did not open");
}

const wsUrl = await waitCdp();
const ws = new WebSocket(wsUrl);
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
const waitFor = async (sel, ms = 12000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await evalJs(`Boolean(document.querySelector(${JSON.stringify(sel)}))`)) return;
    await sleep(150);
  }
  throw new Error("Timed out waiting for " + sel);
};

// 1. Wait for Studio to render, dismiss First-start onboarding ("Later") once it appears, then hold briefly on the film page.
await waitFor('button[aria-label="Settings"]');
for (let i = 0; i < 20; i++) {
  const clicked = await evalJs(`(() => {
    const laterBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Later');
    if (laterBtn) { laterBtn.click(); return true; }
    return false;
  })()`);
  if (clicked) break;
  await sleep(150);
}
await sleep(1200);

// 2. Open Studio Settings -> scroll Voice ear-check into full view, show Ear-check on cuts OFF by default with its plain notice.
await evalJs(`document.querySelector('button[aria-label="Settings"]').click()`);
await waitFor('[data-testid="settings-ear-check-switch"]');
await evalJs(`document.querySelector('[data-testid="settings-ear-check-switch"]')?.scrollIntoView({ block: 'center', behavior: 'instant' })`);
await sleep(2800);

// 3. Turn Ear-check on cuts ON and hold so the saved state is clear.
await evalJs(`document.querySelector('[data-testid="settings-ear-check-switch"]').click()`);
await sleep(2800);

// 4. Close Studio Settings via its Back button, open hello-scene if on Films home, then open the existing Script page.
await evalJs(`document.querySelector('[data-testid="studio-settings"] button')?.click()`);
await sleep(800);
await evalJs(`
  const hasTabs = Boolean(document.querySelector('[aria-label="Pages of this film"]'));
  if (!hasTabs) {
    const filmBtn = document.querySelector('button[title="hello-scene"]')
      || [...document.querySelectorAll('button')].find((b) => /hello-scene|hello/i.test(b.textContent || ''));
    filmBtn?.click();
  }
`);
await waitFor('[aria-label="Pages of this film"]');
await sleep(700);
await evalJs(`[...document.querySelectorAll('[aria-label="Pages of this film"] button')].find((b) => b.textContent?.trim() === 'Script')?.click()`);
await waitFor('[data-testid="pp-settings-btn"]');
await sleep(1600);

// 5. Open Paper Settings popover -> scroll ear-check row into full view, show synced ON state, then turn it back OFF.
await evalJs(`document.querySelector('[data-testid="pp-settings-btn"]').click()`);
await waitFor('[data-testid="pp-ear-check-switch"]');
await evalJs(`
  const sw = document.querySelector('[data-testid="pp-ear-check-switch"]');
  sw?.scrollIntoView({ block: 'end', behavior: 'instant' });
  const pop = document.querySelector('[data-testid="pp-settings-popover"]');
  if (pop) pop.scrollTop = pop.scrollHeight;
`);
await sleep(2800);
await evalJs(`document.querySelector('[data-testid="pp-ear-check-switch"]').click()`);
await sleep(2800);
ws.close();
EOF
