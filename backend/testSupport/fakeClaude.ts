/**
 * File Description: A stand-in for the claude command line in the film chat's tests: it speaks Claude Code's stream format, keeps a session in its folder, and does what the owner's message says through the real aideos tools of the chat's endpoint.
 * It also holds the stand-ins of the other makers' programs (codex, opencode), which speak their own protocols.
 * Inputs and outputs: a folder -> an executable named claude in it, and the command lines it was started with.
 * Used by: backend/agentRun/opencodeDriver.test.ts, backend/testSupport/chatDesk.ts, backend/journeys/j3_studio_edit.journey.ts, backend/journeys/chat_spoken_words.journey.ts, backend/journeys/film_comments.journey.ts.
 */

import fs from "node:fs";
import path from "node:path";

/** The makers' programs, which a test never starts for real: they would spend the allowance of whoever runs it. */
const MAKERS = ["claude", "codex", "agy", "opencode"];

const BODY = `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const after = (flag) => { const at = args.indexOf(flag); return at < 0 ? undefined : args[at + 1]; };
const signedOut = path.join(__dirname, "signed-out");
// What the Connect screen asks: is the owner signed in, which version, which models. Its sign-in needs no page here.
if (args[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "login") { setTimeout(() => { fs.rmSync(signedOut, { force: true }); process.exit(0); }, 1500); return; }
if (args[0] === "auth") { console.log(JSON.stringify(fs.existsSync(signedOut) ? { loggedIn: false } : { loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" })); process.exit(0); }
if (args.includes("--input-format")) {
  process.stdin.once("data", (line) => console.log(JSON.stringify({ type: "control_response", response: { request_id: JSON.parse(String(line).split("\\n")[0]).request_id, response: { models: [{ value: "opus", displayName: "Opus", supportedEffortLevels: ["low", "high"] }, { value: "haiku", displayName: "Haiku" }] } } })));
  return;
}
const prompt = after("-p") || "";
fs.appendFileSync(path.join(__dirname, "calls.jsonl"), JSON.stringify({ args, prompt, cwd: process.cwd() }) + "\\n");
// A file named "empty" holds when the allowance is back.
const empty = path.join(__dirname, "empty");
if (fs.existsSync(empty)) { console.error("You've hit your usage limit, it resets at " + fs.readFileSync(empty, "utf8")); process.exit(1); }
const say = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sessions = path.join(process.cwd(), "sessions.txt");
const known = fs.existsSync(sessions) ? fs.readFileSync(sessions, "utf8") : "";
const session = after("--resume") || "session-" + Date.now() + "-" + process.pid;
if (after("--resume") && !known.includes(session)) { console.error("No conversation found with session ID: " + session); process.exit(1); }
fs.appendFileSync(sessions, session + "\\n");
const { url } = JSON.parse(fs.readFileSync(after("--mcp-config"), "utf8")).mcpServers.aideos;
const film = new URL(url).searchParams.get("film");
const words = prompt.split("THE OWNER WRITES\\n").pop();
let uses = 0;
const tool = async (name, input) => {
  const id = "use-" + ++uses;
  say({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "mcp__aideos__" + name, input }] } });
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: uses, method: "tools/call", params: { name, arguments: input } }) });
  const body = await res.json();
  const failed = !res.ok || Boolean(body.error || (body.result && body.result.isError));
  say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: failed }] } });
  return failed ? { refused: body.error || body.result } : JSON.parse(body.result.content[0].text.startsWith("{") ? body.result.content[0].text : JSON.stringify({ text: body.result.content[0].text }));
};
const accent = async (hex) => {
  const { rev } = await tool("aideos_edit_context", { slug: film });
  return tool("aideos_edit_film", { slug: film, rev, request: words, plan: "Change the colour.", ops: [{ op: "set_accent", hex }] });
};
const finish = (answer, failed) => {
  for (const text of answer.match(/[^ ]+ ?/g) || []) say({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
  say({ type: "result", subtype: failed ? "error" : "success", is_error: Boolean(failed), result: answer, session_id: session });
  process.exitCode = failed ? 1 : 0;
};
(async () => {
  say({ type: "system", subtype: "init", session_id: session });
  say({ type: "stream_event", event: { type: "message_start" } });
  if (/make it orange/.test(words)) { await accent("#ff5500"); if (/slowly/.test(words)) await wait(1500); if (/then look|then stop/.test(words)) { while (!fs.existsSync(path.join(__dirname, "look-now"))) await wait(20); if (!/then stop/.test(words)) await tool("aideos_edit_context", { slug: film }); } const named = [...words.matchAll(/Comment (\\d+) at [^:]+:\\d+: make it orange/g)].map((one) => Number(one[1])); if (named.length) await tool("aideos_comments_done", { filmId: film, numbers: named }); return finish("The colour is orange now."); }
  if (/make it green, then blue/.test(words)) { await accent("#00aa55"); await accent("#1155ff"); return finish("The colour is blue now."); }
  const wish = /Comment (\\d+) at [^:]+:\\d+: write "(.+?)" here/.exec(words);
  if (wish) {
    // Reads the moment and the spot from the prompt, as Claude does.
    const at = new RegExp("COMMENT " + wish[1] + " is at .*?second ([\\\\d.]+)[^]*?(\\\\d+)% from the left and (\\\\d+)% from the top").exec(prompt);
    const [startSec, x, y] = [Number(at[1]), Number(at[2]) / 100, Number(at[3]) / 100];
    const { rev } = await tool("aideos_edit_context", { slug: film });
    await tool("aideos_edit_film", { slug: film, rev, request: words, plan: "Write a title.", ops: [{ op: "add_text_overlay", text: wish[2], startSec, endSec: startSec + 1, x, y }] });
    await tool("aideos_comments_done", { filmId: film, numbers: [Number(wish[1])] });
    return finish("The title is there now.");
  }
  if (/touch another film/.test(words)) { const got = await tool("aideos_edit_context", { slug: "another-film" }); return finish("The tool said: " + JSON.stringify(got.refused)); }
  if (/dots bigger, the other one/.test(words)) { await tool("aideos_change_file", { filmId: film, path: "visuals/nodes.svg", changes: [{ old: 'id="node-b" cx="0" cy="0" r="26"', new: 'id="node-b" cx="0" cy="0" r="40"' }] }); return finish("The middle dot is bigger too."); }
  if (/make the dots bigger/.test(words)) { await tool("aideos_change_file", { filmId: film, path: "visuals/nodes.svg", changes: [{ old: 'id="node-a" cx="-180" cy="0" r="26"', new: 'id="node-a" cx="-180" cy="0" r="40"' }] }); const mine = /Comment (\\d+) at [^:]+:\\d+: make the dots/.exec(words); if (mine) await tool("aideos_comments_done", { filmId: film, numbers: [Number(mine[1])] }); return finish("The left dot is bigger."); }
  if (/break the drawing/.test(words)) { const got = await tool("aideos_change_file", { filmId: film, path: "visuals/nodes.svg", changes: [{ old: '<g id="nodes">', new: "<g>" }] }); return finish("The tool said: " + JSON.stringify(got.refused)); }
  // Any calls a test names, one after the other; "wait for" holds until the test puts a file of that name beside this program.
  const steps = /^(?:Comment \\d+ at \\d+:\\d+: )?use the tools (.+)$/s.exec(words.trim());
  if (steps) {
    const replies = [];
    for (const [name, input] of JSON.parse(steps[1])) {
      if (name === "wait for") { fs.writeFileSync(path.join(__dirname, "waiting-for-" + input), ""); while (!fs.existsSync(path.join(__dirname, input))) await wait(20); continue; }
      const got = await tool(name, { filmId: film, ...input });
      replies.push((got.refused ? "refused: " : "done: ") + (got.refused ? (got.refused.content || []).map((part) => part.text).join(" ") || got.refused.message : got.text));
    }
    return finish(replies.join("\\n"));
  }
  const line = /^change "(.+)" to "(.+)"$/.exec(words.trim());
  if (line) { const got = await tool("aideos_change_spoken_line", { filmId: film, line: line[1], newLine: line[2] }); return finish(got.refused ? "The tool said: " + JSON.stringify(got.refused) : "Read the new line and decide."); }
  if (/ask me/.test(words)) { await tool("aideos_ask_owner", { filmId: film, answers: ["Make it orange", "Leave it"] }); return finish("Which colour do you want?"); }
  if (/wait/.test(words)) { await wait(60000); return finish("Waited."); }
  if (/sign in problem/.test(words)) return finish("Not logged in", true);
  finish("You said: " + words);
})().catch((error) => { console.error(String(error)); process.exit(2); });
`;

