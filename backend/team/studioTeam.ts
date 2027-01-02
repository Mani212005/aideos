/**
 * File Description: The one team store and the one team runner of the Studio server, joined to its makers, its tools and its other agent.
 * Inputs and outputs: none -> the shared TeamStore and TeamRunner.
 * Used by: backend/team/routes.ts, backend/agentRun/mcpRoute.ts, backend/studioChat/chat.ts, backend/preview/voiceBoothRoutes.ts, backend/server/routes/voiceover.ts, backend/server/studioServer.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { deliveryTimeline } from "../../src/dl/delivery";
import { liveActivity } from "../agentBridge/liveActivity";
import { openRunLogSession } from "../agentBridge/runLog";
import { connectionManager } from "../agentRun/connections";
import { CONNECTION_LABEL, type AgentId, type Job } from "../agentRun/connectionTypes";
import { agentRunner, RUN_LIMITS } from "../agentRun/runner";
import { runSeat } from "../agentRun/seatRun";
import { environment } from "../env";
import { checkFilm } from "../filmCheck/studioCheck";
import { lastCheckWaitsSentence } from "../diskRoom";
import { readPackageFilm } from "../pipeline/filmStore";
import { readReelFilm } from "../reelCut/store";
import { takeBackAfterKill } from "../filmWatch/agentWrites";
import { readConversation, unbuiltOfChat } from "../studioChat/store";
import { speaking } from "../studioChat/speaking";
import { interruptStoryboardDraw } from "../storyboard/storyboardStore";
import { listVideoPackages, resolvePackageDir } from "../videoPackageLoader";
import { jobPrompt } from "./jobPrompt";
import { TeamRunner, type SeatRefusal, type TeamRunnerDeps } from "./teamRunner";
import { TeamStore } from "./teamStore";
import type { Seat } from "./types";

/** Who checks a film somebody else made, the first ticked one of these. */
const CHECKERS: AgentId[] = ["agy", "claude", "codex"];

let store: TeamStore | null = null;
let runner: TeamRunner | null = null;
let autoVoiceSynthesizer: TeamRunnerDeps["synthesizeVoice"];

/** Registers the Studio server's voice synthesizer so Auto + pasted script can make computer voices without a circular import. */
export function setAutoVoiceSynthesizer(fn: TeamRunnerDeps["synthesizeVoice"]): void {
  autoVoiceSynthesizer = fn;
}

const workMeta = new Map<string, { filmId: string; wishId: string; job: Job; solo: boolean }>();

