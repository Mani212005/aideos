#!/usr/bin/env bash
# File Description: Real-model proof run on the clean recorder: starts the Studio with an empty home and no account, enables real OpenCode free models, sends a real film-edit request in the chat, and watches the real model edit hello-scene through the aideos MCP tools.
# Stand-in: none
# Inputs and outputs: Clean runner environment with hello-scene and real OpenCode CLI -> visible Studio walkthrough on Xvfb captured by record.sh.
# Used by: record-proof.yml to prove real free models work on the recorder without stand-ins.
set -euo pipefail

PORT=4181
SERVER_LOG="$RUNNER_TEMP/real-model-vite.log"
CHROME_PROFILE="$RUNNER_TEMP/real-model-chrome"
SERVER_PID=""
CHROME_PID=""

cleanup() {
  [[ -n "$CHROME_PID" ]] && kill "$CHROME_PID" 2>/dev/null || true
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT

mkdir -p "$CHROME_PROFILE"

(
  cd editor
  AIDEOS_VIDEOS_DIR="$AIDEOS_VIDEOS_DIR" ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1
) >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 80); do
  if curl -sf "http://127.0.0.1:$PORT/api/films" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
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
  --mute-audio \
  --no-first-run \
  --no-default-browser-check \
  --user-data-dir="$CHROME_PROFILE" \
  --window-position=0,0 \
  --window-size=1280,720 \
  --app="http://127.0.0.1:$PORT/?film=hello-scene#cut" \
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

node - "$PORT" <<'NODE'
const port = process.argv[2];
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
          if (r.exceptionDetails) {
            throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "JS evaluation failed");
          }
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

async function waitForExpr(evalJs, expr, label, timeoutMs = 120000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evalJs(expr)) return;
    await wait(250);
  }
  const snap = await evalJs(`document.body?.innerText?.slice(0, 600) ?? ""`).catch(() => "");
  throw new Error(`Timed out waiting for ${label}. Page: ${snap}`);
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
    await waitForExpr(
      evalJs,
      `document.readyState === "complete" && Boolean(document.querySelector('[data-film-host]'))`,
      "Studio film stage",
      25000,
    );

    // Enable and probe real OpenCode from the local Studio page (empty HOME, no account), and choose a free model.
    const chosenModel = await evalJs(`(async () => {
      const en = await fetch("/api/connections/opencode", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      if (!en.ok) throw new Error("PUT /api/connections/opencode failed: " + en.status + " " + await en.text());
      const chk = await fetch("/api/connections/opencode/check", { method: "POST" });
      const data = await chk.json();
      if (!chk.ok || data.connection?.state !== "connected") {
        throw new Error("Real OpenCode did not connect: " + JSON.stringify(data));
      }
      const free = (data.connection.models || []).filter((m) => m.free);
      if (!free.length) throw new Error("No free OpenCode models available: " + JSON.stringify(data));
      const pick = free.find((m) => m.id === "opencode/deepseek-v4.1-flash-free") || free[0];
      const set = await fetch("/api/agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent: "opencode", model: pick.id }),
      });
      if (!set.ok) throw new Error("PUT /api/agent failed: " + set.status + " " + await set.text());
      return pick.id;
    })()`);
    console.log("Connected real OpenCode model on recorder:", chosenModel);

    await send("Page.reload");
    await waitForExpr(
      evalJs,
      `Boolean(document.querySelector('[data-testid="chat-field"]')) && !document.querySelector('[data-testid="chat-field"]').disabled`,
      "Studio chat field ready",
      25000,
    );
    await wait(1000);

    // Send a real film-edit request to the real OpenCode free model.
    await evalJs(`document.querySelector('[data-testid="chat-field"]').focus()`);
    await send("Input.insertText", { text: "Change the film's accent colour to #2563eb and its title to Blue Horizon." });
    await waitForExpr(evalJs, `document.querySelector('[aria-label="Send"]')?.disabled === false`, "Send enabled", 10000);
    await wait(500);
    await clickEl(send, evalJs, `document.querySelector('[aria-label="Send"]')`);

    // Wait for the real model to finish (fail honestly on any chat error or stall).
    const start = Date.now();
    let finalState = "working";
    while (Date.now() - start < 140000) {
      const state = await evalJs(`(() => {
        const failed = document.querySelector('[data-testid="film-chat"] [data-chat-state="failed"]');
        if (failed) return { status: "failed", text: failed.innerText };
        const done = document.querySelector('[data-testid="film-chat"] [data-chat-state="done"]');
        if (done) return { status: "done", text: done.innerText };
        return { status: "working" };
      })()`);
      if (state.status === "failed") {
        throw new Error(`Real OpenCode model failed on recorder: ${state.text}`);
      }
      if (state.status === "done") {
        finalState = "done";
        break;
      }
      await wait(500);
    }
    if (finalState !== "done") {
      throw new Error("Timed out waiting 140s for real OpenCode model to finish on recorder.");
    }

    // Confirm the real model actually changed film.json through the aideos MCP tools.
    const res = await fetch(`http://127.0.0.1:${port}/api/films/hello-scene`);
    const data = await res.json();
    const accent = String(data.film?.accent || "").toLowerCase();
    const title = String(data.film?.title || "");
    console.log("After real OpenCode run:", JSON.stringify({ title, accent }));
    if (accent !== "#2563eb" && !title.toLowerCase().includes("blue horizon")) {
      throw new Error(`Real model replied without applying the edit to film.json: title="${title}", accent="${accent}"`);
    }
    await wait(2500);
  } finally {
    ws.close();
  }
})();
NODE
