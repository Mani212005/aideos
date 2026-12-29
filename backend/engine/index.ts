/**
 * File Description: Engine registry for Aideos. Maps an engine name to a
 * VideoEngine instance so callers (future pipeline stages) never import
 * concrete adapters directly.
 * Inputs and outputs: engine name -> registered VideoEngine instance.
 * Used by: backend/pipeline/brollStage.ts, backend/server/routes/broll.ts.
 */
import { SshWanGPEngine } from "./sshWanGPEngine";
import type { VideoEngine } from "./types";

/** Build an engine by name; unknown names throw with the valid list. */
export function createEngine(name: string): VideoEngine {
  switch (name) {
    case "ssh-wangp":
      return new SshWanGPEngine();
    default:
      throw new Error(`unknown engine "${name}"; valid engines: ssh-wangp`);
  }
}
