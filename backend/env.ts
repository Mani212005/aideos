/**
 * File Description: Runtime access to process environment values and the Studio port resolver.
 * Inputs and outputs: Process environment entries -> live string or undefined values.
 * Used by: Node-side configuration, CLI and Studio server modules (and scripts/channel.ts, which bin/aideos runs on every
 * call, so this module stays free of heavy imports such as zod).
 */

/** Returns an environment entry unchanged when it is a string or unset, and throws on any other value. */
function environmentValue(name: string, value: unknown): string | undefined {
  if (value === undefined || typeof value === "string") return value;
  throw new TypeError(`Environment entry ${name} must be a string, got ${typeof value}.`);
}

/** True when the value is a whole number from 0 to 65535 written only with digits. */
function isStudioPort(value: string): boolean {
  return /^[0-9]+$/.test(value) && Number(value) <= 65535;
}

// Browser-bundled screenplay code has no Node process; its environment is intentionally empty.
const runtimeEnvironment: NodeJS.ProcessEnv = typeof process !== "undefined" && process.env ? process.env : {};

/** Reads each value lazily so runtime overrides remain visible without inspecting unrelated entries. */
export const environment: NodeJS.ProcessEnv = new Proxy(runtimeEnvironment, {
  // Writes directly to the native environment object, which rejects proxy receiver descriptors.
  set(target, property, value) {
    return Reflect.set(target, property, value, target);
  },
  // Validates only environment entries and preserves inherited object methods.
  get(target, property, receiver) {
    const value: unknown = Reflect.get(target, property, receiver);
    return typeof property === "string" && (value === undefined || Object.prototype.hasOwnProperty.call(target, property))
      ? environmentValue(property, value)
      : value;
  },
});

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
