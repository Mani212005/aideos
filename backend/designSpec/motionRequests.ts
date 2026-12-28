/**
 * File Description: Ask - the Look stage's requests to the agent for one shot (they started as Motion you describe).
 * The owner says what should move in a shot; the request goes to their connected coding agent as a
 * shot-focused design task (or, with no agent, to the server model), which edits the film's
 * design.json and artwork and builds until the design check passes. Every request is recorded in
 * videos/<id>/design/motion-requests.json with a snapshot of the design it replaced, so the studio
 * can show what came of it and revert it.
 * Inputs and outputs: film id, shot id, and owner motion prompt -> dispatched design task and recorded motion request snapshot.
 * Used by: backend/server/routes/design.ts, backend/designSpec/motionRequests.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import type { Film } from "../../src/dl/schema";
import { dispatchTask, reachedAgent } from "../agentBridge/dispatcher";
import { errorMessage, isFileNotFound } from "../fsErrors";
import { taskQueue } from "../agentBridge/taskQueue";
import { shotLookContext } from "../agentBridge/contextBuilder";
import { readFilm, remakeFilm } from "../pipeline/filmStore";
import { buildDesign, readDesignStatus } from "./build";
import { designDir, newRequestId } from "./buildRecord";
import { closeBuildRequest, openBuildRequest } from "./buildRecord";
import { writeDesignBrief } from "./brief";
import { designWithServerModel } from "./designer";
import type { DesignLlmCaller } from "../pipeline/deliveryTypes";
import type { DesignSource } from "./compile";

/** One described motion and what came of it. */
export interface MotionRequest {
  id: string;
  filmId: string;
  shotId: string;
  prompt: string;
  at: string;
  by: "agent" | "server-model" | "none";
  state: "sent" | "passed" | "failed" | "undelivered" | "reverted";
  message?: string;
  taskId?: string;
  /** True when a design existed before this request (its snapshot is in design/history/). */
  hadDesign: boolean;
  /** Who made the design this request replaced, so a revert keeps its label. */
  prevSource?: DesignSource;
}

// The request log for a film.
function logFile(filmId: string): string {
  return path.join(designDir(filmId), "motion-requests.json");
}

// The snapshot of the design a request replaced.
function snapshotFile(filmId: string, requestId: string): string {
  return path.join(designDir(filmId), "history", `${requestId}.json`);
}

// Reads a film's request log, newest first: empty when none was written yet. A log that cannot be read or parsed is an error, so a later write never replaces the earlier requests with one.
function readLog(filmId: string): MotionRequest[] {
  const file = logFile(filmId);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (isFileNotFound(err)) return [];
    throw new Error(`Could not read the motion request log ${file}: ${errorMessage(err)}`);
  }
  try {
    return JSON.parse(text) as MotionRequest[];
  } catch (err) {
    throw new Error(`The motion request log ${file} is damaged (${errorMessage(err)}); fix or remove it first, so the earlier requests are not lost.`);
  }
}

// Writes a film's request log.
function writeLog(filmId: string, log: MotionRequest[]): void {
  fs.mkdirSync(designDir(filmId), { recursive: true });
  fs.writeFileSync(logFile(filmId), JSON.stringify(log.slice(0, 50), null, 2) + "\n");
}

// Updates one request in the log.
function update(filmId: string, id: string, patch: Partial<MotionRequest>): MotionRequest | undefined {
  const log = readLog(filmId);
  const i = log.findIndex((r) => r.id === id);
  if (i < 0) return undefined;
  log[i] = { ...log[i], ...patch };
  writeLog(filmId, log);
  return log[i];
}

/** How long an agent may work on a request before a failing build is taken as its answer. */
const AGENT_GIVE_UP_MS = 30 * 60 * 1000;

// True when the agent's task for a request has ended (completed or failed).
function taskEnded(taskId: string | undefined): boolean {
  const status = taskId ? taskQueue.getTask(taskId)?.status : undefined;
  return status === "completed" || status === "failed";
}

/**
 * Lists a film's requests, newest first. A request an agent is working on is settled from the
 * design build record that carries its id. A passing build settles it (the build only changes
 * the film on a pass). Otherwise the request fails once the agent's task has ended or it has waited too long, with
 * the last build's error or, when no current build answered it, a note saying so; until then it stays "sent".
 */
export function listMotionRequests(filmId: string, now: () => number = Date.now): MotionRequest[] {
  const log = readLog(filmId);
  const status = readDesignStatus(filmId);
  let changed = false;
  for (const r of log) {
    if (r.state !== "sent" || r.by !== "agent") continue;
    // A build answers a request only when it carries that request's id.
    const answer = status && status.requestId === r.id ? status : null;
    const error = answer
      ? answer.errors[0] ?? answer.findings.find((f) => f.severity === "error")?.message ?? "the build failed"
      : "no current design build answered this request";
    if (answer?.state === "passed") {
      r.state = "passed";
      r.message = "built and passed the design check";
      closeBuildRequest(filmId, r.id);
    } else if (taskEnded(r.taskId) || now() - Date.parse(r.at) > AGENT_GIVE_UP_MS) {
      r.state = "failed";
      r.message = error;
      closeBuildRequest(filmId, r.id);
    } else if (answer) {
      const working = `the agent is still working; its last build failed: ${error}`;
      if (r.message === working) continue;
      r.message = working;
    } else {
      continue;
    }
    changed = true;
  }
  if (changed) writeLog(filmId, log);
  return log;
}

