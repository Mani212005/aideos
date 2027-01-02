/**
 * File Description: Keeps the work list of a film's team in its folder (work.json), so the owner still sees it after the Studio was closed. What was not finished then is shown as stopped, never as done.
 * Inputs and outputs: a film's folder and its work -> work.json, and the list as it was with every unfinished piece marked stopped.
 * Used by: backend/team/teamRunner.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { RUN_AGENTS } from "../agentRun/agents";
import { writeJsonAtomic } from "../fsAtomic";
import { JOBS, type Work } from "./types";

/** How many finished pieces of work one film keeps. */
const KEEP_FINISHED = 40;
/** What stands with work that ended because the Studio was closed. */
export const STUDIO_CLOSED = "The Studio was closed while this was not finished. What is in the film stays.";
const UNFINISHED: ReadonlySet<string> = new Set(["waiting", "working", "needs_you"]);

const workSchema = z.object({
  id: z.string().min(1),
  job: z.enum(JOBS),
  seat: z.object({ agent: z.enum(RUN_AGENTS), model: z.string().optional(), effort: z.string().optional() }),
  state: z.enum(["waiting", "working", "needs_you", "done", "failed", "stopped"]),
  what: z.string(),
  by: z.string().optional(),
  now: z.string().optional(),
  question: z.string().optional(),
  said: z.array(z.object({ at: z.string(), text: z.string() })).optional(),
  sceneId: z.string().optional(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  result: z.string().optional(),
  change: z.object({
    title: z.string(),
    fromSec: z.number(),
    toSec: z.number(),
    stretches: z.array(z.object({ fromSec: z.number(), toSec: z.number() })).optional(),
    undone: z.boolean().optional(),
    blocked: z.array(z.string()).optional(),
  }).optional(),
  check: z.object({
    format: z.enum(["long", "reel"]),
    state: z.enum(["running", "done", "old"]),
    round: z.number(),
    at: z.string(),
    faults: z.array(z.string()),
    looked: z.boolean(),
    passed: z.boolean(),
    mark: z.string(),
  }).optional(),
  readyToExport: z.literal(true).optional(),
  scriptAccepted: z.literal(true).optional(),
  storyboard: z.object({ format: z.enum(["long", "reel"]), round: z.number(), state: z.string() }).optional(),
  makes: z.enum(["long", "reel"]).optional(),
  after: z.string().optional(),
  solo: z.literal(true).optional(),
  checked: z.literal(true).optional(),
  usage: z.object({
    read: z.number().optional(),
    written: z.number().optional(),
    thinking: z.number().optional(),
    total: z.number().optional(),
  }).optional(),
});

/** The folder with the copies that take a piece of work back. */
export function copiesOf(folder: string, workId: string): string {
  return path.join(folder, "team", workId);
}

/** The note of what running work has written and no build has used yet. */
export function unbuiltOf(folder: string, workId: string): string {
  return path.join(copiesOf(folder, workId), "unbuilt.json");
}

/** Whether a piece of work still has something to come. */
export function isUnfinished(work: Work): boolean {
  return UNFINISHED.has(work.state);
}

/** Reads the work of a film as this Studio finds it: no agent runs yet, so whatever was unfinished was stopped with the Studio that ran it. */
export function loadWork(folder: string, now: string): Work[] {
  let saved: unknown;
  try {
    saved = JSON.parse(fs.readFileSync(path.join(folder, "work.json"), "utf8"));
  } catch {
    // Without a readable list there is only no history to show; the film itself is not in this file.
    return [];
  }
  const parsed = z.array(workSchema).safeParse(saved);
  if (!parsed.success) return [];
  const copies = path.join(folder, "team"), ids = new Set(parsed.data.map((work) => work.id));
  if (fs.existsSync(copies)) for (const id of fs.readdirSync(copies)) if (!ids.has(id)) fs.rmSync(path.join(copies, id), { recursive: true, force: true });
  return parsed.data.map((work) => (isUnfinished(work) ? { ...withoutNow(work), state: "stopped", endedAt: now, result: STUDIO_CLOSED } : work));
}

// Leaves out what only counts while somebody works.
function withoutNow({ now: _now, question: _question, readyToExport: _ready, check, ...work }: Work): Work {
  return check && check.state !== "running" ? { ...work, check } : work;
}

/** Writes the work of a film: everything unfinished and the newest finished ones. */
export function saveWork(folder: string, all: Work[]): void {
  const finished = all.filter((work) => !isUnfinished(work)).slice(-KEEP_FINISHED);
  writeJsonAtomic(path.join(folder, "work.json"), all.filter((work) => isUnfinished(work) || finished.includes(work)));
}
