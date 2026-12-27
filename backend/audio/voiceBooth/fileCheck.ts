/**
 * File Description: Tells whether a path is a regular file the process may use in a given way, following links.
 * Inputs and outputs: a path and an fs access mode -> true when the file can be used that way, false on any error.
 * Used by: backend/audio/voiceBooth/localWhisper.ts and backend/audio/voiceBooth/enhancerHome.ts.
 */

import fs from "node:fs";

// Look for a regular executable or a readable model, including symlinked Homebrew installations.
export function available(file: string, mode: number): boolean {
  try {
    fs.accessSync(file, mode);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