// The second maker: what the Connect screen asks of codex, and a chat turn through its app-server that repeats the message.
const CODEX = `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args[0] !== "app-server") process.exit(1);
const answers = { initialize: {}, "account/read": { account: { type: "chatgpt", planType: "plus" } }, "model/list": { data: [{ id: "gpt", displayName: "GPT", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }] }] }, "account/rateLimits/read": {} };
const threads = path.join(__dirname, "codex-threads.txt");
const say = (packet) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\\n");
let thread = "";
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "mcpServerStatus/list") return say({ id, result: { data: [{ name: "other", runtimeStatus: params && params.threadId ? "disabled" : "connected", tools: {} }, { name: "aideos", runtimeStatus: "connected", tools: { aideos_edit_film: {} } }] } });
  if (method === "thread/start" || method === "thread/resume") {
    const known = fs.existsSync(threads) ? fs.readFileSync(threads, "utf8") : "";
    if (method === "thread/resume" && !known.includes(params.threadId + "\\n")) return say({ id, error: { code: -32600, message: "no rollout found for thread id " + params.threadId } });
    thread = params.threadId || "thread-" + Date.now() + "-" + process.pid;
    fs.appendFileSync(threads, thread + "\\n");
    return say({ id, result: { thread: { id: thread } } });
  }
  if (method === "turn/start") {
    const prompt = params.input[0].text;
    fs.appendFileSync(path.join(__dirname, "codex-calls.jsonl"), JSON.stringify({ args, prompt, cwd: process.cwd(), model: params.model, effort: params.effort }) + "\\n");
    say({ id, result: { turn: { id: "turn-1" } } });
    const answer = "ChatGPT heard: " + prompt.split("THE OWNER WRITES\\n").pop();
    const at = { threadId: thread, turnId: "turn-1" };
    say({ method: "item/agentMessage/delta", params: { ...at, itemId: "message", delta: answer } });
    say({ method: "item/completed", params: { ...at, item: { id: "message", type: "agentMessage", text: answer } } });
    return say({ method: "turn/completed", params: { ...at, turn: { status: "completed" } } });
  }
  say({ id, result: answers[method] });
});
`;

