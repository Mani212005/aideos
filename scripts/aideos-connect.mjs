#!/usr/bin/env node
/**
 * File Description: `aideos connect` - links an Aideos studio (hosted or local) to the coding agent
 * in this terminal. It dials out to the studio, so no port is opened on this machine, and runs each
 * task the studio sends through the agent's own headless mode, so the owner's own agent
 * subscription does the work.
 * Inputs and outputs: CLI arguments (pairing code, agent, url, model) -> long-running agent task worker loop.
 * Used by: npm run connect, bin/aideos.
 *
 *   node aideos-connect.mjs <PAIRING-CODE> --agent claude|agy|codex|opencode [--model provider/model] --url <studio api url>
 *   node aideos-connect.mjs --url <studio api url>        (reconnect with the saved connection)
 *   node aideos-connect.mjs --url <studio api url> --model provider/model   (keep the connection, switch the model)
 *
 * The agent never gets a shell or this machine's files for a task: it runs in an empty scratch
 * folder and works only through the studio's aideos MCP tools (read the brief, write design.json
 * and SVGs, build, check). Dependency-free on purpose (Node 18+), so the studio can serve this one
 * file at /api/agent-link/connect.mjs.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const AGENTS = ["claude", "agy", "codex", "opencode"];
const CONFIG_FILE = path.join(os.homedir(), ".config", "aideos", "connections.json");
const TASK_TIMEOUT_MS = 30 * 60 * 1000;

// Parses argv into a pairing code and flags.
export function parseArgs(argv) {
  const out = { code: undefined, agent: undefined, url: undefined, model: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--agent") out.agent = argv[++i];
    else if (a === "--url") out.url = argv[++i];
    else if (a === "--model") out.model = argv[++i];
    else if (a === "-h" || a === "--help") out.help = true;
    else if (!a.startsWith("-")) out.code = a;
  }
  return out;
}

// Reads saved connections (url -> { token, agent }).
function readConnections() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error(`Cannot read ${CONFIG_FILE}. Check permissions and JSON before pairing.`);
    return {};
  }
}

// Saves a connection, readable only by this user.
function saveConnection(url, entry) {
  const all = readConnections();
  if (entry) all[url] = entry;
  else delete all[url];
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(all, null, 2), { mode: 0o600 });
}

// Prints a timestamped line.
function log(message) {
  console.log(`[aideos ${new Date().toLocaleTimeString()}] ${message}`);
}

// Indents the agent's own output under a rule so it reads as the agent talking, not the connector.
export function indentAgentOutput(text) {
  return text
    .split("\n")
    .map((line, i, all) => (line === "" && i === all.length - 1 ? "" : `    | ${line}`))
    .join("\n");
}

// Turns transient connection trouble into calm lines: one when it starts, one every 5 minutes if it
// lasts, and one when it clears. Never a line per retry.
export function createReconnectNotes(say, now = Date.now) {
  let since = null;
  let lastNote = 0;
  return {
    failed() {
      if (since === null) {
        since = now();
        lastNote = since;
        say("studio unreachable (it restarts on its own; your link is kept) - reconnecting quietly");
      } else if (now() - lastNote >= 5 * 60_000) {
        lastNote = now();
        say(`still reconnecting (${Math.round((now() - since) / 60_000)} min) - your link is kept`);
      }
    },
    ok() {
      if (since === null) return;
      const secs = Math.round((now() - since) / 1000);
      since = null;
      say(`reconnected after ${secs < 90 ? `${secs}s` : `${Math.round(secs / 60)} min`}`);
    },
  };
}

// Formats a duration in ms as 1m 05s.
export function formatElapsed(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

// Prints the opening banner: who is connected to what, and what this agent may touch.
function banner(url, conn) {
  const rule = "-".repeat(64);
  console.log(`\n${rule}\n  aideos connect - linked to your studio\n${rule}`);
  console.log(`  studio   ${url}`);
  console.log(`  agent    ${conn.agent}${conn.model ? ` (model ${conn.model})` : ""}, running on this machine with your own login`);
  console.log("  access   each task runs in an empty temp folder; the agent gets only the studio's aideos tools,");
  console.log("           no shell and none of your files. You will see every task and tool call below.");
  console.log("  stays    linked until you disconnect in the studio or close the studio tab. Ctrl-C here stops it.");
  console.log(`${rule}\n`);
}

// Waits.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Builds the command that runs one task through the chosen agent, confined to the aideos tools.
// `model` (provider/model) overrides the agent's default model for the run; when omitted the
// agent uses its own configured default. opencode merges OPENCODE_CONFIG over the user's global
// config, so a configured default still applies - but its free-tier default model refuses
// headless `run` use ("can only be used from within OpenCode"), hence the explicit override.
export function agentCommand(agent, prompt, { url, token, scratch, model }) {
  const mcpUrl = `${url}/api/mcp`;
  if (agent === "claude") {
    const config = path.join(scratch, "aideos-mcp.json");
    fs.writeFileSync(config, JSON.stringify({ mcpServers: { aideos: { type: "http", url: mcpUrl, headers: { Authorization: `Bearer ${token}` } } } }), { mode: 0o600 });
    // No built-in tools at all; every aideos tool pre-approved; anything else is refused.
    return { cmd: "claude", args: ["-p", prompt, "--mcp-config", config, "--strict-mcp-config", "--tools", "", "--allowedTools", "mcp__aideos", "--permission-mode", "dontAsk"], env: {} };
  }
  if (agent === "agy") {
    // Antigravity keeps MCP servers in its own config; the connector registered "aideos" at startup.
    return { cmd: "agy", args: ["-p", prompt, "--sandbox", "--dangerously-skip-permissions", ...(model ? ["--model", model] : [])], env: {} };
  }
  if (agent === "codex") {
    return {
      cmd: "codex",
      args: ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-c", `mcp_servers.aideos.url="${mcpUrl}"`, "-c", 'mcp_servers.aideos.bearer_token_env_var="AIDEOS_LINK_TOKEN"', prompt],
      env: { AIDEOS_LINK_TOKEN: token },
    };
  }
  if (agent === "opencode") {
    const config = path.join(scratch, "opencode.json");
    fs.writeFileSync(
      config,
      JSON.stringify({
        mcp: { aideos: { type: "remote", url: mcpUrl, headers: { Authorization: `Bearer ${token}` }, enabled: true } },
        permission: { edit: "deny", bash: "deny", webfetch: "deny" },
      }),
      { mode: 0o600 },
    );
    return { cmd: "opencode", args: ["run", ...(model ? ["--model", model] : []), "--dir", scratch, prompt], env: { OPENCODE_CONFIG: config } };
  }
  throw new Error(`unknown agent "${agent}"`);
}

// Registers the studio's MCP server with Antigravity (its MCP config is global, not per run).
async function registerAgyServer(url, token) {
  await run("agy", ["mcp", "add", "--header", `Authorization: Bearer ${token}`, "aideos", `${url}/api/mcp`], os.tmpdir(), {}, 60_000);
}

// Runs a command, streaming its output, and resolves with its exit code and output tail.
function run(cmd, args, cwd, env, timeoutMs) {
  return new Promise((resolve) => {
    let tail = "";
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    const keep = (chunk) => {
      const s = chunk.toString();
      process.stdout.write(indentAgentOutput(s));
      tail = (tail + s).slice(-1500);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, tail: `${cmd} could not start: ${err.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, tail });
    });
  });
}

// Calls the studio API.
async function api(url, route, { method = "GET", token, body, timeoutMs = 40_000 } = {}) {
  const res = await fetch(`${url}${route}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // A gateway can serve HTML during a restart. Preserve its status for reconnect handling.
    if (res.ok) throw new Error(`Studio returned invalid JSON (HTTP ${res.status})`);
  }
  return { status: res.status, json };
}

// Explains a provider/model refusal in actionable terms, or null when the tail shows no known cause.
// The common case: opencode's default free-tier model refuses headless `run` use, so the user
// must pick a usable model from `opencode models` / `agy models` and re-pair with --model.
export function taskFailureHint(agent, tail, model) {
  if (/free tier|can only be used from within/i.test(tail)) {
    const listCmd = agent === "agy" ? "agy models" : agent === "opencode" ? "opencode models" : null;
    return (
      `the ${agent} default model${model ? ` (${model})` : ""} refused this run: ` +
      `free-tier models only work inside ${agent === "opencode" ? "OpenCode's own client" : "the agent's own client"}. ` +
      `Re-pair with a usable model${listCmd ? ` (see \`${listCmd}\`)` : ""}: ` +
      `run the pairing command again with --model provider/model appended.`
    );
  }
  if (/unauthorized|invalid api key|authentication|no model|model not found/i.test(tail)) {
    return (
      `the ${agent} run looks like a model or credential problem. ` +
      `Check the agent's auth, then re-pair with an explicit usable model by appending --model provider/model to the pairing command.`
    );
  }
  return null;
}

// True for a studio reply that means a restart, redeploy or wake-up, never the end of the link.
function isTransientStatus(status) {
  return status >= 500 || status === 404 || status === 429;
}

// Prints the studio-side tool calls the agent makes during a task, until stopped; returns the stopper.
function followActivity(url, token, notes) {
  let since = 0;
  let stopped = false;
  // Reads one activity reply; a refused link stops the feed and the task loop reports why.
  const usable = (res) => {
    if (stopped) return false;
    if (isTransientStatus(res.status)) {
      notes.failed();
      return false;
    }
    if (res.status >= 400) {
      stopped = true;
      log(`studio stopped sharing agent activity (HTTP ${res.status}); the task keeps running`);
      return false;
    }
    notes.ok();
    return true;
  };
  const tick = async () => {
    while (!stopped) {
      try {
        const res = await api(url, `/api/agent-link/activity?since=${since}`, { token, timeoutMs: 8000 });
        if (usable(res)) {
          for (const a of res.json?.activity ?? []) {
            since = Math.max(since, a.seq);
            if (!/^received task/.test(a.text)) log(`  > ${a.text}`);
          }
        }
      } catch {
        if (!stopped) notes.failed();
      }
      if (!stopped) await sleep(2500);
    }
  };
  const seed = api(url, "/api/agent-link/activity", { token, timeoutMs: 8000 })
    .then((r) => {
      if (usable(r)) for (const a of r.json?.activity ?? []) since = Math.max(since, a.seq);
    })
    .catch(() => {
      if (!stopped) notes.failed();
    });
  void seed.then(tick);
  return () => {
    stopped = true;
  };
}

// Runs one task and reports its outcome to the studio.
async function handleTask(task, conn, url, notes) {
  const started = Date.now();
  log(`task received: ${task.eventType} for film "${task.filmId}" (${task.id})`);
  log("agent is working on it - its output follows");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-task-"));
  const stopActivity = followActivity(url, conn.token, notes);
  const heartbeat = setInterval(() => log(`still working (${formatElapsed(Date.now() - started)})`), 60_000);
  try {
    const { cmd, args, env } = agentCommand(conn.agent, task.prompt, { url, token: conn.token, scratch, model: conn.model });
    const { code, tail } = await run(cmd, args, scratch, env, TASK_TIMEOUT_MS);
    const ok = code === 0;
    const hint = ok ? null : taskFailureHint(conn.agent, tail, conn.model);
    const took = formatElapsed(Date.now() - started);
    if (hint) log(`task failed after ${took} (exit ${code}): ${hint}`);
    else log(ok ? `task finished in ${took} - waiting for the next one` : `task failed after ${took} (exit ${code})`);
    const lines = tail.trim().split("\n").slice(-8);
    if (hint) lines.push(`aideos: ${hint}`);
    try {
      const result = await api(url, "/api/agent-link/result", { method: "POST", token: conn.token, body: { taskId: task.id, ok, summary: lines.join("\n") } });
      if (result.status >= 400) log(`could not report task ${task.id} (HTTP ${result.status})`);
    } catch (error) {
      log(`could not report task ${task.id}: ${error.message}`);
    }
  } finally {
    clearInterval(heartbeat);
    stopActivity();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// Updates or validates a saved connection when reconnecting without a pairing code.
export function updateConnection(conn, args) {
  if (!conn) throw new Error(`no saved connection for ${args.url}; run with the pairing code shown by the Agent button in the studio`);
  if (args.agent && args.agent !== conn.agent) {
    throw new Error(`this URL is paired as ${conn.agent}; to switch agents, pair again with a fresh code from the Agent button in the studio`);
  }
  if (args.model) return { ...conn, model: args.model };
  return conn;
}

// Pairs (when given a code) and then serves tasks until stopped.
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.url) {
    console.log("usage: node aideos-connect.mjs <PAIRING-CODE> --agent claude|agy|codex|opencode [--model provider/model] --url <studio api url>");
    console.log("  --model overrides the agent's default model for every task (e.g. --model anthropic/claude-sonnet-4-5).");
    console.log("  Without it the agent's own default applies; opencode's free-tier default refuses headless runs,");
    console.log("  so pass --model with a usable model (see `opencode models`) when tasks fail with a free-tier error.");
    process.exit(args.help ? 0 : 1);
  }
  const url = args.url.replace(/\/$/, "");
  let conn = readConnections()[url];

  if (args.code) {
    const agent = args.agent ?? "claude";
    if (!AGENTS.includes(agent)) throw new Error(`--agent must be one of ${AGENTS.join(", ")}`);
    const claim = await api(url, "/api/agent-link/claim", { method: "POST", body: { code: args.code, agent, machine: os.hostname() } });
    if (claim.status !== 200) throw new Error(claim.json?.error ?? `pairing failed (HTTP ${claim.status})`);
    conn = { token: claim.json.token, agent, ...(args.model ? { model: args.model } : {}) };
    saveConnection(url, conn);
    log(`paired with ${url} as ${agent}${conn.model ? ` with model ${conn.model}` : ""}`);
    if (claim.json?.replaced) log(`this replaced your ${claim.json.replaced.agentLabel ?? claim.json.replaced.agent} agent (${claim.json.replaced.machine}); its connector will stop`);
  } else {
    const next = updateConnection(conn, { ...args, url });
    if (next !== conn) {
      conn = next;
      saveConnection(url, conn);
      log(`model for ${url} set to ${args.model}`);
    }
  }
  if (conn.model && (conn.agent === "opencode" || conn.agent === "agy")) log(`using model ${conn.model} for ${conn.agent} tasks`);
  else if (conn.model) log(`note: --model has no effect for ${conn.agent}; it applies to opencode and agy runs`);
  if (conn.agent === "agy") await registerAgyServer(url, conn.token);

  banner(url, conn);
  log("waiting for tasks from the studio");
  const notes = createReconnectNotes(log);
  let backoff = 1000;
  for (;;) {
    let res;
    try {
      res = await api(url, "/api/agent-link/next", { token: conn.token });
    } catch {
      notes.failed();
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 15_000);
      continue;
    }
    // A gateway error or timeout (restart, redeploy, free-plan wake-up) is never the end of the link.
    if (isTransientStatus(res.status)) {
      notes.failed();
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 15_000);
      continue;
    }
    notes.ok();
    backoff = 1000;
    if (res.status === 401) {
      saveConnection(url, null);
      const by = res.json?.replacedBy;
      const reason = res.json?.reason;
      let when = "";
      if (by?.at) {
        const t = new Date(by.at);
        if (!Number.isNaN(t.getTime())) when = `, paired ${t.toLocaleString()}`;
      }
      if (by) throw new Error(`this connection was replaced by ${by.agentLabel ?? by.agent} (${by.machine}${when}); that agent now gets the work - to switch back, pair again from the Agent button in the studio`);
      if (reason === "disconnected") throw new Error("you disconnected this agent in the studio. To link again, use the Agent button in the studio.");
      if (reason === "tab-closed") throw new Error("the studio tab was closed, so the link ended. Open the studio and use the Agent button to link again.");
      throw new Error(res.json?.error ?? "the studio no longer recognises this connection; pair again from the Agent button in the studio");
    }
    if (res.status === 200 && res.json?.id) await handleTask(res.json, conn, url, notes);
    else if (res.status !== 204) {
      log(`unexpected reply (HTTP ${res.status}); retrying`);
      await sleep(5000);
    }
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  main().catch((err) => {
    console.error(`aideos connect: ${err.message}`);
    process.exit(1);
  });
}
