/**
 * File Description: Says in the owner's words why their own voice cannot speak now. The messages of backend/vcdClient.ts are for whoever runs the voice service.
 * Inputs and outputs: the reason code of the voice service -> one or two plain sentences.
 * Used by: editor/src/components/ScriptEditor.tsx, backend/reelCut/build.ts, backend/reelCut/writer.ts. Runs in the browser too.
 */

import type { VcdErrorCode } from "./vcdClient";

/** Why the owner's own voice cannot speak. */
export function voiceTrouble(problem: VcdErrorCode | null): string {
  switch (problem) {
    case "unreachable":
    case "timeout":
      return "The program that speaks with your own voice is not running on this computer. Lines that are recorded stay as they are.";
    case "no_voice_enrolled":
      return "Your own voice is not set up on this computer yet.";
    default:
      return "Your own voice is not set up correctly on this computer.";
  }
}
