/**
 * File Description: The ACP driver. It runs one studio task on an agent that speaks the Agent Client Protocol over stdio
 * (Antigravity and OpenCode), through the official @agentclientprotocol/sdk client and one row of the launch table. A fresh agent
 * process per task starts in an empty scratch folder and confined by the agent's own sandbox; the client advertises no file
 * access and no terminal, hands the studio's aideos MCP endpoint over in `session/new` (never in the agent's global config),
 * streams the agent's updates as run events, answers every permission request through the approval policy, and stops the run
 * with a protocol cancel first and the process group second. The studio only asks the agent to load the owner's stored sign-in
 * (ACP `authenticate` with the launch row's method, when the agent advertises it, on Linux only, with no display or browser
 * variables in its environment so the call cannot open a sign-in page); it never drives a login, never changes an
 * account and never turns on an "approve everything" mode: a signed-out agent ends the run with the one command to sign in.
 * A launch row may also name a permission file the driver writes for the run, a chat message may continue the agent's own
 * session (`session/resume`, nothing replayed; a session the agent lost is reported so the chat starts anew), and a model the
 * agent runs only inside its own app is refused before anything is asked of it (OpenCode).
 * Inputs and outputs: a prompt, scratch folder, studio MCP url, environment and abort signal -> run events and one outcome.
 * Used by: backend/agentRun/runner.ts, backend/agentRun/agentRun.test.ts.
 */

import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import type { McpServer, NewSessionResponse, SessionNotification } from "@agentclientprotocol/sdk";
import { decidePermission } from "./acpPolicy";
import { agentEnvironment, RUN_AGENT_LABEL } from "./agents";
import { CONNECTION_LABEL } from "./connectionTypes";
import type { AgentDriver, DriverRunOptions, RunEvent, RunOutcome, RunStop } from "./driver";
import { writeLaunchConfig } from "./launchConfig";
import { acpLaunchFor, isOlderThan, type AcpLaunch } from "./launchTable";
import { signalGroup, signalTree, tail, trackAgentStop } from "./processGroup";

const STDERR_KEEP = 4096;
const OUTPUT_KEEP = 4000;
const VERSION_TIMEOUT_MS = 10 * 1000;
/** The JSON-RPC code an ACP agent answers with when it needs the owner to sign in. */
const AUTH_REQUIRED_CODE = -32000;
/** The JSON-RPC code of a request the agent cannot take as asked; OpenCode answers a session it does not have with it. */
const INVALID_PARAMS_CODE = -32602;
const SESSION_GONE_PATTERN = /session not found/i;
/** An agent also reports a missing sign-in as an internal error whose message says no browser is available to sign in. */
const NO_BROWSER_PATTERN = /no browser is available/i;
/**
 * Variables a program reads to find a display or a browser. They are removed from an ACP agent's environment so `authenticate`
 * can only load a stored sign-in: a signed-out agy 1.5.30 opened a Google sign-in page and waited on it when DISPLAY was set,
 * and failed `authenticate` at once without it, while a signed-in one still loaded its sign-in from the keyring.
 */
const BROWSER_ENV = ["DISPLAY", "WAYLAND_DISPLAY", "BROWSER"];
/**
 * True where removing those variables is known to stop the browser (Linux). macOS and Windows open a browser without them, so
 * the driver sends `authenticate` only here; elsewhere a signed-in agy loads its stored sign-in during `session/new` anyway and a
 * signed-out one answers it with -32000, which ends the run with the sign-in hint.
 */
const AUTHENTICATE_WITHOUT_BROWSER = process.platform === "linux";

// Flattens a config option's choices, which an agent may group, into plain values.
function configValues(option: { options?: unknown }): string[] {
  const out: string[] = [];
  for (const entry of Array.isArray(option.options) ? option.options : []) {
    const item = entry as { value?: unknown; options?: unknown };
    if (typeof item.value === "string") out.push(item.value);
    else out.push(...configValues(item));
  }
  return out;
}

