#!/usr/bin/env bash
# File Description: Continuous proof demo for PR B: verifies OpenCode probe leaves zero leaked sessions, shows official maker allowance in Fish Tank (and "Allowance: not reported" where none exists), and runs two real turns on a free OpenCode model showing live official Film tokens increasing.
# Stand-in: none
# Inputs and outputs: Isolated hello-scene copy in AIDEOS_VIDEOS_DIR -> Chrome CDP session on PROOF_CDP_PORT with marked proof-wait stretches around remote model turns.
# Used by: scripts/proof/record-mac.mjs (`PROOF_TIMEOUT_SEC=1200 node scripts/proof/record-mac.mjs --keep-home scripts/proof/usage-and-opencode-probe.sh out/proof.mp4`).
set -euo pipefail

WORK_BASE="${RUNNER_TEMP:-$(mktemp -d "${TMPDIR:-/tmp}/aideos-proof-usage-XXXXXX")}"
WORK="$WORK_BASE/proof-usage"
mkdir -p "$WORK"
if [[ -z "${AIDEOS_VIDEOS_DIR:-}" ]]; then
  export AIDEOS_VIDEOS_DIR="$WORK/videos"
  mkdir -p "$AIDEOS_VIDEOS_DIR"
  cp -R examples/hello-scene "$AIDEOS_VIDEOS_DIR/hello-scene"
fi

PORT="${PROOF_STUDIO_PORT:-4186}"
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
echo '{"enabled":{"opencode":true,"agy":true}}' > "${HOME}/.aideos/connections.json"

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

# Verify traceless OpenCode probe (zero leaked probe sessions) and warm maker connections before opening Chrome.
bun - "http://127.0.0.1:$PORT" <<'SETUP'
import { execFileSync } from "node:child_process";

const [baseUrl] = process.argv.slice(2);
const origin = new URL(baseUrl).origin;

const listOpencodeSessionIds = (): string[] => {
  try {
    const raw = execFileSync("opencode", ["session", "list", "--format", "json"], { encoding: "utf8", timeout: 10000 });
    const parsed = JSON.parse(raw) as Array<{ id?: string }>;
    return Array.isArray(parsed) ? parsed.map((s) => String(s.id ?? "")).filter(Boolean) : [];
  } catch {
    return [];
  }
};

const beforeIds = new Set(listOpencodeSessionIds());
const probeRes = await fetch(`${baseUrl}/api/connections/opencode/check`, { method: "POST", headers: { origin } });
if (!probeRes.ok) throw new Error(`OpenCode check failed: ${probeRes.status}`);
const afterIds = listOpencodeSessionIds();
const leaked = afterIds.filter((id) => !beforeIds.has(id));
console.log(`OPENCODE_PROBE_SESSIONS: before=${beforeIds.size} after=${afterIds.length} leaked=${leaked.length}`);
if (leaked.length > 0) throw new Error(`OpenCode probe leaked ${leaked.length} session(s): ${leaked.join(", ")}`);

await fetch(`${baseUrl}/api/connections/agy/check`, { method: "POST", headers: { origin } }).catch(() => {});
await fetch(`${baseUrl}/api/connections/opencode`, {
  method: "PUT",
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify({ enabled: true }),
});
await fetch(`${baseUrl}/api/agent`, {
  method: "POST",
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify({ agent: "opencode", model: "opencode/deepseek-v4.1-flash-free" }),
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

bun - "$CDP_PORT" <<'WALK'
import { execFileSync } from "node:child_process";

const [cdpPort] = process.argv.slice(2);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
        const waitFor = async (expr: string, label: string, timeoutMs = 25000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (await evalJs<boolean>(`Boolean(${expr})`).catch(() => false)) return;
            await wait(120);
          }
          throw new Error(`Timed out waiting for ${label}`);
        };
        return { ws, send, evalJs, waitFor };
      }
    } catch { /* retry */ }
    await wait(120);
  }
  throw new Error("CDP page did not appear");
}

