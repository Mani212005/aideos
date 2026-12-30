#!/usr/bin/env bash
# File Description: Proof demo for the unified seamless Script-to-Film flow: reading the script, clicking Use goes straight to the Film page with zero covering toasts, the team starts working automatically (Pictures -> Movement -> Check) with only a short plain owner sentence in chat, offers Watch the rough draft with Back to progress, finishes with "Your film is ready" (checked), and opens the film on Watch.
# Inputs and outputs: Clean runner videos folder with a fixture film and stand-in maker -> continuous 1280x720 muted browser demo on Xvfb.
# Used by: record-proof.yml before updating the PR.
set -euo pipefail

export PATH="$PWD/node_modules/.bin:$PATH"
PORT=4179
DEMO_TMP=$(mktemp -d)
BIN_DIR="$DEMO_TMP/bin"
mkdir -p "$BIN_DIR" "$HOME/.aideos" "$AIDEOS_VIDEOS_DIR"

cleanup() {
  if [[ -n "${CHROME_PID:-}" ]]; then kill "$CHROME_PID" 2>/dev/null || true; wait "$CHROME_PID" 2>/dev/null || true; fi
  if [[ -n "${SERVER_PID:-}" ]]; then kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; fi
  rm -rf "$DEMO_TMP" 2>/dev/null || true
}
trap cleanup EXIT

# Enable stand-in Claude in the isolated runner home so no real AI maker is called.
cat > "$HOME/.aideos/connections.json" <<'JSON'
{"enabled":{"claude":true,"codex":false,"agy":false,"opencode":false}}
JSON