// True when a request failure means the agent is signed out.
function isSignInError(error: unknown): boolean {
  const failure = error as { code?: unknown; message?: unknown };
  if (failure?.code === AUTH_REQUIRED_CODE) return true;
  return typeof failure?.message === "string" && NO_BROWSER_PATTERN.test(failure.message);
}

// The agent's environment for an ACP run: the per-agent clean-up plus no way to find a display or a browser, and the launch row's permission file.
function acpEnvironment(options: DriverRunOptions, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const clean = Object.entries(agentEnvironment(options.agent, options.env)).filter(([name]) => !BROWSER_ENV.includes(name.toUpperCase()));
  return { ...Object.fromEntries(clean), ...extra };
}

// True when a failed session request says the agent no longer has that session.
function isSessionGone(error: unknown): boolean {
  const failure = error as { code?: unknown; message?: unknown };
  return failure?.code === INVALID_PARAMS_CODE && typeof failure.message === "string" && SESSION_GONE_PATTERN.test(failure.message);
}

// Reads the dotted version the agent program prints for `--version`, or "" when it cannot be read.
function programVersion(command: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    execFile(command, ["--version"], { env, signal, timeout: VERSION_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      resolve(error ? "" : (/\d+(?:\.\d+)+/.exec(String(stdout))?.[0] ?? ""));
    });
  });
}

// The aideos MCP entry handed over in session/new, or null when the agent cannot take an HTTP entry.
function mcpEntry(launch: AcpLaunch, mcpUrl: string, httpAdvertised: boolean): McpServer | null {
  if (!httpAdvertised && !launch.acceptsHttpMcpUnadvertised) return null;
  return { type: "http", name: "aideos", url: mcpUrl, headers: [] };
}

// A new-session reply as agents send it: the stable fields plus the model list some agents add (Antigravity does).
type SessionWithModels = NewSessionResponse & { models?: { availableModels?: Array<{ modelId?: string }> } | null };

// Applies the owner's saved model when the session offers it, returning a note (if any) and the latest configOptions.
async function applyModel(
  ctx: acp.ClientContext,
  session: SessionWithModels,
  model: string,
): Promise<{ note: string | null; configOptions: SessionWithModels["configOptions"] }> {
  const offered = session.models?.availableModels?.some((entry) => entry.modelId === model) ?? false;
  const option = (session.configOptions ?? []).find((entry) => entry.category === "model" && entry.type === "select" && configValues(entry).includes(model));
  try {
    if (offered) {
      const res = (await ctx.request("session/set_model", { sessionId: session.sessionId, modelId: model })) as { configOptions?: SessionWithModels["configOptions"] } | undefined;
      return { note: null, configOptions: res?.configOptions ?? session.configOptions };
    }
    if (option) {
      const res = (await ctx.request("session/set_config_option", { sessionId: session.sessionId, configId: option.id, value: model })) as { configOptions?: SessionWithModels["configOptions"] } | undefined;
      return { note: null, configOptions: res?.configOptions ?? session.configOptions };
    }
    return { note: `the model ${model} is not offered by this agent; its own default was used`, configOptions: session.configOptions };
  } catch (error) {
    return { note: `the model ${model} could not be set (${error instanceof Error ? error.message : String(error)}); the agent's own default was used`, configOptions: session.configOptions };
  }
}

// The maker's own out-of-allowance line when the last message of the turn is (or ends with) one, or null. Only its sign and sentence at the start of the line count; an answer that merely talks about quotas does not.
function quotaNoticeIn(launch: AcpLaunch, text: string): string | null {
  const last = text.trim().split("\n").pop()?.trim() ?? "";
  return launch.quotaNotice?.test(last) ? last : null;
}

// True when the agent says it can continue a session it kept (`session/resume`).
function resumeAdvertised(capabilities: unknown): boolean {
  const sessions = (capabilities as { sessionCapabilities?: { resume?: unknown } } | null | undefined)?.sessionCapabilities;
  return Boolean(sessions?.resume);
}

