#!/usr/bin/env bash
# File Description: Real end-to-end one-worker Studio proof on macOS starting from the new conversational start page: topic -> Wide -> 20s -> Computer voice -> Paper look -> Show storyboard first -> Make the film -> script & real Kokoro voice + real offline Whisper pronunciation check -> storyboard -> visuals, movement & full film check -> real MP4 export and playback in one model session.
# Stand-in: none
# Inputs and outputs: Isolated AIDEOS_VIDEOS_DIR and signed-in real model (default agy/gemini-4-neon) -> continuous Studio walkthrough recorded by scripts/proof/record-mac.mjs, plus non-secret ACP session-id summary in $RUNNER_TEMP/one-worker-report.json.
# Used by: scripts/proof/record-mac.mjs (--keep-home) for PR #1161, PR #1113, and fix/one-worker-real-run-bugs.
set -euo pipefail

PORT="${PROOF_STUDIO_PORT:-4371}"
CDP_PORT="${PROOF_CDP_PORT:-9222}"
AGENT="${PROOF_AGENT:-agy}"
MODEL="${PROOF_MODEL:-gemini-4-neon}"
CHROME_BIN="${PROOF_CHROME_BIN:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || echo '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')}"

RUNNER_TEMP_OWNED=0
if [[ -z "${RUNNER_TEMP:-}" ]]; then
  RUNNER_TEMP="$(mktemp -d /tmp/aideos-one-worker-proof.XXXXXX)"
  RUNNER_TEMP_OWNED=1
fi
export AIDEOS_VIDEOS_DIR="${AIDEOS_VIDEOS_DIR:-$RUNNER_TEMP/videos}"
export AIDEOS_NARRATION_CLEANUP="${AIDEOS_NARRATION_CLEANUP:-off}"

# Provide the real host read-only local Whisper weights & openai-whisper site-packages into the isolated HOME
# so the standing offline pronunciation check runs for real (never turned off, never touches sign-in files).
REAL_USER_HOME="/Users/$(id -un)"
if [[ -d "$REAL_USER_HOME/.cache/whisper" && ! -e "$HOME/.cache/whisper" ]]; then
  mkdir -p "$HOME/.cache"
  ln -s "$REAL_USER_HOME/.cache/whisper" "$HOME/.cache/whisper"
