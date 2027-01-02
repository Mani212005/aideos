/**
 * File Description: One turn of one agent: picks the driver that fits the maker, runs it with the owner's model and thinking level, tells the connections how it went, and says what to do when the maker could not work. It holds no queue and no task; whoever has those calls it.
 * Inputs and outputs: a seat (maker, model, thinking level), a prompt, a folder, an MCP address and an abort signal -> run events and one outcome with a hint and the makers that could take over.
 * Used by: backend/agentRun/runner.ts.
 */

import { acpDriver } from "./acpDriver";
import { removeStaleAgyServerOnce } from "./agyMigration";
import { runFailureHint, type RunAgent } from "./agents";
import { claudeChatDriver } from "./claudeChatDriver";
import { codexChatDriver } from "./codexChatDriver";
import { connectionManager, type RunFailureAdvice } from "./connections";
import { effortForRun, modelForRun, type AgentAlternative } from "./connectionTypes";
import type { AgentDriver, DriverRunOptions, RunEvent, RunOutcome } from "./driver";
import { acpLaunchFor } from "./launchTable";
import { oneShotDriver } from "./oneShotDriver";

/** The makers with a driver of their own for a conversation. Any other one without an ACP row runs through the one-shot driver. */
const CHAT_DRIVERS: Partial<Record<RunAgent, AgentDriver>> = { claude: claudeChatDriver, codex: codexChatDriver };

/** What one turn needs: what the driver takes, without what this file works out itself. */
interface SeatRunOptions extends Omit<DriverRunOptions, "claudeAuthMode"> {
  /** Written once the owner's old global aideos server was taken out of Antigravity's settings. */
  agyMarkerFile: string;
}

/** How a turn ended, with what the owner can do about it. */
interface SeatOutcome extends RunOutcome {
  /** True when it was stopped from here, whatever the agent answered afterwards. */
  cancelled: boolean;
  /** Ticked and connected makers that could take over, when this one cannot go on. */
  alternatives?: AgentAlternative[];
}

/** Runs one turn on the maker of the seat. */
export async function runSeat(options: SeatRunOptions, onEvent: (event: RunEvent) => void, onNote: (note: string) => void, signal: AbortSignal): Promise<SeatOutcome> {
  const { agyMarkerFile, ...turn } = options;
  const { agent } = turn;
  const driver: AgentDriver = acpLaunchFor(agent) ? acpDriver : (turn.conversation && CHAT_DRIVERS[agent]) || oneShotDriver;
  if (agent === "agy") {
    const note = await removeStaleAgyServerOnce(turn.env, agyMarkerFile);
    if (note) onNote(note);
  }
  const claudeAuthMode = agent === "claude" ? connectionManager().claudeAuthMode() : undefined;
  const resolvedModel = modelForRun(agent, turn.model, agent === "opencode" ? connectionManager().cachedModels("opencode") : []);
  // For Claude, a saved seat without an effort shows Anthropic's documented default for that model; send that exact level so display and run never disagree.
  const resolvedEffort = effortForRun(agent, resolvedModel, turn.effort, agent === "claude" ? connectionManager().cachedModels("claude") : []);
  const ran: RunOutcome = await driver.run(
    {
      ...turn,
      ...(resolvedModel ? { model: resolvedModel } : {}),
      ...(resolvedEffort ? { effort: resolvedEffort } : {}),
      ...(claudeAuthMode ? { claudeAuthMode } : {}),
    },
    (event) => {
      if (event.type === "allowance") connectionManager().recordAllowance(agent, event.allowance);
      onEvent(event);
    },
    signal,
  );
  const cancelled = signal.aborted;
  const ok = ran.ok && !cancelled;
  const usedModel = ran.actualModel ?? resolvedModel;
  let advice: RunFailureAdvice | undefined;
  if (!cancelled) {
    if (ok) connectionManager().recordRunSuccess(agent);
    else {
      advice = connectionManager().recordRunFailure(agent, ran.stop, ran.errorText ?? "", {
        model: usedModel,
        models: ran.sessionModels,
        errorName: ran.errorName,
      });
    }
  }
  const blocked = ok || cancelled ? undefined : connectionManager().blockedNow(agent);
  const hint =
    ok || cancelled
      ? null
      : (ran.hint ?? advice?.message ?? (blocked?.state === "allowance_empty" ? blocked.message : runFailureHint(agent, ran.output, usedModel)));
  const alternatives = advice?.alternatives ?? blocked?.alternatives;
  return { ...ran, ok, cancelled, stop: cancelled ? "cancelled" : ran.stop, hint: hint ?? undefined, ...(alternatives ? { alternatives } : {}) };
}
