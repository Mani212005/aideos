#!/usr/bin/env bash
# File Description: Proof demo for OpenCode free models: opens the Studio, shows OpenCode's free models marked Free with the privacy link, hits no-money on a paid model, clicks "Use a free model", and watches it edit the film through the aideos tools.
# Inputs and outputs: Clean runner environment with hello-scene -> visible Chrome recording on the Xvfb display.
# Used by: record-proof.yml when recording proof for the OpenCode free models PR.
set -euo pipefail

bun -e '
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { installFakeClaude, installFakeOpencode, onlyFakeClaude } from "./backend/testSupport/fakeClaude.ts";
import { startEditor, waitForHttp } from "./backend/testSupport/studioDriver.ts";
import { findChromeBinary } from "./backend/scene/chromeBinary.ts";
import { freePort } from "./backend/freePort.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-proof-oc-"));
const bin = path.join(tmp, "bin");
installFakeClaude(bin);
installFakeOpencode(bin);
const realBack = onlyFakeClaude(bin);
fs.mkdirSync(path.join(bin, "home/.aideos"), { recursive: true });
fs.writeFileSync(path.join(bin, "home/.aideos/connections.json"), JSON.stringify({ enabled: { claude: true, opencode: true } }));

const server = await startEditor(process.env.AIDEOS_VIDEOS_DIR);
realBack();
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
const waitFor = async (expr: string, label: string, timeoutMs = 25000) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await evalJs<boolean>(`Boolean(${expr})`)) return;
    await sleep(150);
  }
  const body = await evalJs<string>(`(document.body?.innerText ?? "").replace(/\\s+/g, " ").slice(0, 260)`);
  throw new Error(`Timed out waiting for ${label}; page: ${body}`);
};
const clickBtn = async (container: string, label: string) => {
  const expr = `[...document.querySelectorAll(${JSON.stringify(`${container} button`)})].find((b) => b.innerText.trim() === ${JSON.stringify(label)} || b.ariaLabel?.startsWith(${JSON.stringify(label)}))`;
  await waitFor(`${expr} && !${expr}.disabled`, `button ${label}`);
  await evalJs(`${expr}.click()`);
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

  const dialog = `document.querySelector(\x27[data-testid="fish-tank"] [role="dialog"]\x27)`;
  const chatSel = `[data-testid="film-chat"]`;

  await send("Page.navigate", { url: `${server.url}#films` });
  await waitFor(`document.readyState === "complete"`, "films page loaded");
  await sleep(1000);
  await evalJs(`localStorage.setItem("aideos_active_film_id", "hello-scene")`);
  await send("Page.navigate", { url: `${server.url}#cut` });
  await sleep(600);
  await send("Page.reload");
  await waitFor(`document.querySelector(${JSON.stringify(`${chatSel} [data-testid="team-button"]`)})`, "chat maker button");
  await sleep(1500);

  // 1. Open Fish Tank -> All jobs -> OpenCode tab to show Free badges and honest privacy link.
  await evalJs(`document.querySelector(${JSON.stringify(`${chatSel} [data-testid="team-button"]`)}).click()`);
  await waitFor(`${dialog}?.querySelector(\x27[data-fish-job="orchestrator"]\x27)`, "Fish Tank");
  await sleep(1000);
  await evalJs(`${dialog}.querySelector(\x27[data-fish-job="orchestrator"]\x27).click()`);
  await waitFor(`[...${dialog}.querySelectorAll(\x27[role="tab"]\x27)].some((t) => t.innerText.startsWith("OpenCode"))`, "OpenCode tab");
  await evalJs(`[...${dialog}.querySelectorAll(\x27[role="tab"]\x27)].find((t) => t.innerText.startsWith("OpenCode")).click()`);
  await waitFor(`${dialog}?.querySelector(\x27[data-testid="opencode-privacy-note"]\x27)`, "privacy note");
  await sleep(2500);

  // 2. Open All models and pick the paid DeepSeek model to reproduce the no-money failure.
  await clickBtn(`[role="dialog"]`, "All 4 models");
  await waitFor(`${dialog}?.querySelector(".ft-all-grid")`, "all models grid");
  await sleep(1500);
  await evalJs(`${dialog}.querySelector(\x27[role="option"][title*="DeepSeek V4.1 Flash 1214"]:not([title*="Free"])\x27).click()`);
  await sleep(1000);
  await clickBtn(`[role="dialog"]`, "Done");
  await clickBtn(`[role="dialog"]`, "Done");
  await waitFor(`!${dialog}`, "Fish Tank closed");
  await sleep(1000);

  // 3. Send a message on the paid model -> see plain message and "Use a free model" + "Use Claude instead".
  await evalJs(`document.querySelector(\x27[data-testid="chat-field"]\x27).focus()`);
  await send("Input.insertText", { text: "broke, make it orange" });
  await waitFor(`document.querySelector(\x27[aria-label="Send"]\x27)?.disabled === false`, "Send enabled");
  await sleep(800);
  await evalJs(`document.querySelector(\x27[aria-label="Send"]\x27).click()`);
  await waitFor(`document.querySelector(${JSON.stringify(chatSel)}).innerText.includes("This model costs money")`, "paid balance error");
  await sleep(2500);

  // 4. Click "Use a free model" -> resends the same message on DeepSeek V4.1 Flash Free and edits the film.
  await clickBtn(`${chatSel} [data-chat-state="failed"]`, "Use a free model");
  await waitFor(`document.querySelector(${JSON.stringify(chatSel)}).innerText.includes("The colour is orange now.")`, "free model completed edit");
  await sleep(3000);
  console.log("Proof demo completed cleanly.");
} finally {
  ws?.close();
  try { process.kill(-browser.pid!, "SIGKILL"); } catch { browser.kill("SIGKILL"); }
  server.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
'
