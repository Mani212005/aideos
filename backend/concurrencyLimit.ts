/**
 * File Description: In-process cap on how many async tasks run at once; extra tasks wait in arrival order and a task that fails still frees its slot.
 * Inputs and outputs: a slot count and async tasks -> each task's own result or error, with at most that many tasks running together.
 * Used by: backend/timeline/waveform.ts (ffmpeg decodes behind /api/audio/peaks).
 */

/** Runs `task` once one of the slots is free and resolves or rejects with the task's own outcome. */
export type ConcurrencyLimit = <T>(task: () => Promise<T>) => Promise<T>;

/** Creates a first-in, first-out limit that lets at most `maxRunning` tasks run at the same time. */
export function createConcurrencyLimit(maxRunning: number): ConcurrencyLimit {
  if (!Number.isInteger(maxRunning) || maxRunning < 1) {
    throw new RangeError(`maxRunning must be a whole number of at least 1, got ${maxRunning}`);
  }
  let running = 0;
  const waiting: Array<() => void> = [];

  // A finished task hands its slot straight to the oldest waiter, so a newcomer can never jump the queue.
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  };

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running < maxRunning) running += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      release();
    }
  };
}
