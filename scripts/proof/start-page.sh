#!/usr/bin/env bash
# File Description: Real-model proof demo for the conversational start page: opens an isolated Studio with a real free OpenCode model in every seat, pastes a finished script, chooses Wide, No voice, Clean diagrams, and Auto mode, clicks "Make the film", and lets the real model build and check the film straight to the Export stop.
# Inputs and outputs: Clean isolated AIDEOS_VIDEOS_DIR and PROOF_CDP_PORT (when run under record-mac.mjs) -> real Studio walkthrough in headless Chrome ending at the Export stop.
# Used by: scripts/proof/record-mac.mjs and author verification for PR #1164.
# Stand-in: none
set -euo pipefail

OPENCODE_MODEL="${OPENCODE_MODEL:-opencode/nemotron-3.5-lightning-free}"
REAL_OPENCODE="${REAL_OPENCODE:-$(command -v opencode)}"
export OPENCODE_MODEL REAL_OPENCODE

bun - <<'EOF'
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createBrand } from "./backend/channels/brands.ts";
import { environment } from "./backend/env.ts";
import { freePort } from "./backend/freePort.ts";
import { findChromeBinary } from "./backend/scene/chromeBinary.ts";
import { startEditor, waitForHttp } from "./backend/testSupport/studioDriver.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const model = process.env.OPENCODE_MODEL!;
const realOpencode = process.env.REAL_OPENCODE!;
const proofWait = (action: "start" | "end", speed = 8) => {
  try {
    execFileSync("proof-wait", action === "start" ? ["start", String(speed)] : ["end"], { stdio: "ignore" });
  } catch {
    // proof-wait is provided by record-mac.mjs when recording; harmless when run standalone.
  }
};

const FINISHED_SCRIPT = [
  "A compass needle is a tiny bar magnet balanced on a sharp metal pin so it can spin freely in any direction without friction.",
  "Deep beneath the ocean floor, churning liquid iron turns our whole planet into one giant magnet, gently pulling every compass needle straight toward the north pole.",
].join("\n\n");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-proof-start-real-"));
const videosDir = process.env.AIDEOS_VIDEOS_DIR || path.join(tmp, "videos");
const channelsDir = path.join(tmp, "channels");
const tmpHome = path.join(tmp, "home");
const shimBin = path.join(tmp, "bin");
fs.mkdirSync(videosDir, { recursive: true });
fs.mkdirSync(channelsDir, { recursive: true });
fs.mkdirSync(path.join(tmpHome, ".aideos"), { recursive: true });
fs.mkdirSync(shimBin, { recursive: true });

// Pass --standalone on non-acp subcommands so an already-running host OpenCode daemon port is never touched.
// Always executes the real opencode binary and real free model with zero mocking or stand-ins.
fs.writeFileSync(
  path.join(shimBin, "opencode"),
  `#!/bin/sh\nif [ "$1" = "acp" ]; then\n  exec "${realOpencode}" "$@"\nelse\n  exec "${realOpencode}" --standalone "$@"\nfi\n`,
  { mode: 0o755 },
);
fs.writeFileSync(
  path.join(tmpHome, ".aideos", "connections.json"),
  JSON.stringify({ enabled: { claude: false, codex: false, agy: false, opencode: true } }, null, 2),
);
fs.writeFileSync(
  path.join(tmpHome, ".aideos", "agent.json"),
  JSON.stringify({ agent: "opencode", model }, null, 2),
);

const prevHome = process.env.HOME;
const prevPath = process.env.PATH;
const prevChannels = environment.AIDEOS_CHANNELS_DIR;

// Fetch a minimal set of public CC0 audio library items into the isolated videosDir so default score + SFX pass check_film.
for (const itemId of ["mk-615", "mk-1167", "whoosh-fast", "sweep-tech", "hit-soft", "pop-card", "reveal-sparkle", "click"]) {
  execFileSync("bun", ["backend/cli.ts", "audio", "fetch", "--item", itemId], {
    env: { ...process.env, AIDEOS_VIDEOS_DIR: videosDir },
    stdio: "ignore",
  });
}

process.env.HOME = tmpHome;
process.env.PATH = `${shimBin}:${prevPath ?? ""}`;
environment.AIDEOS_CHANNELS_DIR = channelsDir;
createBrand({ displayName: "North Star", brand: { look: "cinematic-3d" } });
createBrand({ displayName: "Chalk Lab", brand: {} });

console.log("[start-page-proof] Starting isolated Studio with real model:", model);
const server = await startEditor(videosDir);
// Restore real HOME before launching Chrome so Chrome never triggers macOS keychain prompts.
process.env.HOME = prevHome;
process.env.PATH = prevPath;
if (prevChannels === undefined) delete environment.AIDEOS_CHANNELS_DIR;
else environment.AIDEOS_CHANNELS_DIR = prevChannels;

