/**
 * File Description: Unit tests for Fish Tank model shortening, first-three model selection, default/real effort resolution per maker, model switching with nearest effort, and unified attention counting.
 * Inputs and outputs: synthetic Connection/ConnectionModel fixtures and probe outputs -> node:test assertions.
 * Used by: `npm test` and CI unit suite.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { agentCommand } from "../agentRun/agents";
import { parseAcpConfigOptions, parseClaudeInitModels, parseCodexProbe } from "../agentRun/connectionProbes";
import { claudeDocumentedDefaultEffort, defaultEffortFor, effortForRun, nearestEffort, type Connection } from "../agentRun/connectionTypes";
import {
  allowanceSubline,
  attentionSummary,
  chatPickerSeat,
  displaySeat,
  effectiveEffort,
  formatAllowance,
  formatAllowanceWindow,
  formatTokenCount,
  formatTokenUsage,
  makerStatus,
  modelChoicesFor,
  seatWithPickedModel,
  shortModelNames,
  stepEffort,
  sumTokenUsage,
} from "../../editor/src/components/team/teamModels";

function makeConn(partial: Partial<Connection> & Pick<Connection, "id" | "name">): Connection {
  return {
    state: "connected",
    enabled: true,
    installUrl: "https://example.com",
    models: [],
    can: ["orchestrator", "script", "pictures", "flow", "review"],
    paints: false,
    checkedAt: "2026-12-30T00:00:00.000Z",
    ...partial,
  };
}

describe("shortModelNames", () => {
  it("shortens long provider/stamp/parenthetical names without a lookup table and keeps every model unique", () => {
    const gemini = shortModelNames(
      [
        { id: "gemini-4-neon", name: "Gemini Neon" },
        { id: "gemini-4-carbon", name: "Gemini Carbon" },
        { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
        { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
        { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
      ],
      "Gemini",
    );
    assert.equal(gemini.get("gemini-4-neon"), "Neon");
    assert.equal(gemini.get("gemini-4-carbon"), "Carbon");
    assert.equal(gemini.get("gemini-pro-orchestrator-neon"), "Neon \u00b7 Orch.");
    assert.equal(gemini.get("gemini-pro-orchestrator"), "Carbon \u00b7 Orch.");
    assert.equal(gemini.get("claude-opus-5-5"), "Claude Opus 5.5");

    const opencode = shortModelNames(
      [
        { id: "deepseek/v4-pro", name: "DeepSeek / DeepSeek V4 Pro" },
        { id: "deepseek/v4-flash", name: "DeepSeek / DeepSeek V4.1 Flash 1214" },
      ],
      "OpenCode",
    );
    assert.equal(opencode.get("deepseek/v4-pro"), "V4 Pro");
    assert.equal(opencode.get("deepseek/v4-flash"), "V4.1 Flash");
  });

  it("never gives two models the same short name when stamps or providers collide", () => {
    const stampCollision = shortModelNames(
      [
        { id: "ds/flash-a", name: "DeepSeek / DeepSeek V4.1 Flash 1214" },
        { id: "ds/flash-b", name: "DeepSeek / DeepSeek V4.1 Flash 1228" },
      ],
      "OpenCode",
    );
    assert.notEqual(stampCollision.get("ds/flash-a"), stampCollision.get("ds/flash-b"));
    assert.equal(stampCollision.get("ds/flash-a"), "V4.1 Flash 1214");
    assert.equal(stampCollision.get("ds/flash-b"), "V4.1 Flash 1228");

    const vendorCollision = shortModelNames(
      [
        { id: "acme/fast", name: "Acme / Fast" },
        { id: "beta/fast", name: "Beta / Fast" },
      ],
      "OpenCode",
    );
    assert.notEqual(vendorCollision.get("acme/fast"), vendorCollision.get("beta/fast"));

    const identicalNames = shortModelNames(
      [
        { id: "p/alpha", name: "Same Name" },
        { id: "p/beta", name: "Same Name" },
      ],
      "OpenCode",
    );
    assert.notEqual(identicalNames.get("p/alpha"), identicalNames.get("p/beta"));
  });
});

describe("modelChoicesFor", () => {
  it("picks current in-use first, then newest non-older up to 3, keeping older models under All models", () => {
    const claude = makeConn({
      id: "claude",
      name: "Claude",
      models: [
        { id: "default", name: "Default", efforts: ["low", "medium", "high"] },
        { id: "opus", name: "Opus 5.6", efforts: ["low", "medium", "high", "xhigh", "max"] },
        { id: "fable", name: "Fable 5.2", efforts: ["low", "medium", "high", "xhigh", "max"] },
        { id: "sonnet", name: "Sonnet 5.6", efforts: ["low", "medium", "high", "xhigh", "max"] },
        { id: "haiku", name: "Haiku 5.5", efforts: ["low", "medium", "high", "xhigh", "max"] },
        { id: "opus-4-6", name: "Opus 4.6", efforts: ["low", "medium", "high", "max"], older: true },
      ],
    });
    const res = modelChoicesFor(claude, "opus-4-6");
    assert.deepEqual(res.featured.map((m) => m.id), ["opus-4-6", "opus", "fable"]);
    assert.equal(res.hasMore, true);
    assert.equal(res.all.length, 5);

    // When only 2 non-older models exist, no "All models" toggle is needed unless older models exist.
    const small = makeConn({
      id: "opencode",
      name: "OpenCode",
      models: [
        { id: "a", name: "A", efforts: [] },
        { id: "b", name: "B", efforts: [] },
      ],
    });
    const smallRes = modelChoicesFor(small, "a");
    assert.deepEqual(smallRes.featured.map((m) => m.id), ["a", "b"]);
    assert.equal(smallRes.hasMore, false);

    // With 1 current model + 1 older model, featured shows only the 1 current model and older waits behind All models.
    const withOlder = makeConn({
      id: "claude",
      name: "Claude",
      models: [
        { id: "opus", name: "Opus 5.6", efforts: [] },
        { id: "old", name: "Opus 4.6", efforts: [], older: true },
      ],
    });
    const olderRes = modelChoicesFor(withOlder, "opus");
    assert.deepEqual(olderRes.featured.map((m) => m.id), ["opus"]);
    assert.equal(olderRes.hasMore, true);

    // OpenCode free models come first, default to DeepSeek V4.1 Flash Free, carry free/noTools flags, and shorten stamps before "Free".
    const oc = makeConn({
      id: "opencode",
      name: "OpenCode",
      models: [
        { id: "opencode/deepseek-v4.1-flash-free", name: "OpenCode / DeepSeek V4.1 Flash 1214 Free", efforts: ["low", "high"], free: true, usual: true },
        { id: "opencode/big-pickle", name: "OpenCode / Big Pickle", efforts: [], free: true, privacyNote: "OpenCode docs (read 2026-12-30): collected data may be used to improve the model during its free period." },
        { id: "opencode/no-tool-free", name: "OpenCode / No Tool Free", efforts: [], free: true, noTools: true },
        { id: "deepseek/deepseek-flash", name: "DeepSeek / DeepSeek V4.1 Flash 1214", efforts: ["low", "high"] },
      ],
    });
    const ocChoices = modelChoicesFor(oc);
    assert.deepEqual(ocChoices.featured.map((m) => [m.id, m.shortName, Boolean(m.free), Boolean(m.noTools)]), [
      ["opencode/deepseek-v4.1-flash-free", "DeepSeek V4.1 Flash Free", true, false],
      ["opencode/big-pickle", "Big Pickle", true, false],
      ["opencode/no-tool-free", "No Tool Free", true, true],
    ]);
    assert.equal(ocChoices.hasMore, true);
    assert.equal(displaySeat({ agent: "opencode" }, [oc]).shortModel, "DeepSeek V4.1 Flash Free");
    assert.equal(displaySeat({ agent: "opencode" }, [oc]).free, true);
    assert.equal(displaySeat({ agent: "opencode", model: "deepseek/deepseek-flash" }, [oc]).shortModel, "V4.1 Flash");
    assert.equal(displaySeat({ agent: "opencode", model: "deepseek/deepseek-flash" }, [oc]).free, undefined);
  });
});

describe("default thinking level per maker (shown === sent)", () => {
  it("resolves Anthropic documented defaults for Claude and leaves unknown/unversioned Claude models unset", () => {
    const full = ["low", "medium", "high", "xhigh", "max"];
    const models = parseClaudeInitModels([
      { value: "default", resolvedModel: "claude-opus-5-6", displayName: "Default", supportedEffortLevels: full },
      { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus", supportedEffortLevels: full },
      { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable", supportedEffortLevels: full },
      { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet", supportedEffortLevels: full },
      { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku", supportedEffortLevels: full },
      { value: "claude-opus-4-7", resolvedModel: "claude-opus-4-7", displayName: "Opus 4.7", supportedEffortLevels: full, overflow: true },
      { value: "claude-opus-5", resolvedModel: "claude-opus-5", displayName: "Opus 5", supportedEffortLevels: full, overflow: true },
      { value: "claude-fable-5-1", resolvedModel: "claude-fable-5-1", displayName: "Fable 5.1", supportedEffortLevels: full, overflow: true },
      { value: "unversioned", displayName: "Opus", supportedEffortLevels: ["low", "high"] },
    ]);
    assert.equal(defaultEffortFor(models), "medium");
    assert.equal(defaultEffortFor(models, "opus"), "medium");
    assert.equal(defaultEffortFor(models, "fable"), "medium");
    assert.equal(defaultEffortFor(models, "sonnet"), "medium");
    assert.equal(defaultEffortFor(models, "haiku"), "medium");
    assert.equal(defaultEffortFor(models, "claude-opus-4-7"), "xhigh");
    assert.equal(defaultEffortFor(models, "claude-opus-5"), "high");
    assert.equal(defaultEffortFor(models, "claude-fable-5-1"), "high");
    assert.equal(defaultEffortFor(models, "unversioned"), undefined);
    assert.equal(claudeDocumentedDefaultEffort("claude-haiku-4-5-20251001", []), undefined);

    // Shown and sent levels must be identical for every Claude model when saved with effort undefined.
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-effort-test-"));
    try {
      for (const [modelId, expected] of [
        ["opus", "medium"],
        ["claude-opus-4-7", "xhigh"],
        ["claude-opus-5", "high"],
        ["unversioned", undefined],
      ] as const) {
        const shown = effectiveEffort(models, { agent: "claude", model: modelId });
        const sent = effortForRun("claude", modelId, undefined, models);
        assert.equal(shown, expected);
        assert.equal(sent, shown);
        const cmd = agentCommand("claude", "hi", { mcpUrl: "http://127.0.0.1:4000/api/mcp", scratch, model: modelId, effort: sent });
        if (expected) {
          assert.equal(cmd.args[cmd.args.indexOf("--effort") + 1], expected);
        } else {
          assert.equal(cmd.args.includes("--effort"), false);
        }
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("reads real defaultEffort for ChatGPT and Gemini, and leaves OpenCode 'default' unset", () => {
    const codex = parseCodexProbe(
      { result: { account: { type: "chatgpt", planType: "plus" } } },
      {
        result: {
          data: [
            {
              id: "gpt-6.3-astra",
              displayName: "GPT-6.3-Astra",
              isDefault: true,
              defaultReasoningEffort: "low",
              supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }],
            },
          ],
        },
      },
      { result: { ordinaryUsageAllowed: true, rateLimits: {} } },
    );
    assert.equal(defaultEffortFor(codex.models, "gpt-6.3-astra"), "low");
    assert.equal(effectiveEffort(codex.models, { agent: "codex", model: "gpt-6.3-astra" }), "low");
    // ChatGPT runs at its reported defaultReasoningEffort without rewriting the saved seat.
    assert.equal(effortForRun("codex", "gpt-6.3-astra", undefined, codex.models), undefined);

    const agy = parseAcpConfigOptions(
      [
        { id: "model", category: "model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini Neon" }] },
        { id: "thought_level", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
      ],
      [
        { modelId: "gemini-4-neon-low", name: "Gemini Neon (Low)" },
        { modelId: "gemini-4-neon-high", name: "Gemini Neon (High)" },
      ],
    );
    assert.equal(defaultEffortFor(agy.models, "gemini-4-neon"), "high");
    assert.equal(effectiveEffort(agy.models, { agent: "agy", model: "gemini-4-neon" }), "high");
    // Gemini runs at its reported thought_level.currentValue without rewriting the saved seat.
    assert.equal(effortForRun("agy", "gemini-4-neon", undefined, agy.models), undefined);

    const opencode = parseAcpConfigOptions([
      { id: "model", category: "model", type: "select", currentValue: "ds/v4", options: [{ value: "ds/v4", name: "DeepSeek V4" }] },
      {
        id: "effort",
        category: "thought_level",
        type: "select",
        currentValue: "default",
        options: [
          { value: "none", name: "None" },
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
          { value: "max", name: "Max" },
          { value: "default", name: "Default" },
        ],
      },
    ]);
    assert.equal(defaultEffortFor(opencode.models, "ds/v4"), undefined);
    assert.equal(effectiveEffort(opencode.models, { agent: "opencode", model: "ds/v4" }), undefined);
    // First press of + or - on an unset OpenCode model starts in the middle without inventing "usual".
    assert.equal(stepEffort(["none", "low", "high", "max"], undefined, 1), "low");
    assert.equal(stepEffort(["low", "medium", "high"], undefined, -1), "medium");
  });

  it("carries over or snaps to nearest level when switching between models with different effort sets", () => {
    const claude = makeConn({
      id: "claude",
      name: "Claude",
      models: [
        { id: "opus", name: "Opus 5.6", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
        { id: "opus-4-6", name: "Opus 4.6", efforts: ["low", "medium", "high", "max"], defaultEffort: "high" },
        { id: "haiku-4-5", name: "Haiku 4.5", efforts: [] },
      ],
    });
    const opencode = makeConn({
      id: "opencode",
      name: "OpenCode",
      models: [{ id: "ds/v4", name: "DeepSeek / DeepSeek V4 Pro", efforts: ["none", "low", "high", "max"] }],
    });

    // Switching from Opus 5.6 (xhigh) to Opus 4.6 (no xhigh) picks nearest (prefers max on tie so never lowers).
    assert.equal(nearestEffort(["low", "medium", "high", "max"], "xhigh"), "max");
    assert.deepEqual(
      seatWithPickedModel({ agent: "claude", model: "opus", effort: "xhigh" }, claude, claude, "opus-4-6"),
      { agent: "claude", model: "opus-4-6", effort: "max" },
    );

    // Switching from Opus 5.6 (saved without effort -> medium) to OpenCode (no medium) picks nearest ("high", never lowering).
    assert.deepEqual(
      seatWithPickedModel({ agent: "claude", model: "opus" }, claude, opencode, "ds/v4"),
      { agent: "opencode", model: "ds/v4", effort: "high" },
    );

    // Switching to a model with no effort levels drops effort.
    assert.deepEqual(
      seatWithPickedModel({ agent: "claude", model: "opus", effort: "high" }, claude, claude, "haiku-4-5"),
      { agent: "claude", model: "haiku-4-5" },
    );

    // Picking an OpenCode model when no previous effort was set leaves effort unset (never invents one).
    assert.deepEqual(
      seatWithPickedModel({ agent: "opencode", model: "ds/v4" }, opencode, opencode, "ds/v4"),
      { agent: "opencode", model: "ds/v4" },
    );
    assert.equal(displaySeat({ agent: "opencode", model: "ds/v4" }, [opencode]).effort, undefined);
  });
});

describe("attentionSummary", () => {
  it("gives the exact same count to both header and Subscriptions button, and ignores unused un-installed makers", () => {
    const claude = makeConn({ id: "claude", name: "Claude", state: "connected", enabled: true });
    const gemini = makeConn({ id: "agy", name: "Gemini", state: "sign_in_needed", enabled: true });
    const opencode = makeConn({ id: "opencode", name: "OpenCode", state: "not_installed", enabled: false });

    // Two fish share signed-out Gemini -> 1 subscription needs attention in both header and footer.
    const twoFishOneMaker = attentionSummary(
      [claude, gemini, opencode],
      [{ agent: "claude" }, { agent: "agy" }, { agent: "agy" }],
      false,
    );
    assert.equal(twoFishOneMaker.count, 1);
    assert.equal(twoFishOneMaker.headerText, "1 needs attention");
    assert.equal(twoFishOneMaker.subscriptionsText, "Subscriptions (1)");

    // Unused not-installed OpenCode does not trigger any warning.
    const healthy = attentionSummary([claude, opencode], [{ agent: "claude" }], false);
    assert.equal(healthy.count, 0);
    assert.equal(healthy.headerText, "Team ready");
    assert.equal(healthy.subscriptionsText, "Subscriptions");

    // A fish assigned to a switched-off maker counts as 1 needing attention.
    const switchedOff = attentionSummary(
      [{ ...claude, enabled: false }, opencode],
      [{ agent: "claude" }],
      false,
    );
    assert.equal(switchedOff.count, 1);
    assert.equal(switchedOff.headerText, "1 needs attention");
    assert.equal(switchedOff.subscriptionsText, "Subscriptions (1)");
  });
});

describe("chatPickerSeat", () => {
  it("shows the solo working model instead of an unrelated default chat seat", () => {
    const codexSeat = { agent: "codex" as const, model: "gpt-6.3-astra" };
    const neonSeat = { agent: "agy" as const, model: "gemini-4-neon" };
    const soloTeam = {
      orchestrator: neonSeat,
      script: neonSeat,
      pictures: neonSeat,
      flow: neonSeat,
      review: neonSeat,
    };

    const whileWorking = chatPickerSeat({
      open: { lead: { solo: true, seat: neonSeat } },
      who: "team",
      seat: codexSeat,
      team: soloTeam,
      trouble: "ChatGPT is out of allowance.",
      troubleFor: () => null,
    });
    assert.equal(whileWorking.who, "alone");
    assert.deepEqual(whileWorking.seat, neonSeat);
    assert.equal(whileWorking.trouble, null, "never leaks unrelated chat seat trouble onto the active worker");

    // Idle in team mode with a solo film team still shows the film's single model.
    const idleSoloTeam = chatPickerSeat({
      open: null,
      who: "team",
      seat: codexSeat,
      team: soloTeam,
      trouble: null,
    });
    assert.equal(idleSoloTeam.who, "alone");
    assert.deepEqual(idleSoloTeam.seat, neonSeat);

    // Idle in alone mode keeps the chat seat.
    const idleAlone = chatPickerSeat({
      open: null,
      who: "alone",
      seat: codexSeat,
      team: soloTeam,
      trouble: null,
    });
    assert.equal(idleAlone.who, "alone");
    assert.deepEqual(idleAlone.seat, codexSeat);
  });
});

describe("token usage and maker allowance formatting", () => {
  it("formats official token counts honestly and says 'not reported' when absent", () => {
    assert.equal(formatTokenCount(0), "0");
    assert.equal(formatTokenCount(840), "840");
    assert.equal(formatTokenCount(12_400), "12.4k");
    assert.equal(formatTokenCount(124_600), "125k");
    assert.equal(formatTokenCount(1_250_000), "1.3M");

    assert.equal(formatTokenUsage(undefined), "not reported");
    assert.equal(formatTokenUsage({}), "not reported");
    assert.equal(formatTokenUsage({ read: 12_400, written: 840 }), "12.4k read \u00b7 840 written");
    assert.equal(
      formatTokenUsage({ read: 12_400, written: 840, thinking: 3_100 }),
      "12.4k read \u00b7 840 written \u00b7 3.1k thinking",
    );
    assert.equal(formatTokenUsage({ total: 950 }), "950 tokens");

    const summed = sumTokenUsage([
      { read: 1000, written: 200 },
      undefined,
      { read: 500, written: 100, thinking: 300 },
    ]);
    assert.deepEqual(summed, { read: 1500, written: 300, thinking: 300 });
  });

  it("formats maker allowance percent used and reset times, or 'Allowance: not reported' when silent", () => {
    const now = new Date(2027, 0, 2, 10, 0); // Saturday Jan 2, 2027 10:00 local
    const sameDay = new Date(2027, 0, 2, 15, 24).toISOString();
    const otherDay = new Date(2027, 0, 5, 21, 29).toISOString();

    assert.equal(
      formatAllowanceWindow({ usedPercent: 71, leftPercent: 29, window: "hours", resetsAt: sameDay }, now),
      "71% used, back 15:24",
    );

    const gemini = makeConn({
      id: "agy",
      name: "Gemini",
      allowance: {
        usedPercent: 71,
        leftPercent: 29,
        window: "hours",
        resetsAt: sameDay,
        windows: [
          { usedPercent: 71, leftPercent: 29, window: "hours", resetsAt: sameDay },
          { usedPercent: 18, leftPercent: 82, window: "week", resetsAt: otherDay },
        ],
      },
    });
    assert.equal(makerStatus(gemini, true, now).text, "71% used, back 15:24");
    assert.match(allowanceSubline(gemini, now) ?? "", /^18% of week used, back \w{3} 21:29$/);
    assert.match(formatAllowance(gemini, now), /^71% used, back 15:24 \u00b7 18% of week used, back \w{3} 21:29$/);

    const claude = makeConn({ id: "claude", name: "Claude" });
    assert.equal(makerStatus(claude, true, now).text, "Connected");
    assert.equal(allowanceSubline(claude, now), "Allowance: not reported");
    assert.equal(formatAllowance(claude, now), "Allowance: not reported");

    const empty = makeConn({ id: "codex", name: "ChatGPT", state: "allowance_empty", refillsAt: sameDay });
    assert.equal(makerStatus(empty, true, now).text, "100% used, back 15:24");
    assert.equal(formatAllowance(empty, now), "100% used, back 15:24");
  });
});