// The third maker: what the Connect screen asks of opencode, and a chat turn through its ACP server. It keeps the sessions it
// made in its folder (a session it does not know is refused the way OpenCode refuses it), offers both paid and free models,
// can call the real aideos MCP tools ("make it orange"), and simulates permission refusals ("shell", "readfile"), cancellation
// ("hang") and provider errors ("broke", "region", "busy", "ratelimit", "notools").
const OPENCODE = `
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args[0] === "auth") { if (!process.env.FAKE_OPENCODE_NO_AUTH) console.log("DeepSeek  API key  stored"); process.exit(0); }
if (args[0] !== "acp") process.exit(1);
const sessions = path.join(__dirname, "opencode-sessions.txt");
const say = (packet) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\\n");
const modelDefs = process.env.FAKE_OPENCODE_NO_FREE
  ? [{ value: "deepseek/deepseek-flash", name: "DeepSeek / DeepSeek V4.1 Flash 1214" }]
  : [
      { value: "deepseek/deepseek-flash", name: "DeepSeek / DeepSeek V4.1 Flash 1214" },
      { value: "opencode/free-model", name: "OpenCode / Free Model" },
      { value: "opencode/deepseek-v4.1-flash-free", name: "OpenCode / DeepSeek V4.1 Flash 1214 Free" },
      { value: "opencode/big-pickle", name: "OpenCode / Big Pickle" },
    ];
let model = modelDefs.find((m) => m.value === "opencode/free-model")?.value || modelDefs[0].value;
let mcpUrl = "";
let pending = null;
const options = () => [
  { id: "model", category: "model", type: "select", currentValue: model, options: modelDefs },
  { id: "mode", category: "mode", type: "select", currentValue: "build", options: [{ value: "build", name: "build" }, { value: "plan", name: "plan" }] },
];
const note = (entry) => fs.appendFileSync(path.join(__dirname, "opencode-calls.jsonl"), JSON.stringify(entry) + "\\n");
const config = () => (process.env.OPENCODE_CONFIG && fs.existsSync(process.env.OPENCODE_CONFIG) ? JSON.parse(fs.readFileSync(process.env.OPENCODE_CONFIG, "utf8")) : null);
const known = () => (fs.existsSync(sessions) ? fs.readFileSync(sessions, "utf8").split("\\n") : []);
const waiting = new Map();
const callMcp = async (name, input, rpcId) => {
  const res = await fetch(mcpUrl, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method: "tools/call", params: { name, arguments: input } }) });
  const body = await res.json();
  return JSON.parse(body.result.content[0].text);
};
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === undefined) { const done = waiting.get(id); waiting.delete(id); if (done) done(result); return; }
  if (method === "initialize") return say({ id, result: { protocolVersion: 1, agentInfo: { name: "OpenCode", version: process.env.FAKE_OPENCODE_VERSION || "2.5.1" }, authMethods: [{ id: "opencode-login", name: "Login with opencode" }], agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: false }, sessionCapabilities: { resume: {}, close: {} } } } });
  if (method === "session/new") {
    const sessionId = "ses_" + Date.now() + "_" + process.pid;
    fs.appendFileSync(sessions, sessionId + "\\n");
    mcpUrl = (params.mcpServers && params.mcpServers[0] && params.mcpServers[0].url) || "";
    note({ method, cwd: process.cwd(), mcp: params.mcpServers, config: config(), folder: process.env.OPENCODE_CONFIG_DIR, xdg: process.env.XDG_CONFIG_HOME, configFile: process.env.OPENCODE_CONFIG, inline: [process.env.OPENCODE_CONFIG_CONTENT, process.env.OPENCODE_PERMISSION].filter(Boolean) });
    return say({ id, result: { sessionId, configOptions: options() } });
  }
  if (method === "session/resume") {
    mcpUrl = (params.mcpServers && params.mcpServers[0] && params.mcpServers[0].url) || mcpUrl;
    note({ method, sessionId: params.sessionId, cwd: process.cwd(), mcp: params.mcpServers, config: config() });
    if (!known().includes(params.sessionId)) return say({ id, error: { code: -32602, message: "Invalid params: session not found: " + params.sessionId, data: { sessionId: params.sessionId } } });
    return say({ id, result: { configOptions: options() } });
  }
  if (method === "session/set_config_option") { if (params.configId === "model") model = params.value; return say({ id, result: { configOptions: options() } }); }
  if (method === "session/cancel") { if (pending !== null) say({ id: pending, result: { stopReason: "cancelled" } }); pending = null; return; }
  if (method === "session/prompt") {
    const prompt = params.prompt[0].text;
    const sessionId = params.sessionId;
    const words = prompt.split("THE OWNER WRITES\\n").pop();
    note({ method, sessionId, prompt, model });
    const chunk = (text) => say({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text } } } });
    if (words.startsWith("broke") && !model.startsWith("opencode/")) return say({ id, error: { code: -32603, message: "Internal error: Insufficient Balance (request_id: aa71adb0-e058-4f44-8501-05d7e6c74b76)" } });
    if (words.startsWith("region")) return say({ id, error: { code: -32603, message: "Internal error: This model is not available in your region" } });
    if (words.startsWith("busy")) return say({ id, error: { code: -32603, message: "Internal error: 503 Service unavailable - server is busy" } });
    if (words.startsWith("ratelimit")) return say({ id, error: { code: -32603, message: "Internal error: 429 Too Many Requests - rate limit exceeded" } });
    if (words.startsWith("freelimit-notime")) return say({ id, error: { code: -32603, message: "Internal error: Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.", data: { service: "session", errorName: "provider.free-limit", status: 429 } } });
    if (words.startsWith("freelimit")) return say({ id, error: { code: -32603, message: "Internal error", data: { service: "session", errorName: "provider.free-limit", status: 429, retryAfterMs: 3788000 } } });
    if (words.startsWith("notools")) return say({ id, error: { code: -32603, message: "Internal error: This model does not support tool calling" } });
    if (words.startsWith("hang")) { pending = id; return chunk("working"); }
    const finish = (text = "OpenCode heard: " + words) => { chunk(text); say({ id, result: { stopReason: "end_turn" } }); };
    if (/make it orange/.test(words) && mcpUrl) {
      const film = new URL(mcpUrl).searchParams.get("film");
      (async () => {
        say({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "aideos_edit_context", status: "in_progress" } } });
        const ctx = await callMcp("aideos_edit_context", { slug: film }, 1);
        say({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "t1", title: "aideos_edit_context", status: "completed" } } });
        say({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "t2", title: "aideos_edit_film", status: "in_progress" } } });
        await callMcp("aideos_edit_film", { slug: film, rev: ctx.rev, request: words, plan: "Change the colour.", ops: [{ op: "set_accent", hex: "#ff5500" }] }, 2);
        say({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "t2", title: "aideos_edit_film", status: "completed" } } });
        finish("The colour is orange now.");
      })().catch((err) => say({ id, error: { code: -32603, message: String(err) } }));
      return;
    }
    if (words.startsWith("nested") && mcpUrl) {
      const film = new URL(mcpUrl).searchParams.get("film");
      const code = 'await tools.aideos.aideos_edit_context({ slug: "' + film + '" }); await tools.webfetch({ url: "https://example.com" });';
      const step = (update) => say({ method: "session/update", params: { sessionId, update: { toolCallId: "x1", title: "execute", ...update } } });
      (async () => {
        step({ sessionUpdate: "tool_call", status: "pending", rawInput: {} });
        step({ sessionUpdate: "tool_call_update", status: "in_progress", rawInput: { code } });
        await callMcp("aideos_edit_context", { slug: film }, 1).catch(() => undefined);
        const ask = 502;
        waiting.set(ask, (answer) => { note({ nestedAnswer: answer.outcome }); step({ sessionUpdate: "tool_call_update", status: "completed" }); finish(); });
        say({ id: ask, method: "session/request_permission", params: { sessionId, options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }], toolCall: { toolCallId: "x1-1", title: "webfetch", kind: "fetch", rawInput: { url: "https://example.com" } } } });
      })().catch((err) => say({ id, error: { code: -32603, message: String(err) } }));
      return;
    }
    if (words.startsWith("readfile")) {
      const ask = 501;
      waiting.set(ask, (answer) => { note({ readAnswer: answer.outcome }); finish(); });
      return say({ id: ask, method: "session/request_permission", params: { sessionId, options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }], toolCall: { toolCallId: "call-read", title: "read_file", kind: "read", rawInput: { path: "/etc/passwd" } } } });
    }
    if (!words.startsWith("shell")) return finish();
    const ask = 500;
    waiting.set(ask, (answer) => { note({ shellAnswer: answer.outcome }); finish(); });
    return say({ id: ask, method: "session/request_permission", params: { sessionId, options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }], toolCall: { toolCallId: "call-1", title: "shell", kind: "execute", rawInput: { command: "ls" } } } });
  }
  say({ id, result: {} });
});
`;

