/**
 * File Description: Placeholder VideoEngine that simulates the job lifecycle
 * with zero GPU and zero network. Keeps the whole pipeline testable offline
 * (report section 3.3).
 * Inputs and outputs: job spec -> simulated video render job handle.
 * Used by: backend/engine/index.ts.
 */
import fs from "fs/promises";
import path from "path";
import type { VideoEngine, VideoJobHandle, VideoJobStatus } from "./types";

/** Simulated engine: jobs complete instantly; fetchOutput writes an empty marker mp4. */
export class NullEngine implements VideoEngine {
  name = "null";
  private jobs = new Set<string>();
  private counter = 0;

  /** Record a job and mark it done immediately. */
  async submit(): Promise<VideoJobHandle> {
    const jobId = `null-${Date.now().toString(36)}-${(this.counter++).toString(36)}`;
    this.jobs.add(jobId);
    return { jobId };
  }

  /** Report a previously submitted job as done. */
  async status(jobId: string): Promise<VideoJobStatus> {
    if (!this.jobs.has(jobId)) return { state: "failed", error: `unknown job: ${jobId}` };
    return { state: "done", progress: 1 };
  }

  /** Touch destPath so callers have a real file to point at. */
  async fetchOutput(jobId: string, destPath: string): Promise<void> {
    if (!this.jobs.has(jobId)) throw new Error(`no output for job: ${jobId}`);
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.writeFile(destPath, "");
  }

  /** Forget a job. */
  async cancel(jobId: string): Promise<void> {
    this.jobs.delete(jobId);
  }
}