// The model the session will answer with, from its config options, or "" when it names none.
function currentModel(configOptions: SessionWithModels["configOptions"]): string {
  const option = (configOptions ?? []).find((entry) => entry.category === "model" && entry.type === "select");
  return typeof option?.currentValue === "string" ? option.currentValue : "";
}

// Applies the owner's saved thinking level via ACP `session/set_config_option` (`thought_level`), using the latest configOptions.
async function applyEffort(
  ctx: acp.ClientContext,
  sessionId: string,
  configOptions: SessionWithModels["configOptions"],
  effort: string,
): Promise<string | null> {
  const option = (configOptions ?? []).find((entry) => entry.category === "thought_level" && entry.type === "select" && configValues(entry).includes(effort));
  if (!option) return `the thinking level ${effort} is not offered by this agent; its own default was used`;
  try {
    await ctx.request("session/set_config_option", { sessionId, configId: option.id, value: effort });
  } catch (error) {
    return `the thinking level ${effort} could not be set (${error instanceof Error ? error.message : String(error)}); the agent's own default was used`;
  }
  return null;
}

/** What an agent is told after a refused shell command, and how often in one run. */
const SHELL_REFUSED = "Your shell is not available, so that command did not run. Use only the aideos tools. Go on with the task until it is done, and answer in words.";
const MAX_REFUSALS_EXPLAINED = 3;

