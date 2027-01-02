#!/usr/bin/env node
/**
 * File Description: Record a test Studio proof video on macOS directly from Chrome CDP (never capturing the host desktop or owner's Studio), placing the Stand-in line, commit SHA (mac), and active wait-speed label in a 48 px strip below the 1280x720 page so nothing on the page is covered, using the shared headlessChromeArgs flags.
 * Inputs and outputs: Optional --keep-home flag, committed scenario script path, and optional output MP4 path -> continuous 1280x768 H.264 MP4 stamped with HEAD and truthful Mac metadata.
 * Used by: scripts/proof/record-mac.mjs and contributors recording feature proofs locally on macOS before running `node scripts/proof/pr.mjs open`.
 */

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { environment } from "../../backend/env";
import { findChromeBinary, headlessChromeArgs } from "../../backend/scene/chromeBinary";
import { checkScenarioSource } from "./scenario.mjs";

const PAGE_WIDTH = 1280;
const PAGE_HEIGHT = 720;
const STRIP_HEIGHT = 48;
const OUT_HEIGHT = PAGE_HEIGHT + STRIP_HEIGHT;
const FPS = 10;
const MODEL_CLIS = ["claude", "codex", "gemini", "opencode", "agy"];
const REQUIRED_MAC_CHROME_FLAGS = headlessChromeArgs([]);
const REQUIRED_MAC_CHROME_FLAGS_TEXT = REQUIRED_MAC_CHROME_FLAGS.join(" ");

interface CdpTarget {
  type?: string;
  webSocketDebuggerUrl?: string;
}

interface CdpMessage {
  id?: number;
  method?: string;
  error?: { message?: string };
  result?: { data?: string };
  params?: { data?: string; sessionId?: number };
}

interface SegmentEncoder {
  proc: ChildProcess;
  done: Promise<void>;
  path: string;
  frames: number;
}

function printHelp(): void {
  console.log([
    "Usage: node scripts/proof/record-mac.mjs [--keep-home] <scripts/proof/scenario.sh> [out/proof.mp4]",
    "",
    "Records ONLY the test Studio Chrome tab on macOS (1280x720) with a 48 px info strip underneath",
    "(1280x768 total) showing the Stand-in line, commit SHA (mac), and speed label during marked waits.",
    "",
    "Options:",
    "  --keep-home   Keep the real HOME (and XDG dirs) for model CLIs (claude, codex, gemini, opencode, agy) only,",
    "                so existing sign-ins work without reading or copying credential files. Studio's own",
    "                HOME, videos, settings, channels, delivery, and farm stay in isolated temp folders.",
    "",
    "Environment:",
    "  PROOF_TIMEOUT_SEC=<sec>   Max seconds before stopping the scenario (default: 180).",
    "                            Raise for long real-model runs, e.g. PROOF_TIMEOUT_SEC=1200.",
    "  PROOF_CHROME_BIN=<path>   Override the Chrome binary path (wrapped by record-mac to keep",
    "                            Chrome's real HOME so macOS Keychain never pops up).",
    "",
    "Chrome rules on macOS (enforced by record-mac):",
    "  Launch Chrome via $PROOF_CHROME_BIN with all shared flags from backend/scene/chromeBinary.ts:",
    `    ${REQUIRED_MAC_CHROME_FLAGS_TEXT}`,
    "  and --user-data-dir inside $RUNNER_TEMP. Any visible Chrome, missing flag, or empty-HOME Chrome",
    "  is refused immediately and both Chrome and the test Studio are closed.",
    "",
    "Marking waits inside a scenario (only waits speed up; everything else stays at 1x real speed):",
    "  proof-wait start [factor]   Start speeding up frames (default factor: 8) and show Speed label.",
    "  proof-wait end              Return to 1x real speed and hide Speed label immediately.",
  ].join("\n"));
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trimEnd();
}

function findChrome(): string {
  const fromEnv = environment.PROOF_CHROME_BIN;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const shared = findChromeBinary();
  if (shared) return shared;
  throw Error("Chrome was not found. Install Google Chrome or set PROOF_CHROME_BIN.");
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function shellQuote(value: string): string {
  return `'${String(value).replaceAll("'", "'\"'\"'")}'`;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function findExecutable(name: string, searchDirs: string[]): string | null {
  for (const dir of searchDirs) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Keep searching.
    }
  }
  return null;
}

