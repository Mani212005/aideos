#!/usr/bin/env bash
# File Description: Show "Use AIDeos from Claude" in Settings, copy the one-line setup command, connect an authenticated MCP client, see live Connected status, and start a film from MCP.
# Inputs and outputs: A fresh Studio on port 4179 and an authenticated MCP client -> a muted walkthrough showing live status and the new film.
# Used by: record-proof.yml in the runner's private display.
set -euo pipefail

export AIDEOS_SETTINGS_DIR="$RUNNER_TEMP/claude-settings"
mkdir -p "$AIDEOS_SETTINGS_DIR"
(cd editor && exec ./node_modules/.bin/vite --port 4179 --strictPort --host 127.0.0.1) >"$RUNNER_TEMP/claude-vite.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
xdotool type --delay 20 -- '# Connect Claude Code to AIDeos Studio over Mac-local MCP.'
xdotool key Return
curl --retry 15 --retry-connrefused --retry-delay 1 --max-time 10 -fsS http://127.0.0.1:4179/api/health >/dev/null

node --input-type=module <<'NODE'
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const browser = spawn("google-chrome", [
  "--test-type", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-extensions",
  "--mute-audio", "--no-first-run", "--no-default-browser-check", "--password-store=basic",
  "--user-data-dir=" + process.env.RUNNER_TEMP + "/claude-chrome", "--remote-debugging-pipe",
  "--window-position=0,0", "--window-size=1280,720", "--app=http://127.0.0.1:4179/#films",
], { stdio: ["ignore", "ignore", "inherit", "pipe", "pipe"] });
process.on("exit", () => browser.kill());
let id = 0, sessionId, buffer = "";
const pending = new Map();
browser.stdio[4].setEncoding("utf8").on("data", data => {
  const messages = (buffer + data).split("\0");
  buffer = messages.pop();
  for (const raw of messages) {
    const message = JSON.parse(raw);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  }
});
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    pending.set(++id, message => message.error ? reject(Error(message.error.message)) : resolve(message.result));
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}
let page;
for (let i = 0; i < 60 && !page; i++) {
  const { targetInfos } = await send("Target.getTargets");
  page = targetInfos.find(t => t.type === "page" && t.url.includes("127.0.0.1:4179"));
  if (!page) await wait(100);
}
if (!page) throw Error(JSON.stringify(await send("Target.getTargets")));
({ sessionId } = await send("Target.attachToTarget", { targetId: page.targetId, flatten: true }));
const js = async expression => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
async function until(expression) {
  for (let i = 0; i < 80; i++) {
    if (await js(expression)) return;
    await wait(120);
  }
  throw Error(expression + " missing on " + await js("document.body.innerText"));
}
const button = name => `[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent.trim()) === "${name}" && !b.disabled)`;
async function click(target) {
  await until(`Boolean(${target})`);
  await js(`${target}.scrollIntoView({block:"center"})`);
  await wait(350);
  const pos = await js(`(() => { const b = ${target}.getBoundingClientRect(); return { x:b.x+b.width/2, y:b.y+b.height/2 }; })()`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...pos, button: "left", clickCount: 1 });
  await wait(500);
}

await until("!!document.querySelector('[aria-label=Settings]')");
await wait(1000);
if (await js(`Boolean(${button("Later")})`)) await click(button("Later"));
await click(button("Settings"));
await until("!!document.querySelector('[data-testid=claude-control-section]')");
await js("document.querySelector('[data-testid=claude-control-section]').scrollIntoView({block:'center'})");
await wait(1600);

// Click Copy on the one-line setup command.
await click("document.querySelector('[data-testid=claude-control-copy]')");
await wait(1200);

// Read the Mac-local key directly from the 0600 key file (Settings never sends the raw secret over HTTP).
const statusRes = await fetch("http://127.0.0.1:4179/api/mcp/studio/status", { headers: { "Sec-Fetch-Site": "same-origin" } });
const status = await statusRes.json();
const secret = fs.readFileSync(path.join(process.env.AIDEOS_SETTINGS_DIR, "studio-mcp-key"), "utf8").trim();
if (JSON.stringify(status).includes(secret)) throw Error("Status endpoint leaked the raw secret over HTTP");
const mcpPost = (payload, extra = {}) =>
  fetch("http://127.0.0.1:4179/api/mcp/studio", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...extra },
    body: JSON.stringify(payload),
  });

const unauth = await mcpPost({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
if (unauth.status !== 401) throw Error("Expected 401 without key, got " + unauth.status);
const browserBlocked = await mcpPost({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, { Authorization: "Bearer " + secret, Origin: "http://127.0.0.1:4179" });
if (browserBlocked.status !== 403) throw Error("Expected 403 for browser origin, got " + browserBlocked.status);

const init = await mcpPost(
  { jsonrpc: "2.0", id: 3, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2.1.0" } } },
  { Authorization: "Bearer " + secret },
);
if (init.status !== 200) throw Error("Initialize failed: " + init.status);

// Wait for Settings to show live Connected (claude-code).
await until('document.querySelector("[data-testid=claude-control-status]")?.textContent?.includes("Connected (claude-code)")');
await wait(2400);

// Start a film through MCP with first-page choices and show it in the Studio.
const started = await mcpPost(
  {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "aideos_start_film",
      arguments: {
        slug: "ocean-currents-proof",
        title: "Ocean Currents",
        script: "Warm water flows north on the surface.\n\nCold salty water sinks near the poles and returns along the floor.",
        channel: "none",
        voice: "no-voice",
        shape: "30 seconds, wide 16:9",
        startTeam: false,
      },
    },
  },
  { Authorization: "Bearer " + secret },
);
if (started.status !== 200) throw Error("aideos_start_film failed: " + started.status);

await click(button("Back to films"));
await until('document.body.innerText.includes("Ocean Currents")');
await wait(2800);
browser.kill();
NODE
