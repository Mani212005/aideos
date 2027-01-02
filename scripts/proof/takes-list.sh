#!/usr/bin/env bash
# File Description: Continuous proof demo for 9-takes.md: records three takes on the Script page, reloads to show all three with real numbers, plays Take 01, polishes only Take 02 (showing the live takes folder with one master.wav), compares Raw and Studio Master, confirms Use for Hello Scene, exports for real, shows the live takes folder again with only chosen Take 02 and its raw.wav left, and demonstrates the same two-step polish-then-confirm stop in the left panel (TakeRecording).
# Stand-in: microphone input is a synthetic tone
# Inputs and outputs: Isolated hello-scene copy in AIDEOS_VIDEOS_DIR -> Chrome CDP session on PROOF_CDP_PORT with proof-wait around polish and real export.
# Used by: scripts/proof/record-mac.mjs (`PROOF_TIMEOUT_SEC=1200 node scripts/proof/record-mac.mjs --keep-home scripts/proof/takes-list.sh out/proof.mp4`).
set -euo pipefail

WORK_BASE="${RUNNER_TEMP:-$(mktemp -d "${TMPDIR:-/tmp}/aideos-proof-takes-XXXXXX")}"
WORK="$WORK_BASE/proof-takes"
mkdir -p "$WORK"
if [[ -z "${AIDEOS_VIDEOS_DIR:-}" ]]; then
  export AIDEOS_VIDEOS_DIR="$WORK/videos"
  mkdir -p "$AIDEOS_VIDEOS_DIR"
  cp -R examples/hello-scene "$AIDEOS_VIDEOS_DIR/hello-scene"
fi

PORT="${PROOF_STUDIO_PORT:-$(node -e 'const n=require("node:net"),s=n.createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')}"
VIEW_PORT=$(node -e 'const n=require("node:net"),s=n.createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')
CDP_PORT="${PROOF_CDP_PORT:-9222}"
CHROME_BIN="${PROOF_CHROME_BIN:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')}"
CHROME_PROFILE="$WORK/chrome-profile"
SERVER_LOG="$WORK/studio-vite.log"
SERVER_PID=""
VIEW_PID=""
CHROME_PID=""

if [[ -z "${AIDEOS_RENDER_BIN:-}" && -x "$PWD/native/target/release/aideos-render" ]]; then
  export AIDEOS_RENDER_BIN="$PWD/native/target/release/aideos-render"
fi

cleanup() {
  if [[ -n "${PROOF_WAIT_FILE:-}" ]]; then proof-wait end 2>/dev/null || true; fi
  [[ -n "$CHROME_PID" ]] && kill "$CHROME_PID" 2>/dev/null || true
  [[ -n "$VIEW_PID" ]] && kill "$VIEW_PID" 2>/dev/null || true
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
  if [[ -z "${RUNNER_TEMP:-}" ]]; then rm -rf "$WORK_BASE"; fi
}
trap cleanup EXIT

mkdir -p "$CHROME_PROFILE"
if [[ -n "${RUNNER_TEMP:-}" && "${HOME}" == "${RUNNER_TEMP}"* ]]; then
  mkdir -p "${HOME}/.aideos"
  echo '{"enabled":{"opencode":true,"agy":true}}' > "${HOME}/.aideos/connections.json"
fi

# Prepare hello-scene for real export (paper-white ground, spoken-only with music/sfx/captions off) and left-panel-demo for the left-panel stop.
bun - "$PWD" "$AIDEOS_VIDEOS_DIR" <<'PREP'
import fs from "node:fs";
import path from "node:path";