fi
for py_site in "$REAL_USER_HOME"/Library/Python/*/lib/python/site-packages; do
  if [[ -d "$py_site/whisper" ]]; then
    export PYTHONPATH="$py_site${PYTHONPATH:+:$PYTHONPATH}"
    break
  fi
done

CHROME_PROFILE="$RUNNER_TEMP/one-worker-chrome"
SERVER_LOG="$RUNNER_TEMP/one-worker-vite.log"
WRAP_BIN="$RUNNER_TEMP/acp-tap-bin"
TRACE_FILE="$RUNNER_TEMP/one-worker-acp-trace.jsonl"
REPORT_FILE="$RUNNER_TEMP/one-worker-report.json"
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
  rm -rf "$CHROME_PROFILE" 2>/dev/null || true
  if [[ "$RUNNER_TEMP_OWNED" == "1" && -n "$RUNNER_TEMP" ]]; then
    rm -rf "$RUNNER_TEMP" 2>/dev/null || true
  fi
}
trap cleanup EXIT

mkdir -p "$AIDEOS_VIDEOS_DIR" "$CHROME_PROFILE" "$WRAP_BIN"
: > "$TRACE_FILE"

# Auto-locate a prebuilt native renderer binary if not already set in env.
if [[ -z "${AIDEOS_RENDER_BIN:-}" ]]; then
  for cand in \
    "$(pwd)/native/target/release/aideos-render" \
    "$REAL_USER_HOME/.t3/worktrees/aideos/fm-touchscreen-film-b14b0583bbf737a2/native/target/release/aideos-render" \
    "$REAL_USER_HOME/.t3/worktrees/aideos/studio-try-claude/native/target/release/aideos-render"; do
    if [[ -x "$cand" ]]; then
      export AIDEOS_RENDER_BIN="$cand"
      break
    fi
  done
fi

# Transparent ACP wire tap: wraps whatever agy/opencode is first on PATH (preserving record-mac --keep-home wrappers!)
# while logging ONLY non-secret session/tool metadata.
node -e '
const fs = require("node:fs");
const path = require("node:path");
const wrapBin = process.argv[1];
const traceFile = process.argv[2];
const pathDirs = (process.env.PATH || "").split(":").filter(Boolean);
for (const name of ["agy", "opencode"]) {
  const candidates = [
    ...pathDirs.map((d) => path.join(d, name)),
    path.join(process.env.HOME || "", ".local/bin", name),
    "/opt/homebrew/bin/" + name,
    "/usr/local/bin/" + name,
  ].filter((c) => path.dirname(c) !== wrapBin);
  const realBin = candidates.find((c) => { try { return fs.existsSync(c) && fs.statSync(c).isFile(); } catch { return false; } });
  if (!realBin) continue;
  const code = `#!/usr/bin/env node
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const traceFile = ${JSON.stringify(traceFile)};
const args = process.argv.slice(2);
const isAcp = args[0] === "acp";
const child = spawn(${JSON.stringify(realBin)}, args, { stdio: isAcp ? ["pipe", "pipe", "inherit"] : "inherit" });
if (!isAcp) { child.on("exit", (c, s) => process.exit(c ?? (s ? 1 : 0))); return; }
const log = (obj) => { try { fs.appendFileSync(traceFile, JSON.stringify({ ts: new Date().toISOString(), bin: ${JSON.stringify(name)}, ...obj }) + "\\n"); } catch {} };
function inspect(dir, line) {
  const t = line.trim();
  if (!t.startsWith("{")) return;
  let obj;
  try { obj = JSON.parse(t); } catch { return; }
  if (obj.method && obj.method !== "session/update") {
    const p = obj.params || {};
    log({ dir, id: obj.id, method: obj.method, ...(p.sessionId ? { sessionId: p.sessionId } : {}) });
  } else if (obj.id !== undefined && obj.result?.sessionId) {
    log({ dir, id: obj.id, sessionId: obj.result.sessionId });
  }
}
function tap(src, dir, dst) {
  let buf = "";
  src.on("data", (chunk) => {
    dst.write(chunk);
    buf += chunk.toString("utf8");
    const lines = buf.split("\\n");
    buf = lines.pop();
    for (const l of lines) inspect(dir, l);
  });
  src.on("end", () => { if (buf) inspect(dir, buf); dst.end(); });
}
tap(process.stdin, "in", child.stdin);
tap(child.stdout, "out", process.stdout);
child.on("exit", (c, s) => process.exit(c ?? (s ? 1 : 0)));
`;
  fs.writeFileSync(path.join(wrapBin, name), code, { mode: 0o755 });
}
' "$WRAP_BIN" "$TRACE_FILE"

export PATH="$WRAP_BIN:$PATH:/opt/homebrew/bin:$REAL_USER_HOME/.bun/bin:$REAL_USER_HOME/.local/bin"

# Pre-fetch 3 music tracks (hook, explain, payoff) + 11 small foley items (~17.5 MB total) into the isolated videos/.audio-library
# using the real fetchAudioItem verifier (named honestly in PR text; removed once the on-demand sounds PR lands).
bunx tsx -e '
import { fetchAudioItem, loadAudioLibrary } from "./backend/audioLibrary/library";
(async () => {
  const want = new Set(["mk-615","mk-107","mk-1167","whoosh-soft","paper-slide","page-turn","paper-move","paper-pages","safe-lock","shut-lock","switch-click","typewriter-click","stapler","arrow-whoosh"]);
  const items = loadAudioLibrary().items.filter((i) => want.has(i.id));
  await Promise.all(items.map((item) => fetchAudioItem(item)));
})();
'

# Configure ONLY the chosen real model in this isolated Studio temp HOME (never touches owner's ~/.aideos).
mkdir -p "$HOME/.aideos"
AGENT="$AGENT" MODEL="$MODEL" node -e '
const fs = require("node:fs");
const path = require("node:path");
const agent = process.env.AGENT;
const model = process.env.MODEL;
const dir = path.join(process.env.HOME, ".aideos");
const enabled = { claude: false, codex: false, agy: false, opencode: false, [agent]: true };
fs.writeFileSync(path.join(dir, "connections.json"), JSON.stringify({ enabled }, null, 2));
fs.writeFileSync(path.join(dir, "agent.json"), JSON.stringify(model ? { agent, model } : { agent }, null, 2));
const seat = model ? { agent, model } : { agent };
fs.writeFileSync(path.join(dir, "team.json"), JSON.stringify({
  team: { orchestrator: seat, script: seat, pictures: seat, flow: seat, review: seat },
  stops: { afterScript: true, beforeExport: true },
}, null, 2));
'

(
  cd editor
  exec ./node_modules/.bin/vite --port "$PORT" --strictPort --host 127.0.0.1
) >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 80); do
  if curl -sf "http://127.0.0.1:$PORT/api/connections" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

HEADLESS_FLAGS=(--headless=new)
if [[ "${PROOF_MAC:-0}" != "1" && "$(uname -s)" != "Darwin" ]]; then
  HEADLESS_FLAGS=()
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

PORT="$PORT" CDP_PORT="$CDP_PORT" AGENT="$AGENT" MODEL="$MODEL" TRACE_FILE="$TRACE_FILE" REPORT_FILE="$REPORT_FILE" node <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const port = process.env.PORT;
const cdpPort = process.env.CDP_PORT;
const baseUrl = `http://127.0.0.1:${port}`;
const agent = process.env.AGENT;
const model = process.env.MODEL;
const videosDir = process.env.AIDEOS_VIDEOS_DIR;
const traceFile = process.env.TRACE_FILE;
const reportFile = process.env.REPORT_FILE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const elapsed = () => ((Date.now() - t0) / 1000).toFixed(1);
const log = (m) => console.log(`[+${elapsed()}s] ${m}`);

let waitingFast = false;
function proofWait(cmd, speed) {
  if (!process.env.PROOF_WAIT_FILE) return;
  if (cmd === "start" && waitingFast) return;
  if (cmd === "end" && !waitingFast) return;
  waitingFast = cmd === "start";
  execFileSync("proof-wait", speed ? [cmd, String(speed)] : [cmd], { stdio: "inherit" });
}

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
          pending.set(id, { resolve, reject });
          ws.send(JSON.stringify({ id, method, params }));
        });
        return { ws, send };
      }
    } catch { /* retry */ }
    await wait(150);
  }
  throw new Error("Could not connect to Chrome CDP");
}