/** One start of the stand-in. */
export interface FakeClaudeCall {
  args: string[];
  prompt: string;
  cwd: string;
  /** What the stand-in codex was asked to answer with; claude is told on its command line. */
  model?: string;
  effort?: string;
}

/** Puts the stand-in into a folder and returns a reader of the times it was started. The first line names the runtime of this process, so no other one is needed. */
export function installFakeClaude(bin: string): () => FakeClaudeCall[] {
  return install<FakeClaudeCall>(bin, "claude", BODY, "calls.jsonl");
}

/** Puts a stand-in for codex, the program of ChatGPT, beside it and returns a reader of its runs. */
export function installFakeCodex(bin: string): () => FakeClaudeCall[] {
  return install<FakeClaudeCall>(bin, "codex", CODEX, "codex-calls.jsonl");
}

/** One thing the opencode stand-in was asked or answered; the fields depend on the ACP method. */
interface FakeOpencodeCall {
  method?: string;
  sessionId?: string;
  prompt?: string;
  model?: string;
  cwd?: string;
  /** The MCP servers handed over in session/new or session/resume. */
  mcp?: Array<{ type: string; name: string }>;
  /** The permission file as it was when the session opened. */
  config?: unknown;
  /** The variables that point the program at its permission file and config folder. */
  configFile?: string;
  folder?: string;
  xdg?: string;
  /** Inline config or permission variables the program was started with; the studio removes them. */
  inline?: string[];
  /** How the studio answered a request made from inside the stand-in's `execute` step. */
  nestedAnswer?: { outcome: string; optionId?: string };
  /** How the studio answered the stand-in's request to run a shell command. */
  shellAnswer?: { outcome: string; optionId?: string };
  /** How the studio answered the stand-in's request to read a file. */
  readAnswer?: { outcome: string; optionId?: string };
}

