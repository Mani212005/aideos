/**
 * File Description: Delivers reel cuts inline, to a connected agent, or through the generation model with checked retries.
 * Inputs and outputs: package slug and delivery policy -> passing reel film or actionable needs_reel_cut stop.
 * Used by: production reel stage and aideos reel build.
 */

import { environment } from "../env";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { generationCallerOrNull } from "../aideosConfig";
import { dispatchTask, reachedAgent } from "../agentBridge/dispatcher";
import { taskQueue } from "../agentBridge/taskQueue";
import type { DesignLlmCaller, ReelDeliveryMode } from "../pipeline/deliveryTypes";
import type { LineSynthesizer } from "../endCard/voice";
import { parseFilm, type Film } from "../../src/dl/schema";
import { deliveryTimeline, DELIVERY_CONFIG } from "../../src/dl/delivery";
import { buildReel } from "./build";
import { reelPackageDir, writeReelBrief } from "./brief";
import { reelBudgetFor } from "./store";
import { reelCutSchema } from "./schema";
import { ProductionError } from "../pipeline/types";
import { parseModelJson } from "../modelReply";
import { VcdUnavailableError } from "../vcdClient";
import { voiceTrouble } from "../voiceTrouble";

export interface ReelWriterOptions {
  /** Who writes a cut that is missing or does not pass. Without it the agent the Studio runs does. */
  mode?: ReelDeliveryMode;
  llmCaller?: DesignLlmCaller | null;
  synthesize?: LineSynthesizer;
  skipAgent?: boolean;
  agentTimeoutMs?: number;
  pollMs?: number;
  /** Sends the agent task; injectable so tests never reach a live agent. */
  dispatch?: typeof dispatchTask;
  onProgress?: (message: string) => void;
}
export type ReelOutcome = { status: "passed"; film: Film } | { status: "needs_reel_cut"; note: string; nextSteps: string[] };

// Validates model JSON and stamps its provenance without granting owner approval.
function modelCut(reply: string): unknown {
  const cut = parseModelJson(reply, reelCutSchema);
  delete cut.approved;
  return { ...cut, source: "server-model" };
}

// What a writer can repair in the cut. No other words make a voice speak that is not there, so with a writer at work that failure ends the delivery.
function cutFault(error: unknown, mode: ReelDeliveryMode): string {
  if (mode !== "inline" && error instanceof ProductionError && error.cause instanceof VcdUnavailableError) {
    if (mode === "server") throw error;
    throw new ProductionError("reel", `The shorter version is written, but it cannot be spoken yet. ${voiceTrouble(error.cause.code)}`, error.cause);
  }
  return (error instanceof Error ? error.message : String(error)).replace(/^\[reel\] /, "");
}

// What the cut file holds: null when there is none, else the hash of its bytes. The agent wrote a cut when this changed since the task was sent.
// Its content, never its time: a file written right after Date.now() is often stamped up to a few milliseconds before it.
function cutFileState(file: string): string | null {
  return fs.existsSync(file) ? createHash("sha256").update(fs.readFileSync(file)).digest("hex") : null;
}

