/**
 * File Description: The limit on agent programs that run on the owner's laptop at the same time. The chat, the other Studio tasks and the team all take a place here before they start one, so the limit holds for all of them together, in the order they asked.
 * Inputs and outputs: a request for a place and an abort signal -> the function that gives the place back.
 * Used by: backend/agentRun/runner.ts, backend/team/teamRunner.ts.
 */

/** The most agent programs at once. */
export const MAX_AGENT_PROGRAMS = 3;

let taken = 0;
const waiting: Array<() => void> = [];

// Gives a place back once, however often it is called, and lets the next one in.
function release(): () => void {
  let given = false;
  return () => {
    if (given) return;
    given = true;
    taken--;
    waiting.shift()?.();
  };
}

/** Waits for a free place and takes it. When the signal aborts first, it stops waiting and takes none. */
export function takeProgramSlot(signal: AbortSignal): Promise<() => void> {
  return new Promise((resolve) => {
    // Takes the place that is free now.
    const enter = () => {
      signal.removeEventListener("abort", leave);
      taken++;
      resolve(release());
    };
    // Goes out of the row without a place.
    const leave = () => {
      const at = waiting.indexOf(enter);
      if (at >= 0) waiting.splice(at, 1);
      resolve(() => {});
    };
    if (signal.aborted) return leave();
    if (taken < MAX_AGENT_PROGRAMS) return enter();
    signal.addEventListener("abort", leave, { once: true });
    waiting.push(enter);
  });
}
