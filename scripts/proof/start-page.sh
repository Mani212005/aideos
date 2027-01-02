#!/usr/bin/env bash
# File Description: Proof demo for the conversational start page: opens a fresh Studio, walks through Tall+Wide selection, side-by-side length wheels with the Short 3-minute rule and typed override, side-by-side mixed voices (Short own recording, Wide cloned voice), channel and look previews, editable defaults, Auto mode with own-voice recording step in red, and the order card handing off to the Film page where the Short stops for the owner's recording.
# Inputs and outputs: Clean runner environment with invented channels and stand-in maker -> visible 1280x720 Chrome walkthrough on the Xvfb display.
# Used by: record-proof.yml when recording proof for the conversational start page PR.
set -euo pipefail

bun -e '
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createBrand } from "./backend/channels/brands.ts";
import { environment } from "./backend/env.ts";
import { onlyFakeClaude } from "./backend/testSupport/fakeClaude.ts";
import { startEditor, waitForHttp } from "./backend/testSupport/studioDriver.ts";
import { findChromeBinary } from "./backend/scene/chromeBinary.ts";
import { freePort } from "./backend/freePort.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-proof-start-"));
const bin = path.join(tmp, "bin");
const channelsDir = path.join(tmp, "channels");
fs.mkdirSync(bin, { recursive: true });
fs.mkdirSync(channelsDir, { recursive: true });

const standInClaude = `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" })); process.exit(0); }
if (args.includes("--input-format")) {
  process.stdin.once("data", (line) => {
    const req = JSON.parse(String(line).split("\\n")[0]);
    console.log(JSON.stringify({ type: "control_response", response: { request_id: req.request_id, response: { models: [{ value: "opus", displayName: "Opus" }] } } }));
    process.exit(0);
  });
  return;
}
console.log(JSON.stringify({ type: "result", subtype: "success", result: "Got all your settings. Ready to start your films.", session_id: "proof-sess" }));
`;
fs.writeFileSync(path.join(bin, "claude"), standInClaude, { mode: 0o755 });

const restoreEnv = onlyFakeClaude(bin);
fs.mkdirSync(path.join(bin, "home", ".aideos"), { recursive: true });
fs.writeFileSync(
  path.join(bin, "home", ".aideos", "connections.json"),
  JSON.stringify({ enabled: { claude: true, codex: false, agy: false, opencode: false } }),
);
const prevChannels = environment.AIDEOS_CHANNELS_DIR;
environment.AIDEOS_CHANNELS_DIR = channelsDir;
createBrand({ displayName: "North Star", brand: { look: "cinematic-3d" } });
createBrand({ displayName: "Chalk Lab", brand: {} });
createBrand({ displayName: "Lantern Tales", brand: { colours: { primary: "#1f2730", accent: "#c75a3a" } } });

const server = await startEditor(process.env.AIDEOS_VIDEOS_DIR!);
restoreEnv();
if (prevChannels === undefined) delete environment.AIDEOS_CHANNELS_DIR;
else environment.AIDEOS_CHANNELS_DIR = prevChannels;

const chrome = findChromeBinary();
if (!chrome) throw new Error("Chrome binary not found");
const debugPort = await freePort();
const profile = path.join(tmp, "chrome-profile");
const headlessArgs = process.env.PROOF_HEADLESS === "1" ? ["--headless=new", "--disable-gpu"] : [];
const browser = spawn(
  chrome,
  [
    ...headlessArgs,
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
const waitFor = async (expr: string, label: string, timeoutMs = 20000) => {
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

try {
  await waitForHttp(`http://127.0.0.1:${debugPort}/json/version`, 20000);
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

  await send("Page.navigate", { url: `${server.url}#films` });
  await waitFor(`document.querySelector("#start-story")`, "Start box");
  await sleep(1200);
  await setReactInput("#start-story", "How does a compass needle always find north?");
  await sleep(900);
  await clickSel(`[data-testid="start-submit-btn"]`);

  // Shape: Tall + Wide
  await waitFor(`document.querySelector("[data-testid=start-shape-tall]")`, "Shape cards");
  await sleep(1000);
  await clickSel(`[data-testid="start-shape-tall"]`);
  await sleep(700);
  await clickSel(`[data-testid="start-shape-wide"]`);
  await sleep(1100);
  await clickSel(`[data-testid="start-continue-btn"]`);

  // Dual wheels + Short 3:00 rule + typed wide 12 min
  await waitFor(`document.querySelector("[data-testid=time-wheel-tall]")`, "Dual length wheels");
  await sleep(1000);
  await evalJs(`(() => {
    const col = document.querySelector("[data-testid=time-wheel-tall] [data-unit=min]");
    if (col) col.scrollTop = 9999;
  })()`);
  await sleep(1200);
  await setReactInput(`[data-testid="start-say-input"]`, "the wide one 12 minutes");
  await sleep(700);
  await clickSel(`[data-testid="start-say-send"]`);
  await sleep(1100);
  await clickSel(`[data-testid="start-take-time-btn"]`);

  // Dual voices: Short own recording, Wide cloned voice
  await waitFor(`document.querySelector("[data-testid=start-voice-tall-own]")`, "Dual voice pickers");
  await sleep(1000);
  await clickSel(`[data-testid="start-voice-tall-own"]`);
  await sleep(700);
  await clickSel(`[data-testid="start-voice-wide-clone"]`);
  await sleep(1000);
  await clickSel(`[data-testid="start-continue-btn"]`);

  // Channel -> No channel -> Look
  await waitFor(`document.querySelector("[data-testid=start-channel-north-star]")`, "Channel picker");
  await sleep(1200);
  await clickSel(`[data-testid="start-channel-none"]`);

  await waitFor(`document.querySelector("[data-testid=start-look-cine]")`, "Look picker");
  await sleep(1100);
  await clickSel(`[data-testid="start-look-cine"]`);

  // Editable defaults
  await waitFor(`document.querySelector("[data-testid=start-guess-ok-btn]")`, "Defaults card");
  await sleep(1100);
  await clickSel(`[data-testid="start-guess-ok-btn"]`);

  // Storyboard or Auto (own-voice shows You record in red)
  await waitFor(`document.querySelector("[data-testid=start-mode-auto]")`, "Mode card");
  await sleep(1600);
  await clickSel(`[data-testid="start-mode-auto"]`);

  // Order card -> Make both films
  await waitFor(`document.querySelector("[data-testid=start-order-card]")`, "Order card");
  await sleep(1800);
  await clickSel(`[data-testid="start-make-film-btn"]`);
  await waitFor(`location.hash === "#cut" || location.hash === "#script"`, "Film stage after Make both films");
  await sleep(2500);
} finally {
  try { ws?.close(); } catch {}
  try { process.kill(-browser.pid!, "SIGKILL"); } catch {}
  await server.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
'
