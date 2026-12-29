/**
 * File Description: Engine registry for Aideos. Maps an engine name to a
 * VideoEngine instance so callers never import concrete adapters directly.
 * Inputs and outputs: engine name -> registered VideoEngine instance.
 * Used by: backend/cli.ts.
 */
import { NullEngine } from "./nullEngine";
import type { VideoEngine } from "./types";

/** Build an engine by name; unknown names throw with the valid list. */
export function createEngine(name: string): VideoEngine {
  switch (name) {
    case "null":
      return new NullEngine();
    default:
      throw new Error(`unknown engine "${name}"; valid engines: null`);
  }
}
