#!/usr/bin/env bash
# File Description: Show the dedicated Ear-check on cuts switch (off by default) in the Paper recording settings popover, turning it on (updating the notice text) and back off without leaving the existing Script page.
# Inputs and outputs: Clean Linux checkout with hello-scene -> real Studio interaction recorded on Xvfb with minimal startup wait.
# Used by: record-proof.yml for the PR 2 ear-check switch proof video.
set -euo pipefail

PORT=4179
CDP_PORT=9233
export AIDEOS_SETTINGS_DIR="$HOME/aideos-settings"
mkdir -p "$AIDEOS_SETTINGS_DIR"

CHROME_BIN=""
for bin in "${AIDEOS_CHROME_PATH:-}" /usr/bin/google-chrome /usr/bin/chromium /usr/bin/chromium-browser; do
  if [[ -n "$bin" && -x "$bin" ]]; then
    CHROME_BIN="$bin"
    break
  fi
done
[[ -n "$CHROME_BIN" ]] || { echo "No Chrome binary found" >&2; exit 1; }

# Start Vite directly (no npx overhead) and launch Chrome in parallel so the browser covers the display within ~2-3 s.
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

# Wait for local Studio server to listen, then drive Chrome straight to the existing Script page.
for _ in $(seq 1 80); do
  if curl -sf "http://127.0.0.1:$PORT/" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

node --input-type=module - <<'EOF'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitCdp() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch("http://127.0.0.1:9233/json/list");
      const list = await res.json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(150);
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
    await sleep(120);
  }
  throw new Error("Timed out waiting for " + sel);
};

// Navigate directly to hello-scene's existing Script page.
await send("Page.navigate", { url: "http://127.0.0.1:4179/?film=hello-scene#script" });

// Dismiss First-start onboarding ("Later") once rendered, then ensure Script tab is open.
await waitFor('button[aria-label="Settings"]');
for (let i = 0; i < 20; i++) {
  const clicked = await evalJs(`(() => {
    const laterBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Later');
    if (laterBtn) { laterBtn.click(); return true; }
    return false;
  })()`);
  if (clicked) break;
  await sleep(120);
}
await sleep(600);
await evalJs(`
  const hasTabs = Boolean(document.querySelector('[aria-label="Pages of this film"]'));
  if (!hasTabs) {
    const filmBtn = document.querySelector('button[title="hello-scene"]')
      || [...document.querySelectorAll('button')].find((b) => /hello-scene|hello/i.test(b.textContent || ''));
    filmBtn?.click();
  }
`);
await waitFor('[aria-label="Pages of this film"]');
await evalJs(`[...document.querySelectorAll('[aria-label="Pages of this film"] button')].find((b) => b.textContent?.trim() === 'Script')?.click()`);
await waitFor('[data-testid="pp-settings-btn"]');
await sleep(1400);

// 1. Open Paper Settings popover -> center Ear-check on cuts OFF by default with its short plain notice.
await evalJs(`document.querySelector('[data-testid="pp-settings-btn"]').click()`);
await waitFor('[data-testid="pp-ear-check-switch"]');
await evalJs(`document.querySelector('[data-testid="pp-ear-check-switch"]')?.scrollIntoView({ block: 'center', behavior: 'instant' })`);
await sleep(3000);

// 2. Turn Ear-check on cuts ON -> notice switches to "On. About 3 seconds..." and persists on disk.
await evalJs(`document.querySelector('[data-testid="pp-ear-check-switch"]').click()`);
await sleep(3200);

// 3. Turn Ear-check on cuts back OFF cleanly.
await evalJs(`document.querySelector('[data-testid="pp-ear-check-switch"]').click()`);
await sleep(2800);
ws.close();
EOF
