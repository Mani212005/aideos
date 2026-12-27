/**
 * File Description: The limit on agent programs that run on the owner's laptop at the same time. The chat, the other Studio tasks and the team all take a place here before they start one, so the limit holds for all of them together, in the order they asked; only the owner's own chat message goes before waiting work of the team.
 * Inputs and outputs: a request for a place and an abort signal -> the function that gives the place back.
 * Used by: backend/agentRun/runner.ts, backend/team/teamRunner.ts.
 */

// The most agent programs at once.
const MAX_AGENT_PROGRAMS = 3;
/** What somebody who waits for a place is told. */
export const WAITING_FOR_PLACE = `Waiting for a free place, ${MAX_AGENT_PROGRAMS} are working`;

let taken = 0;
// Who waits, those that go first in front.
const waiting: Array<{ enter: () => void; first: boolean }> = [];

// Gives a place back once, however often it is called, and lets the next one in.
function release(): () => void {
  let given = false;
  return () => {
    if (given) return;
    given = true;
    taken--;
    waiting.shift()?.enter();
  };
}

/** Waits for a free place and takes it. When the signal aborts first, it stops waiting and takes none. `first` goes before everybody who is not; `onWait` is told once when there is no free place. */
export function takeProgramSlot(signal: AbortSignal, { first = false, onWait }: { first?: boolean; onWait?: () => void } = {}): Promise<() => void> {
  return new Promise((resolve) => {
    // Takes the place that is free now.
    const enter = () => {
      signal.removeEventListener("abort", leave);
      taken++;
      resolve(release());
    };
    // Goes out of the row without a place.
    const leave = () => {
      const at = waiting.findIndex((one) => one.enter === enter);
      if (at >= 0) waiting.splice(at, 1);
      resolve(() => {});
    };
    if (signal.aborted) return leave();
    if (taken < MAX_AGENT_PROGRAMS) return enter();
    signal.addEventListener("abort", leave, { once: true });
    const behind = first ? waiting.findIndex((one) => !one.first) : -1;
    waiting.splice(behind < 0 ? waiting.length : behind, 0, { enter, first });
    onWait?.();
  });
}