(async () => {
  const { ws, send } = await connect();
  const js = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
  const waitFor = async (expr, label, timeoutMs = 30_000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await js(`Boolean(${expr})`)) return;
      await wait(150);
    }
    const body = await js(`(document.body?.innerText ?? "").replace(/\\s+/g, " ").slice(0, 240)`);
    throw new Error(`Timed out waiting for ${label}; page: ${body}`);
  };
  const setReactInput = async (selector, value) => {
    await js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error("Missing " + ${JSON.stringify(selector)});
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
  };
  const clickSel = async (selector) => {
    await waitFor(`document.querySelector(${JSON.stringify(selector)})`, selector);
    await js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  const clickButton = async (text) => Boolean(await js(`(() => {
    const b = [...document.querySelectorAll("button")].find((el) => el.offsetParent !== null && !el.disabled && el.innerText.trim() === ${JSON.stringify(text)});
    if (!b) return false;
    b.scrollIntoView({ block: "center" });
    b.click();
    return true;
  })()`));

  // Wait for the real maker connection to probe in this isolated Studio.
  const connDeadline = Date.now() + 45_000;
  while (Date.now() < connDeadline) {
    const data = await fetch(`${baseUrl}/api/connections`).then((r) => r.json()).catch(() => ({}));
    const conn = data.connections?.find((c) => c.id === agent);
    if (conn?.state === "connected" && !conn.checking) break;
    await wait(1000);
  }

  // Ensure the Start page is loaded cleanly with our real model active.
  await waitFor(`document.querySelector("#start-story")`, "Start page input");
  await wait(1500);

  // 1x real speed: walk through the new conversational start page from an empty idea.
  const topic = "Explain in 3 crisp scenes why a paper airplane glides instead of dropping straight down (lift, drag, and center of gravity).";
  await setReactInput("#start-story", topic);
  await wait(1200);
  await clickSel(`[data-testid="start-submit-btn"]`);

  await waitFor(`document.querySelector("[data-testid=start-shape-wide]")`, "Shape step");
  await wait(900);
  await clickSel(`[data-testid="start-shape-wide"]`);
  await wait(500);
  await clickSel(`[data-testid="start-continue-btn"]`);

  // Set length to 20 seconds on the time step.
  await waitFor(`document.querySelector("[data-testid=start-take-time-btn]")`, "Length step");
  await wait(900);
  await setReactInput(`[data-testid="start-say-input"]`, "20 seconds");
  await wait(500);
  await clickSel(`[data-testid="start-say-send"]`);

  await waitFor(`document.querySelector("[data-testid=start-voice-studio]")`, "Voice step");
  await wait(900);
  await clickSel(`[data-testid="start-voice-studio"]`);

  await waitFor(`document.querySelector("[data-testid=start-channel-none]")`, "Channel step");
  await wait(800);
  await clickSel(`[data-testid="start-channel-none"]`);

  await waitFor(`document.querySelector("[data-testid=start-look-paper]")`, "Look step");
  await wait(800);
  await clickSel(`[data-testid="start-look-paper"]`);

  await waitFor(`document.querySelector("[data-testid=start-guess-ok-btn]")`, "Defaults step");
  await wait(800);
  await clickSel(`[data-testid="start-guess-ok-btn"]`);

  await waitFor(`document.querySelector("[data-testid=start-mode-show]")`, "Mode step");
  await wait(1000);
  await clickSel(`[data-testid="start-mode-show"]`);

  await waitFor(`document.querySelector("[data-testid=start-order-card]")`, "Order card");
  await wait(1800);
  await clickSel(`[data-testid="start-make-film-btn"]`);
  await waitFor(`location.hash === "#cut" || location.hash === "#script"`, "Film stage");
  const filmId = await js(`localStorage.getItem("aideos_active_film_id") || ""`);
  if (!filmId) throw new Error("New start page did not store active film id");
  log(`Started real one-worker run from new start page: filmId=${filmId}`);
  await wait(2000);

  const stopsClicked = [];
  let finalState = null;
  const deadline = Date.now() + 1100_000;
  let lastDigest = "";

  while (Date.now() < deadline) {
    const workResp = await fetch(`${baseUrl}/api/films/${filmId}/work`).then((r) => r.json()).catch(() => ({ work: [] }));
    const works = workResp.work || [];
    const lead = works[0];
    const digest = lead ? `${lead.state}|${lead.now || ""}|${lead.readyToExport || ""}|${lead.storyboard?.state || ""}|${lead.check ? `${lead.check.state}:${lead.check.passed}` : ""}` : "none";
    if (digest !== lastDigest) {
      log(`WORK: ${digest} (entries=${works.length}, solo=${lead?.solo})`);
      lastDigest = digest;
    }

    if (!lead) { await wait(1000); continue; }
    if (lead.state === "waiting" && /allowance|quota|usage limit/i.test(lead.now || "")) {
      proofWait("end");
      throw new Error("Model quota hit: " + lead.now);
    }
    if (lead.state === "done" || lead.state === "failed" || lead.state === "stopped") {
      proofWait("end");
      finalState = lead.state;
      await wait(3000);
      break;
    }
    if (lead.state === "needs_you") {
      proofWait("end");
      await wait(2200);
      if (lead.script) {
        if (await clickButton("Read the words")) {
          log("Clicked 'Read the words'");
          await wait(1800);
          if (await clickButton("Yes, go on")) {
            log("Clicked 'Yes, go on' (making real voice + real Whisper check and resuming same session)");
            stopsClicked.push({ stop: "script-and-voice", atSec: Number(elapsed()) });
            proofWait("start", 8);
            let leftScriptStop = false;
            for (let w = 0; w < 90; w++) {
              const cur = await fetch(`${baseUrl}/api/films/${filmId}/work`).then((r) => r.json()).catch(() => ({ work: [] }));
              if (cur.work?.[0]?.state !== "needs_you") { leftScriptStop = true; break; }
              await wait(1000);
            }
            proofWait("end");
            if (!leftScriptStop) {
              const errText = await js('document.body.innerText.slice(-500)');
              throw new Error(`Script approval did not advance after clicking 'Yes, go on': ${errText}`);
            }
            await wait(2000);
          }
        } else if (await clickButton("Go on")) {
          log("Clicked 'Go on'");
          stopsClicked.push({ stop: "script", atSec: Number(elapsed()) });
          await wait(1500);
        }
      } else if (lead.storyboard) {
        // #1175: Storyboard lives under the top-bar Storyboard tab (or "Open storyboard" button).
        if (!(await js('Boolean(document.querySelector(\'[data-testid="storyboard-primary-action"]\'))'))) {
          const openedTab = await js(`(() => {
            const tab = document.querySelector('[data-testid="tab-storyboard"]');
            if (tab) { tab.click(); return true; }
            return false;
          })()`);
          if (!openedTab) await clickButton("Open storyboard");
          await wait(2000);
        }
        const approved = await js(`(() => {
          const btn = document.querySelector('[data-testid="storyboard-primary-action"]');
          if (btn && !btn.disabled) { btn.scrollIntoView({ block: "center" }); btn.click(); return true; }
          return false;
        })()`) || await clickButton("Yes, make the film");
        if (approved) {
          log("Approved storyboard ('Yes, make the film')");
          stopsClicked.push({ stop: "storyboard", atSec: Number(elapsed()) });
          await wait(1800);
        }
      } else if (lead.readyToExport) {
        log("At Before-Export stop: clicking 'Leave it like this'");
        await wait(2500);
        if (await clickButton("Leave it like this")) {
          stopsClicked.push({ stop: "before-export", atSec: Number(elapsed()) });
          await wait(2000);
        }
      } else {
        await fetch(`${baseUrl}/api/films/${filmId}/work/${lead.id}/answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({ text: "You decide, go ahead and finish." }),
        });
        stopsClicked.push({ stop: "question", atSec: Number(elapsed()) });
        await wait(1000);
      }
      continue;
    }

    if (lead.state === "working") proofWait("start", 8);
    await wait(2000);
  }
  proofWait("end");

  // Export the real finished film via POST /api/export and play the actual exported MP4 file on camera.
  let exportedMp4 = null;
  let exportedBytes = 0;
  let exportError = null;
  let exportJobId = null;
  if (finalState === "done") {
    await clickButton("Watch").catch(() => false);
    await wait(2000);
    const filmFile = path.join(videosDir, filmId, "film.json");
    const savedFilm = JSON.parse(fs.readFileSync(filmFile, "utf8"));
    const expRes = await fetch(`${baseUrl}/api/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ film: savedFilm, format: "long" }),
    }).then(async (r) => ({ ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) }));
    log(`POST /api/export -> ${expRes.status}`);
    if (expRes.ok && expRes.body?.job?.id) {
      exportJobId = expRes.body.job.id;
      proofWait("start", 8);
      const expDeadline = Date.now() + 240_000;
      while (Date.now() < expDeadline) {
        await wait(2000);
        const st = await fetch(`${baseUrl}/api/export/${exportJobId}`).then((r) => r.json()).catch(() => ({}));
        const job = st.job || st;
        if (job?.status === "done") {
          exportedMp4 = job.delivery?.path || null;
          break;
        }
        if (job?.status === "failed" || job?.status === "cancelled" || job?.status === "error") {
          exportError = job.error || JSON.stringify(job).slice(0, 240);
          break;
        }
      }
      proofWait("end");
    } else {
      exportError = JSON.stringify(expRes.body).slice(0, 240);
    }
    if (!exportedMp4) {
      for (const d of [path.join(videosDir, filmId, "renders"), path.join(videosDir, filmId, "out"), path.join(videosDir, filmId)]) {
        if (!fs.existsSync(d)) continue;
        const found = fs.readdirSync(d).find((f) => f.endsWith(".mp4"));
        if (found) { exportedMp4 = path.join(d, found); break; }
      }
    }
    if (exportedMp4 && fs.existsSync(exportedMp4)) {
      exportedBytes = fs.statSync(exportedMp4).size;
      const downloadUrl = exportJobId
        ? `${baseUrl}/api/export/${exportJobId}/download`
        : `${baseUrl}/api/downloads/${encodeURIComponent(path.basename(exportedMp4))}`;
      log(`Playing real exported MP4 on camera: ${exportedMp4} (${(exportedBytes / 1048576).toFixed(2)} MB)`);
      const played = await js(`(() => {
        const wrap = document.createElement("div");
        wrap.id = "exported-mp4-playback";
        wrap.style.cssText = "position:fixed;inset:0;z-index:99999;background:#111;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;color:#fff;font-family:system-ui,sans-serif;";
        const title = document.createElement("div");
        title.textContent = ${JSON.stringify(`Exported film playing: ${path.basename(exportedMp4)} (${(exportedBytes / 1048576).toFixed(2)} MB)`)};
        title.style.cssText = "font-size:15px;font-weight:600;opacity:0.9;";
        const video = document.createElement("video");
        video.id = "exported-mp4-video";
        video.src = ${JSON.stringify(downloadUrl)};
        video.controls = true;
        video.muted = true;
        video.autoplay = true;
        video.playsInline = true;
        video.style.cssText = "max-width:92%;max-height:82%;border-radius:8px;box-shadow:0 8px 32px rgba(0,0,0,0.6);background:#000;";
        wrap.appendChild(title);
        wrap.appendChild(video);
        document.body.appendChild(wrap);
        void video.play().catch(() => {});
        return true;
      })()`);
      if (played) {
        for (let p = 0; p < 20; p++) {
          const cur = await js('document.getElementById("exported-mp4-video")?.currentTime || 0');
          if (cur > 0.2) break;
          await wait(300);
        }
        await wait(7000);
      }
    } else {
      log(`EXPORT DEBUG production=${JSON.stringify(savedFilm.production)} soundtrack=${JSON.stringify(savedFilm.soundtrack ? { defaultScore: savedFilm.soundtrack.defaultScore, sections: savedFilm.soundtrack.sections?.length, sfx: savedFilm.soundtrack.sfx?.length } : null)}`);
      throw new Error(`Real export did not produce an MP4 file: ${exportError || "unknown export error"}`);
    }
  }

  const workJson = JSON.parse(fs.readFileSync(path.join(videosDir, filmId, "work.json"), "utf8"));
  const traces = fs.readFileSync(traceFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const promptIds = [...new Set(traces.filter((e) => e.bin === agent && e.method === "session/prompt" && e.sessionId).map((e) => e.sessionId))];
  const report = {
    filmId,
    agent,
    model,
    finalState,
    elapsedSec: Number(elapsed()),
    stopsClicked,
    workEntriesCount: workJson.length,
    givenJobsCount: workJson.filter((w) => Boolean(w.by)).length,
    uniqueWorkerSessionIds: promptIds,
    fullCheckPassed: workJson[0]?.check?.passed === true,
    exportedMp4,
    exportedBytes,
    exportError,
  };
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
  console.log("=== ONE-WORKER REAL RUN REPORT ===");
  console.log(JSON.stringify(report, null, 2));
  ws.close();
})().catch((err) => {
  proofWait("end");
  console.error(err);
  process.exit(1);
});
NODE