/** Runs the task over ACP and reports what the agent did. */
export const acpDriver: AgentDriver = {
  // Starts the agent's ACP server, runs one prompt in one session and always ends with the agent process group stopped.
  async run(options: DriverRunOptions, onEvent: (event: RunEvent) => void, signal: AbortSignal): Promise<RunOutcome> {
    const launch = acpLaunchFor(options.agent);
    const label = RUN_AGENT_LABEL[options.agent];
    if (!launch) return { ok: false, stop: "error", exitCode: null, output: `${label} has no ACP launch row` };
    if (signal.aborted) return { ok: false, stop: "cancelled", exitCode: null, output: "" };

    // Keep one --gemini-dir per conversation (beside the chat folder) so sessions survive; use a disposable temp dir for one-off tasks.
    const persistentGemini = Boolean(launch.isolatedGeminiDir && options.conversation);
    const geminiDir = launch.isolatedGeminiDir
      ? persistentGemini
        ? path.join(options.scratch, ".aideos-gemini")
        : fs.mkdtempSync(path.join(os.tmpdir(), "aideos-agy-gemini-"))
      : null;
    if (geminiDir && persistentGemini) fs.mkdirSync(geminiDir, { recursive: true, mode: 0o700 });
    options.onWorkDir?.(geminiDir ?? options.scratch);
    const args = geminiDir ? [...launch.args, "--gemini-dir", geminiDir] : [...launch.args];
    // The row's permission file lives in a folder of its own, away from the agent's working folder, and goes with the run.
    const configDir = launch.config ? fs.mkdtempSync(path.join(os.tmpdir(), "aideos-acp-config-")) : null;
    const environment = acpEnvironment(options, configDir ? writeLaunchConfig(launch, configDir) : {});
    const removeTemp = (): void => {
      if (geminiDir && !persistentGemini) fs.rmSync(geminiDir, { recursive: true, force: true });
      if (configDir) fs.rmSync(configDir, { recursive: true, force: true });
    };
    let child: ChildProcess;
    try {
      child = spawn(launch.command, args, {
        cwd: options.scratch,
        detached: process.platform !== "win32",
        env: environment,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      removeTemp();
      return { ok: false, stop: "error", exitCode: null, output: `${launch.command} could not start: ${error instanceof Error ? error.message : String(error)}` };
    }

    let stderr = "";
    let spawnError = "";
    let exitCode: number | null = null;
    let closed = false;
    let endReason: "cancelled" | "timeout" | null = null;
    let sessionId: string | null = null;
    let promptInFlight = false;
    let sawRefusal = false;
    // True while nothing was said or tried after the last refusal.
    let stoppedAtRefusal = false;
    let forced = false;
    let message = { id: "", text: "" };
    const timers: { overall?: ReturnType<typeof setTimeout>; idle?: ReturnType<typeof setTimeout>; cancelWait?: ReturnType<typeof setTimeout>; escalation?: ReturnType<typeof setTimeout> } = {};
    const toolTitles = new Map<string, string>();
    let ctxRef: acp.ClientContext | null = null;

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = tail(stderr + chunk.toString("utf8"), STDERR_KEEP);
    });
    const exited = new Promise<void>((resolve) => {
      child.once("error", (error) => {
        spawnError = `${launch.command} could not start: ${error.message}`;
        if (!child.pid) {
          closed = true;
          resolve();
        }
      });
      child.once("close", (code) => {
        exitCode = code;
        closed = true;
        resolve();
      });
    });

    // Kills the whole agent tree, SIGTERM first and SIGKILL after the grace period, and releases its pipes.
    const hardStop = (): void => {
      if (closed && !signalGroup(child.pid, 0)) return;
      signalTree(child, "SIGTERM");
      timers.escalation ??= setTimeout(forceStop, options.killGraceMs);
    };
    // Kills surviving descendants at once and releases their pipes so they cannot hold the studio open.
    const forceStop = (): void => {
      if (forced) return;
      forced = true;
      clearTimeout(timers.escalation);
      signalTree(child, "SIGKILL");
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    // Asks the agent to stop its prompt, then stops the process group when it does not end by itself in time.
    const requestStop = (reason: "cancelled" | "timeout"): void => {
      if (endReason) return;
      endReason = reason;
      if (sessionId && promptInFlight && ctxRef) {
        void ctxRef.notify("session/cancel", { sessionId }).catch(() => undefined);
        timers.cancelWait = setTimeout(hardStop, options.cancelWaitMs);
      } else {
        hardStop();
      }
    };
    // Restarts the silence clock: an agent that says nothing for too long is treated as dead.
    const touch = (): void => {
      clearTimeout(timers.idle);
      timers.idle = setTimeout(() => requestStop("timeout"), options.idleTimeoutMs);
    };
    // The host may exit on the same signal, so the grace timers cannot run during a studio shutdown.
    const untrack = trackAgentStop(() => {
      endReason ??= "cancelled";
      hardStop();
      forceStop();
    });
    timers.overall = setTimeout(() => requestStop("timeout"), options.timeoutMs);
    const onAbort = (): void => requestStop("cancelled");
    signal.addEventListener("abort", onAbort, { once: true });
    touch();

    // Turns one agent update into a run event and keeps the agent's last message for the summary.
    const handleUpdate = ({ update }: SessionNotification): void => {
      touch();
      switch (update.sessionUpdate) {
        case "agent_message_chunk": {
          if (update.content.type !== "text") return;
          const id = update.messageId ?? message.id;
          message = id === message.id ? { id, text: tail(message.text + update.content.text, OUTPUT_KEEP) } : { id, text: update.content.text };
          if (update.content.text.trim()) stoppedAtRefusal = false;
          onEvent({ type: "text", text: update.content.text });
          return;
        }
        case "tool_call":
        case "tool_call_update": {
          const title = update.title ?? toolTitles.get(update.toolCallId) ?? update.name ?? "a tool";
          if (!toolTitles.has(update.toolCallId)) stoppedAtRefusal = false;
          toolTitles.set(update.toolCallId, title);
          onEvent({ type: "tool", id: update.toolCallId, title, status: update.status ?? "pending" });
          return;
        }
        default:
          return;
      }
    };

    const stream = acp.ndJsonStream(Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>);
    const app = acp
      .client({ name: "aideos" })
      .onNotification("session/update", ({ params }) => handleUpdate(params))
      .onRequest("session/request_permission", ({ params }) => {
        touch();
        const decision = decidePermission(params, launch.aideosServerName);
        if (!decision.allowed) {
          sawRefusal = true;
          stoppedAtRefusal = true;
          // What the agent still reports about the refused call itself is no new try.
          if (!toolTitles.has(params.toolCall.toolCallId)) toolTitles.set(params.toolCall.toolCallId, decision.title);
          onEvent({ type: "blocked", title: decision.title });
        }
        return decision.response;
      });

    let outcome: RunOutcome;
    try {
      outcome = await app.connectWith(stream, async (ctx): Promise<RunOutcome> => {
        ctxRef = ctx;
        const init = await ctx.request("initialize", {
          protocolVersion: 1,
          clientInfo: { name: "aideos", version: "1" },
          // No client file access and no terminal: the agent's own sandboxed tools stay in charge, and the studio serves none.
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        });
        const version = init.agentInfo?.version || (await programVersion(launch.command, environment, signal));
        if (isOlderThan(version, launch.minVersion)) {
          return { ok: false, stop: "error", exitCode: null, output: `${label} ${version} is older than ${launch.minVersion}`, hint: `update ${label} to ${launch.minVersion} or newer` };
        }
        const entry = mcpEntry(launch, options.mcpUrl, init.agentCapabilities?.mcpCapabilities?.http === true);
        if (!entry) return { ok: false, stop: "error", exitCode: null, output: `${label} does not take an HTTP MCP server and no stdio relay is built yet` };

        const signedOut: RunOutcome = { ok: false, stop: "needs_sign_in", exitCode: null, output: `${label} is signed out`, hint: `Sign in to ${CONNECTION_LABEL[options.agent]} on the Connect screen of the Studio, then send this again.` };
        if (AUTHENTICATE_WITHOUT_BROWSER && launch.authMethodId && init.authMethods?.some((method) => method.id === launch.authMethodId)) {
          try {
            await ctx.request("authenticate", { methodId: launch.authMethodId });
          } catch (error) {
            if (endReason) throw error;
            return signedOut;
          }
        }
        // A chat message continues the agent's own session when the row says it can; an agent that cannot, or no longer has it, makes the chat start anew.
        const earlier = launch.resumesSession ? options.conversation?.session : undefined;
        const sessionGone: RunOutcome = { ok: false, stop: "error", exitCode: null, output: `${label} no longer has this conversation`, sessionLost: true };
        if (earlier && !resumeAdvertised(init.agentCapabilities)) return sessionGone;
        let session: SessionWithModels;
        try {
          session = earlier
            ? { ...((await ctx.request("session/resume", { sessionId: earlier, cwd: options.scratch, mcpServers: [entry] })) as Omit<SessionWithModels, "sessionId">), sessionId: earlier }
            : await ctx.request("session/new", { cwd: options.scratch, mcpServers: [entry] });
        } catch (error) {
          if (isSignInError(error)) return signedOut;
          if (earlier && isSessionGone(error)) return sessionGone;
          throw error;
        }
        sessionId = session.sessionId;
        if (launch.resumesSession && options.conversation) onEvent({ type: "session", id: session.sessionId });
        if (endReason) return { ok: false, stop: endReason, exitCode: null, output: message.text };
        const modes = session.modes;
        if (modes && modes.currentModeId !== launch.sessionMode) {
          const refused = `${label} opened in the session mode "${modes.currentModeId}" and could not be switched to "${launch.sessionMode}"; the studio does not run an agent in a more permissive mode`;
          if (!modes.availableModes.some((mode) => mode.id === launch.sessionMode)) return { ok: false, stop: "error", exitCode: null, output: refused };
          try {
            await ctx.request("session/set_mode", { sessionId: session.sessionId, modeId: launch.sessionMode });
          } catch (error) {
            if (endReason) throw error;
            return { ok: false, stop: "error", exitCode: null, output: `${refused} (${error instanceof Error ? error.message : String(error)})` };
          }
        }
        let currentOptions = session.configOptions;
        if (options.model) {
          const applied = await applyModel(ctx, session, options.model);
          currentOptions = applied.configOptions;
          if (applied.note) onEvent({ type: "note", text: applied.note });
        }
        if (options.effort) {
          const note = await applyEffort(ctx, session.sessionId, currentOptions, options.effort);
          if (note) onEvent({ type: "note", text: note });
        }
        const refused = launch.refusedModel && currentModel(currentOptions);
        if (refused && launch.refusedModel?.test(refused)) {
          return {
            ok: false,
            stop: "error",
            exitCode: null,
            output: `${label} would answer with ${refused}, which works only inside its own app`,
            hint: `${label} would answer with ${refused}, which works only inside its own app. Choose one of your own ${label} models in the Agent sheet (see \`${launch.command} models\`).`,
          };
        }
        // The first prompt is sent unchecked: the agent registers the session's MCP tools on its own and exposes no cheap signal
        // that they are ready; live runs showed the aideos tools present at the first prompt. A readiness check is a follow-up.
        promptInFlight = true;
        let response = await ctx.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: options.prompt }] });
        promptInFlight = false;
        let stop: RunStop = endReason ?? response.stopReason;
        // Antigravity ends its turn at a refused shell command, in the middle of the work and often after a sentence about what it is doing.
        // ACP permission replies carry no text reason, so it is told why inside the same live session, where it goes on.
        for (let refusals = 0; stop === "end_turn" && stoppedAtRefusal && refusals < MAX_REFUSALS_EXPLAINED; refusals++) {
          stoppedAtRefusal = false;
          message = { id: "", text: "" };
          promptInFlight = true;
          response = await ctx.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: SHELL_REFUSED }] });
          promptInFlight = false;
          stop = endReason ?? response.stopReason;
        }
        if (stop === "end_turn" && sawRefusal && (stoppedAtRefusal || !message.text.trim())) {
          return { ok: false, stop: "error", exitCode: null, output: "The agent ended without an answer. Send it again to try once more." };
        }
        // An agent that ran out of allowance may end the turn as if it had answered, with its notice as the last message.
        const notice = stop === "end_turn" ? quotaNoticeIn(launch, message.text) : null;
        if (notice) return { ok: false, stop: "error", exitCode: null, output: message.text, errorText: notice };
        return { ok: stop === "end_turn", stop, exitCode: null, output: message.text };
      });
    } catch (error) {
      const failure = error instanceof Error ? error.message : String(error);
      const detail = spawnError || [failure, stderr.trim().split("\n").slice(-3).join(" ")].filter(Boolean).join(" - ");
      outcome = endReason ? { ok: false, stop: endReason, exitCode: null, output: message.text } : { ok: false, stop: "error", exitCode: null, output: tail(`${label} stopped: ${detail}`, OUTPUT_KEEP), errorText: detail };
    } finally {
      clearTimeout(timers.overall);
      clearTimeout(timers.idle);
      clearTimeout(timers.cancelWait);
      signal.removeEventListener("abort", onAbort);
      // A fresh process per task: the run is over, so the agent and anything it started are stopped now.
      child.stdin?.end();
      hardStop();
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([exited, new Promise<void>((resolve) => (giveUp = setTimeout(resolve, options.killGraceMs * 2 + 100)))]);
      clearTimeout(giveUp);
      forceStop();
      clearTimeout(timers.escalation);
      untrack();
      removeTemp();
    }
    if (outcome.stop === "timeout") outcome = { ...outcome, output: tail(`${outcome.output}\nstopped: the agent ran past its time limit or went silent`, OUTPUT_KEEP) };
    return { ...outcome, exitCode: outcome.exitCode ?? (closed ? exitCode : null) };
  },
};