/**
 * Installs pass-through wrappers for real model CLIs that restore only the real HOME/XDG vars
 * for the model binary itself, leaving Studio's HOME and all ~/.aideos state isolated in temp folders.
 * Never reads or copies any credential or sign-in files.
 */
function installKeepHomeModelWrappers(wrapperDir: string, realHome: string, tempHome: string, realEnv: NodeJS.ProcessEnv): string[] {
  fs.mkdirSync(wrapperDir, { recursive: true });
  const searchDirs = [
    ...(realEnv.PATH || "").split(":"),
    path.join(realHome, ".local", "bin"),
    path.join(realHome, ".opencode", "bin"),
    path.join(realHome, ".npm-global", "bin"),
    path.join(realHome, ".bun", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const xdgMap: Array<[string, string, string]> = [
    ["XDG_CONFIG_HOME", path.join(tempHome, ".config"), realEnv.XDG_CONFIG_HOME || path.join(realHome, ".config")],
    ["XDG_DATA_HOME", path.join(tempHome, ".local", "share"), realEnv.XDG_DATA_HOME || path.join(realHome, ".local", "share")],
    ["XDG_STATE_HOME", path.join(tempHome, ".local", "state"), realEnv.XDG_STATE_HOME || path.join(realHome, ".local", "state")],
    ["XDG_CACHE_HOME", path.join(tempHome, ".cache"), realEnv.XDG_CACHE_HOME || path.join(realHome, ".cache")],
  ];
  const wrapped: string[] = [];
  for (const name of MODEL_CLIS) {
    const realBin = findExecutable(name, searchDirs);
    if (!realBin) continue;
    // Restore XDG vars only when unset or pointing at the recorder's temp HOME so per-run scratch config dirs stay isolated.
    const xdgLines = xdgMap
      .map(
        ([k, tmpVal, realVal]) =>
          `if [ -z "\${${k}:-}" ] || [ "\${${k}}" = ${shellQuote(tmpVal)} ]; then export ${k}=${shellQuote(realVal)}; fi`,
      )
      .join("\n");
    const script = [
      "#!/usr/bin/env bash",
      `export HOME=${shellQuote(realHome)}`,
      xdgLines,
      `exec ${shellQuote(realBin)} "$@"`,
      "",
    ].join("\n");
    const target = path.join(wrapperDir, name);
    fs.writeFileSync(target, script, { mode: 0o755 });
    wrapped.push(name);
  }
  return wrapped;
}

/**
 * Installs a pass-through Chrome wrapper for PROOF_CHROME_BIN that refuses visible or un-flagged Chrome
 * launches on macOS and restores real HOME for Chrome only (so macOS Keychain never pops up, while
 * --user-data-dir keeps Chrome's profile in the scenario's temp folder).
 */
function installMacChromeWrapper(helperDir: string, realChromeBin: string, realHome: string): string {
  fs.mkdirSync(helperDir, { recursive: true });
  const wrapperPath = path.join(helperDir, "proof-chrome");
  const quotedFlags = REQUIRED_MAC_CHROME_FLAGS.map(shellQuote).join(" ");
  const script = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "missing=()",
    `for req in ${quotedFlags}; do`,
    "  found=0",
    '  for arg in "$@"; do',
    '    if [[ "$arg" == "$req" ]]; then found=1; break; fi',
    "  done",
    '  if [[ "$found" -eq 0 ]]; then missing+=("$req"); fi',
    "done",
    'if [[ "${#missing[@]}" -gt 0 ]]; then',
    `  echo "Refused to start Chrome on macOS: missing required flag(s): \${missing[*]}. Every Mac proof Chrome must pass ${REQUIRED_MAC_CHROME_FLAGS_TEXT}." >&2`,
    "  exit 1",
    "fi",
    `export HOME=${shellQuote(realHome)}`,
    `exec ${shellQuote(realChromeBin)} "$@"`,
    "",
  ].join("\n");
  fs.writeFileSync(wrapperPath, script, { mode: 0o755 });
  return wrapperPath;
}

/** Returns PIDs listening on the local Chrome CDP port. */
function findListeningPids(port: number): number[] {
  try {
    const out = execFileSync("lsof", ["-tiTCP:" + String(port), "-sTCP:LISTEN"], { encoding: "utf8" }).trim();
    return out
      .split(/\s+/)
      .map((s) => Number(s))
      .filter((n) => Number.isInteger(n) && n > 1);
  } catch {
    return [];
  }
}

/** Verifies that the Chrome process serving PROOF_CDP_PORT carries all shared headlessChromeArgs flags and does not use the empty temp HOME. */
function assertSafeMacChromeOnPort(cdpPort: number, tempHome: string): void {
  const pids = findListeningPids(cdpPort);
  if (pids.length === 0) return;
  const pid = pids[0];
  let cmdLine: string;
  let envLine: string;
  try {
    cmdLine = execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim();
    envLine = execFileSync("ps", ["eww", "-p", String(pid)], { encoding: "utf8" }).trim();
  } catch {
    return;
  }
  const missing = REQUIRED_MAC_CHROME_FLAGS.filter((flag) => !cmdLine.includes(flag));
  if (missing.length > 0) {
    throw Error(
      `Refused test Chrome on macOS (pid ${pid}): missing required flag(s): ${missing.join(" ")}. Launch Chrome via $PROOF_CHROME_BIN with ${REQUIRED_MAC_CHROME_FLAGS_TEXT} so no Chrome window or Keychain dialog opens on the owner's screen.`,
    );
  }
  if (envLine.includes(`HOME=${tempHome}`)) {
    throw Error(
      `Refused test Chrome on macOS (pid ${pid}): Chrome was started with the empty temp HOME (${tempHome}), which triggers a macOS Keychain popup. Launch Chrome via $PROOF_CHROME_BIN so Chrome keeps real HOME while --user-data-dir stays in $RUNNER_TEMP.`,
    );
  }
}

/** Stops the scenario process group and any remaining Chrome process listening on the CDP port. */
async function stopScenarioAndChrome(scenarioProc: ChildProcess | undefined, cdpPort: number): Promise<void> {
  const killPids = (pids: number[], signal: NodeJS.Signals) => {
    for (const pid of pids) {
      try { process.kill(pid, signal); } catch { /* already exited */ }
    }
  };
  if (scenarioProc?.pid) {
    try { process.kill(-scenarioProc.pid, "SIGTERM"); } catch { /* group exited */ }
    try { scenarioProc.kill("SIGTERM"); } catch { /* proc exited */ }
  }
  killPids(findListeningPids(cdpPort), "SIGTERM");
  await wait(350);
  if (scenarioProc?.pid) {
    try { process.kill(-scenarioProc.pid, "SIGKILL"); } catch { /* group exited */ }
    try { scenarioProc.kill("SIGKILL"); } catch { /* proc exited */ }
  }
  killPids(findListeningPids(cdpPort), "SIGKILL");
}

/** Installs the tiny `proof-wait` helper on PATH so scenarios mark only their waiting stretches. */
function installWaitHelper(helperDir: string, waitStateFile: string): void {
  fs.mkdirSync(helperDir, { recursive: true });
  const script = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    `STATE=${shellQuote(waitStateFile)}`,
    'case "${1:-}" in',
    "  start)",
    '    factor="${2:-8}"',
    '    printf "%s\\n" "$factor" > "$STATE"',
    "    ;;",
    "  end|stop)",
    '    rm -f "$STATE"',
    "    ;;",
    "  *)",
    '    echo "Usage: proof-wait start [factor] | proof-wait end" >&2',
    "    exit 2",
    "    ;;",
    "esac",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(helperDir, "proof-wait"), script, { mode: 0o755 });
}

