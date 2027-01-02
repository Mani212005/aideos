/**
 * File Description: Tests for passive agent connection probes, ConnectionManager caching/authMode/sign-in/run-outcome logic,
 * and /api/connections HTTP routes using real recorded probe shapes (with no emails or keys).
 * Inputs and outputs: recorded CLI/JSON-RPC/ACP replies and fake PATH helpers -> Node test assertions.
 * Used by: `npx tsx --test backend/agentRun/connections.test.ts`, CI test suite.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { agentCommand, agentEnvironment } from "./agents";
import {
  formatRefillTime,
  isNonChatModel,
  isOpencodeFreeModel,
  parseAcpConfigOptions,
  parseAgyUsage,
  parseClaudeAuthStatus,
  parseClaudeInitModels,
  parseCodexProbe,
  parseOpencodeAuthList,
  probeAgent,
  redactProbeText,
  type ProbeOptions,
  type ProbeResult,
} from "./connectionProbes";
import { handleConnectionRoute } from "./connectionRoutes";
import { ConnectionManager } from "./connections";
import { effortsFor, type AgentId } from "./connectionTypes";
import { acpDriver, parseAcpUsage } from "./acpDriver";
import { parseClaudeRateLimit, parseClaudeUsage } from "./claudeChatDriver";
import { parseCodexTokenBreakdown } from "./codexChatDriver";
import { oneShotDriver } from "./oneShotDriver";
import { AgentRunner } from "./runner";
import { installFakeCodex } from "../testSupport/fakeClaude";

function withTempDir(body: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-conn-test-"));
  return Promise.resolve()
    .then(() => body(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function writeExecutable(dir: string, name: string, script: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env bash\n${script}\n`, { mode: 0o755 });
  return file;
}

async function callRoute(
  manager: ConnectionManager,
  method: string,
  url: string,
  options: { local?: boolean; body?: unknown } = {},
): Promise<{ handled: boolean; status: number; body: unknown }> {
  let status = 0;
  let body: unknown;
  const req = { method } as IncomingMessage;
  const handled = handleConnectionRoute(req, {} as ServerResponse, url, {
    manager,
    isLocal: () => options.local ?? true,
    readBody: async () => options.body ?? {},
    sendJson: (_res, s, b) => {
      status = s;
      body = b;
    },
  });
  if (handled) await new Promise((r) => setImmediate(r));
  return { handled, status, body };
}

describe("connection probe parsers", () => {
  it("parses recorded Claude auth status honestly for plan, signed-out, and key modes", () => {
    const signedIn = JSON.stringify({
      loggedIn: true,
      authMethod: "claude.ai",
      apiProvider: "firstParty",
      subscriptionType: "max",
      planTier: "max_5x",
    });
    assert.deepEqual(parseClaudeAuthStatus(signedIn, "plan"), {
      loggedIn: true,
      state: "connected",
      message: "Signed in (max).",
    });

    // Key mode with a plan sign-in must be state: "problem", never "connected".
    const planWhileKeySelected = parseClaudeAuthStatus(signedIn, "key");
    assert.equal(planWhileKeySelected.state, "problem");
    assert.match(planWhileKeySelected.message, /plan sign-in/i);

    const apiKeySignedIn = JSON.stringify({ loggedIn: true, authMethod: "api_key", apiProvider: "firstParty" });
    const keyRes = parseClaudeAuthStatus(apiKeySignedIn, "key");
    assert.equal(keyRes.state, "connected");
    assert.match(keyRes.message, /paid per use/i);

    // Plan mode reporting an API key sign-in must say it is paid per use.
    const keyWhilePlanSelected = parseClaudeAuthStatus(apiKeySignedIn, "plan");
    assert.equal(keyWhilePlanSelected.state, "connected");
    assert.match(keyWhilePlanSelected.message, /paid per use/i);

    const signedOut = JSON.stringify({ loggedIn: false, authMethod: "none" });
    assert.equal(parseClaudeAuthStatus(signedOut, "plan").state, "sign_in_needed");
    const signedOutKey = parseClaudeAuthStatus(signedOut, "key");
    assert.equal(signedOutKey.state, "sign_in_needed");
    assert.match(signedOutKey.message, /no key sign-in/i);

    assert.equal(parseClaudeAuthStatus("not-json", "plan").state, "problem");
  });

  it("parses Claude initialize models and effort levels", () => {
    const models = parseClaudeInitModels([
      { value: "default", displayName: "Default", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
      { value: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5" },
      { value: "", displayName: "Skip me" },
    ]);
    assert.deepEqual(models, [
      { id: "default", name: "Default", efforts: ["low", "medium", "high", "xhigh", "max"] },
      { id: "claude-haiku-4-5-20251001", name: "Haiku 4.5", efforts: [] },
    ]);
  });

  // The owner saw only "Opus", or an old version, and could not tell which model works.
  it("names Claude's models with the version they stand for, and keeps the older ones apart", () => {
    const models = parseClaudeInitModels([
      { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default (recommended)", supportedEffortLevels: ["low", "max"] },
      { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus", supportedEffortLevels: ["low", "max"] },
      { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet 5.6" },
      { value: "claude-haiku-4-5-20251001", resolvedModel: "claude-haiku-4-5-20251001", displayName: "Haiku", overflow: true },
      { value: "claude-opus-5", resolvedModel: "claude-opus-5-20260101", displayName: "Opus" },
    ]);
    assert.deepEqual(models.map(({ name, older }) => [name, older ?? false]), [["Default (recommended)", false], ["Opus 5.6", false], ["Sonnet 5.6", false], ["Haiku 4.5", true], ["Opus 5", false]]);
    assert.deepEqual(effortsFor(models), ["low", "max"], "nobody picked a model, so the usual one's levels count");
    assert.deepEqual(effortsFor(models, "sonnet"), []);
  });

  // The owner missed models of Gemini, and every one of them claimed the levels of the one that was current.
  it("gives each Antigravity model the levels its own list names", () => {
    const names: Array<[string, string, string[]]> = [["gemini-4-neon", "Gemini Neon", ["high", "xhigh", "medium", "low"]], ["gemini-4-carbon", "Gemini Carbon", ["medium", "high", "low"]], ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)", []], ["gemini-pro-orchestrator", "Orchestrator (Carbon)", []], ["claude-opus-5-5", "Claude Opus 5.5", ["low", "medium", "high"]]];
    const availableModels = names.flatMap(([id, name, levels]) => (levels.length ? levels.map((level) => ({ modelId: `${id}-${level}`, name: `${name} (${level === "xhigh" ? "XHigh" : level[0].toUpperCase() + level.slice(1)})` })) : [{ modelId: id, name }]));
    const { models } = parseAcpConfigOptions([
      { id: "model", category: "model", type: "select", currentValue: "gemini-4-neon", options: names.map(([value, name]) => ({ value, name })) },
      { id: "thought_level", category: "thought_level", type: "select", currentValue: "high", options: ["low", "medium", "high", "xhigh"].map((value) => ({ value, name: value })) },
    ], availableModels);
    assert.deepEqual(models.map(({ id, efforts }) => [id, efforts.join(" ")]), [["gemini-4-neon", "low medium high xhigh"], ["gemini-4-carbon", "low medium high"], ["gemini-pro-orchestrator-neon", ""], ["gemini-pro-orchestrator", ""], ["claude-opus-5-5", "low medium high"]]);
    assert.deepEqual(models.filter(({ usual }) => usual).map(({ id }) => id), ["gemini-4-neon"]);
  });

  it("asks OpenCode for the levels of each model, and a model it does not answer for stands there without", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(dir, "opencode", `if [[ "$1" == "auth" ]]; then echo "DeepSeek  API key  stored"; exit 0; fi
options() { echo '{"jsonrpc":"2.0","id":'$1',"result":{"sessionId":"s1","configOptions":[{"id":"model","category":"model","type":"select","currentValue":"'$2'","options":[{"value":"a/one","name":"One"},{"value":"a/two","name":"Two"},{"value":"opencode/free","name":"Free"}]},{"id":"effort","category":"thought_level","type":"select","options":[{"value":"'$3'","name":"X"},{"value":"default","name":"Default"}]}]}}'; }
while read -r line; do
  if [[ "$line" == *'"method":"initialize"'* ]]; then echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
  elif [[ "$line" == *'"method":"session/new"'* ]]; then options 2 opencode/free low
  elif [[ "$line" == *'"value":"a/one"'* ]]; then options 10 a/one max
  fi
done`);
      const { state, models } = await probeAgent("opencode", { env: { PATH: `${dir}:${process.env.PATH}` }, timeoutMs: 8000 });
      assert.equal(state, "connected", "a missing answer about levels made the maker look broken");
      assert.deepEqual(models.map(({ id, efforts, free }) => [id, efforts, Boolean(free)]), [
        ["opencode/free", ["low"], true],
        ["a/one", ["max"], false],
        ["a/two", [], false],
      ]);
    });
  });

  it("picks the reset of the Codex window that is really empty (later one when both are)", () => {
    const account = { result: { account: { type: "chatgpt", planType: "plus" }, requiresOpenaiAuth: false } };
    const models = {
      result: {
        data: [
          {
            id: "gpt-6.3-astra",
            displayName: "GPT-6.3 Astra",
            supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }],
          },
        ],
      },
    };
    const primaryReset = 1798323452;
    const weeklyReset = 1798855973;

    // Only primary (5h) is empty
    const primaryEmpty = parseCodexProbe(account, models, {
      result: {
        ordinaryUsageAllowed: false,
        rateLimits: {
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: primaryReset },
          secondary: { usedPercent: 63, windowDurationMins: 10080, resetsAt: weeklyReset },
          rateLimitReachedType: "rate_limit_reached",
        },
      },
    });
    assert.equal(primaryEmpty.state, "allowance_empty");
    assert.equal(primaryEmpty.refillsAt, new Date(primaryReset * 1000).toISOString());

    // Only weekly (secondary) is empty -> must report weekly reset, not primary!
    const weekEmpty = parseCodexProbe(account, models, {
      result: {
        ordinaryUsageAllowed: false,
        rateLimits: {
          primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: primaryReset },
          secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: weeklyReset },
          rateLimitReachedType: "rate_limit_reached",
        },
      },
    });
    assert.equal(weekEmpty.state, "allowance_empty");
    assert.equal(weekEmpty.refillsAt, new Date(weeklyReset * 1000).toISOString());

    // Both windows empty -> must report the later reset!
    const bothEmpty = parseCodexProbe(account, models, {
      result: {
        ordinaryUsageAllowed: false,
        rateLimits: {
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: primaryReset },
          secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: weeklyReset },
          rateLimitReachedType: "rate_limit_reached",
        },
      },
    });
    assert.equal(bothEmpty.state, "allowance_empty");
    assert.equal(bothEmpty.refillsAt, new Date(weeklyReset * 1000).toISOString());

    const ok = parseCodexProbe(account, models, {
      result: {
        ordinaryUsageAllowed: true,
        rateLimits: {
          primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: primaryReset },
          secondary: { usedPercent: 63, windowDurationMins: 10080, resetsAt: weeklyReset },
        },
      },
    });
    assert.equal(ok.state, "connected");
    assert.equal(ok.refillsAt, undefined);
    assert.deepEqual(ok.allowance, {
      usedPercent: 63,
      leftPercent: 37,
      window: "week",
      resetsAt: new Date(weeklyReset * 1000).toISOString(),
      windows: [
        { usedPercent: 20, leftPercent: 80, window: "hours", resetsAt: new Date(primaryReset * 1000).toISOString() },
        { usedPercent: 63, leftPercent: 37, window: "week", resetsAt: new Date(weeklyReset * 1000).toISOString() },
      ],
    });
    assert.match(ok.message ?? "", /ChatGPT plus/);
    assert.deepEqual(primaryEmpty.allowance, {
      usedPercent: 100,
      leftPercent: 0,
      window: "hours",
      resetsAt: new Date(primaryReset * 1000).toISOString(),
      windows: [
        { usedPercent: 100, leftPercent: 0, window: "hours", resetsAt: new Date(primaryReset * 1000).toISOString() },
        { usedPercent: 63, leftPercent: 37, window: "week", resetsAt: new Date(weeklyReset * 1000).toISOString() },
      ],
    });
    assert.deepEqual(weekEmpty.allowance, {
      usedPercent: 100,
      leftPercent: 0,
      window: "week",
      resetsAt: new Date(weeklyReset * 1000).toISOString(),
      windows: [
        { usedPercent: 20, leftPercent: 80, window: "hours", resetsAt: new Date(primaryReset * 1000).toISOString() },
        { usedPercent: 100, leftPercent: 0, window: "week", resetsAt: new Date(weeklyReset * 1000).toISOString() },
      ],
    });

    assert.equal(parseCodexProbe({ result: { account: null, requiresOpenaiAuth: true } }, null, null).state, "sign_in_needed");
    assert.equal(parseCodexProbe(account, models, { error: { code: -32600, message: "auth required" } }).state, "sign_in_needed");
  });

  it("formats refill times with the day when not today", () => {
    const now = new Date(2026, 11, 27, 1, 45); // Sunday Dec 27, 2026 01:45 local
    const sameDay = new Date(2026, 11, 27, 5, 30);
    const otherDay = new Date(2026, 11, 29, 5, 30); // Tuesday
    assert.equal(formatRefillTime(sameDay.toISOString(), now), "05:30");
    assert.equal(formatRefillTime(otherDay.toISOString(), now), "Tuesday 05:30");
  });

  it("parses separate Antigravity configOptions, identifies free OpenCode models, and excludes non-chat models", () => {
    const agyConfig = [
      {
        id: "model",
        category: "model",
        type: "select",
        options: [
          { value: "gemini-helium", name: "Gemini Helium" },
          { value: "gemini-4-hydrogen", name: "Gemini Hydrogen" },
        ],
      },
      {
        id: "thought_level",
        category: "thought_level",
        type: "select",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
          { value: "xhigh", name: "Extra High" },
        ],
      },
    ];
    const parsedAgy = parseAcpConfigOptions(agyConfig);
    assert.equal(parsedAgy.models.length, 2);
    assert.deepEqual(parsedAgy.efforts, ["low", "medium", "high", "xhigh"]);
    assert.deepEqual(parsedAgy.models[0].efforts, ["low", "medium", "high", "xhigh"]);

    assert.equal(isOpencodeFreeModel("opencode/glm-4.5-free"), true);
    assert.equal(isOpencodeFreeModel("opencode/big-pickle"), true);
    assert.equal(isOpencodeFreeModel("opencode/gpt-6-astra"), false);
    assert.equal(isOpencodeFreeModel("deepseek/deepseek-v4-pro"), false);
    assert.equal(isNonChatModel("opencode/gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst"), true);
    assert.equal(isNonChatModel("opencode/whisper-large-v3", "Whisper 3 Large"), true);
    assert.equal(isNonChatModel("opencode/kokoro-82m", "Kokoro 82M"), true);
    assert.equal(isNonChatModel("opencode/nemotron-3.5-super-vl-free", "OpenCode / Nemotron 3.5 Super VL Free"), false);
    assert.equal(isNonChatModel("opencode/deepseek-v4.1-flash-free", "OpenCode / DeepSeek V4.1 Flash 1214 Free"), false);
    assert.deepEqual(parseOpencodeAuthList("DeepSeek  API key                     stored\n"), ["DeepSeek key"]);
  });

  it("redacts emails and secret-like tokens and respects Claude authMode env filtering", () => {
    assert.equal(redactProbeText("Signed in as alice@example.com with sk-1234567890abcdef"), "Signed in as [email] with [secret]");
    const env = { ANTHROPIC_API_KEY: "test-key", PATH: "/usr/bin" };
    assert.equal("ANTHROPIC_API_KEY" in agentEnvironment("claude", env), false);
    assert.equal("ANTHROPIC_API_KEY" in agentEnvironment("claude", env, { claudeAuthMode: "plan" }), false);
    assert.equal(agentEnvironment("claude", env, { claudeAuthMode: "key" }).ANTHROPIC_API_KEY, "test-key");
  });

  it("passes --gemini-dir scratch to agy and treats recorded PR 426 errors as sign_in_needed", async () => {
    const recordedErrors = [
      '{"code":-32000,"message":"Authentication required"}',
      '{"code":-32603,"message":"No browser is available to sign in"}',
    ];
    for (const error of recordedErrors) {
      await withTempDir(async (dir) => {
        const argsLog = path.join(dir, "agy-args.txt");
        writeExecutable(
          dir,
          "agy",
          `if [[ "$1" == "--version" ]]; then echo "1.6.4"; exit 0; fi
printf "%s\\n" "$*" >> "${argsLog}"
while IFS= read -r line; do
  if [[ "$line" == *'"method":"initialize"'* ]]; then
    echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"authMethods":[]}}'
  elif [[ "$line" == *'"method":"session/new"'* ]]; then
    echo '{"jsonrpc":"2.0","id":3,"error":${error}}'
  fi
done`,
        );
        const res = await probeAgent("agy", { env: { PATH: `${dir}:${process.env.PATH}` }, timeoutMs: 3000 });
        assert.equal(res.state, "sign_in_needed", error);
        // Must pass --gemini-dir so global MCP servers never launch during passive probe.
        assert.match(fs.readFileSync(argsLog, "utf8"), /--gemini-dir /);
      });
    }
  });

  it("keeps OpenCode free chat models first, excludes non-chat models, and connects even without stored keys", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(
        dir,
        "opencode",
        `if [[ "$1" == "auth" ]]; then echo "No credentials stored"; exit 0; fi
while IFS= read -r line; do
  if [[ "$line" == *'"method":"initialize"'* ]]; then
    echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
  elif [[ "$line" == *'"method":"session/new"'* ]]; then
    echo '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s1","configOptions":[{"id":"model","category":"model","type":"select","currentValue":"opencode/big-pickle","options":[{"value":"deepseek/deepseek-v4-pro","name":"DeepSeek V4 Pro"},{"value":"opencode/big-pickle","name":"Big Pickle"},{"value":"opencode/deepseek-v4.1-flash-free","name":"OpenCode / DeepSeek V4.1 Flash 1214 Free"},{"value":"opencode/gpt-image-2.5-sunburst","name":"GPT Image"},{"value":"opencode/whisper-large-v3","name":"Whisper Large"}]}]}}'
  fi
done`,
      );
      const res = await probeAgent("opencode", { env: { PATH: `${dir}:${process.env.PATH}` }, timeoutMs: 3000 });
      assert.equal(res.state, "connected");
      assert.deepEqual(
        res.models.map((m) => [m.id, Boolean(m.free), Boolean(m.usual)]),
        [
          ["opencode/deepseek-v4.1-flash-free", true, true],
          ["opencode/big-pickle", true, false],
          ["deepseek/deepseek-v4-pro", false, false],
        ],
      );
      assert.match(res.models.find((m) => m.id === "opencode/big-pickle")?.privacyNote ?? "", /2026-12-30/);
      assert.equal(res.models.find((m) => m.id === "opencode/deepseek-v4.1-flash-free")?.privacyNote, undefined);
    });
  });
});

describe("ConnectionManager and routes", () => {
  it("caches Claude models by version and refreshes on check or version change", async () => {
    await withTempDir(async (dir) => {
      const calls: ProbeOptions[] = [];
      let version = "2.1.341";
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id: AgentId, options: ProbeOptions): Promise<ProbeResult> => {
          if (id !== "claude") return { state: "not_installed", models: [] };
          calls.push(options);
          if (options.cachedClaude && options.cachedClaude.version === version && !options.forceClaudeModels) {
            return { state: "connected", authMode: options.claudeAuthMode, models: options.cachedClaude.models, version };
          }
          return {
            state: "connected",
            authMode: options.claudeAuthMode,
            models: [{ id: `model-${calls.length}`, name: `Model ${calls.length}`, efforts: ["low"] }],
            version,
          };
        },
      });

      const first = await manager.check("claude");
      assert.equal(first.models[0].id, "model-1");
      assert.equal(calls[0].forceClaudeModels, true);

      const switched = await manager.setClaudeAuthMode("key");
      assert.equal(switched.authMode, "key");
      assert.equal(switched.models[0].id, "model-1");
      assert.equal(calls[1].forceClaudeModels, false);

      const raw = fs.readFileSync(path.join(dir, "connections.json"), "utf8");
      assert.deepEqual(JSON.parse(raw), { claudeAuthMode: "key" });

      version = "2.1.342";
      const afterUpgrade = await manager.setClaudeAuthMode("plan");
      assert.equal(afterUpgrade.models[0].id, "model-3");
    });
  });

  it("starts a fresh probe when setClaudeAuthMode runs during an in-flight probe", async () => {
    await withTempDir(async (dir) => {
      let resolveFirst!: (res: ProbeResult) => void;
      let calls = 0;
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: (id, options) => {
          if (id !== "claude") return Promise.resolve({ state: "not_installed", models: [] });
          calls += 1;
          if (calls === 1) {
            return new Promise<ProbeResult>((resolve) => {
              resolveFirst = resolve;
            });
          }
          return Promise.resolve({ state: "connected", authMode: options.claudeAuthMode, message: `mode=${options.claudeAuthMode}`, models: [] });
        },
      });

      const listPromise = manager.list();
      const switched = await manager.setClaudeAuthMode("key");
      assert.equal(calls, 2);
      assert.equal(switched.authMode, "key");
      assert.equal(switched.message, "mode=key");

      // Stale in-flight probe resolves after setClaudeAuthMode: must NOT overwrite cache.
      resolveFirst({ state: "connected", authMode: "plan", message: "mode=plan", models: [] });
      await listPromise;
      const after = (await manager.list()).find((c) => c.id === "claude")!;
      assert.equal(after.authMode, "key");
      assert.equal(after.message, "mode=key");
    });
  });

  it("refreshes stale cache in the background after 5 min and once refillsAt passes", async () => {
    await withTempDir(async (dir) => {
      let nowMs = Date.parse("2026-12-27T00:00:00.000Z");
      let claudeCalls = 0;
      let codexCalls = 0;
      const refillsAt = "2026-12-27T00:02:00.000Z";
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        now: () => new Date(nowMs).toISOString(),
        nowMs: () => nowMs,
        probe: async (id) => {
          if (id === "claude") {
            claudeCalls += 1;
            return { state: "connected", message: `claude-${claudeCalls}`, models: [] };
          }
          if (id === "codex") {
            codexCalls += 1;
            if (codexCalls === 1) return { state: "allowance_empty", refillsAt, message: "empty", models: [] };
            return { state: "connected", message: "codex-back", models: [] };
          }
          return { state: "not_installed", models: [] };
        },
      });

      await manager.list();
      assert.equal(claudeCalls, 1);
      assert.equal(codexCalls, 1);

      // Before 5 min and before refillsAt -> no background probe.
      nowMs = Date.parse("2026-12-27T00:01:00.000Z");
      await manager.list();
      await new Promise((r) => setImmediate(r));
      assert.equal(claudeCalls, 1);
      assert.equal(codexCalls, 1);

      // After refillsAt has passed -> answers immediately with old entry, refreshes Codex in background.
      nowMs = Date.parse("2026-12-27T00:02:05.000Z");
      const immediate = await manager.list();
      assert.equal(immediate.find((c) => c.id === "codex")?.state, "allowance_empty");
      await new Promise((r) => setImmediate(r));
      assert.equal(codexCalls, 2);
      assert.equal(claudeCalls, 1);
      assert.equal((await manager.list()).find((c) => c.id === "codex")?.state, "connected");

      // After 5 min -> background refresh fires for Claude at most once in 5 min.
      nowMs = Date.parse("2026-12-27T00:05:01.000Z");
      const stale = await manager.list();
      assert.equal(stale.find((c) => c.id === "claude")?.message, "claude-1");
      await new Promise((r) => setImmediate(r));
      assert.equal(claudeCalls, 2);
      await manager.list();
      await new Promise((r) => setImmediate(r));
      assert.equal(claudeCalls, 2);
    });
  });

  it("does not let a slow probe block other makers", async () => {
    await withTempDir(async (dir) => {
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        timeoutMs: 80,
        probe: async (id) => {
          if (id === "opencode") return new Promise<ProbeResult>(() => {});
          return { state: "connected", message: `${id} ok`, models: [] };
        },
      });

      const start = Date.now();
      const connections = await manager.list();
      const elapsed = Date.now() - start;
      assert.ok(elapsed < 1500, `expected bounded list(), got ${elapsed}ms`);
      assert.equal(connections.find((c) => c.id === "claude")?.state, "connected");
      assert.equal(connections.find((c) => c.id === "opencode")?.state, "problem");
    });
  });

  it("tracks sign-in start/stop, guards double-clicks, and refuses terminal-only OpenCode login", async () => {
    await withTempDir(async (dir) => {
      let spawnCount = 0;
      writeExecutable(dir, "codex", "sleep 30");
      writeExecutable(dir, "opencode", "sleep 30");
      let resolveCheck!: (res: ProbeResult) => void;
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: `${dir}:${process.env.PATH}` },
        spawn: ((_cmd: string, _args: readonly string[]) => {
          spawnCount += 1;
          const fake = { pid: undefined, exitCode: null, signalCode: null, once: () => fake, kill: () => true };
          return fake;
        }) as unknown as typeof import("node:child_process").spawn,
        probe: (id) =>
          id === "codex"
            ? new Promise<ProbeResult>((resolve) => {
                resolveCheck = resolve;
              })
            : Promise.resolve({ state: "sign_in_needed", message: "Sign in to OpenCode to continue.", models: [] }),
      });

      const p1 = manager.startSignIn("codex");
      const p2 = manager.startSignIn("codex");
      resolveCheck({ state: "sign_in_needed", message: "Sign in to Codex to continue.", models: [] });
      const [s1, s2] = await Promise.all([p1, p2]);
      assert.equal(s1.signingIn, true);
      assert.equal(s2.signingIn, true);
      assert.equal(spawnCount, 1);

      const stopped = manager.stopSignIn("codex");
      assert.equal(stopped.signingIn, undefined);

      const oc = await manager.startSignIn("opencode");
      assert.equal(oc.signingIn, undefined);
      assert.match(oc.message ?? "", /opencode auth login/i);
      assert.equal(spawnCount, 1);
    });
  });

  it("keeps agent stdout out of errorText in oneShotDriver so film prose cannot poison state", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(dir, "codex", `echo "This script explains authentication, quota, allowance, and rate limit."; exit 1`);
      const controller = new AbortController();
      const outcome = await oneShotDriver.run(
        {
          agent: "codex",
          prompt: "test",
          mcpUrl: "http://127.0.0.1:1/api/mcp",
          scratch: dir,
          env: { PATH: `${dir}:${process.env.PATH}` },
          timeoutMs: 5000,
          killGraceMs: 500,
          cancelWaitMs: 500,
          idleTimeoutMs: 5000,
        },
        () => {},
        controller.signal,
      );
      assert.equal(outcome.ok, false);
      assert.match(outcome.output, /authentication/i);
      assert.equal(outcome.errorText, undefined);
    });
  });

  it("ignores agent prose words in run output and only judges maker errors", async () => {
    await withTempDir(async (dir) => {
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async () => ({ state: "connected", models: [{ id: "m1", name: "M1", efforts: [] }] }),
      });

      await manager.check("claude");
      // Film prose mentioning authentication, quota, rate limit, allowance must NOT mark a healthy maker bad.
      manager.recordRunFailure("claude", "error", "");
      let claude = (await manager.list()).find((c) => c.id === "claude")!;
      assert.equal(claude.state, "connected");

      // Actual maker error with ISO timestamp sets allowance_empty + refillsAt.
      manager.recordRunFailure("claude", "error", "Rate limit hit. Resets at 2026-12-27T12:30:00Z");
      claude = (await manager.list()).find((c) => c.id === "claude")!;
      assert.equal(claude.state, "allowance_empty");
      assert.equal(claude.refillsAt, "2026-12-27T12:30:00.000Z");

      manager.recordRunFailure("claude", "error", "Usage limit exceeded.");
      claude = (await manager.list()).find((c) => c.id === "claude")!;
      assert.equal(claude.state, "allowance_empty");
      assert.equal(claude.refillsAt, undefined);

      manager.recordRunSuccess("claude");
      claude = (await manager.list()).find((c) => c.id === "claude")!;
      assert.equal(claude.state, "connected");
      assert.equal(claude.models.length, 1);

      manager.recordRunFailure("claude", "needs_sign_in", "");
      claude = (await manager.list()).find((c) => c.id === "claude")!;
      assert.equal(claude.state, "sign_in_needed");
    });
  });

  it("keeps OpenCode connected when a paid model has no money if free models exist, offering Use a free model first plus Claude and Gemini", async () => {
    await withTempDir(async (dir) => {
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id) => ({
          state: "connected",
          models:
            id === "opencode"
              ? [
                  { id: "deepseek/deepseek-flash", name: "DeepSeek / DeepSeek V4.1 Flash 1214", efforts: [] },
                  { id: "opencode/big-pickle", name: "OpenCode / Big Pickle", efforts: [] },
                  { id: "opencode/deepseek-v4.1-flash-free", name: "OpenCode / DeepSeek V4.1 Flash 1214 Free", efforts: [] },
                ]
              : [],
        }),
      });
      await manager.list();
      for (const id of ["claude", "agy", "opencode"] as const) await manager.setEnabled(id, true);
      const advice = manager.recordRunFailure(
        "opencode",
        "error",
        "Internal error: Insufficient Balance (request_id: aa71adb0-e058-4f44-8501-05d7e6c74b76)",
        { model: "deepseek/deepseek-flash" },
      );
      assert.equal(manager.blockedNow("opencode"), undefined, "OpenCode stays connected because its free models still work");
      assert.equal((await manager.list()).find((c) => c.id === "opencode")?.state, "connected");
      assert.match(advice?.message ?? "", /This model costs money/);
      assert.deepEqual(advice?.alternatives, [
        { id: "opencode", name: "OpenCode", model: "opencode/deepseek-v4.1-flash-free", label: "Use a free model" },
        { id: "claude", name: "Claude" },
        { id: "agy", name: "Gemini" },
      ]);
    });
  });

  it("marks a tool-incapable OpenCode free model as noTools without hiding it and offers another free model", async () => {
    await withTempDir(async (dir) => {
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id) => ({
          state: "connected",
          models:
            id === "opencode"
              ? [
                  { id: "opencode/big-pickle", name: "OpenCode / Big Pickle", efforts: [] },
                  { id: "opencode/deepseek-v4.1-flash-free", name: "OpenCode / DeepSeek V4.1 Flash 1214 Free", efforts: [] },
                ]
              : [],
        }),
      });
      await manager.list();
      await manager.setEnabled("opencode", true);
      const advice = manager.recordRunFailure("opencode", "error", "This model does not support tool calling", {
        model: "opencode/big-pickle",
      });
      assert.match(advice?.message ?? "", /Big Pickle cannot use the aideos tools/);
      assert.equal(advice?.alternatives[0]?.model, "opencode/deepseek-v4.1-flash-free");
      const models = (await manager.list()).find((c) => c.id === "opencode")?.models ?? [];
      const pickle = models.find((m) => m.id === "opencode/big-pickle");
      assert.equal(pickle?.noTools, true, "kept visible and marked noTools instead of hidden");
    });
  });

  it("treats OpenCode Free usage limit reached as shared across all free models and offers other makers first", async () => {
    await withTempDir(async (dir) => {
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id) => ({
          state: "connected",
          models:
            id === "opencode"
              ? [
                  { id: "opencode/deepseek-v4.1-flash-free", name: "OpenCode / DeepSeek V4.1 Flash 1214 Free", efforts: [] },
                  { id: "opencode/big-pickle", name: "OpenCode / Big Pickle", efforts: [] },
                ]
              : [],
        }),
      });
      await manager.list();
      for (const id of ["claude", "agy", "opencode"] as const) await manager.setEnabled(id, true);
      const advice = manager.recordRunFailure(
        "opencode",
        "error",
        "Internal error: Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.",
        { model: "opencode/deepseek-v4.1-flash-free" },
      );
      assert.equal(advice?.message, "OpenCode's free models are used up for now. OpenCode does not say when they open again. Use another maker or try later.");
      assert.equal(manager.blockedNow("opencode"), undefined);
      assert.deepEqual(advice?.alternatives, [
        { id: "claude", name: "Claude" },
        { id: "agy", name: "Gemini" },
      ]);
    });
  });

  it("counts a paid-only OpenCode account with no money as empty, says so plainly and offers the other ticked makers", async () => {
    await withTempDir(async (dir) => {
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async () => ({ state: "connected", models: [] }),
      });
      await manager.list();
      for (const id of ["claude", "opencode"] as const) await manager.setEnabled(id, true);
      manager.recordRunFailure("opencode", "error", "Internal error: Insufficient Balance (request_id: aa71adb0-e058-4f44-8501-05d7e6c74b76)");
      const blocked = manager.blockedNow("opencode");
      assert.equal(blocked?.state, "allowance_empty");
      assert.equal(blocked?.message, "Your OpenCode account has no money left. Add some there, or choose another one.");
      assert.deepEqual(blocked?.alternatives.map((one) => one.id), ["claude"]);
      assert.equal((await manager.list()).find((c) => c.id === "opencode")?.refillsAt, undefined, "nothing says when it is back");
    });
  });

  it("reads \"Resets in 8m57s\" and its shorter forms as the time the allowance is back", async () => {
    await withTempDir(async (dir) => {
      const now = Date.parse("2026-12-27T10:00:00.000Z");
      const manager = new ConnectionManager({ configFile: path.join(dir, "connections.json"), env: { PATH: dir }, nowMs: () => now, probe: async () => ({ state: "connected", models: [] }) });
      await manager.list();
      const notice = (span: string) => `\u26a0 Individual quota reached. Please upgrade your subscription to increase your limits. Resets in ${span}.`;
      for (const [span, seconds] of [["8m57s", 537], ["1h 5m", 3900], ["45s", 45], ["2d 3h", 183600]] as const) {
        manager.recordRunFailure("agy", "error", notice(span));
        const agy = (await manager.list()).find((c) => c.id === "agy")!;
        assert.equal(agy.state, "allowance_empty", span);
        assert.equal(agy.refillsAt, new Date(now + seconds * 1000).toISOString(), span);
        assert.match(agy.message ?? "", /^Allowance empty, back at /, span);
        manager.recordRunSuccess("agy");
      }
      manager.recordRunFailure("agy", "error", "\u26a0 Individual quota reached. Please upgrade your subscription.");
      assert.equal((await manager.list()).find((c) => c.id === "agy")?.refillsAt, undefined, "no time given, none made up");
    });
  });

  it("serves all /api/connections routes and keeps check read-only", async () => {
    await withTempDir(async (dir) => {
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id, options) => ({
          state: "connected",
          ...(id === "claude" ? { authMode: options.claudeAuthMode } : {}),
          models: [],
        }),
      });

      assert.equal((await callRoute(manager, "GET", "/api/other")).handled, false);
      assert.equal((await callRoute(manager, "GET", "/api/connections", { local: false })).status, 403);

      const listRes = await callRoute(manager, "GET", "/api/connections");
      assert.equal(listRes.status, 200);
      assert.equal((listRes.body as { connections: unknown[] }).connections.length, 4);

      const checkRes = await callRoute(manager, "POST", "/api/connections/claude/check", { body: { authMode: "key" } });
      assert.equal(checkRes.status, 200);
      assert.equal((checkRes.body as { connection: { authMode?: string } }).connection.authMode, "plan");

      assert.equal((await callRoute(manager, "PUT", "/api/connections/codex", { body: { authMode: "key" } })).status, 400);
      assert.equal((await callRoute(manager, "PUT", "/api/connections/claude", { body: { authMode: "bogus" } })).status, 400);
      assert.equal((await callRoute(manager, "POST", "/api/connections/unknown/check")).status, 404);

      const putRes = await callRoute(manager, "PUT", "/api/connections/claude", { body: { authMode: "key" } });
      assert.equal(putRes.status, 200);
      assert.equal((putRes.body as { connection: { authMode?: string } }).connection.authMode, "key");
      assert.equal(manager.claudeAuthMode(), "key");

      const signInRes = await callRoute(manager, "POST", "/api/connections/claude/sign-in");
      assert.equal(signInRes.status, 200);
      const stopRes = await callRoute(manager, "DELETE", "/api/connections/claude/sign-in");
      assert.equal(stopRes.status, 200);
    });
  });

  it("ticks only the first connected maker on first start, serves first: true and installUrl, and saves PUT { enabled }", async () => {
    await withTempDir(async (dir) => {
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id) => {
          if (id === "claude") return { state: "sign_in_needed", models: [] };
          if (id === "codex" || id === "agy") return { state: "connected", models: [] };
          return { state: "not_installed", models: [] };
        },
      });

      await manager.list();
      const firstList = await callRoute(manager, "GET", "/api/connections");
      assert.equal(firstList.status, 200);
      const firstBody = firstList.body as {
        first?: boolean;
        connections: Array<{ id: AgentId; enabled: boolean; installUrl: string; state: string; can: string[]; paints: boolean }>;
      };
      assert.equal(firstBody.first, true);
      assert.ok(firstBody.connections.every((c) => c.can.includes("pictures")));
      assert.equal(firstBody.connections.find((c) => c.id === "agy")?.paints, true);
      assert.equal(firstBody.connections.find((c) => c.id === "claude")?.paints, false);
      assert.equal(firstBody.connections.find((c) => c.id === "codex")?.paints, false);
      assert.equal(firstBody.connections.find((c) => c.id === "opencode")?.paints, false);
      assert.equal(firstBody.connections.find((c) => c.id === "claude")?.enabled, false);
      assert.equal(firstBody.connections.find((c) => c.id === "codex")?.enabled, true);
      assert.equal(firstBody.connections.find((c) => c.id === "agy")?.enabled, false);
      assert.ok(firstBody.connections.every((c) => c.installUrl.startsWith("https://")));
      assert.equal(manager.whoWorks(null)?.id, "codex");

      // Bad PUT body rejected
      assert.equal((await callRoute(manager, "PUT", "/api/connections/codex", { body: {} })).status, 400);

      // Saving a tick for agy seeds defaults (codex stays true) and clears first: true
      const toggle = await callRoute(manager, "PUT", "/api/connections/agy", { body: { enabled: true } });
      assert.equal(toggle.status, 200);
      assert.equal((toggle.body as { connection: { enabled: boolean } }).connection.enabled, true);

      const afterSave = await callRoute(manager, "GET", "/api/connections");
      const afterBody = afterSave.body as { first?: boolean; connections: Array<{ id: AgentId; enabled: boolean }> };
      assert.equal(afterBody.first, undefined);
      assert.equal(afterBody.connections.find((c) => c.id === "codex")?.enabled, true);
      assert.equal(afterBody.connections.find((c) => c.id === "agy")?.enabled, true);

      // Unticking codex moves defaultConnectedAgent to agy
      await callRoute(manager, "PUT", "/api/connections/codex", { body: { enabled: false } });
      assert.equal(manager.whoWorks(null)?.id, "agy");
    });
  });

  it("never silently switches a chosen or pinned maker, offers alternatives, and ignores problem timeouts", async () => {
    await withTempDir(async (dir) => {
      const states: Record<AgentId, "connected" | "allowance_empty" | "sign_in_needed" | "not_installed" | "problem"> = {
        claude: "allowance_empty",
        codex: "connected",
        agy: "connected",
        opencode: "not_installed",
      };
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id) => ({
          state: states[id],
          message: states[id] === "allowance_empty" ? "Allowance empty, back at 03:47." : `${id} ${states[id]}`,
          models: [],
        }),
      });
      await manager.list();
      await manager.setEnabled("claude", true);
      await manager.setEnabled("codex", true);
      await manager.setEnabled("agy", false);

      // 1. Explicit chosen maker (claude) is empty -> blocked with alternatives (codex only, since agy is unticked).
      const blocked = await manager.decideAgent("claude");
      assert.equal(blocked.agent, undefined);
      assert.equal(blocked.blocked?.agent, "claude");
      assert.equal(blocked.blocked?.state, "allowance_empty");
      assert.deepEqual(blocked.blocked?.alternatives, [{ id: "codex", name: "ChatGPT" }]);

      // 1b. Unticked explicit choice no longer counts -> picks first ticked and connected (codex).
      await manager.setEnabled("claude", false);
      assert.equal((await manager.decideAgent("claude")).agent, "codex");

      // 2. Pinned conversation maker (claude) stays pinned even when empty, never switches.
      await manager.setEnabled("claude", true);
      const pinnedBlocked = await manager.decideAgent(null, "claude");
      assert.equal(pinnedBlocked.agent, undefined);
      assert.equal(pinnedBlocked.blocked?.agent, "claude");
      assert.deepEqual(pinnedBlocked.blocked?.alternatives, [{ id: "codex", name: "ChatGPT" }]);

      // 4. Probe timeout (state: "problem") must NOT block an explicit choice.
      states.claude = "problem";
      await manager.check("claude");
      assert.equal((await manager.decideAgent("claude")).agent, "claude");
    });
  });

  it("names the same maker before a message as the one that then answers, also when it cannot work now", async () => {
    await withTempDir(async (dir) => {
      const states: Record<AgentId, "connected" | "allowance_empty"> = { claude: "allowance_empty", codex: "connected", agy: "connected", opencode: "connected" };
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id) => ({ state: states[id], models: [], ...(states[id] === "connected" ? {} : { message: "Allowance empty, back at 09:30.", refillsAt: "2099-01-01T09:30:00.000Z" }) }),
      });
      await manager.list();
      const ticks: AgentId[][] = [["claude", "codex", "agy"], ["codex", "agy"], ["claude"], []];
      const everyone: Array<AgentId | null> = [null, "claude", "codex", "agy", "opencode"];
      for (const ticked of ticks) {
        for (const id of ["claude", "codex", "agy", "opencode"] as const) await manager.setEnabled(id, ticked.includes(id));
        for (const saved of everyone) {
          for (const pinned of everyone) {
            const shown = manager.whoWorks(saved, pinned), decided = await manager.decideAgent(saved, pinned);
            const what = `ticked ${ticked.join()}, chosen ${saved}, conversation of ${pinned}`;
            assert.equal(shown?.id, decided.agent ?? decided.blocked?.agent, what);
            assert.equal(shown?.state === "allowance_empty", decided.blocked !== undefined, what);
          }
        }
      }
      for (const id of ["claude", "codex"] as const) await manager.setEnabled(id, true);
      assert.equal(manager.whoWorks("claude")?.id, "claude", "a chosen maker stays, also when it is empty");
      assert.equal(manager.whoWorks(null, "claude")?.id, "claude", "so does the maker of the conversation");
      assert.equal(manager.whoWorks(null)?.id, "codex", "nobody chosen: the first that can work");
      for (const id of ["codex", "agy"] as const) await manager.setEnabled(id, false);
      assert.equal((await manager.decideAgent(null)).blocked?.message, "Allowance empty, back at 09:30.", "the only one says why, not that nobody is there");
    });
  });

  it("handles cold start decideAgent without prior list() and treats saved choice as ticked on first start", async () => {
    await withTempDir(async (dir) => {
      let probeCalls = 0;
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        defaultTickHint: () => "agy",
        probe: async (id) => {
          probeCalls += 1;
          if (id === "claude" || id === "agy") return { state: "connected", models: [] };
          return { state: "not_installed", models: [] };
        },
      });

      // 3 & 5: fresh manager, NO prior list() -> waits for bounded probe, and saved choice "agy" counts as ticked.
      const decision = await manager.decideAgent("agy");
      assert.equal(decision.agent, "agy");
      assert.ok(probeCalls >= 1);

      // POST /agy/check when claude is connected and agy is connected on first start (without defaultTickHint).
      const manager2 = new ConnectionManager({
        configFile: path.join(dir, "connections2.json"),
        env: { PATH: dir },
        probe: async (id) => (id === "claude" || id === "agy" ? { state: "connected", models: [] } : { state: "not_installed", models: [] }),
      });
      await manager2.list();
      const agyCheck = await manager2.check("agy");
      assert.equal(agyCheck.enabled, false);
    });
  });

  it("returns checking: true immediately on GET /api/connections while probes run in background", async () => {
    await withTempDir(async (dir) => {
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id) => {
          if (id === "codex") await gate;
          return { state: "connected", models: [] };
        },
      });

      const res = await callRoute(manager, "GET", "/api/connections");
      assert.equal(res.status, 200);
      const body = res.body as { connections: Array<{ id: AgentId; name: string; checking?: boolean; signIn?: boolean }> };
      const codex = body.connections.find((c) => c.id === "codex")!;
      assert.equal(codex.name, "ChatGPT");
      assert.equal(codex.checking, true);
      assert.equal(body.connections.find((c) => c.id === "claude")?.name, "Claude");
      assert.equal(body.connections.find((c) => c.id === "agy")?.name, "Gemini");
      assert.equal(body.connections.find((c) => c.id === "opencode")?.signIn, false);
      release();
      await new Promise((r) => setTimeout(r, 20));
    });
  });

  it("gives every task to who works (including design_film) when nobody is chosen", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(dir, "codex", "exit 0");
      const runnerFile = path.join(dir, "agent.json");
      let picked: AgentId | null = "codex";
      const runner = new AgentRunner(runnerFile, {
        env: { PATH: `${dir}:${process.env.PATH}` },
        tmpDir: dir,
        whoWorks: () => picked && { id: picked, state: "connected" },
      });
      runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 4000 });
      assert.equal(runner.chatAgent()?.agent, "codex");
      assert.equal(runner.enqueue({ id: "t-design", eventType: "design_film", filmId: "f1", prompt: "hi" }), true);
      await runner.whenIdle();

      picked = null;
      assert.equal(runner.enqueue({ id: "t-design-2", eventType: "design_film", filmId: "f1", prompt: "hi" }), false);
    });
  });

  it("uses a saved agent.json choice only while ticked, otherwise the first ticked maker", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(dir, "claude", "exit 0");
      writeExecutable(dir, "codex", "exit 0");
      const runnerFile = path.join(dir, "agent.json");
      fs.writeFileSync(runnerFile, JSON.stringify({ agent: "claude" }), { mode: 0o600 });
      const ticked = new Set<AgentId>(["claude", "codex"]);
      const runner = new AgentRunner(runnerFile, {
        env: { PATH: `${dir}:${process.env.PATH}` },
        tmpDir: dir,
        whoWorks: (saved) => ({ id: saved && ticked.has(saved) ? saved : "codex", state: "connected" }),
      });
      runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 4000 });
      assert.equal(runner.chatAgent()?.agent, "claude");
      assert.equal(runner.status().chatAgent, "claude");

      // Untick Claude -> falls back to Codex for status, chatAgent, and every task.
      ticked.delete("claude");
      assert.equal(runner.chatAgent()?.agent, "codex");
      assert.equal(runner.status().chatAgent, "codex");
      assert.equal(runner.enqueue({ id: "t-fallback", eventType: "design_film", filmId: "f1", prompt: "hi" }), true);
      await runner.whenIdle();
    });
  });

  it("blocks a runner task without starting when decide returns blocked, exposing alternatives on lastResult", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(dir, "claude", "exit 0");
      writeExecutable(dir, "codex", "exit 0");
      const runnerFile = path.join(dir, "agent.json");
      fs.writeFileSync(runnerFile, JSON.stringify({ agent: "claude" }), { mode: 0o600 });
      const runner = new AgentRunner(runnerFile, {
        env: { PATH: `${dir}:${process.env.PATH}` },
        tmpDir: dir,
        decide: async () => ({
          blocked: {
            agent: "claude",
            state: "allowance_empty",
            message: "Allowance empty, back at 03:47.",
            alternatives: [{ id: "codex", name: "ChatGPT" }],
          },
        }),
      });
      runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 4000 });
      assert.equal(runner.enqueue({ id: "t-blocked", eventType: "design_film", filmId: "f1", prompt: "hi" }), true);
      await runner.whenIdle();
      const last = runner.status().lastResult;
      assert.equal(last?.ok, false);
      assert.equal(last?.summary, "Allowance empty, back at 03:47.");
      assert.deepEqual(last?.alternatives, [{ id: "codex", name: "ChatGPT" }]);
    });
  });

  it("lets an explicit ticked choice beat a pin, switches chat session cleanly both ways, and drops an unticked pin", async () => {
    await withTempDir(async (dir) => {
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id) =>
          id === "claude" || id === "codex" ? { state: "connected", models: [] } : { state: "not_installed", models: [] },
      });
      await manager.list();
      await manager.setEnabled("claude", true);
      await manager.setEnabled("codex", true);

      // Explicit ticked choice (codex) beats pinned claude conversation.
      assert.equal((await manager.decideAgent("codex", "claude")).agent, "codex");

      // Switching back to claude picks claude.
      assert.equal((await manager.decideAgent("claude", "codex")).agent, "claude");

      // Unticked pinned maker (claude) must NOT run through the pin -> falls through to ticked codex.
      await manager.setEnabled("claude", false);
      assert.equal((await manager.decideAgent(null, "claude")).agent, "codex");

      // Runner-level chat switch: Claude chat -> choose ChatGPT -> old session id NOT passed -> back to Claude.
      const seen: Array<{ agent: AgentId; session?: string; prompt: string }> = [];
      let choice: AgentId | null = "claude";
      let storedSession: { agent: AgentId; id: string } | undefined = { agent: "claude", id: "sess-claude-1" };
      const runnerFile = path.join(dir, "agent.json");
      writeExecutable(dir, "claude", "exit 0");
      // A chat turn with ChatGPT goes through its app-server, so the stand-in speaks it.
      installFakeCodex(dir);
      const runner = new AgentRunner(runnerFile, {
        env: { PATH: `${dir}:${process.env.PATH}` },
        tmpDir: dir,
        decide: (saved, pinned) => manager.decideAgent(saved, pinned),
      });
      runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 4000 });
      await manager.setEnabled("claude", true);

      const sendTurn = async (id: string) => {
        if (choice) runner.choose(choice);
        runner.enqueue({
          id,
          eventType: "studio_chat",
          filmId: "f1",
          prompt: "",
          pinnedAgent: storedSession?.agent,
          conversation: {
            begin: (agent) => {
              const session = storedSession?.agent === agent ? storedSession.id : undefined;
              const prompt = session ? "follow-up" : "earlier messages + follow-up";
              seen.push({ agent, session, prompt });
              return { prompt, folder: dir, session };
            },
            onEvent: () => {},
            end: (res) => {
              if (res.ok) storedSession = { agent: seen[seen.length - 1].agent, id: `sess-${seen[seen.length - 1].agent}` };
            },
          },
        });
        await runner.whenIdle();
      };

      choice = "codex";
      await sendTurn("m-2");
      assert.equal(seen[0].agent, "codex");

      choice = "claude";
      await sendTurn("m-3");
      assert.equal(seen[1].agent, "claude");
      assert.equal(seen[1].session, undefined);
      assert.match(seen[1].prompt, /earlier messages/);
    });
  });

  it("re-probes freshly before blocking when cached failure is older than 30s or refillsAt passed (Fix 3)", async () => {
    await withTempDir(async (dir) => {
      let nowMs = Date.parse("2026-12-27T00:00:00.000Z");
      let codexState: "allowance_empty" | "connected" = "allowance_empty";
      let codexCalls = 0;
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        now: () => new Date(nowMs).toISOString(),
        nowMs: () => nowMs,
        probe: async (id) => {
          if (id === "codex") {
            codexCalls += 1;
            return codexState === "allowance_empty"
              ? { state: "allowance_empty", refillsAt: "2026-12-27T00:05:00.000Z", message: "empty", models: [] }
              : { state: "connected", message: "back", models: [] };
          }
          return { state: "not_installed", models: [] };
        },
      });
      await manager.list();
      await manager.setEnabled("codex", true);
      assert.equal(codexCalls, 1);

      // Fresh (< 30s, before refillsAt): blocks immediately without re-probing.
      nowMs = Date.parse("2026-12-27T00:00:10.000Z");
      assert.equal((await manager.decideAgent("codex")).blocked?.agent, "codex");
      assert.equal(codexCalls, 1);

      // Older than 30s and maker has recovered: re-probes freshly and allows run!
      codexState = "connected";
      nowMs = Date.parse("2026-12-27T00:00:35.000Z");
      assert.equal((await manager.decideAgent("codex")).agent, "codex");
      assert.equal(codexCalls, 2);
    });
  });

  it("cancels a task waiting in decide() and recovers cleanly if decide() throws", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(dir, "claude", "exit 0");
      const runnerFile = path.join(dir, "agent.json");
      let release!: (d: { agent: AgentId }) => void;
      const runner = new AgentRunner(runnerFile, {
        env: { PATH: `${dir}:${process.env.PATH}` },
        tmpDir: dir,
        decide: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      });
      runner.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 4000 });
      let started = false;
      runner.enqueue({
        id: "t-cancel-decide",
        eventType: "design_film",
        filmId: "f1",
        prompt: "hi",
        conversation: {
          begin: () => {
            started = true;
            return { prompt: "hi", folder: dir };
          },
          onEvent: () => {},
          end: () => {},
        },
      });
      await new Promise((r) => setImmediate(r));
      assert.equal(runner.cancel("t-cancel-decide"), true);
      release({ agent: "claude" });
      await runner.whenIdle();
      assert.equal(started, false);
      assert.equal(runner.status().lastResult?.cancelled, true);

      // A decide() that throws must fail the task with a plain sentence and let the next queued task run.
      let call = 0;
      const runner2 = new AgentRunner(path.join(dir, "agent2.json"), {
        env: { PATH: `${dir}:${process.env.PATH}` },
        tmpDir: dir,
        decide: async () => {
          call += 1;
          if (call === 1) throw new Error("Probe crashed unexpectedly.");
          return { agent: "claude" };
        },
      });
      runner2.noteStudioAddress({ address: "127.0.0.1", family: "IPv4", port: 4000 });
      const ends: Array<{ id: string; ok: boolean; summary: string }> = [];
      runner2.enqueue({
        id: "t-throw",
        eventType: "studio_chat",
        filmId: "f1",
        prompt: "",
        conversation: {
          begin: () => ({ prompt: "hi", folder: dir }),
          onEvent: () => {},
          end: (res) => ends.push({ id: "t-throw", ok: res.ok, summary: res.summary }),
        },
      });
      runner2.enqueue({
        id: "t-after-throw",
        eventType: "studio_chat",
        filmId: "f1",
        prompt: "",
        conversation: {
          begin: () => ({ prompt: "hi", folder: dir }),
          onEvent: () => {},
          end: (res) => ends.push({ id: "t-after-throw", ok: res.ok, summary: res.summary }),
        },
      });
      await runner2.whenIdle();
      assert.equal(ends.length, 2);
      assert.equal(ends[0].ok, false);
      assert.match(ends[0].summary, /Probe crashed unexpectedly/i);
      assert.equal(ends[1].ok, true);
    });
  });

  it("validates model and effort against the probe, persists effort, and passes official flags/ACP options", async () => {
    await withTempDir(async (dir) => {
      // Claude command line flag
      const cmdWithEffort = agentCommand("claude", "hi", { mcpUrl: "http://127.0.0.1:1/api/mcp", scratch: dir, model: "claude-opus-5", effort: "high" });
      assert.deepEqual(cmdWithEffort.args.slice(-4), ["--model", "claude-opus-5", "--effort", "high"]);
      const cmdNoEffort = agentCommand("claude", "hi", { mcpUrl: "http://127.0.0.1:1/api/mcp", scratch: dir });
      assert.equal(cmdNoEffort.args.includes("--effort"), false);

      // validateChoice checks model and per-model effort list
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async (id) =>
          id === "claude"
            ? {
                state: "connected",
                models: [
                  { id: "claude-opus-5", name: "Opus 5", efforts: ["low", "high"] },
                  { id: "claude-haiku-4-5-20251001", name: "Haiku 4.5", efforts: [] },
                ],
              }
            : { state: "connected", models: [] },
      });
      await manager.list();
      assert.equal(await manager.validateChoice("claude", "claude-opus-5", "high"), null);
      // An unknown full model id passes through so typed model names keep working.
      assert.equal(await manager.validateChoice("claude", "claude-sonnet-4-5-20250929"), null);
      assert.equal(await manager.validateChoice("claude", "claude-sonnet-4-5-20250929", "high"), null);
      assert.match((await manager.validateChoice("claude", "claude-haiku-4-5-20251001", "high")) ?? "", /does not offer thinking level/i);
      assert.equal(await manager.validateChoice("codex", "any-model", "high"), null);
      assert.match((await manager.validateChoice("claude", "--dangerous")) ?? "", /does not begin with a dash/);
      const codexTask = agentCommand("codex", "hi", { mcpUrl: "http://127.0.0.1:1/api/mcp", scratch: dir, model: "gpt-6-sol", effort: "high" }).args;
      assert.ok(codexTask.includes('model_reasoning_effort="high"'), "the level never reached codex");

      // Runner persists and restores effort
      writeExecutable(dir, "claude", "exit 0");
      const runnerFile = path.join(dir, "agent.json");
      const r1 = new AgentRunner(runnerFile, { env: { PATH: `${dir}:${process.env.PATH}` }, tmpDir: dir });
      r1.choose("claude", "claude-opus-5", "high");
      assert.equal(r1.status().effort, "high");
      const r2 = new AgentRunner(runnerFile, { env: { PATH: `${dir}:${process.env.PATH}` }, tmpDir: dir });
      assert.equal(r2.status().model, "claude-opus-5");
      assert.equal(r2.status().effort, "high");

      // acpDriver sets thought_level using the updated configOptions returned after changing the model.
      const setLog = path.join(dir, "acp-set.log");
      fs.writeFileSync(
        path.join(dir, "agy"),
        `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "--version") { console.log("1.6.4"); process.exit(0); }
const cfgModelA = [
  { id: "model", category: "model", type: "select", currentValue: "gemini-helium", options: [{ value: "gemini-helium", name: "Gemini Helium" }, { value: "gemini-4-hydrogen", name: "Gemini Hydrogen" }] },
  { id: "thought_level", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
];
const cfgModelB = [
  { id: "model", category: "model", type: "select", currentValue: "gemini-4-hydrogen", options: [{ value: "gemini-helium", name: "Gemini Helium" }, { value: "gemini-4-hydrogen", name: "Gemini Hydrogen" }] },
  { id: "thought_level", category: "thought_level", type: "select", currentValue: "minimal", options: [{ value: "minimal", name: "Minimal" }, { value: "max", name: "Max" }] },
];
let buf = "";
process.stdin.on("data", (d) => {
  buf += d.toString();
  const lines = buf.split("\\n"); buf = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } } }));
    else if (msg.method === "session/new") console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1", configOptions: cfgModelA } }));
    else if (msg.method === "session/set_config_option") {
      fs.appendFileSync(${JSON.stringify(setLog)}, JSON.stringify(msg.params) + "\\n");
      const next = msg.params.configId === "model" && msg.params.value === "gemini-4-hydrogen" ? cfgModelB : cfgModelA;
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { configOptions: next } }));
    } else if (msg.method === "session/prompt") {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
    }
  }
});
`,
        { mode: 0o755 },
      );
      const outcome = await acpDriver.run(
        {
          agent: "agy",
          prompt: "hi",
          mcpUrl: "http://127.0.0.1:1/api/mcp",
          scratch: dir,
          model: "gemini-4-hydrogen",
          effort: "max",
          env: { PATH: `${dir}:${process.env.PATH}` },
          timeoutMs: 5000,
          killGraceMs: 500,
          cancelWaitMs: 500,
          idleTimeoutMs: 5000,
        },
        () => {},
        new AbortController().signal,
      );
      assert.equal(outcome.ok, true, outcome.output);
      const logged = fs.readFileSync(setLog, "utf8");
      assert.match(logged, /"configId":"model","value":"gemini-4-hydrogen"/);
      assert.match(logged, /"configId":"thought_level","value":"max"/);
    });
  });

  it("reports checking: true in snapshot() while re-checking after sign-in exits", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(dir, "codex", "exit 0");
      let closeHandler: (() => void) | undefined;
      let releaseRecheck!: (res: ProbeResult) => void;
      let codexCalls = 0;
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: `${dir}:${process.env.PATH}` },
        spawn: (() => {
          const fake = {
            pid: undefined,
            exitCode: null,
            signalCode: null,
            once: (event: string, fn: () => void) => {
              if (event === "close") closeHandler = fn;
              return fake;
            },
            kill: () => true,
          };
          return fake;
        }) as unknown as typeof import("node:child_process").spawn,
        probe: (id) => {
          if (id !== "codex") return Promise.resolve({ state: "not_installed", models: [] });
          codexCalls += 1;
          if (codexCalls === 1) return Promise.resolve({ state: "sign_in_needed", message: "Sign in to ChatGPT to continue.", models: [] });
          return new Promise<ProbeResult>((resolve) => {
            releaseRecheck = resolve;
          });
        },
      });
      await manager.list();
      await manager.startSignIn("codex");
      assert.ok(closeHandler);
      closeHandler();

      // Immediately after sign-in closes, snapshot() must show checking: true until the re-check completes.
      const during = manager.snapshot().find((c) => c.id === "codex")!;
      assert.equal(during.checking, true);
      assert.equal(during.signingIn, undefined);

      releaseRecheck({ state: "connected", message: "Signed in.", models: [] });
      await new Promise((r) => setTimeout(r, 20));
      const after = manager.snapshot().find((c) => c.id === "codex")!;
      assert.equal(after.checking, undefined);
      assert.equal(after.state, "connected");
    });
  });

  it("never offers retired OpenCode models like crux-alpha-free, forgets gone models after a day or on refresh, and ignores plain file-missing errors", async () => {
    await withTempDir(async (dir) => {
      const configFile = path.join(dir, "connections.json");
      let clockMs = Date.parse("2027-01-02T10:00:00.000Z");
      const staleModels = [
        { id: "opencode/crux-alpha-free", name: "OpenCode / Crux Alpha Free", efforts: [], free: true as const },
        { id: "opencode/vanished-free", name: "OpenCode / Vanished Free", efforts: [], free: true as const },
        { id: "opencode/deepseek-v4.1-flash-free", name: "OpenCode / DeepSeek V4.1 Flash Free", efforts: [], free: true as const },
      ];
      const makeManager = () =>
        new ConnectionManager({
          configFile,
          env: { PATH: dir },
          now: () => new Date(clockMs).toISOString(),
          nowMs: () => clockMs,
          probe: (id) =>
            Promise.resolve(
              id === "opencode"
                ? { state: "connected", message: "Connected (free models).", models: staleModels }
                : { state: "not_installed", models: [] },
            ),
        });

      const manager = makeManager();
      const before = (await manager.list()).find((c) => c.id === "opencode")!;
      assert.ok(
        !before.models.some((m) => m.id === "opencode/crux-alpha-free"),
        "retired crux-alpha-free must never be offered even if OpenCode returns it from a stale cache",
      );
      assert.ok(before.models.some((m) => m.id === "opencode/vanished-free"));

      // Plain "does not exist" (such as a missing file) must never hide the model.
      const fileMissing = manager.recordRunFailure(
        "opencode",
        undefined,
        "ENOENT: visuals/missing.svg does not exist",
        { model: "opencode/vanished-free" },
      );
      assert.equal(fileMissing, undefined);
      assert.ok(
        manager.snapshot().find((c) => c.id === "opencode")!.models.some((m) => m.id === "opencode/vanished-free"),
        "plain file-missing error must not drop a model",
      );

      // A genuine gone-model refusal hides it immediately and across restarts within 24 hours.
      const advice = manager.recordRunFailure(
        "opencode",
        undefined,
        "vanished-free is no longer available on OpenCode.",
        { model: "opencode/vanished-free" },
      );
      assert.match(advice?.message ?? "", /no longer available on OpenCode/i);
      assert.equal(advice?.alternatives?.[0]?.model, "opencode/deepseek-v4.1-flash-free");
      assert.ok(!manager.snapshot().find((c) => c.id === "opencode")!.models.some((m) => m.id === "opencode/vanished-free"));

      const restartedSameDay = makeManager();
      const sameDay = (await restartedSameDay.list()).find((c) => c.id === "opencode")!;
      assert.ok(!sameDay.models.some((m) => m.id === "opencode/vanished-free"));

      // After 24 hours, when the maker's live list names the model again, it is offered again.
      clockMs += 24 * 60 * 60 * 1000 + 1000;
      const restartedNextDay = makeManager();
      const nextDay = (await restartedNextDay.list()).find((c) => c.id === "opencode")!;
      assert.ok(nextDay.models.some((m) => m.id === "opencode/vanished-free"), "gone model is forgotten after a day");

      // Explicit refresh (check) also forgets the gone mark immediately when the maker's live list names it.
      restartedNextDay.recordRunFailure(
        "opencode",
        undefined,
        "The model opencode/vanished-free does not exist.",
        { model: "opencode/vanished-free" },
      );
      assert.ok(!restartedNextDay.snapshot().find((c) => c.id === "opencode")!.models.some((m) => m.id === "opencode/vanished-free"));
      const refreshed = await restartedNextDay.check("opencode");
      assert.ok(refreshed.models.some((m) => m.id === "opencode/vanished-free"), "explicit refresh forgets gone models");
      assert.ok(!refreshed.models.some((m) => m.id === "opencode/crux-alpha-free"), "retired crux-alpha-free stays hidden");
    });
  });

  it("parses official agy usage --json into Gemini allowance windows and detects empty allowance", () => {
    const sample = JSON.stringify({
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.823, reset_time: "2027-01-05T15:59:08Z" },
                { id: "gemini-5h", window: "5h", remaining_fraction: 0.292, reset_time: "2027-01-02T09:54:51Z" },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 0.5, reset_time: "2027-01-07T07:18:47Z" }],
            },
          ],
        },
      },
    });
    const parsed = parseAgyUsage(sample);
    assert.deepEqual(parsed, {
      empty: false,
      allowance: {
        usedPercent: 71,
        leftPercent: 29,
        window: "hours",
        resetsAt: "2027-01-02T09:54:51.000Z",
        windows: [
          { usedPercent: 71, leftPercent: 29, window: "hours", resetsAt: "2027-01-02T09:54:51.000Z" },
          { usedPercent: 18, leftPercent: 82, window: "week", resetsAt: "2027-01-05T15:59:08.000Z" },
        ],
      },
    });

    const empty = parseAgyUsage(
      JSON.stringify({
        command: {
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  { id: "gemini-5h", window: "5h", remaining_fraction: 0, reset_time: "2027-01-02T10:00:00Z" },
                  { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.4, reset_time: "2027-01-05T15:00:00Z" },
                ],
              },
            ],
          },
        },
      }),
    );
    assert.equal(empty?.empty, true);
    assert.equal(empty?.refillsAt, "2027-01-02T10:00:00.000Z");
    assert.equal(empty?.allowance?.usedPercent, 100);
    assert.equal(parseAgyUsage("not-json"), null);
    assert.equal(parseAgyUsage("{}"), null);
  });

  it("deletes temporary OpenCode probe sessions via ACP session/delete so probes leave no session trail", async () => {
    await withTempDir(async (dir) => {
      const deletedLog = path.join(dir, "deleted.txt");
      writeExecutable(
        dir,
        "opencode",
        `if [ "$1" = "auth" ]; then echo "OpenCode  OAuth"; exit 0; fi
node -e '
const fs = require("node:fs");
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentInfo: { name: "opencode", version: "2.5.1" }, agentCapabilities: { sessionCapabilities: { delete: {} } } } }));
  } else if (m.method === "session/new") {
    console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { sessionId: "ses_probe_123", configOptions: [{ id: "model", category: "model", type: "select", currentValue: "opencode/deepseek-v4.1-flash-free", options: [{ value: "opencode/deepseek-v4.1-flash-free", name: "OpenCode / DeepSeek V4.1 Flash Free" }] }] } }));
  } else if (m.method === "session/delete") {
    fs.writeFileSync(${JSON.stringify(deletedLog)}, m.params.sessionId);
    console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} }));
  }
});
'`,
      );
      const res = await probeAgent("opencode", { env: { PATH: `${dir}:${process.env.PATH}` }, timeoutMs: 5000 });
      assert.equal(res.state, "connected");
      assert.equal(res.models.length, 1);
      assert.equal(fs.readFileSync(deletedLog, "utf8"), "ses_probe_123");
    });
  });

  it("parses official token usage and live allowance for ACP, Claude, and Codex without guessing missing fields", () => {
    // ACP (Antigravity + OpenCode) includes cached reads/writes in read, keeps output as written, thinking only when > 0.
    assert.deepEqual(
      parseAcpUsage({ inputTokens: 1000, cachedReadTokens: 400, cachedWriteTokens: 100, outputTokens: 250, thoughtTokens: 600, totalTokens: 2350 }),
      { read: 1500, written: 250, thinking: 600, total: 2350 },
    );
    assert.deepEqual(
      parseAcpUsage({ inputTokens: 300, outputTokens: 50, thoughtTokens: 0, totalTokens: 350 }),
      { read: 300, written: 50, total: 350 },
    );
    assert.equal(parseAcpUsage({}), undefined);

    // Claude sums input + cache creation + cache read into read, output into written, and never invents thinking.
    assert.deepEqual(
      parseClaudeUsage({ input_tokens: 120, cache_creation_input_tokens: 800, cache_read_input_tokens: 3000, output_tokens: 210 }),
      { read: 3920, written: 210 },
    );
    assert.equal(parseClaudeUsage(undefined), undefined);

    // Claude live rate_limit_event parses utilization and reset timestamp only when officially reported.
    assert.deepEqual(
      parseClaudeRateLimit({ utilization: 0.42, resetsAt: 1798884000, rateLimitType: "five_hour" }),
      {
        usedPercent: 42,
        leftPercent: 58,
        window: "hours",
        resetsAt: new Date(1798884000 * 1000).toISOString(),
        windows: [{ usedPercent: 42, leftPercent: 58, window: "hours", resetsAt: new Date(1798884000 * 1000).toISOString() }],
      },
    );
    assert.equal(parseClaudeRateLimit({ status: "allowed" }), undefined);

    // Codex separates reasoningOutputTokens from outputTokens when total = input + output (OpenAI Responses API convention).
    assert.deepEqual(
      parseCodexTokenBreakdown({ inputTokens: 5000, cachedInputTokens: 2000, outputTokens: 900, reasoningOutputTokens: 300, totalTokens: 5900 }),
      { read: 5000, written: 600, thinking: 300, total: 5900 },
    );
    assert.deepEqual(
      parseCodexTokenBreakdown({ inputTokens: 5000, outputTokens: 400, reasoningOutputTokens: 0, totalTokens: 5400 }),
      { read: 5000, written: 400, total: 5400 },
    );
  });

  it("updates cached allowance live via ConnectionManager.recordAllowance", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(dir, "codex", "exit 0");
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: `${dir}:${process.env.PATH}` },
        probe: async (id) =>
          id === "codex"
            ? { state: "connected", message: "Signed in.", models: [] }
            : { state: "not_installed", models: [] },
      });
      await manager.list();
      manager.recordAllowance("codex", {
        usedPercent: 48,
        leftPercent: 52,
        window: "hours",
        resetsAt: "2027-01-02T12:00:00.000Z",
      });
      const codex = manager.snapshot().find((c) => c.id === "codex")!;
      assert.equal(codex.state, "connected");
      assert.equal(codex.allowance?.usedPercent, 48);
      assert.equal(codex.allowance?.resetsAt, "2027-01-02T12:00:00.000Z");

      manager.recordAllowance("codex", {
        usedPercent: 100,
        leftPercent: 0,
        window: "hours",
        resetsAt: "2027-01-02T12:00:00.000Z",
      });
      const depleted = manager.snapshot().find((c) => c.id === "codex")!;
      assert.equal(depleted.state, "allowance_empty");
      assert.equal(depleted.refillsAt, "2027-01-02T12:00:00.000Z");
    });
  });

  it("clears a transient probe problem back to connected after a real run succeeds", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(dir, "opencode", "exit 0");
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: `${dir}:${process.env.PATH}` },
        probe: async (id) =>
          id === "opencode"
            ? { state: "problem", message: "OpenCode did not answer in time.", models: [] }
            : { state: "not_installed", models: [] },
      });
      await manager.list();
      assert.equal(manager.snapshot().find((c) => c.id === "opencode")?.state, "problem");
      manager.recordRunSuccess("opencode");
      assert.equal(manager.snapshot().find((c) => c.id === "opencode")?.state, "connected");
    });
  });
});
