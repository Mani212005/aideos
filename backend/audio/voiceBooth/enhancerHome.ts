/**
 * File Description: Where the local neural voice enhancer lives, and whether it is ready to run.
 * Inputs and outputs: Home folder and environment override -> Python path to use, or the plain reason there is none.
 * Used by: backend/audio/voiceBooth/neuralEnhance.ts and backend/audio/voiceBooth/setupEnhancer.ts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { environment } from "../../env";

/** Permanent home made by `aideos voice-setup`. Nothing else writes here. */
export const ENHANCER_HOME = path.join(os.homedir(), ".aideos", "voice-enhancer");
/** Written last by the setup, so a half-finished install is never used. */
export const READY_FILE = "ready.json";
/** Older hand-made environment. Still used when the permanent home is missing. */
const EARLIER_PYTHON = path.join(os.homedir(), ".aideos", "voice-booth-venv", "bin", "python");

// True for an executable file, following links.
function runnable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// Finds the enhancer's Python: an explicit override, then the permanent home, then the older environment.
export function enhancerPython(): { python?: string; reason?: string } {
  const override = environment.AIDEOS_NEURAL_PYTHON;
  if (override) {
    return runnable(override) ? { python: override }
      : { reason: `the neural enhancer is not installed on this machine (AIDEOS_NEURAL_PYTHON points to ${override}, which cannot run)` };
  }
  const home = path.join(ENHANCER_HOME, "bin", "python");
  if (runnable(home) && fs.existsSync(path.join(ENHANCER_HOME, READY_FILE))) return { python: home };
  if (runnable(EARLIER_PYTHON)) return { python: EARLIER_PYTHON };
  return { reason: "the neural enhancer is not installed on this machine (run: aideos voice-setup)" };
}
