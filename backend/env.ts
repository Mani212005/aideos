/**
 * File Description: Runtime access to process environment values and the Studio port resolver.
 * Inputs and outputs: Process environment entries -> live string or undefined values.
 * Used by: Node-side configuration, CLI and Studio server modules (and scripts/channel.ts, which bin/aideos runs on every
 * call, so this module stays free of heavy imports such as zod).
 */

/** True when the value is a whole number from 0 to 65535 written only with digits. */
function isStudioPort(value: string): boolean {
  return /^[0-9]+$/.test(value) && Number(value) <= 65535;
}

// Browser-bundled screenplay code has no Node process; its environment is intentionally empty.
export const environment: NodeJS.ProcessEnv = typeof process !== "undefined" && process.env ? process.env : {};

/** The environment for a Python process that runs Whisper. On a Mac its NumPy and PyTorch each load their own OpenMP: the process may hold both, and it crashes (SIGSEGV) unless each runs one thread. A thread count the user set is kept. */
export function whisperEnvironment(): NodeJS.ProcessEnv {
  const oneThread = process.platform === "darwin" ? { OMP_NUM_THREADS: "1" } : {};
  return { ...oneThread, ...environment, KMP_DUPLICATE_LIB_OK: "TRUE" };
}

/** Resolves the Studio port from PORT, using the fallback when unset, empty or 0 and failing on malformed values. */
export function resolveStudioPort(fallback: number): number {
  const raw = environment.PORT;
  if (raw === undefined || raw === "") return fallback;
  if (!isStudioPort(raw)) {
    throw new Error(`Invalid PORT ${JSON.stringify(raw)}: expected a whole number from 0 to 65535.`);
  }
  return Number(raw) || fallback;
}
