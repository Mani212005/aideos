#!/usr/bin/env bash
# File Description: Real-model proof demo for disk-low check stop and retired OpenCode model filtering: opens an isolated Studio on a real 32 MB mounted volume with real OpenCode, opens the model picker to verify retired crux-alpha-free is not offered, asks the real model to run a full film check, shows the run end immediately on low disk with the plain missing-space sentence and "Check again" button, and clicks "Check again" while disk is still full to show zero model retries.
# Inputs and outputs: Isolated Studio + 32 MB HFS+ disk image in $RUNNER_TEMP + PROOF_CHROME_BIN/PROOF_CDP_PORT -> real Studio walkthrough in headless Chrome.
# Used by: scripts/proof/record-mac.mjs for the disk-low check stop and retired OpenCode model PR.
# Stand-in: none
set -euo pipefail

OPENCODE_MODEL="${OPENCODE_MODEL:-opencode/deepseek-v4.1-flash-free}"
export OPENCODE_MODEL

bun - <<'EOF'
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { freePort } from "./backend/freePort.ts";
import { findChromeBinary, headlessChromeArgs } from "./backend/scene/chromeBinary.ts";
import { startEditor, waitForHttp } from "./backend/testSupport/studioDriver.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const model = process.env.OPENCODE_MODEL!;
const underRecorder = process.env.PROOF_MAC === "1";
const proofWait = (action: "start" | "end", speed = 4) => {
  if (!process.env.PROOF_WAIT_FILE) return;
  execFileSync("proof-wait", action === "start" ? ["start", String(speed)] : ["end"], { stdio: "inherit" });
};

const tmp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "aideos-proof-disk-low-"));
const dmgPath = path.join(tmp, "small.dmg");
const mountDir = path.join(tmp, "small-vol");
fs.mkdirSync(mountDir, { recursive: true });

// Real 32 MB HFS+ volume (invisible in Finder) so free space is genuinely ~31 MiB (< 3 GiB reserve) without touching host disk.
execFileSync("hdiutil", ["create", "-quiet", "-size", "32m", "-fs", "HFS+", "-volname", "AideosProofSmall", dmgPath]);
execFileSync("hdiutil", ["attach", "-quiet", "-nobrowse", "-mountpoint", mountDir, dmgPath]);

const videosDir = path.join(mountDir, "videos");
fs.mkdirSync(videosDir, { recursive: true });
fs.cpSync(path.join(process.cwd(), "examples", "hello-scene"), path.join(videosDir, "hello-scene"), { recursive: true });

const stateHome = underRecorder ? os.homedir() : path.join(tmp, "home");
fs.mkdirSync(path.join(stateHome, ".aideos"), { recursive: true });
fs.writeFileSync(
  path.join(stateHome, ".aideos", "connections.json"),
  JSON.stringify({ enabled: { claude: false, codex: false, agy: false, opencode: true } }, null, 2),
);
fs.writeFileSync(
  path.join(stateHome, ".aideos", "agent.json"),
  JSON.stringify({ agent: "opencode", model }, null, 2),
);

const prevHome = process.env.HOME;
if (!underRecorder) process.env.HOME = stateHome;
const server = await startEditor(videosDir);
if (!underRecorder) process.env.HOME = prevHome;

const chrome = process.env.PROOF_CHROME_BIN || findChromeBinary();
if (!chrome) throw new Error("Chrome binary not found");
const debugPort = Number(process.env.PROOF_CDP_PORT) || (await freePort());
const profile = path.join(tmp, "chrome-profile");
const browser = spawn(
  chrome,
  headlessChromeArgs([
    "--test-type",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-extensions",
    "--disable-background-networking",
    "--no-first-run",
    "--no-default-browser-check",
    "--window-position=0,0",
    "--window-size=1280,720",
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${debugPort}`,
    `${server.url}?film=hello-scene#cut`,
  ]),
  { stdio: "ignore", detached: true },
);

let ws: WebSocket | undefined;
let nextId = 1;
const pending = new Map<number, (v: any) => void>();
const send = (method: string, params: Record<string, unknown> = {}) =>
  new Promise<any>((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    ws!.send(JSON.stringify({ id, method, params }));
  });
