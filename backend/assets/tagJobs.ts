/**
 * File Description: Background tagging for the Studio. A route starts tagging one asset and answers at once; the run goes on in this process and its state (running, done, failed, with what was sent) is kept per film and asset for the asset list to show. Starting an asset that is already running joins that run instead of starting a second one.
 * Inputs and outputs: a package, its film slug, an asset id and tagging options -> a started (or joined) run; a film slug -> the state of its runs.
 * Used by: the studio asset routes in backend/server/routes/assets.ts.
 */

import { tagAsset, type TagOptions, type TagOutcome } from "./tagging";

/** What the Studio shows of one tagging run. */
export interface TagJobState {
  state: "running" | "done" | "failed";
  startedAt: string;
  /** The description step's outcome once done. */
  vision?: TagOutcome["vision"];
  /** The facts of the sheet this run sent, or null when it sent nothing. */
  sent?: TagOutcome["sent"];
  error?: string;
}

const jobs = new Map<string, TagJobState>();

// The key of one asset's run.
function keyOf(film: string, id: string): string {
  return `${film}\0${id}`;
}

/** Starts tagging an asset in the background (or joins the run already going) and returns its state now. */
export function startTagJob(pkg: string, film: string, id: string, options: TagOptions = {}): TagJobState {
  const key = keyOf(film, id);
  const current = jobs.get(key);
  if (current?.state === "running") return current;
  const job: TagJobState = { state: "running", startedAt: new Date().toISOString() };
  jobs.set(key, job);
  tagAsset(pkg, id, options).then(
    (outcome) => jobs.set(key, { state: outcome.vision === "failed" ? "failed" : "done", startedAt: job.startedAt, vision: outcome.vision, sent: outcome.sent, ...(outcome.error ? { error: outcome.error } : {}) }),
    (error: unknown) => jobs.set(key, { state: "failed", startedAt: job.startedAt, error: error instanceof Error ? error.message : String(error) }),
  );
  return job;
}

/** The state of every tagging run of a film started in this process, by asset id. */
export function tagJobsOf(film: string): Record<string, TagJobState> {
  const out: Record<string, TagJobState> = {};
  for (const [key, state] of jobs) {
    const [jobFilm, id] = key.split("\0");
    if (jobFilm === film) out[id] = state;
  }
  return out;
}