# Install a stand-in claude CLI that drives real team MCP tools (pictures -> flow -> review) for the proof video.
cat > "$BIN_DIR/claude" <<'NODE'
#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const after = (f) => { const i = args.indexOf(f); return i < 0 ? undefined : args[i + 1]; };
if (args[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" })); process.exit(0); }
if (args.includes("--input-format")) {
  process.stdin.once("data", (line) => {
    const req = JSON.parse(String(line).split("\n")[0]);
    console.log(JSON.stringify({ type: "control_response", response: { request_id: req.request_id, response: { models: [{ value: "opus", displayName: "Opus" }] } } }));
  });
  return;
}
const prompt = after("-p") || "";
const mcpCfg = JSON.parse(fs.readFileSync(after("--mcp-config"), "utf8"));
const url = mcpCfg.mcpServers.aideos.url;
const session = after("--resume") || "demo-session-" + process.pid;
const say = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const tool = async (name, input) => {
  const id = "t-" + ++seq;
  say({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "mcp__aideos__" + name, input }] } });
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: seq, method: "tools/call", params: { name, arguments: input } }),
  });
  const body = await res.json();
  say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: Boolean(body.error || body.result?.isError) }] } });
  return body;
};
const finish = (text) => {
  say({ type: "result", subtype: "success", is_error: false, result: text, session_id: session });
};
(async () => {
  say({ type: "system", subtype: "init", session_id: session });
  const isPictures = prompt.includes("You are responsible for what is seen");
  const isFlow = prompt.includes("You are responsible for how the film moves");
  const isReview = prompt.includes("You check the finished film with fresh eyes");
  if (isPictures) {
    await tool("aideos_write_file", { filmId: "harbor-lamp", path: "visuals/lamp.svg", content: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='30' fill='#e07a5f'/></svg>" });
    await wait(5500);
    return finish("Painted the harbor lantern scenes.");
  }
  if (isFlow) {
    await wait(2500);
    return finish("Timed camera moves to each spoken line.");
  }
  if (isReview) {
    await wait(2500);
    return finish("Checked every scene and caption. No faults found.");
  }
  if (prompt.includes('The job "review" you gave has ended')) {
    return finish("Your film is checked and ready to watch and export.");
  }
  if (prompt.includes('The job "flow" you gave has ended')) {
    await tool("aideos_give_job", { filmId: "harbor-lamp", job: "review", what: "Check the finished film for any visual or timing faults." });
    return finish("Gave final check to review.");
  }
  if (prompt.includes('The job "pictures" you gave has ended')) {
    await tool("aideos_give_job", { filmId: "harbor-lamp", job: "flow", what: "Add gentle camera motion across the three scenes." });
    return finish("Gave movement to flow.");
  }
  await wait(800);
  await tool("aideos_give_job", { filmId: "harbor-lamp", job: "pictures", what: "Draw the harbor lantern scenes." });
  return finish("Gave scenes to pictures.");
})().catch((e) => { console.error(e); process.exit(1); });
NODE
chmod +x "$BIN_DIR/claude"
export PATH="$BIN_DIR:$PATH"

# Seed a clean fixture film (no voice, no design) and a completely silent WAV take with word timings.
node -e '
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const pkg = path.join(process.env.AIDEOS_VIDEOS_DIR, "harbor-lamp");
const takeId = "long-20261230T120000Z-abc123";
const takeDir = path.join(pkg, "voice-booth", "takes", takeId);
fs.mkdirSync(takeDir, { recursive: true });
const lines = [
  "The harbor is quiet before dawn.",
  "A keeper climbs the tower and lights the old lamp.",
  "Every ship at sea can read that light."
];
const script = lines.map((l, i) => `## Scene ${i + 1}\n\n[NARRATION]\n${l}\n`).join("\n");
fs.writeFileSync(path.join(pkg, "script.md"), script);
fs.writeFileSync(path.join(pkg, "vision.json"), JSON.stringify({
  answers: { channel: "none", voice: "own-recording", feeling: "Calm", audience: "General", style: "Clean", music: "None", shape: "Wide", extra: "None" },
  savedAt: new Date().toISOString(),
  by: "demo"
}, null, 2));
const film = {
  id: "harbor-lamp",
  title: "Harbor lamp",
  fps: 30,
  theme: { background: "blueprint" },
  chapters: ["Scene 1", "Scene 2", "Scene 3"],
  canvas: {
    nodes: [
      { id: "scene-1", label: "Scene 1", x: -200, y: -100, w: 230, h: 68 },
      { id: "scene-2", label: "Scene 2", x: 60, y: -100, w: 230, h: 68 },
      { id: "scene-3", label: "Scene 3", x: 320, y: -100, w: 230, h: 68 }
    ],
    edges: [{ from: "scene-1", to: "scene-2", dashed: false }, { from: "scene-2", to: "scene-3", dashed: false }]
  },
  production: { narrator: "owner", formats: ["long", "reel"], music: "off", sfx: "off", cta: "off" },
  shots: lines.map((l, i) => ({
    id: `scene-${i + 1}`, dur: 4, look: `scene-${i + 1}`, move: i === 0 ? "cut" : "pan",
    stage: "frame", zoom: 1, drift: true, scriptText: l,
    blocks: [{ c: "TextReveal", text: l, size: "headline" }]
  }))
};
fs.writeFileSync(path.join(pkg, "film.json"), JSON.stringify(film, null, 2));
// Silent 12s 16-bit mono PCM WAV (zero audio amplitude).
const rate = 16000, secs = 12, dataBytes = rate * secs * 2;
const wav = Buffer.alloc(44 + dataBytes);
wav.write("RIFF", 0); wav.writeUInt32LE(36 + dataBytes, 4); wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
wav.write("data", 36); wav.writeUInt32LE(dataBytes, 40);
fs.writeFileSync(path.join(takeDir, "master.wav"), wav);
fs.writeFileSync(path.join(takeDir, "raw.wav"), wav);
let clock = 0.3;
const words = lines.flatMap((line) => {
  const out = line.split(" ").map((w, i) => ({ word: w, start: clock + i * 0.4, end: clock + i * 0.4 + 0.35 }));
  clock = out[out.length - 1].end + 0.5;
  return out;
});
const sha = crypto.createHash("sha256").update(wav).digest("hex");
const metrics = {
  rawDurationSec: 12, masterDurationSec: 12, trimmedSec: 0, roomNoiseMode: "quiet",
  integratedLufs: -16, truePeakDbtp: -1.5,
  cleanup: { denoise: "ffmpeg", alignment: "supplied", cuts: 0, crossfadeMs: 0, removedFillers: 0, removedRetakes: 0, breathsLowered: 0, maxBreathReductionDb: 0, digitalGapsFilled: 0, roomToneFilledSec: 0, keptTiming: true, steps: [] },
  measured: { raw: { noiseBelowSpeechDb: 40, breathBelowSpeechDb: null, breathsMeasured: 0, digitalSilenceSec: 0, noiseSwitches: 0, hardCuts: 0 }, master: { noiseBelowSpeechDb: 40, breathBelowSpeechDb: null, breathsMeasured: 0, digitalSilenceSec: 0, noiseSwitches: 0, hardCuts: 0 } }
};
fs.writeFileSync(path.join(takeDir, "take.json"), JSON.stringify({ takeId, source: "recording", createdAt: new Date().toISOString(), metrics }));
fs.writeFileSync(path.join(takeDir, "words.json"), JSON.stringify({ masterSha256: sha, words }));
'

# Start Studio editor on a dedicated port.
ESBUILD_WORKER_THREADS=0 node editor/node_modules/vite/bin/vite.js editor --host 127.0.0.1 --port "$PORT" --strictPort > "$DEMO_TMP/vite.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 80); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then break; fi
  sleep 0.25
done

CHROME=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
"$CHROME" --no-sandbox --disable-dev-shm-usage --disable-gpu --mute-audio --no-first-run --no-default-browser-check \
  --window-position=0,0 --window-size=1280,720 --user-data-dir="$DEMO_TMP/profile" \
  --remote-debugging-port=9222 "http://127.0.0.1:$PORT/?film=harbor-lamp#script" >/dev/null 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 80); do
  if curl -fsS "http://127.0.0.1:9222/json/list" 2>/dev/null | grep -q '"type": "page"'; then break; fi
  sleep 0.25
done

# Drive the visible Chrome window through the complete seamless user path in one go:
# Read script -> Use take -> Film page with team already working (zero toasts) -> Rough draft & back -> Ready (checked) -> Watch.
node -e '
const fs = require("node:fs");
const path = require("node:path");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const targets = await (await fetch("http://127.0.0.1:9222/json/list")).json();
  const page = targets.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  let interceptMetrics = null;
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result || {}); pending.delete(m.id); return; }
    if (m.method === "Fetch.requestPaused") {
      const { requestId, request } = m.params;
      if (request.method === "POST" && new URL(request.url).pathname === "/api/voice-booth/process" && interceptMetrics) {
        const body = JSON.stringify({
          filmId: "harbor-lamp", takeId: "long-20261230T120000Z-abc123", takeKind: "long", source: "recording",
          rawUrl: "/api/voice-booth/audio/harbor-lamp/long-20261230T120000Z-abc123/raw.wav",
          masterUrl: "/api/voice-booth/audio/harbor-lamp/long-20261230T120000Z-abc123/master.wav",
          metrics: interceptMetrics
        });
        ws.send(JSON.stringify({ id: ++id, method: "Fetch.fulfillRequest", params: { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(body).toString("base64") } }));
      } else {
        ws.send(JSON.stringify({ id: ++id, method: "Fetch.continueRequest", params: { requestId } }));
      }
    }
  };
  const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  const evalJs = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;
  const waitFor = async (expr, ms = 25000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await evalJs(`Boolean(${expr})`)) return; await wait(120); }
    throw new Error("Timed out waiting for " + expr);
  };

  // 1. Read the script on the Paper Page.
  await waitFor(`document.querySelector("[data-testid=paper-page]") && document.querySelector("textarea[aria-label=\\"Line 1\\"]")`);
  await evalJs(`document.documentElement.dataset.theme = "light"`);
  await wait(2200);

  // 2. Upload the silent take so the inline take review bar appears with "Use for Harbor lamp".
  const takeDir = path.join(process.env.AIDEOS_VIDEOS_DIR, "harbor-lamp/voice-booth/takes/long-20261230T120000Z-abc123");
  interceptMetrics = JSON.parse(fs.readFileSync(path.join(takeDir, "take.json"), "utf8")).metrics;
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/voice-booth/process", requestStage: "Request" }] });
  const wavB64 = fs.readFileSync(path.join(takeDir, "master.wav")).slice(0, 4096).toString("base64");
  await evalJs(`(() => {
    const b = atob(${JSON.stringify(wavB64)});
    const a = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([a], "take.wav", { type: "audio/wav" }));
    const input = document.querySelector("input[type=file][accept=\\"audio/*\\"]");
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(`document.querySelector("[data-testid=pp-use-take]")`);
  await wait(2200);

  // 3. Click Use -> goes straight to Film page with ZERO covering toasts and team ALREADY working by itself!
  await evalJs(`document.querySelector("[data-testid=pp-use-take]").click()`);
  await waitFor(`location.hash === "#cut" && document.querySelector("[data-processing-kind=working]")`);
  await wait(2500);

  // 4. Peek at "Watch the rough draft" while the team works, then return with "Back to progress".
  await evalJs(`document.querySelector("[data-testid=watch-rough-draft]")?.click()`);
  await waitFor(`document.querySelector("[data-testid=rough-draft-banner]")`);
  await wait(2200);
  await evalJs(`document.querySelector("[data-testid=back-to-progress]")?.click()`);
  await waitFor(`document.querySelector("[data-testid=film-processing-screen]")`);

  // 5. Watch Pictures -> Movement -> Check finish by themselves into "Your film is ready" (all green, checked!).
  await waitFor(`document.querySelector("[data-processing-kind=ready]")`, 30000);
  await wait(3000);

  // 6. Click Watch -> opens the finished film cleanly in the Film editor.
  await evalJs(`document.querySelector("[data-testid=processing-watch]").click()`);
  await waitFor(`!document.querySelector("[data-testid=film-processing-screen]") && document.querySelector("[data-testid=timeline-pane]")`, 15000);
  await wait(2500);
  ws.close();
})().catch((e) => { console.error(e); process.exit(1); });
'