// Builds an existing or identity reel, then asks the selected writer to repair exact check, cap or design failures.
export async function deliverReel(slug: string, opts: ReelWriterOptions = {}): Promise<ReelOutcome> {
  const pkg = reelPackageDir(slug), cutFile = path.join(pkg, "reel/cut.json");
  const long = parseFilm(JSON.parse(fs.readFileSync(path.join(pkg, "film.json"), "utf8")));
  if (deliveryTimeline(long, "reel").totalFrames / long.fps <= DELIVERY_CONFIG.reel.maxSec) {
    return { status: "passed", film: await buildReel(slug, opts) };
  }
  const briefFile = writeReelBrief(slug, reelBudgetFor(long));
  const mode = opts.mode ?? "agent";
  let failure = "a separate condensed narration cut is required";
  if (fs.existsSync(cutFile)) {
    try { return { status: "passed", film: await buildReel(slug, opts) }; }
    catch (error) { failure = cutFault(error, mode); }
  }
  const caller = mode === "server" ? (opts.llmCaller === undefined ? generationCallerOrNull(slug) : opts.llmCaller) : null;
  if (mode === "server" && opts.llmCaller === null) throw new ProductionError("reel", "server reel writer is disabled");
  if (caller) {
    const system = fs.readFileSync(briefFile, "utf8") + "\nReturn only the complete reel/cut.json object. Never record captain approval.";
    let previous = fs.existsSync(cutFile) ? fs.readFileSync(cutFile, "utf8") : "No cut yet.";
    for (let attempt = 1; attempt <= 3; attempt++) {
      opts.onProgress?.(`server model reel attempt ${attempt}/3`);
      try {
        const raw = modelCut(await caller(`Write or repair this reel cut.\nPrevious cut:\n${previous}\nFailures to fix:\n${failure}`, system));
        previous = JSON.stringify(raw, null, 2);
        fs.writeFileSync(cutFile, previous + "\n");
        return { status: "passed", film: await buildReel(slug, opts) };
      } catch (error) { failure = cutFault(error, mode); }
    }
    throw new ProductionError("reel", `server reel writer exhausted three attempts:\n${failure}`);
  }
  if (mode === "agent") {
    if (opts.skipAgent || (environment.NODE_TEST_CONTEXT && !opts.dispatch)) throw new ProductionError("reel", "agent reel delivery is disabled");
    for (let attempt = 1; attempt <= 3; attempt++) {
      const before = cutFileState(cutFile);
      const dispatch = await (opts.dispatch ?? dispatchTask)({ eventType: "reel_cut", filmId: slug, filmTitle: long.title,
        customInstruction: `Read ${briefFile}. Write only reel/cut.json, then run aideos reel check ${slug}. Keep voice, speed, picture and caption placement. Do not record captain approval. Attempt ${attempt}/3.\nFix these failures:\n${failure}`,
      });
      if (!reachedAgent(dispatch.channels)) throw new ProductionError("reel", "Nobody is connected who could write the reel cut. Connect a subscription in the Studio, then try again.");
      opts.onProgress?.(`reel task delivered (${dispatch.channels.join(", ")}); waiting for cut.json`);
      const deadline = Date.now() + (opts.agentTimeoutMs ?? 20 * 60 * 1000);
      let received = false;
      // The Studio's own agent saves a first cut and goes on repairing it, so its cut counts when the task has ended. Nobody tells when a task in an inbox ends.
      const ends = dispatch.channels.includes("agent_run");
      while (Date.now() < deadline) {
        const task = taskQueue.getTask(dispatch.taskId);
        if (task?.status === "failed") {
          throw new ProductionError("reel", task.error || "the agent could not deliver a reel cut");
        }
        const ended = task?.status === "completed";
        if ((ended || !ends) && fs.existsSync(cutFile) && cutFileState(cutFile) !== before) {
          try { JSON.parse(fs.readFileSync(cutFile, "utf8")); received = true; break; }
          catch { /* A write still in progress is not an agent's finished answer. */ }
        }
        if (ended) throw new ProductionError("reel", "the agent ended without writing a reel cut");
        await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? 5000));
      }
      if (!received) throw new ProductionError("reel", "connected agent did not deliver a reel cut before the deadline");
      try { return { status: "passed", film: await buildReel(slug, opts) }; }
      catch (error) { failure = cutFault(error, mode); }
    }
    throw new ProductionError("reel", `Three shorter versions were written and none could be built. The last problem:\n${failure.split("\n").slice(0, 3).join("\n")}`);
  }
  return { status: "needs_reel_cut", note: failure, nextSteps: [
    `Read ${briefFile}`, `Write ${cutFile}`, `Run aideos reel check ${slug}`, "Re-run the same command to narrate, build and render the reel.",
  ] };
}