const { ws, send, evalJs, waitFor } = await connect();
const startAt = Date.now();
const mark = (msg: string) => console.log(`[${((Date.now() - startAt) / 1000).toFixed(1)}s] ${msg}`);

const parseTotalTokens = (text: string): number => {
  const m = text.match(/([\d,]+)\s*total/i) || text.match(/([\d,]+)/);
  return m ? Number(m[1].replaceAll(",", "")) : 0;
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
  proofWait("start", "4");
  try {
    await waitFor(
      `document.querySelectorAll('[data-chat-state="answered"]').length >= ${expectedAnswered}`,
      `chat turn ${expectedAnswered} answered`,
      90000,
    );
  } finally {
    proofWait("end");
  }
};

try {
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await waitFor(`document.querySelector('[data-testid="team-button"]')`, "Studio ready", 30000);
  await waitFor(`document.querySelector('[data-testid="film-chat"]')?.getAttribute('data-maker-state') === 'ready'`, "OpenCode ready", 20000);
  await wait(800);

  // 1. Open Fish Tank -> Subscriptions to show real official maker allowance % and honest "Allowance: not reported".
  mark("Open Fish Tank -> Subscriptions");
  await evalJs(`document.querySelector('[data-testid="team-button"]')?.click()`);
  await waitFor(`document.querySelector('[data-testid="fish-tank"]')`, "Fish Tank open");
  await wait(600);
  if (await evalJs<boolean>(`Boolean(document.querySelector('[data-testid="fish-tank-subscriptions"]'))`)) {
    await evalJs(`document.querySelector('[data-testid="fish-tank-subscriptions"]')?.click()`);
  }
  await waitFor(`document.querySelectorAll('[data-testid="maker-allowance"]').length >= 1`, "maker allowance sublines");
  const allowances = await evalJs<string[]>(`Array.from(document.querySelectorAll('[data-testid="maker-allowance"]')).map((el) => (el.textContent || '').trim())`);
  mark(`Visible maker allowances: ${JSON.stringify(allowances)}`);
  await wait(2800);

  // Close Fish Tank back to Film chat.
  await evalJs(`document.querySelector('[data-testid="fish-tank"] button[aria-label="Close"]')?.click()`);
  await waitFor(`!document.querySelector('[data-testid="fish-tank"]')`, "Fish Tank closed");
  await wait(600);

  // 2. Turn 1 on real free OpenCode -> real token count appears in Film tokens.
  mark("Send Turn 1 to real free OpenCode");
  await sendChat("In one short sentence, name what appears in scene 1 without changing the film.", 1);
  await waitFor(`Boolean(document.querySelector('[data-testid="film-usage"]'))`, "Film tokens after Turn 1");
  const usage1 = await evalJs<string>(`(document.querySelector('[data-testid="film-usage"]')?.textContent || '').trim()`);
  const total1 = parseTotalTokens(usage1);
  mark(`Turn 1 usage: "${usage1}" (total=${total1})`);
  if (total1 <= 0 || /not reported/i.test(usage1)) throw new Error(`Expected real non-zero tokens after Turn 1, got: ${usage1}`);
  await wait(2400);

  // 3. Turn 2 on real free OpenCode -> cumulative Film tokens increases visibly.
  mark("Send Turn 2 to real free OpenCode");
  await sendChat("In one short sentence, name what appears in scene 2 without changing the film.", 2);
  await wait(500);
  const usage2 = await evalJs<string>(`(document.querySelector('[data-testid="film-usage"]')?.textContent || '').trim()`);
  const total2 = parseTotalTokens(usage2);
  const emailLeak = await evalJs<boolean>(`/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i.test(document.body?.innerText || '')`);
  mark(`Turn 2 usage: "${usage2}" (total=${total2}, grew=${total2 > total1}, emailLeak=${emailLeak})`);
  if (total2 <= total1) throw new Error(`Expected cumulative Film tokens to grow (${total1} -> ${total2}): ${usage2}`);
  if (emailLeak) throw new Error("Account email leaked onto the Studio page");
  await wait(2600);
} finally {
  ws.close();
}
WALK