const [repo, videosDir] = process.argv.slice(2);
const { encodeWav } = await import(path.join(repo, "backend/pcm.ts"));
const helloDir = path.join(videosDir, "hello-scene");
const helloFilmPath = path.join(helloDir, "film.json");
const helloFilm = JSON.parse(fs.readFileSync(helloFilmPath, "utf8"));
helloFilm.plainGround = { reason: "Plain stage for voice take proof." };
helloFilm.subtitles = false;
helloFilm.production = { ...(helloFilm.production || {}), narrator: "owner", music: "off", sfx: "off", captions: "off", cta: "off", tempo: "free" };
if (Array.isArray(helloFilm.shots) && helloFilm.shots.length >= 3) {
  helloFilm.shots[0].dur = 1.4;
  helloFilm.shots[1].dur = 1.4;
  helloFilm.shots[2].dur = 1.5;
}
fs.writeFileSync(
  path.join(helloDir, "script.md"),
  "## Opening\n\n[NARRATION]\nThe lantern wakes above the quiet pier.\n\n## Middle\n\n[NARRATION]\nA brass bell rings across the tide.\n\n## Ending\n\n[NARRATION]\nMorning reaches the harbour wall.\n",
);

const leftDir = path.join(videosDir, "left-panel-demo");
fs.cpSync(helloDir, leftDir, { recursive: true });
const leftFilmPath = path.join(leftDir, "film.json");
const leftFilm = JSON.parse(fs.readFileSync(leftFilmPath, "utf8"));
leftFilm.id = "left-panel-demo";
leftFilm.title = "Left Panel Demo";
leftFilm.theme = { ...(leftFilm.theme || {}), background: "paper-white" };
leftFilm.production = { ...(leftFilm.production || {}), narrator: "owner", music: "off", sfx: "off" };
delete leftFilm.voiceover;
fs.writeFileSync(leftFilmPath, JSON.stringify(leftFilm, null, 2));

// Give hello-scene a short initial narration track so replacing it with Take 02 enables real Studio Export immediately.
const sr = 48000, samples = new Float32Array(sr * 2);
for (let i = 0; i < samples.length; i++) samples[i] = 0.15 * Math.sin((2 * Math.PI * 180 * i) / sr);
fs.writeFileSync(path.join(helloDir, "voiceover.wav"), encodeWav(samples, sr));
helloFilm.voiceover = { src: "videos/hello-scene/voiceover.wav", volume: 1, speed: 1 };
fs.writeFileSync(helloFilmPath, JSON.stringify(helloFilm, null, 2));
PREP

# Tiny read-only live directory view server for showing the real voice-booth/takes folder inside the Chrome viewport.
bun - "$VIEW_PORT" "$AIDEOS_VIDEOS_DIR" <<'VIEW' &
import fs from "node:fs";
import path from "node:path";

const [portStr, videosDir] = process.argv.slice(2);
const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