const chrome = findChromeBinary();
if (!chrome) throw new Error("Chrome binary not found");
const debugPort = Number(process.env.PROOF_CDP_PORT) || (await freePort());
const profile = path.join(tmp, "chrome-profile");
const headlessArgs = process.env.PROOF_MAC === "1" || process.env.PROOF_HEADLESS !== "0" ? ["--headless=new"] : [];
const browser = spawn(
  chrome,
  [
    ...headlessArgs,
    "--mute-audio",
    "--use-mock-keychain",
    "--password-store=basic",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--window-position=0,0",
    "--window-size=1280,720",
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${debugPort}`,
    "about:blank",
  ],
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
const waitFor = async (expr: string, label: string, timeoutMs = 25_000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await evalJs<boolean>(`Boolean(${expr})`)) return;
    await sleep(120);
  }
  const body = await evalJs<string>(`(document.body?.innerText ?? "").replace(/\\s+/g, " ").slice(0, 240)`);
  throw new Error(`Timed out waiting for ${label}; page: ${body}`);
};
const setReactInput = async (selector: string, value: string) => {
  await evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("Missing " + ${JSON.stringify(selector)});
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
};
const clickSel = async (selector: string) => {
  await waitFor(`document.querySelector(${JSON.stringify(selector)})`, selector);
  await evalJs(`document.querySelector(${JSON.stringify(selector)}).click()`);
};

let filmId = "";
let finalWork: any = null;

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

  await send("Page.navigate", { url: `${server.url}#films` });
  await waitFor(`document.querySelector("#start-story")`, "Start box");

  // Wait for real OpenCode connection probe, then select the free model via PUT /api/agent.
  const connDeadline = Date.now() + 45_000;
  let connected = false;
  while (Date.now() < connDeadline) {
    const res = await fetch(`${server.url}api/connections`);
    const data = (await res.json()) as { connections?: Array<{ id: string; state: string; models?: Array<{ id: string }> }> };
    const oc = data.connections?.find((c) => c.id === "opencode");
    if (oc?.state === "connected" && (oc.models?.length ?? 0) > 0) {
      connected = true;
      break;
    }
    await sleep(1500);
  }
  if (!connected) throw new Error("OpenCode did not connect");

  const putStatus = await evalJs<number>(`fetch("/api/agent", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent: "opencode", model: ${JSON.stringify(model)} }),
  }).then((r) => r.status)`);
  if (putStatus !== 200) throw new Error(`PUT /api/agent failed with ${putStatus}`);

  await send("Page.reload");
  await waitFor(`document.querySelector("#start-story")`, "Start box after reload");
  await sleep(1200);

  await setReactInput("#start-story", FINISHED_SCRIPT);
  await sleep(1000);
  await clickSel(`[data-testid="start-submit-btn"]`);

  await waitFor(`document.querySelector("[data-testid=start-shape-wide]")`, "Shape cards");
  await sleep(1000);
  await clickSel(`[data-testid="start-shape-wide"]`);
  await sleep(600);
  await clickSel(`[data-testid="start-continue-btn"]`);

  // Pasted finished script skips length straight to voice.
  await waitFor(`document.querySelector("[data-testid=start-voice-none]")`, "Voice cards");
  await sleep(1000);
  await clickSel(`[data-testid="start-voice-none"]`);

  await waitFor(`document.querySelector("[data-testid=start-channel-none]")`, "Channel cards");
  await sleep(900);
  await clickSel(`[data-testid="start-channel-none"]`);

  await waitFor(`document.querySelector("[data-testid=start-look-clean]")`, "Look cards");
  await sleep(900);
  await clickSel(`[data-testid="start-look-clean"]`);

  await waitFor(`document.querySelector("[data-testid=start-guess-ok-btn]")`, "Defaults card");
  await sleep(900);
  await clickSel(`[data-testid="start-guess-ok-btn"]`);

  await waitFor(`document.querySelector("[data-testid=start-mode-auto]")`, "Mode cards");
  await sleep(1200);
  await clickSel(`[data-testid="start-mode-auto"]`);

  await waitFor(`document.querySelector("[data-testid=start-order-card]")`, "Order card");
  await sleep(1800);

  const makeAt = Date.now();
  await clickSel(`[data-testid="start-make-film-btn"]`);
  await waitFor(`location.hash === "#cut" || location.hash === "#script"`, "Film stage");
  filmId = await evalJs<string>(`localStorage.getItem("aideos_active_film_id") || ""`);
  console.log("[start-page-proof] Created film:", filmId);
  await sleep(1500);

  proofWait("start", 8);
  const deadline = Date.now() + 14 * 60 * 1000;
  let lastSummary = "";
  try {
    while (Date.now() < deadline) {
      const res = await fetch(`${server.url}api/films/${encodeURIComponent(filmId)}/work`);
      const data = (await res.json()) as { work?: Array<any> };
      const w = data.work?.[0];
      const summary = w
        ? `${w.state} | solo=${w.solo} | readyToExport=${w.readyToExport} | now=${w.now ?? ""} | check=${w.check ? `${w.check.state}:${w.check.waits ?? (w.check.faults?.length ?? 0)}` : "-"} | q=${(w.question ?? "").slice(0, 120)}`
        : "(no work)";
      if (summary !== lastSummary) {
        console.log(`[start-page-proof +${((Date.now() - makeAt) / 1000).toFixed(1)}s] ${summary}`);
        lastSummary = summary;
      }
      if (w && (w.state === "needs_you" || w.state === "done" || w.state === "failed" || w.state === "stopped")) {
        finalWork = w;
        break;
      }
      if (w && w.state === "waiting" && (/waits for space/i.test(w.now ?? "") || (w.alternatives && w.alternatives.length > 0))) {
        finalWork = w;
        break;
      }
      await sleep(1500);
    }
  } finally {
    proofWait("end");
  }

  await sleep(4000);
  const workSec = Number(((Date.now() - makeAt) / 1000).toFixed(1));
  console.log(`[start-page-proof] Ended after ${workSec}s:`, JSON.stringify(finalWork, null, 2));
  if (!finalWork || finalWork.state !== "needs_you" || !finalWork.readyToExport) {
    throw new Error(`Real model run did not reach Export stop: ${JSON.stringify(finalWork)}`);
  }
} finally {
  try { ws?.close(); } catch {}
  try { process.kill(-browser.pid!, "SIGKILL"); } catch {}
  await server.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
EOF
