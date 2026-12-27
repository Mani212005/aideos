/**
 * File Description: What the ACP driver (a run) and the connection probes (a passive check) must agree on: which answer of an
 * ACP agent means it is signed out, which variables are removed from its environment so `authenticate` can never open a sign-in
 * page, where that is done, and how an agent's grouped select options are flattened.
 * Inputs and outputs: an ACP error or option list, or an environment -> a sign-in verdict, plain values, or the environment without display variables.
 * Used by: backend/agentRun/acpDriver.ts, backend/agentRun/connectionProbes.ts.
 */

/** The JSON-RPC code an ACP agent answers with when it needs the owner to sign in. */
const AUTH_REQUIRED_CODE = -32000;
/** An agent also reports a missing sign-in as an internal error whose message says no browser is available to sign in. */
const NO_BROWSER_PATTERN = /no browser is available/i;
/**
 * Variables a program reads to find a display or a browser. They are removed from an ACP agent's environment so `authenticate`
 * can only load a stored sign-in: a signed-out agy 1.5.30 opened a Google sign-in page and waited on it when DISPLAY was set,
 * and failed `authenticate` at once without it, while a signed-in one still loaded its sign-in from the keyring.
 */
const BROWSER_ENV = ["DISPLAY", "WAYLAND_DISPLAY", "BROWSER"];
/**
 * True where removing those variables is known to stop the browser (Linux). macOS and Windows open a browser without them, so
 * the driver sends `authenticate` only here; elsewhere a signed-in agy loads its stored sign-in during `session/new` anyway and a
 * signed-out one answers it with -32000, which ends the run with the sign-in hint.
 */
export const AUTHENTICATE_WITHOUT_BROWSER = process.platform === "linux";

/** True when a request failure means the agent is signed out. */
export function isSignInError(error: unknown): boolean {
  const failure = error as { code?: unknown; message?: unknown };
  if (failure?.code === AUTH_REQUIRED_CODE) return true;
  return typeof failure?.message === "string" && NO_BROWSER_PATTERN.test(failure.message);
}

/** The environment without the variables a program reads to find a display or a browser. */
export function withoutBrowserEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !BROWSER_ENV.includes(name.toUpperCase())));
}

/** Flattens ACP select options, which an agent may group, into their values and names. */
export function flattenSelectOptions(options: unknown): Array<{ value: string; name: string }> {
  const out: Array<{ value: string; name: string }> = [];
  for (const entry of Array.isArray(options) ? options : []) {
    const item = entry as { value?: unknown; name?: unknown; options?: unknown };
    if (typeof item.value === "string") out.push({ value: item.value, name: typeof item.name === "string" ? item.name : item.value });
    else out.push(...flattenSelectOptions(item.options));
  }
  return out;
}