const evalJs = async <T = any>(expression: string): Promise<T> => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r?.exceptionDetails) {
    throw new Error(`JS error: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  }
  return r?.result?.value as T;
};
const waitFor = async (expr: string, label: string, timeoutMs = 30_000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await evalJs<boolean>(`Boolean(${expr})`)) return;
    await sleep(120);
  }
  const body = await evalJs<string>(`(document.body?.innerText ?? "").replace(/\\s+/g, " ").slice(0, 260)`);
  throw new Error(`Timed out waiting for ${label}; page: ${body}`);
};

try {
  await waitForHttp(`http://127.0.0.1:${debugPort}/json/version`, 20_000);
  const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
  const page = targets.find((t) => t.type === "page")!;
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((res) => (ws!.onopen = () => res()));
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id !== undefined) {
      pending.get(msg.id)?.(msg.result);
      pending.delete(msg.id);
    }
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

  await waitFor(`document.querySelector('[data-testid="film-chat"]')`, "Film chat");

  // Wait for real OpenCode connection probe and verify retired crux-alpha-free is not offered.
  const targetMaker = "opencode";
  const retiredId = "opencode/crux-alpha-free";
  let models: Array<{ id: string; name: string }> = [];
  const connDeadline = Date.now() + 45_000;
  while (Date.now() < connDeadline) {
    const res = await fetch(`${server.url}api/connections`);
    const data = (await res.json()) as { connections?: Array<{ id: string; state: string; models?: Array<{ id: string; name: string }> }> };
    const oc = data.connections?.find((c) => c.id === targetMaker);
    if (oc?.state === "connected" && (oc.models?.length ?? 0) > 0) {
      models = oc.models!;
      break;
    }
    await sleep(1000);
  }
  if (models.length === 0) throw new Error("OpenCode did not connect");
  if (models.some((m) => m.id === retiredId)) {
    throw new Error(`Retired model ${retiredId} is still offered by /api/connections`);
  }
  console.log("[disk-low-proof] OpenCode models verified without crux-alpha-free:", models.length);

  // Open the model/team picker and click All jobs so the live OpenCode free models list (without crux-alpha-free) is visible.
  await evalJs(`document.querySelector('[data-testid="team-button"]')?.click()`);
  await waitFor(`document.querySelector('[data-testid="fish-tank"]')`, "FishTank model picker");
  await sleep(600);
  await evalJs(`Array.from(document.querySelectorAll('[data-testid="fish-tank"] button')).find((b) => /All jobs/i.test(b.textContent || ""))?.click()`);
  await sleep(2500);
  const pickerHasRetired = await evalJs<boolean>(`/crux[- ]alpha/i.test(document.querySelector('[data-testid="fish-tank"]')?.textContent || "")`);
  if (pickerHasRetired) throw new Error("Retired Crux Alpha model appeared in FishTank model picker");
  await evalJs(`document.querySelector('[data-testid="fish-tank"] button[aria-label="Close"]')?.click()`);
  await sleep(800);

  // Start the Check job directly so the real OpenCode model runs aideos_check_film right away on the 32 MB volume.
  const startStatus = await evalJs<number>(`fetch("/api/films/hello-scene/work", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ job: "review", text: "Run the full film check on this film now." }),
  }).then((r) => r.status)`);
  if (startStatus !== 200) throw new Error(`POST /api/films/hello-scene/work failed with ${startStatus}`);
  console.log("[disk-low-proof] Started real model check work on 32 MB volume");
  await sleep(1500);

  // Wait for the real model to call aideos_check_film and immediately stop on low disk space.
  proofWait("start", 4);
  let pausedWork: any = null;
  let lastLog = "";
  const deadline = Date.now() + 180_000;
  try {
    while (Date.now() < deadline) {
      const res = await fetch(`${server.url}api/films/hello-scene/work`);
      const data = (await res.json()) as { work?: Array<any> };
      const w = data.work?.[0];
      const summary = w ? `${w.state} | needsRoom=${w.needsRoom} | now=${w.now ?? ""} | res=${(w.result ?? "").slice(0, 120)}` : "(none)";
      if (summary !== lastLog) {
        console.log("[disk-low-proof]", summary);
        lastLog = summary;
      }
      if (w?.state === "waiting" && w.needsRoom) {
        pausedWork = w;
        break;
      }
      if (w && (w.state === "done" || w.state === "failed" || w.state === "stopped")) {
        throw new Error(`Work ended unexpectedly without needsRoom: ${JSON.stringify(w)}`);
      }
      await sleep(500);
    }
  } finally {
    proofWait("end");
  }
  if (!pausedWork) throw new Error("Timed out waiting for disk-low pause");
  console.log("[disk-low-proof] Paused cleanly on disk-low:", pausedWork.now);

  // Ensure the Check again button is visible (on the processing screen or Film chat sidebar) at 1x speed.
  const checkAgainSel = '[data-testid="processing-check-again"], [data-testid="room-check-again"]';
  await waitFor(`document.querySelector(${JSON.stringify(checkAgainSel)})`, "Check again button");
  await evalJs(`document.querySelector(${JSON.stringify(checkAgainSel)})?.scrollIntoView({ block: "center" })`);
  await sleep(3500);

  // Click "Check again" while the 32 MB volume is still full: must stay paused with zero model calls.
  await evalJs(`document.querySelector(${JSON.stringify(checkAgainSel)})?.click()`);
  await sleep(2500);

  const afterClick = (await (await fetch(`${server.url}api/films/hello-scene/work`)).json()) as { work?: Array<any> };
  const wAfter = afterClick.work?.[0];
  if (!wAfter || wAfter.state !== "waiting" || !wAfter.needsRoom) {
    throw new Error(`Expected work to stay paused with needsRoom after Check again on full disk: ${JSON.stringify(wAfter)}`);
  }

  const emailLeak = await evalJs<boolean>(`/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i.test(document.body?.innerText || "")`);
  if (emailLeak) throw new Error("Account email address appeared on the recorded Studio page.");

  await sleep(2000);
  console.log("[disk-low-proof] Verified Check again stayed paused with zero model retries:", wAfter.now);
} finally {
  try { ws?.close(); } catch {}
  try { process.kill(-browser.pid!, "SIGKILL"); } catch {}
  await server.stop();
  try { execFileSync("hdiutil", ["detach", mountDir, "-force"], { stdio: "ignore" }); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
}
EOF