Bun.serve({
  hostname: "127.0.0.1",
  port: Number(portStr),
  fetch(req) {
    const u = new URL(req.url);
    if (u.pathname !== "/takes") return new Response("ok");
    const slug = u.searchParams.get("film") || "hello-scene";
    const title = u.searchParams.get("title") || "voice-booth/takes";
    const takesDir = path.join(videosDir, slug, "voice-booth", "takes");
    const dirs = fs.existsSync(takesDir)
      ? fs.readdirSync(takesDir).sort().filter((d) => fs.statSync(path.join(takesDir, d)).isDirectory())
      : [];
    const blocks = dirs.map((d) => {
      const files = fs.readdirSync(path.join(takesDir, d)).sort();
      const takeJson = path.join(takesDir, d, "take.json");
      let takeNum = "";
      try {
        const meta = JSON.parse(fs.readFileSync(takeJson, "utf8")) as { takeNumber?: number; state?: string };
        takeNum = meta.takeNumber ? `Take ${String(meta.takeNumber).padStart(2, "0")} (${meta.state ?? "raw"})` : (meta.state ?? "");
      } catch {}
      const rows = files.map((f) => {
        const sz = fs.statSync(path.join(takesDir, d, f)).size;
        const cls = f === "master.wav" ? "master" : f === "raw.wav" ? "raw" : "other";
        return `<li class="${cls}"><span>${esc(f)}</span><span class="sz">${(sz / 1024).toFixed(1)} KB</span></li>`;
      }).join("");
      return `<div class="card"><div class="head"><strong>${esc(d)}</strong><span class="tag">${esc(takeNum)}</span></div><ul>${rows}</ul></div>`;
    }).join("");
    const masterCount = dirs.filter((d) => fs.existsSync(path.join(takesDir, d, "master.wav"))).length;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{margin:0;background:#161514;color:#f3efe9;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:36px 48px;}
      h1{margin:0 0 6px;font-size:22px;font-weight:600;}
      .sub{color:#b7afa5;font-size:14px;margin:0 0 24px;}
      .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:18px;}
      .card{background:#211f1d;border:1px solid #383430;border-radius:12px;padding:16px 18px;}
      .head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding-bottom:10px;border-bottom:1px solid #302c28;margin-bottom:10px;font-size:13px;}
      .tag{background:#302b26;color:#f2d6b3;padding:2px 8px;border-radius:6px;font-size:12px;}
      ul{list-style:none;margin:0;padding:0;display:grid;gap:6px;font-size:13px;}
      li{display:flex;justify-content:space-between;padding:4px 8px;border-radius:6px;}
      li.master{background:#3b261a;color:#ffb88c;font-weight:700;}
      li.raw{background:#1f2e28;color:#9de0be;font-weight:600;}
      .sz{color:#9a9186;font-weight:400;}
    </style></head><body>
      <h1>${esc(title)}</h1>
      <p class="sub">${esc(slug)}/voice-booth/takes/ - ${dirs.length} folder(s), ${masterCount} master.wav file(s)</p>
      <div class="grid">${blocks || "<p>No take folders</p>"}</div>
    </body></html>`;
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
});
VIEW
VIEW_PID=$!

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

bun - "$PWD" "$PORT" "$VIEW_PORT" "$CDP_PORT" "$AIDEOS_VIDEOS_DIR" <<'WALK'
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const [repo, port, viewPort, cdpPort, videosDir] = process.argv.slice(2);
const { encodeWav } = await import(path.join(repo, "backend/pcm.ts"));
const baseUrl = `http://127.0.0.1:${port}`;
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
            }, 20000);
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
        const waitFor = async (expr: string, label: string, timeoutMs = 45000) => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (await evalJs<boolean>(`Boolean(${expr})`).catch(() => false)) return;
            await wait(120);
          }
          throw new Error(`Timed out waiting for ${label}`);
        };
        const clickText = async (label: string, rootSel = "document") => {
          const ok = await evalJs<boolean>(`(() => {
            const root = ${rootSel === "document" ? "document" : `document.querySelector(${JSON.stringify(rootSel)})`};
            if (!root) return false;
            const b = Array.from(root.querySelectorAll('button')).find((el) => el.textContent?.trim() === ${JSON.stringify(label)} && !el.disabled);
            if (!b) return false;
            b.click();
            return true;
          })()`);
          if (!ok) throw new Error(`Button "${label}" not found inside ${rootSel}`);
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
const helloTakesDir = path.join(videosDir, "hello-scene", "voice-booth", "takes");

const installSyntheticMic = async (freqHz: number) => {
  await evalJs(`(() => {
    AnalyserNode.prototype.getFloatTimeDomainData = (samples) => samples.fill(0.05);
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const tone = context.createOscillator();
      tone.frequency.value = ${freqHz};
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
};

const recordOneTake = async (expectedNumber: number, freqHz: number) => {
  await installSyntheticMic(freqHz);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "r", text: "r", code: "KeyR" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "r", code: "KeyR" });
  await waitFor(`document.querySelector('[data-testid="pp-rec-timer"]')?.innerText.match(/0:0[2-9]/)`, `recording timer for Take ${expectedNumber}`);
  await clickText("Stop");
  await waitFor(`document.querySelector('[data-testid="pp-use-this-take"]') && document.querySelector('.pp-take-label strong')?.textContent?.trim() === "Take 0${expectedNumber}"`, `Take 0${expectedNumber} raw bar`);
  mark(`Saved Take 0${expectedNumber} raw`);
};

try {
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await waitFor(`document.querySelector('[data-testid="pp-record-btn"]')`, "Script page Record button");
  await evalJs(`document.querySelector('[data-testid="pp-settings-btn"]')?.click()`);
  await waitFor(`document.querySelector('[data-testid="pp-settings-popover"]')`, "Settings popover");
  await clickText("Set speed");
  await evalJs(`document.querySelector('button[aria-label="Close settings"]')?.click()`);
  await wait(500);

  // 1. Record three takes on the Script page (all saved raw; none polished).
  await recordOneTake(1, 220);
  const trayAfter1 = await evalJs<boolean>(`Boolean(document.querySelector('[data-testid="pp-take-list"]'))`);
  if (trayAfter1) throw new Error("Take list tray must not appear with only 1 take");
  await wait(1100);

  await evalJs(`document.querySelector('[data-testid="pp-record-again"]')?.click()`);
  await waitFor(`document.querySelector('[data-testid="pp-record-btn"]')`, "Record bar before Take 02");
  await recordOneTake(2, 260);
  await wait(900);

  await evalJs(`document.querySelector('[data-testid="pp-record-again"]')?.click()`);
  await waitFor(`document.querySelector('[data-testid="pp-record-btn"]')`, "Record bar before Take 03");
  await recordOneTake(3, 300);
  await wait(1000);

  // 2. Reload -> all three takes return with real numbers (Take 01, Take 02, Take 03), newest selected.
  mark("Reload Script page");
  await send("Page.reload", {});
  await wait(600);
  await waitFor(`document.querySelectorAll('[data-testid="pp-take-list"] button').length === 3`, "all 3 takes restored after reload");
  const selectedAfterReload = await evalJs<string>(`document.querySelector('.pp-take-label strong')?.textContent?.trim()`);
  mark(`After reload: selected=${selectedAfterReload}`);
  if (selectedAfterReload !== "Take 03") throw new Error(`Expected Take 03 selected after reload, got ${selectedAfterReload}`);
  await wait(1600);

  // 3. Play Take 01, then select Take 02 and polish ONLY Take 02.
  mark("Select and play Take 01");
  await evalJs(`document.querySelector('[data-testid="pp-take-option-1"]')?.click()`);
  await waitFor(`document.querySelector('.pp-take-label strong')?.textContent?.trim() === "Take 01"`, "Take 01 selected");
  await evalJs(`document.querySelector('button[aria-label="Play"]')?.click()`);
  await wait(1100);
  await evalJs(`document.querySelector('button[aria-label="Pause"]')?.click()`);
  await wait(400);

  mark("Select Take 02 and click Use this take (polish ONLY Take 02)");
  await evalJs(`document.querySelector('[data-testid="pp-take-option-2"]')?.click()`);
  await waitFor(`document.querySelector('.pp-take-label strong')?.textContent?.trim() === "Take 02"`, "Take 02 selected");
  const take2Id = await evalJs<string>(`document.querySelector('[data-testid="pp-take-option-2"]')?.getAttribute('data-take-id') || ""`);
  await wait(600);
  await evalJs(`document.querySelector('[data-testid="pp-use-this-take"]')?.click()`);
  proofWait("start", "4");
  try {
    await waitFor(`document.querySelector('[data-testid="pp-use-take"]')`, "Take 02 polished bar", 90000);
  } finally {
    proofWait("end");
  }

  // Verify on disk: 3 take folders exist, ONLY Take 02 has master.wav!
  const afterPolishDirs = fs.readdirSync(helloTakesDir).sort();
  const afterPolishMasters = afterPolishDirs.filter((d) => fs.existsSync(path.join(helloTakesDir, d, "master.wav")));
  mark(`After polish: dirs=${afterPolishDirs.length}, masters=${JSON.stringify(afterPolishMasters)}`);
  if (afterPolishDirs.length !== 3 || afterPolishMasters.length !== 1 || afterPolishMasters[0] !== take2Id) {
    throw new Error(`Expected 3 takes with 1 master (${take2Id}), got dirs=${JSON.stringify(afterPolishDirs)} masters=${JSON.stringify(afterPolishMasters)}`);
  }
  await wait(1200);

  // 4. Show live takes folder: 3 folders, only Take 02 has master.wav.
  mark("Show live takes folder after polish");
  await send("Page.navigate", { url: `http://127.0.0.1:${viewPort}/takes?film=hello-scene&title=${encodeURIComponent("After polishing Take 02: only Take 02 has master.wav")}` });
  await waitFor(`document.body.innerText.includes("1 master.wav")`, "live folder view after polish");
  await wait(2600);

  // 5. Return to Script, compare Raw vs Studio Master on Take 02, then say yes ("Use for Hello Scene").
  mark("Return to Script, compare Raw and Studio Master, say yes");
  await send("Page.navigate", { url: `${baseUrl}/?film=hello-scene#script` });
  await waitFor(`document.querySelector('[data-testid="pp-take-option-2"]')`, "Take 02 back in list");
  await evalJs(`document.querySelector('[data-testid="pp-take-option-2"]')?.click()`);
  await waitFor(`document.querySelector('[data-testid="pp-use-take"]')`, "Take 02 polish bar");
  await clickText("Raw", '[data-testid="pp-take-bar"]');
  await wait(800);
  await clickText("Studio Master", '[data-testid="pp-take-bar"]');
  await wait(900);
  await evalJs(`document.querySelector('[data-testid="pp-use-take"]')?.click()`);
  await waitFor(`location.hash === "#cut"`, "Film page after Use for Hello Scene", 30000);
  await wait(900);

  // Confirm all 3 takes STILL exist after the yes (not removed before export!).
  const afterYesDirs = fs.readdirSync(helloTakesDir).sort();
  mark(`After yes (before export): dirs=${afterYesDirs.length}`);
  if (afterYesDirs.length !== 3) throw new Error(`Expected all 3 takes kept before export, got ${afterYesDirs.length}`);

  // 6. Export for real through Studio UI (wait for film refresh to enable Export button).
  mark("Export for real");
  await waitFor(`Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === "Export" && !b.disabled)`, "Export button enabled", 20000);
  await clickText("Export");
  await waitFor(`document.querySelector('[data-testid="check-export"]')`, "Export dialog");
  await wait(600);
  if (await evalJs<boolean>(`Array.from(document.querySelectorAll('[data-testid="check-export"] button')).some((b) => b.textContent?.trim() === "Export")`)) {
    await clickText("Export", '[data-testid="check-export"]');
    await wait(300);
  }
  await clickText("Start", '[data-testid="check-export"]');
  proofWait("start", "8");
  try {
    await waitFor(
      `Array.from(document.querySelectorAll('[data-testid="check-export"] button')).some((b) => b.textContent?.trim() === "Download") || document.body.innerText.includes("Export failed")`,
      "export finished",
      180000,
    );
  } finally {
    proofWait("end");
  }
  const exportFailed = await evalJs<boolean>(`document.body.innerText.includes("Export failed")`);
  if (exportFailed) {
    const txt = await evalJs<string>(`document.querySelector('[data-testid="check-export"]')?.textContent || ""`);
    throw new Error(`Real export failed: ${txt}`);
  }
  mark("Real export succeeded");
  await wait(1400);

  // Verify on disk: ONLY chosen Take 02 remains, with its raw.wav and master.wav!
  const afterExportDirs = fs.readdirSync(helloTakesDir).sort();
  const hasRaw = fs.existsSync(path.join(helloTakesDir, take2Id, "raw.wav"));
  const hasMaster = fs.existsSync(path.join(helloTakesDir, take2Id, "master.wav"));
  mark(`After export: dirs=${JSON.stringify(afterExportDirs)} hasRaw=${hasRaw} hasMaster=${hasMaster}`);
  if (afterExportDirs.length !== 1 || afterExportDirs[0] !== take2Id || !hasRaw || !hasMaster) {
    throw new Error(`Expected only ${take2Id} with raw.wav and master.wav left, got ${JSON.stringify(afterExportDirs)}`);
  }

  // 7. Show live takes folder after export: only chosen Take 02 with its raw.wav left.
  mark("Show live takes folder after export");
  await send("Page.navigate", { url: `http://127.0.0.1:${viewPort}/takes?film=hello-scene&title=${encodeURIComponent("After real export: only chosen Take 02 remains (with raw.wav)")}` });
  await waitFor(`document.body.innerText.includes("1 folder(s)")`, "live folder view after export");
  await wait(2800);

  // 8. Same two-step stop in the left panel (TakeRecording.tsx): polish ONLY, stop with Raw/Studio Master compare, wait for second click!
  mark("Prepare left-panel-demo raw take + team card");
  const sr = 48000, samples = new Float32Array(sr * 2);
  for (let i = 0; i < samples.length; i++) samples[i] = 0.2 * Math.sin((2 * Math.PI * 240 * i) / sr);
  const wav = encodeWav(samples, sr);
  const saveLeft = await fetch(`${baseUrl}/api/voice-booth/save`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: baseUrl },
    body: JSON.stringify({ filmId: "left-panel-demo", takeKind: "long", audioBase64: wav.toString("base64"), mimeType: "audio/wav" }),
  });
  if (!saveLeft.ok) throw new Error(`save left-panel-demo failed: ${saveLeft.status}`);

  // Ensure a connected maker exists so teamRunner accepts the real start wish and stops at needs_you with TakeRecording.
  proofWait("start", "8");
  try {
    await fetch(`${baseUrl}/api/connections/opencode/check`, { method: "POST", headers: { origin: baseUrl } }).catch(() => {});
    await fetch(`${baseUrl}/api/connections/agy/check`, { method: "POST", headers: { origin: baseUrl } }).catch(() => {});
    const startWork = await fetch(`${baseUrl}/api/films/left-panel-demo/work`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ text: "Make the film from my recording" }),
    });
    if (!startWork.ok) throw new Error(`start left-panel work failed: ${startWork.status} ${await startWork.text()}`);
  } finally {
    proofWait("end");
  }

  await send("Page.navigate", { url: `${baseUrl}/?film=left-panel-demo#cut` });
  await waitFor(`document.querySelector('[data-testid="take-recording"]')`, "left panel TakeRecording");
  await wait(1400);

  mark("Left panel: click Use this take (must polish and STOP before attaching)");
  await clickText("Use this take", '[data-testid="take-recording"]');
  proofWait("start", "4");
  try {
    await waitFor(`document.querySelector('[data-testid="take-recording-compare"]')`, "left panel Raw/Studio Master compare", 90000);
  } finally {
    proofWait("end");
  }
  const leftVoiceBeforeYes = fs.existsSync(path.join(videosDir, "left-panel-demo", "voiceover.wav"));
  mark(`Left panel stopped after polish: voiceoverExistsBeforeSecondClick=${leftVoiceBeforeYes}`);
  if (leftVoiceBeforeYes) throw new Error("Left panel must NOT attach before the second click!");

  await clickText("Raw", '[data-testid="take-recording-compare"]');
  await wait(800);
  await clickText("Studio Master", '[data-testid="take-recording-compare"]');
  await wait(1400);

  mark("Left panel: second click Use it and go on");
  await clickText("Use it and go on", '[data-testid="take-recording"]');
  await waitFor(`!document.querySelector('[data-testid="take-recording"]')`, "left panel attached after second click", 30000);
  const leftVoiceAfterYes = fs.existsSync(path.join(videosDir, "left-panel-demo", "voiceover.wav"));
  mark(`Left panel after second click: voiceoverExists=${leftVoiceAfterYes}`);
  if (!leftVoiceAfterYes) throw new Error("Left panel did not attach voiceover.wav after second click!");
  await wait(1600);
} finally {
  ws.close();
}
WALK