/** Renders a 1280x48 PNG info strip placed below the 1280x720 Studio page (nothing on the page is covered). */
async function renderStripPng(
  chromeBin: string,
  realHome: string,
  tmpDir: string,
  outPng: string,
  { sha, standIn, speedLabel }: { sha: string; standIn: string; speedLabel: string },
): Promise<void> {
  const profileDir = path.join(tmpDir, `strip-chrome-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  const cdpPort = await findFreePort();
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:${PAGE_WIDTH}px;height:${STRIP_HEIGHT}px;background:#111318;overflow:hidden;font-family:Menlo,"SF Mono","Courier New",monospace;}
    .bar{box-sizing:border-box;width:${PAGE_WIDTH}px;height:${STRIP_HEIGHT}px;border-top:1px solid #2b303c;padding:5px 16px;display:flex;align-items:center;justify-content:space-between;gap:16px;color:#f3f4f6;}
    .left{min-width:0;display:flex;flex-direction:column;gap:2px;}
    .line1{font-size:12px;color:#d1d5db;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .line2{font-size:13px;color:#ffffff;font-weight:600;white-space:nowrap;}
    .speed{flex-shrink:0;background:#facc15;color:#111318;font-size:13px;font-weight:700;padding:4px 10px;border-radius:4px;white-space:nowrap;}
  </style></head><body>
    <div class="bar">
      <div class="left">
        <div class="line1">Stand-in: ${escapeHtml(standIn)}</div>
        <div class="line2">aideos  ${escapeHtml(sha)}  (mac)</div>
      </div>
      ${speedLabel ? `<div class="speed">${escapeHtml(speedLabel)}</div>` : ""}
    </div>
  </body></html>`;

  const proc = spawn(
    chromeBin,
    headlessChromeArgs([
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      `--window-size=${PAGE_WIDTH},${STRIP_HEIGHT}`,
      `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    ]),
    { stdio: "ignore", env: { ...environment, HOME: realHome } },
  );

  let ws: WebSocket | undefined;
  try {
    let page: CdpTarget | undefined;
    for (let i = 0; i < 60; i++) {
      try {
        const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as CdpTarget[];
        page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) break;
      } catch {
        // Wait for Chrome CDP socket.
      }
      await wait(80);
    }
    if (!page?.webSocketDebuggerUrl) throw Error("Could not render proof info strip PNG via Chrome.");
    const sock = new WebSocket(page.webSocketDebuggerUrl);
    ws = sock;
    await new Promise<void>((resolve, reject) => {
      sock.addEventListener("open", () => resolve(), { once: true });
      sock.addEventListener("error", reject, { once: true });
    });
    let seq = 0;
    const pending = new Map<number, { resolve: (v: { data?: string }) => void; reject: (e: Error) => void }>();
    sock.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as CdpMessage;
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        if (entry) {
          if (msg.error) entry.reject(new Error(msg.error.message || "CDP error"));
          else entry.resolve(msg.result ?? {});
        }
      }
    });
    const send = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<{ data?: string }>((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        sock.send(JSON.stringify({ id, method, params }));
      });
    await send("Emulation.setDeviceMetricsOverride", { width: PAGE_WIDTH, height: STRIP_HEIGHT, deviceScaleFactor: 1, mobile: false });
    await wait(60);
    const { data } = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
    if (!data) throw Error("Chrome returned an empty PNG for the proof info strip.");
    fs.writeFileSync(outPng, Buffer.from(data, "base64"));
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { proc.kill("SIGTERM"); } catch { /* ignore */ }
    await wait(120);
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  }
}

async function waitForCdpPage(cdpPort: number, isScenarioDone: () => boolean): Promise<CdpTarget | null> {
  while (!isScenarioDone()) {
    try {
      const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as CdpTarget[];
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      // Scenario has not launched Chrome yet.
    }
    await wait(120);
  }
  return null;
}

/** Reads the active wait speed factor from the scenario's wait-state file (1 = real speed). */
function readWaitFactor(waitStateFile: string): number {
  try {
    const raw = fs.readFileSync(waitStateFile, "utf8").trim();
    if (!raw) return 1;
    const parsed = Math.round(Number(raw));
    if (!Number.isFinite(parsed) || parsed < 2) return 2;
    return Math.min(30, parsed);
  } catch {
    return 1;
  }
}

function freeDiskLabel(dir: string): string {
  try {
    const stat = fs.statfsSync(dir);
    const bytes = Number(stat.bavail) * Number(stat.bsize);
    return `${(bytes / (1024 ** 3)).toFixed(2)} GB (${Math.round(bytes / (1024 ** 2))} MB) free`;
  } catch {
    return "free disk unknown";
  }
}

function startSegmentEncoder(segmentPath: string, stripPng: string): SegmentEncoder {
  const proc = spawn(
    "ffmpeg",
    [
      "-loglevel", "warning", "-nostdin", "-y",
      "-f", "image2pipe", "-vcodec", "mjpeg", "-framerate", String(FPS), "-i", "-",
      "-loop", "1", "-framerate", String(FPS), "-i", stripPng,
      "-filter_complex",
      `[0:v]scale=${PAGE_WIDTH}:${PAGE_HEIGHT}:force_original_aspect_ratio=decrease,pad=${PAGE_WIDTH}:${PAGE_HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black[page];[page][1:v]vstack=inputs=2:shortest=1,scale=in_range=full:out_range=tv,format=yuv420p[v]`,
      "-map", "[v]",
      "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-color_range", "tv", "-movflags", "+faststart",
      segmentPath,
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  let stderrTail = "";
  proc.stderr?.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
  });
  proc.stdin?.on("error", () => { /* ignore EPIPE if ffmpeg exits early */ });
  const seg: SegmentEncoder = { proc, done: Promise.resolve(), path: segmentPath, frames: 0 };
  seg.done = new Promise<void>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("exit", (code, signal) => {
      if (code === 0) return resolve();
      const disk = freeDiskLabel(path.dirname(segmentPath));
      const cleanStderr = stderrTail.trim();
      const outOfSpace = /no space left on device|ENOSPC/i.test(cleanStderr);
      const why = outOfSpace
        ? `out of disk space (${disk}): ${cleanStderr}`
        : cleanStderr
          ? `stderr: ${cleanStderr} (${disk})`
          : signal
            ? `killed by signal ${signal} (${disk})`
            : code === 255
              ? `interrupted (code 255 with no stderr, usually an external signal or aborted write; ${disk})`
              : `no stderr (${disk})`;
      reject(Error(`ffmpeg segment exited with code ${code ?? "null"} after ${seg.frames} frame(s): ${why}`));
    });
  });
  // Keep unexpected mid-segment exits from crashing Node as unhandled rejections before closeSegment/cleanup runs.
  seg.done.catch(() => { /* handled when segment closes or fails */ });
  return seg;
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs.includes("-h") || rawArgs.includes("--help")) {
    printHelp();
    process.exit(rawArgs.length === 0 ? 2 : 0);
  }

  let keepHome = false;
  const positional: string[] = [];
  for (const arg of rawArgs) {
    if (arg === "--keep-home") keepHome = true;
    else if (arg.startsWith("-")) throw Error(`Unknown option: ${arg}. Run with --help for usage.`);
    else positional.push(arg);
  }

  const scenarioArg = positional[0];
  const outArg = positional[1] || "out/proof.mp4";
  if (!scenarioArg) {
    printHelp();
    process.exit(2);
  }

  const root = git("rev-parse", "--show-toplevel");
  const scenarioAbs = path.resolve(scenarioArg);
  const scenarioRel = path.relative(root, scenarioAbs).replaceAll(path.sep, "/");
  try {
    git("ls-files", "--error-unmatch", "--", scenarioRel);
  } catch (error) {
    throw Error(`Commit ${scenarioRel} first so the recording points to a tracked scenario script.`, { cause: error });
  }
  try {
    git("diff", "--exit-code", "HEAD");
  } catch (error) {
    throw Error("Commit your changes first (working tree differs from HEAD) so the film matches the stamped commit.", { cause: error });
  }

  const sha = git("rev-parse", "HEAD");
  const source = fs.readFileSync(scenarioAbs, "utf8");
  const { standIn } = checkScenarioSource(source, { file: scenarioRel, rootDir: root });
  const chromeBin = findChrome();
  const cdpPort = await findFreePort();

  const realHome = environment.HOME || os.homedir();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-proof-mac-"));
  const homeDir = path.join(tmpDir, "home");
  const videosDir = path.join(homeDir, "videos");
  const settingsDir = path.join(homeDir, ".aideos", "settings");
  const channelsDir = path.join(homeDir, ".aideos", "channels");
  const deliveryDir = path.join(homeDir, "Movies", "AIDeos");
  const farmDir = path.join(homeDir, ".aideos", "farm");
  const helperBinDir = path.join(tmpDir, "helper-bin");
  const modelBinDir = path.join(tmpDir, "model-bin");
  const waitStateFile = path.join(tmpDir, "wait-factor.txt");
  fs.mkdirSync(videosDir, { recursive: true });
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.mkdirSync(channelsDir, { recursive: true });
  fs.mkdirSync(deliveryDir, { recursive: true });
  fs.mkdirSync(farmDir, { recursive: true });
  fs.cpSync(path.join(root, "examples", "hello-scene"), path.join(videosDir, "hello-scene"), { recursive: true });
  installWaitHelper(helperBinDir, waitStateFile);
  const chromeWrapper = installMacChromeWrapper(helperBinDir, chromeBin, realHome);

  const pathPrefix = [helperBinDir, path.join(root, "bin")];
  if (keepHome) {
    const wrapped = installKeepHomeModelWrappers(modelBinDir, realHome, homeDir, environment);
    pathPrefix.unshift(modelBinDir);
    console.log(`--keep-home active: real HOME kept only for model CLIs (${wrapped.join(", ") || "none found"}); Studio state stays in ${homeDir}`);
  }

  const outMp4 = path.resolve(outArg);
  fs.mkdirSync(path.dirname(outMp4), { recursive: true });

  const stripCache = new Map<number, string>();
  const getStripPng = async (factor: number): Promise<string> => {
    const cached = stripCache.get(factor);
    if (cached) return cached;
    const pngPath = path.join(tmpDir, `strip-${factor}x.png`);
    const speedLabel = factor > 1 ? `Speed: ${factor}x (waiting)` : "";
    await renderStripPng(chromeBin, realHome, tmpDir, pngPath, { sha, standIn, speedLabel });
    stripCache.set(factor, pngPath);
    return pngPath;
  };

  let scenarioProc: ChildProcess | undefined;
  const captureState: { ws: WebSocket | null; currentSeg: SegmentEncoder | null } = {
    ws: null,
    currentSeg: null,
  };
  let pumpTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  try {
    // Pre-render the normal 1x strip so the first segment opens immediately when frames arrive.
    const normalStrip = await getStripPng(1);

    const env: NodeJS.ProcessEnv = {
      ...environment,
      HOME: homeDir,
      RUNNER_TEMP: tmpDir,
      AIDEOS_VIDEOS_DIR: videosDir,
      AIDEOS_SETTINGS_DIR: settingsDir,
      AIDEOS_CHANNELS_DIR: channelsDir,
      AIDEOS_DELIVERY_DIR: deliveryDir,
      AIDEOS_FARM_DIR: farmDir,
      XDG_CONFIG_HOME: path.join(homeDir, ".config"),
      XDG_DATA_HOME: path.join(homeDir, ".local", "share"),
      XDG_STATE_HOME: path.join(homeDir, ".local", "state"),
      XDG_CACHE_HOME: path.join(homeDir, ".cache"),
      PROOF_MAC: "1",
      PROOF_CDP_PORT: String(cdpPort),
      PROOF_CHROME_BIN: chromeWrapper,
      PROOF_WAIT_FILE: waitStateFile,
      PATH: `${pathPrefix.join(":")}:${environment.PATH ?? ""}`,
    };

    const timeoutSec = Number(environment.PROOF_TIMEOUT_SEC || 180);
    let timedOut = false;
    let scenarioDone = false;
    // Own process group so cleanup reliably closes Chrome and the test Studio even on failure or refusal.
    scenarioProc = spawn("bash", ["-eu", scenarioAbs], { cwd: root, env, stdio: "inherit", detached: true });
    const scenarioTimer = setTimeout(() => {
      timedOut = true;
      void stopScenarioAndChrome(scenarioProc, cdpPort);
    }, timeoutSec * 1000);
    const scenarioFinished = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      scenarioProc?.on("error", (err) => { clearTimeout(scenarioTimer); reject(err); });
      scenarioProc?.on("exit", (code, signal) => {
        clearTimeout(scenarioTimer);
        scenarioDone = true;
        resolve({ code, signal });
      });
    });

    // Attach to the scenario's Chrome CDP page as soon as it opens (never captures the host desktop).
    const firstPage = await waitForCdpPage(cdpPort, () => scenarioDone);
    if (!firstPage?.webSocketDebuggerUrl) {
      await scenarioFinished;
      throw Error(
        `Scenario ${scenarioRel} exited before opening Chrome on PROOF_CDP_PORT=${cdpPort}. Launch Chrome via $PROOF_CHROME_BIN with --remote-debugging-port=\${PROOF_CDP_PORT:-9222} ${REQUIRED_MAC_CHROME_FLAGS_TEXT}.`,
      );
    }
    assertSafeMacChromeOnPort(cdpPort, homeDir);

    let seq = 0;
    let latestFrame: Buffer | null = null;
    let lastScreencastAt = 0;
    let screenshotInFlightId: number | null = null;
    let screenshotInFlightAt = 0;
    let reconnecting = false;

    const attachCdpPage = async (targetPage: CdpTarget): Promise<void> => {
      if (!targetPage.webSocketDebuggerUrl) return;
      const sock = new WebSocket(targetPage.webSocketDebuggerUrl);
      await new Promise<void>((resolve, reject) => {
        sock.addEventListener("open", () => resolve(), { once: true });
        sock.addEventListener("error", reject, { once: true });
      });
      captureState.ws = sock;
      screenshotInFlightId = null;
      screenshotInFlightAt = 0;
      sock.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data)) as CdpMessage;
        if (msg.method === "Page.screencastFrame" && msg.params?.data) {
          lastScreencastAt = Date.now();
          latestFrame = Buffer.from(msg.params.data, "base64");
          if (sock.readyState === WebSocket.OPEN) {
            sock.send(JSON.stringify({ id: ++seq, method: "Page.screencastFrameAck", params: { sessionId: msg.params.sessionId } }));
          }
        } else if (msg.id && msg.id === screenshotInFlightId) {
          screenshotInFlightId = null;
          if (msg.result?.data) {
            latestFrame = Buffer.from(msg.result.data, "base64");
          }
        }
      });
      sock.addEventListener("close", () => {
        if (captureState.ws === sock) captureState.ws = null;
      });
      sock.send(JSON.stringify({ id: ++seq, method: "Page.enable" }));
      sock.send(JSON.stringify({ id: ++seq, method: "Page.startScreencast", params: { format: "jpeg", quality: 82, maxWidth: PAGE_WIDTH, maxHeight: PAGE_HEIGHT, everyNthFrame: 1 } }));
    };

    await attachCdpPage(firstPage);

    // Heartbeat: if screencast is quiet (e.g. cold Vite compile, static page, or target swap), capture a fallback screenshot cleanly.
    heartbeatTimer = setInterval(() => {
      if (scenarioDone) return;
      if (!captureState.ws || captureState.ws.readyState !== WebSocket.OPEN) {
        if (reconnecting) return;
        reconnecting = true;
        void (async () => {
          try {
            const list = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as CdpTarget[];
            const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
            if (page && !scenarioDone) await attachCdpPage(page);
          } catch {
            // Chrome may be navigating or shutting down.
          } finally {
            reconnecting = false;
          }
        })();
        return;
      }
      const now = Date.now();
      if (screenshotInFlightId !== null && now - screenshotInFlightAt > 2000) {
        screenshotInFlightId = null;
      }
      if (now - lastScreencastAt > 900 && screenshotInFlightId === null) {
        const id = ++seq;
        screenshotInFlightId = id;
        screenshotInFlightAt = now;
        captureState.ws.send(JSON.stringify({ id, method: "Page.captureScreenshot", params: { format: "jpeg", quality: 82 } }));
      }
    }, 500);
    heartbeatTimer.unref();

    const finishedSegments: string[] = [];
    const usedWaitFactors = new Set<string>();
    let segIndex = 0;
    let activeFactor = 1;
    let waitTick = 0;
    let switching = false;
    let totalFrames = 0;
    let segmentError: Error | null = null;

    const openSegment = async (factor: number): Promise<void> => {
      const stripPng = factor === 1 ? normalStrip : await getStripPng(factor);
      const segPath = path.join(tmpDir, `seg-${String(segIndex++).padStart(4, "0")}.mp4`);
      captureState.currentSeg = startSegmentEncoder(segPath, stripPng);
      activeFactor = factor;
      waitTick = 0;
      if (factor > 1) usedWaitFactors.add(`${factor}x`);
    };

    const closeSegment = async (): Promise<void> => {
      if (!captureState.currentSeg) return;
      const seg = captureState.currentSeg;
      captureState.currentSeg = null;
      seg.proc.stdin?.end();
      if (seg.frames > 0) {
        await seg.done;
        finishedSegments.push(seg.path);
      } else {
        await seg.done.catch(() => { /* empty segment ignored */ });
        fs.rmSync(seg.path, { force: true });
      }
    };

    pumpTimer = setInterval(() => {
      if (!latestFrame || switching || segmentError) return;
      const desiredFactor = readWaitFactor(waitStateFile);
      if (!captureState.currentSeg || desiredFactor !== activeFactor) {
        switching = true;
        void (async () => {
          try {
            await closeSegment();
            await openSegment(desiredFactor);
            if (latestFrame && captureState.currentSeg?.proc.stdin?.writable) {
              captureState.currentSeg.proc.stdin.write(latestFrame);
              captureState.currentSeg.frames++;
              totalFrames++;
            }
          } catch (err) {
            segmentError = err instanceof Error ? err : Error(String(err));
          } finally {
            switching = false;
          }
        })();
        return;
      }
      if (activeFactor > 1) {
        const emit = waitTick % activeFactor === 0;
        waitTick++;
        if (!emit) return;
      }
      if (captureState.currentSeg.proc.stdin?.writable) {
        captureState.currentSeg.proc.stdin.write(latestFrame);
        captureState.currentSeg.frames++;
        totalFrames++;
      }
    }, Math.round(1000 / FPS));

    const result = await scenarioFinished;
    // Ensure wait mode is off for the 0.8s closing hold so the final state is readable at 1x.
    fs.rmSync(waitStateFile, { force: true });
    await wait(900);
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    clearInterval(pumpTimer);
    pumpTimer = null;
    while (switching) await wait(30);
    try { captureState.ws?.close(); } catch { /* ignore */ }
    await closeSegment();
    if (segmentError) throw segmentError;

    if (timedOut) {
      throw Error(`Scenario ${scenarioRel} timed out after ${timeoutSec}s. Set PROOF_TIMEOUT_SEC for longer runs.`);
    }
    if (result.code !== 0) {
      throw Error(`Scenario ${scenarioRel} failed with exit code ${result.code ?? result.signal}.`);
    }
    if (totalFrames < 10 || finishedSegments.length === 0) {
      throw Error(`Captured only ${totalFrames} frame(s) from Chrome on port ${cdpPort}.`);
    }

    // Refuse if the scenario modified tracked files while running.
    try {
      git("diff", "--exit-code", "HEAD");
    } catch (error) {
      throw Error("Scenario modified tracked files during recording.", { cause: error });
    }

    const metaDesc = JSON.stringify({
      source: "mac",
      demo: scenarioRel,
      standIn,
      ...(usedWaitFactors.size > 0 ? { waitSpeed: [...usedWaitFactors].join(",") } : {}),
    });

    if (finishedSegments.length === 1) {
      execFileSync("ffmpeg", [
        "-loglevel", "error", "-nostdin", "-y",
        "-i", finishedSegments[0],
        "-c", "copy", "-movflags", "+faststart",
        "-metadata", `comment=${sha}`,
        "-metadata", `description=${metaDesc}`,
        outMp4,
      ], { stdio: "inherit" });
    } else {
      const concatList = path.join(tmpDir, "segments.txt");
      fs.writeFileSync(concatList, finishedSegments.map((seg) => `file '${seg.replaceAll("'", "'\\''")}'`).join("\n") + "\n");
      execFileSync("ffmpeg", [
        "-loglevel", "error", "-nostdin", "-y",
        "-f", "concat", "-safe", "0", "-i", concatList,
        "-c", "copy", "-movflags", "+faststart",
        "-metadata", `comment=${sha}`,
        "-metadata", `description=${metaDesc}`,
        outMp4,
      ], { stdio: "inherit" });
    }

    execFileSync("node", [path.join(root, "scripts/proof/pr.mjs"), "inspect", outMp4], { cwd: root, stdio: "inherit" });
    console.log(`Saved Mac proof recording (${PAGE_WIDTH}x${OUT_HEIGHT}) to ${outMp4}`);
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (pumpTimer) clearInterval(pumpTimer);
    try { captureState.ws?.close(); } catch { /* ignore */ }
    await stopScenarioAndChrome(scenarioProc, cdpPort);
    try { captureState.currentSeg?.proc?.stdin?.end(); } catch { /* ignore */ }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