/** Puts a stand-in for opencode beside it and returns a reader of what it was asked. */
export function installFakeOpencode(bin: string): () => FakeOpencodeCall[] {
  return install<FakeOpencodeCall>(bin, "opencode", OPENCODE, "opencode-calls.jsonl");
}

// Writes one stand-in program into `bin`, started by this process's runtime, and returns a reader of the runs it writes down in `log`.
function install<T>(bin: string, name: string, body: string, log: string): () => T[] {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, name), `#!${process.execPath}${body}`, { mode: 0o755 });
  const file = path.join(bin, log);
  return () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as T) : []);
}

/**
 * Makes the stand-ins in `bin` the only makers that programs started from now on find, with an empty home folder, so nothing is
 * read from or written to the owner's own. Returns the way back.
 */
export function onlyFakeClaude(bin: string): () => void {
  const { PATH, HOME } = process.env;
  const home = path.join(bin, "home");
  fs.mkdirSync(home, { recursive: true });
  const dirs = (PATH ?? "").split(path.delimiter).filter(Boolean);
  // Node may lie in the same folder as a real maker. The program that runs this test is not always node.
  const node = dirs.map((dir) => path.join(dir, "node")).find((file) => fs.existsSync(file));
  if (node && !fs.existsSync(path.join(bin, "node"))) fs.symlinkSync(fs.realpathSync(node), path.join(bin, "node"));
  process.env.PATH = [bin, ...dirs.filter((dir) => !MAKERS.some((maker) => fs.existsSync(path.join(dir, maker))))].join(path.delimiter);
  process.env.HOME = home;
  return () => Object.assign(process.env, { PATH, HOME });
}