/** Options for a request. */
export interface MotionRequestOptions {
  /** Server model for when no agent is connected; null for none. */
  llmCaller?: DesignLlmCaller | null;
  /** Runs the server-model fallback; injectable for tests. */
  runServerModel?: (filmId: string, instruction: string, caller: DesignLlmCaller) => Promise<{ state: string; errors: string[] } | null>;
  /** Sends the task; injectable so tests never reach a live agent session. */
  dispatch?: (opts: Parameters<typeof dispatchTask>[0]) => Promise<{ taskId: string; channels: string[] }>;
}

/** Sends a described motion for one shot to the connected agent, or to the server model. */
export async function requestMotion(film: Film, shotId: string, prompt: string, options: MotionRequestOptions = {}): Promise<MotionRequest> {
  const shot = film.shots.find((s) => s.id === shotId);
  if (!shot) throw new Error(`the film has no shot "${shotId}"`);
  if (!prompt.trim()) throw new Error("describe what should move");

  readLog(film.id); // A log that cannot be read stops the request before anything is copied or sent.
  const id = newRequestId("m");
  const spec = path.join(designDir(film.id), "design.json");
  const hadDesign = fs.existsSync(spec);
  fs.mkdirSync(path.dirname(snapshotFile(film.id, id)), { recursive: true });
  if (hadDesign) fs.copyFileSync(spec, snapshotFile(film.id, id));

  const prev = readFilm(film.id)?.design?.source;
  const look = shotLookContext(film.id, shotId);
  const request: MotionRequest = {
    id,
    filmId: film.id,
    shotId,
    prompt: prompt.trim(),
    at: new Date().toISOString(),
    by: "none",
    state: "sent",
    hadDesign,
    ...(prev && prev !== "templates" ? { prevSource: prev } : {}),
  };
  writeDesignBrief(film.id);
  // The request is open before the agent is asked, so the agent's builds carry its id.
  openBuildRequest(film.id, id);
  const dispatch = await (options.dispatch ?? dispatchTask)({
    eventType: "design_film",
    filmId: film.id,
    filmTitle: film.title,
    customInstruction: request.prompt,
    metadata: { shotId, requestId: id, says: shot.scriptText ?? "", motion: true, ...(look ? { treatment: look.treatment, cast: look.cast } : {}) },
  });
  request.taskId = dispatch.taskId;
  const delivered = reachedAgent(dispatch.channels);

  if (delivered) {
    request.by = "agent";
    request.message = dispatch.channels.includes("agent_run") ? "sent to the agent the studio runs" : "sent to the Firstmate inbox";
    writeLog(film.id, [request, ...readLog(film.id)]);
    return request;
  }

  // Nobody on the agent side will build for this request.
  closeBuildRequest(film.id, id);
  const caller = options.llmCaller;
  if (!caller) {
    request.state = "undelivered";
    request.message = "Nobody is connected who could do this. Connect a subscription in the Studio, then ask again.";
    writeLog(film.id, [request, ...readLog(film.id)]);
    return request;
  }

  request.by = "server-model";
  request.message = "no agent connected; the server model is working on it";
  writeLog(film.id, [request, ...readLog(film.id)]);
  const run = options.runServerModel ?? designWithServerModel;
  const treatment = look ? ` Its planned treatment is "${look.treatment}" and its carried cast is ${look.cast.map((item) => `${item.id} (${item.what})`).join(", ") || "none"}.` : " The shot's checked look-plan treatment and cast are not available, so inspect look.json before changing the design.";
  const instruction = `In shot ${shotId} (it says: "${shot.scriptText ?? ""}"):${treatment} ${request.prompt}. Change only what that shot shows. Keep its planned treatment. A treatment may change only by editing design/look.json and passing aideos look check first.`;
  void run(film.id, instruction, caller)
    .then((status) =>
      update(film.id, id, status?.state === "passed" ? { state: "passed", message: "built and passed the design check (server model)" } : { state: "failed", message: status?.errors[0] ?? "the server model could not produce a passing design" }),
    )
    .catch((err) => update(film.id, id, { state: "failed", message: err instanceof Error ? err.message : String(err) }));
  return request;
}

/** Puts back the design a request replaced and rebuilds the film. */
export function revertMotion(filmId: string, requestId: string): MotionRequest {
  const request = readLog(filmId).find((r) => r.id === requestId);
  if (!request) throw new Error(`no motion request "${requestId}"`);
  const spec = path.join(designDir(filmId), "design.json");
  if (request.hadDesign) {
    const snap = snapshotFile(filmId, requestId);
    if (!fs.existsSync(snap)) throw new Error("the design this request replaced was not kept, so it cannot be reverted");
    fs.copyFileSync(snap, spec);
    const status = buildDesign(filmId, request.prevSource ?? "agent");
    if (status.state !== "passed") throw new Error(`the previous design no longer builds: ${status.errors[0] ?? status.findings[0]?.message ?? "unknown error"}`);
  } else {
    // The film had no design of its own: go back to the film as it was before its first build.
    const base = path.join(designDir(filmId), "base-film.json");
    if (fs.existsSync(base)) {
      if (readFilm(filmId)) remakeFilm(filmId, JSON.parse(fs.readFileSync(base, "utf8")) as Film);
    }
    if (fs.existsSync(spec)) fs.rmSync(spec);
  }
  return update(filmId, requestId, { state: "reverted", message: "reverted to the design before this request" })!;
}
