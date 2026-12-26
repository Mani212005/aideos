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
import { agentEnvironment } from "./agents";
import {
  isOpencodeFreeModel,
  parseAcpConfigOptions,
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
import type { AgentId } from "./connectionTypes";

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

function mockRes(): { status: number; body: unknown; res: ServerResponse } {
  const out = { status: 0, body: undefined as unknown };
  const res = {} as ServerResponse;
  return {
    get status() {
      return out.status;
    },
    get body() {
      return out.body;
    },
    res,
    _set(status: number, body: unknown) {
      out.status = status;
      out.body = body;
    },
  } as unknown as { status: number; body: unknown; res: ServerResponse };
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
  const res = mockRes().res;
  const handled = handleConnectionRoute(req, res, url, {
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
  it("parses recorded Claude auth status for plan, signed-out, and key modes", () => {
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
      reportsKey: false,
    });

    const planWhileKeySelected = parseClaudeAuthStatus(signedIn, "key");
    assert.equal(planWhileKeySelected.state, "connected");
    assert.equal(planWhileKeySelected.reportsKey, false);
    assert.match(planWhileKeySelected.message, /plan sign-in/i);

    const apiKeySignedIn = JSON.stringify({ loggedIn: true, authMethod: "api_key", apiProvider: "firstParty" });
    const keyRes = parseClaudeAuthStatus(apiKeySignedIn, "key");
    assert.equal(keyRes.state, "connected");
    assert.equal(keyRes.reportsKey, true);
    assert.match(keyRes.message, /API key/i);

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

  it("parses recorded Codex account, model list, and live allowance_empty rate limit", () => {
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
    const emptyLimits = {
      result: {
        ordinaryUsageAllowed: false,
        rateLimits: {
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1798323452 },
          secondary: { usedPercent: 63, windowDurationMins: 10080, resetsAt: 1798855973 },
          rateLimitReachedType: "rate_limit_reached",
        },
      },
    };
    const empty = parseCodexProbe(account, models, emptyLimits);
    assert.equal(empty.state, "allowance_empty");
    assert.equal(empty.refillsAt, new Date(1798323452 * 1000).toISOString());
    assert.deepEqual(empty.models, [{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra", efforts: ["low", "high"] }]);

    const okLimits = {
      result: {
        ordinaryUsageAllowed: true,
        rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1798323452 } },
      },
    };
    const ok = parseCodexProbe(account, models, okLimits);
    assert.equal(ok.state, "connected");
    assert.equal(ok.refillsAt, undefined);
    assert.match(ok.message ?? "", /ChatGPT plus/);

    assert.equal(parseCodexProbe({ result: { account: null, requiresOpenaiAuth: true } }, null, null).state, "sign_in_needed");
    assert.equal(parseCodexProbe(account, models, { error: { code: -32600, message: "auth required" } }).state, "sign_in_needed");
  });

  it("parses separate Antigravity configOptions and filters OpenCode free models", () => {
    const agyConfig = [
      {
        id: "model",
        category: "model",
        type: "select",
        options: [
          { value: "gemini-helium", name: "Gemini Helium" },
          { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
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
    assert.equal(isOpencodeFreeModel("deepseek/deepseek-v4-pro"), false);
    assert.deepEqual(parseOpencodeAuthList("DeepSeek  API key                     stored\n"), ["DeepSeek key"]);
  });

  it("redacts emails and secret-like tokens and respects Claude authMode env filtering", () => {
    assert.equal(redactProbeText("Signed in as alice@example.com with sk-1234567890abcdef"), "Signed in as [email] with [secret]");
    const env = { ANTHROPIC_API_KEY: "test-key", PATH: "/usr/bin" };
    assert.equal("ANTHROPIC_API_KEY" in agentEnvironment("claude", env), false);
    assert.equal("ANTHROPIC_API_KEY" in agentEnvironment("claude", env, { claudeAuthMode: "plan" }), false);
    assert.equal(agentEnvironment("claude", env, { claudeAuthMode: "key" }).ANTHROPIC_API_KEY, "test-key");
  });

  it("treats recorded PR 426 Antigravity ACP errors as sign_in_needed", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(
        dir,
        "agy",
        `if [[ "$1" == "--version" ]]; then echo "1.6.4"; exit 0; fi
if [[ "$1" == "login" ]]; then echo "Signed in"; exit 0; fi
while IFS= read -r line; do
  if [[ "$line" == *'"method":"initialize"'* ]]; then
    echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"authMethods":[]}}'
  elif [[ "$line" == *'"method":"session/new"'* ]]; then
    echo '{"jsonrpc":"2.0","id":3,"error":{"code":-32000,"message":"Authentication required"}}'
  fi
done`,
      );
      const res = await probeAgent("agy", { env: { PATH: `${dir}:${process.env.PATH}` }, timeoutMs: 3000 });
      assert.equal(res.state, "sign_in_needed");
    });

    await withTempDir(async (dir) => {
      writeExecutable(
        dir,
        "agy",
        `if [[ "$1" == "--version" ]]; then echo "1.6.4"; exit 0; fi
if [[ "$1" == "login" ]]; then echo "Signed in"; exit 0; fi
while IFS= read -r line; do
  if [[ "$line" == *'"method":"initialize"'* ]]; then
    echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"authMethods":[]}}'
  elif [[ "$line" == *'"method":"session/new"'* ]]; then
    echo '{"jsonrpc":"2.0","id":3,"error":{"code":-32603,"message":"No browser is available to sign in"}}'
  fi
done`,
      );
      const res = await probeAgent("agy", { env: { PATH: `${dir}:${process.env.PATH}` }, timeoutMs: 3000 });
      assert.equal(res.state, "sign_in_needed");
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

      // setClaudeAuthMode re-probes without forcing a fresh model fetch when version matches
      const switched = await manager.setClaudeAuthMode("key");
      assert.equal(switched.authMode, "key");
      assert.equal(switched.models[0].id, "model-1");
      assert.equal(calls[1].forceClaudeModels, false);

      const raw = fs.readFileSync(path.join(dir, "connections.json"), "utf8");
      assert.deepEqual(JSON.parse(raw), { claudeAuthMode: "key" });

      // Version bump causes a fresh model fetch even without force
      version = "2.1.342";
      const afterUpgrade = await manager.setClaudeAuthMode("plan");
      assert.equal(afterUpgrade.models[0].id, "model-3");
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

  it("tracks sign-in start/stop with a fake CLI on PATH", async () => {
    await withTempDir(async (dir) => {
      writeExecutable(dir, "codex", "sleep 30");
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: `${dir}:${process.env.PATH}` },
        probe: async () => ({ state: "sign_in_needed", message: "Sign in to Codex to continue.", models: [] }),
      });

      const started = await manager.startSignIn("codex");
      assert.equal(started.signingIn, true);
      const stopped = manager.stopSignIn("codex");
      assert.equal(stopped.signingIn, undefined);
    });
  });

  it("records run sign-in and allowance failures and clears them on success", async () => {
    await withTempDir(async (dir) => {
      const manager = new ConnectionManager({
        configFile: path.join(dir, "connections.json"),
        env: { PATH: dir },
        probe: async () => ({ state: "connected", models: [{ id: "m1", name: "M1", efforts: [] }] }),
      });

      await manager.check("claude");
      manager.recordRunFailure("claude", undefined, "Rate limit hit. Resets at 2026-12-27T12:30:00Z");
      let claude = (await manager.list()).find((c) => c.id === "claude")!;
      assert.equal(claude.state, "allowance_empty");
      assert.equal(claude.refillsAt, "2026-12-27T12:30:00.000Z");

      manager.recordRunFailure("claude", undefined, "Usage limit exceeded.");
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
});