// One wrapper around runSeat that feeds every team or solo worker's live view and lasting JSONL run log without changing teamRunner.ts.
const observedRunSeat: typeof runSeat = async (options, onEvent, onNote, signal) => {
  let workId: string | null;
  try {
    workId = new URL(options.mcpUrl).searchParams.get("work");
  } catch {
    workId = null;
  }
  const meta = workId ? workMeta.get(workId) : undefined;
  const session =
    meta && workId
      ? openRunLogSession({
          film: meta.filmId,
          runId: workId,
          wishId: meta.wishId,
          job: meta.job,
          source: "team",
          agent: options.agent,
          model: options.model,
          effort: options.effort,
          timeoutMs: options.timeoutMs,
          idleTimeoutMs: options.idleTimeoutMs,
        })
      : null;
  if (meta && workId) {
    liveActivity.startRun({
      filmId: meta.filmId,
      runId: workId,
      wishId: meta.wishId,
      agent: options.agent,
      model: options.model,
      effort: options.effort,
      ...(meta.solo ? {} : { job: meta.job }),
    });
  }
  let ok = false;
  try {
    const outcome = await runSeat(
      options,
      (event) => {
        if (meta && workId) liveActivity.recordEvent(meta.filmId, workId, event);
        session?.onEvent(event);
        onEvent(event);
      },
      onNote,
      signal,
    );
    ok = outcome.ok && !outcome.cancelled;
    if (outcome.sessionLost) session?.recordRetry("The maker lost this session and will restart it.");
    session?.finish(outcome);
    return outcome;
  } catch (error) {
    session?.finish({
      ok: false,
      stop: "error",
      exitCode: null,
      output: "",
      errorText: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    if (meta && workId) liveActivity.endRun(meta.filmId, workId, ok);
  }
};

/** The Studio server's team store: until the owner chooses a team, the model they picked does every job of a film. */
export function teamStore(): TeamStore {
  store ??= new TeamStore({
    // The same answer as the model button of that film gives: the owner's pick, else who its conversation is with.
    everyone: (film) => agentRunner().chatAgent(film ? readConversation(film).session?.agent : undefined) ?? { agent: "claude" },
    // Only the owner's ticks count, never how a maker stands now: a job moves to nobody else by itself.
    checker: ({ agent }) => {
      const ticked = connectionManager().snapshot().filter(({ id, enabled }) => enabled && id !== agent);
      return CHECKERS.filter((id) => ticked.some((one) => one.id === id)).map((id) => ({ agent: id }))[0];
    },
    refuseChoice: (seat) => connectionManager().validateChoice(seat.agent, seat.model, seat.effort),
  });
  return store;
}

// Why the maker of a seat cannot work now. The makers' own rule would pass the work to another ticked one; a seat is the owner's choice, so here that is a refusal.
async function refuseSeat({ agent }: Seat): Promise<SeatRefusal | null> {
  const decision = await connectionManager().decideAgent(agent);
  if (decision.agent === agent) return null;
  if (decision.blocked?.agent === agent) return { message: decision.blocked.message, alternatives: decision.blocked.alternatives };
  const able = (await connectionManager().list()).filter((one) => one.id !== agent && one.enabled && one.state === "connected");
  return { message: `${CONNECTION_LABEL[agent]} is not ticked. Tick it, or give this job to another one.`, alternatives: able.map(({ id }) => ({ id, name: CONNECTION_LABEL[id] })) };
}

// Who else works on a film now.
function busyWith(film: string): string | null {
  if (speaking.has(film)) return "A new line of this film is being spoken right now. The team goes on afterwards.";
  const { running } = agentRunner().status();
  return running?.filmId === film ? `${running.agentLabel} is working on this film now. The team can start afterwards.` : null;
}

// How long the film is in one of its shapes, or undefined while that cannot be told.
function filmSeconds(film: string, format: "long" | "reel"): number | undefined {
  try {
    const doc = format === "reel" ? readReelFilm(film) : readPackageFilm(film);
    return doc ? deliveryTimeline(doc, format).totalFrames / doc.fps : undefined;
  } catch {
    return undefined;
  }
}

/** The Studio server's teams at work. */
export function teamRunner(): TeamRunner {
  if (!runner) {
    runner = new TeamRunner({
      teams: teamStore(),
      runSeat: observedRunSeat,
      turn: { env: { ...environment }, ...RUN_LIMITS, agyMarkerFile: path.resolve(__dirname, "../../.aideos/agy-global-mcp-cleaned") },
      toolsUrl: (id) => {
        const url = agentRunner().mcpUrl();
        return url && `${url}?work=${encodeURIComponent(id)}`;
      },
      refuseSeat,
      busyWith,
      prompt: jobPrompt,
      checkFilm,
      synthesizeVoice: async (film, shape, voice) => {
        if (autoVoiceSynthesizer) await autoVoiceSynthesizer(film, shape, voice);
      },
      roomShort: (film, format) => lastCheckWaitsSentence(filmSeconds(film, format)),
    });
    runner.listenAll((filmId, works) => {
      for (const work of works) {
        workMeta.set(work.id, { filmId, wishId: work.by ?? work.id, job: work.job, solo: work.solo === true });
      }
    });
  }
  return runner;
}

/** At the start of the Studio: takes back the design a message of the chat left half done, and closes the work a team left open, before anybody reads that design. */
export function closeLeftWork(): void {
  for (const film of listVideoPackages()) {
    try {
      const folder = resolvePackageDir(film);
      if (fs.existsSync(path.join(folder, "chat"))) takeBackAfterKill(film, unbuiltOfChat(film));
      if (fs.existsSync(path.join(folder, "work.json"))) teamRunner().list(film);
      for (const fmt of ["long", "reel"] as const) {
        interruptStoryboardDraw(film, fmt, "The Studio was restarted while the storyboard was drawing.");
      }
    } catch (error) {
      console.error(`[Studio] could not close what was left open in ${film}`, error);
    }
  }
}
