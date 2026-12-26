/**
 * File Description: Verifies the concurrency limit behind the Studio waveform decodes: at most the given number of tasks run at once, waiters start and finish in arrival order, and a task that fails or times out frees its slot.
 * Inputs and outputs: fake decoders that block until released -> running counts, start and finish order, and outcomes.
 * Used by: npm test (found by glob under backend/).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createConcurrencyLimit } from "./concurrencyLimit";

interface FakeDecoder {
  /** Starts the decode; resolves or rejects when the test releases it. */
  run: () => Promise<string>;
  succeed: () => void;
  fail: (err: Error) => void;
}

// Builds fake decoders that record when they start and finish and block until the test releases them.
function fakeDecoders(count: number, log: { started: number[]; finished: number[]; running: number; maxRunning: number }): FakeDecoder[] {
  return Array.from({ length: count }, (_, id) => {
    let succeed!: () => void;
    let fail!: (err: Error) => void;
    const gate = new Promise<void>((resolve, reject) => {
      succeed = resolve;
      fail = reject;
    });
    return {
      run: async () => {
        log.started.push(id);
        log.running += 1;
        log.maxRunning = Math.max(log.maxRunning, log.running);
        try {
          await gate;
          return `peaks-${id}`;
        } finally {
          log.running -= 1;
          log.finished.push(id);
        }
      },
      succeed,
      fail,
    };
  });
}

// Lets every already-queued promise reaction run.
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("concurrency limit: at most 2 fake decodes run at once and the rest wait, then start and finish in order", async () => {
  const limit = createConcurrencyLimit(2);
  const log = { started: [] as number[], finished: [] as number[], running: 0, maxRunning: 0 };
  const decoders = fakeDecoders(6, log);
  const results = decoders.map((decoder) => limit(decoder.run));

  await settle();
  assert.deepEqual(log.started, [0, 1], "only the first two decodes may start");

  for (let id = 0; id < decoders.length; id++) {
    decoders[id].succeed();
    await settle();
    assert.ok(log.running <= 2, `at most 2 decodes may run together, saw ${log.running}`);
    assert.equal(log.started.length, Math.min(decoders.length, id + 3), "each finished decode lets exactly one waiter start");
  }

  assert.deepEqual(await Promise.all(results), ["peaks-0", "peaks-1", "peaks-2", "peaks-3", "peaks-4", "peaks-5"]);
  assert.equal(log.maxRunning, 2);
  assert.deepEqual(log.started, [0, 1, 2, 3, 4, 5], "waiting decodes start in the order they were asked for");
  assert.deepEqual(log.finished, [0, 1, 2, 3, 4, 5]);
});

test("concurrency limit: a decode that fails or times out frees its slot, so the queue never sticks", async () => {
  const limit = createConcurrencyLimit(2);
  const log = { started: [] as number[], finished: [] as number[], running: 0, maxRunning: 0 };
  const decoders = fakeDecoders(4, log);
  const results = decoders.map((decoder) => limit(decoder.run).then(
    (value) => ({ ok: true as const, value }),
    (err: Error) => ({ ok: false as const, message: err.message }),
  ));

  await settle();
  assert.deepEqual(log.started, [0, 1]);

  decoders[0].fail(new Error("ffmpeg exited with code 1"));
  decoders[1].fail(new Error("ffmpeg timed out after 120000 ms"));
  await settle();
  assert.deepEqual(log.started, [0, 1, 2, 3], "both freed slots must go to the waiting decodes");
  assert.equal(log.running, 2);

  decoders[2].succeed();
  decoders[3].succeed();
  assert.deepEqual(await Promise.all(results), [
    { ok: false, message: "ffmpeg exited with code 1" },
    { ok: false, message: "ffmpeg timed out after 120000 ms" },
    { ok: true, value: "peaks-2" },
    { ok: true, value: "peaks-3" },
  ]);
  assert.equal(log.maxRunning, 2);

  // A task that throws before returning a promise also frees its slot.
  const single = createConcurrencyLimit(1);
  await assert.rejects(single(() => { throw new Error("spawn ffmpeg ENOENT"); }), /spawn ffmpeg ENOENT/);
  let ranAfterThrow = false;
  const after = single(async () => {
    ranAfterThrow = true;
  });
  await settle();
  assert.equal(ranAfterThrow, true, "the slot of a task that threw must be free again");
  await after;
});

test("concurrency limit: refuses a slot count that is not a whole number of at least 1", () => {
  assert.throws(() => createConcurrencyLimit(0), RangeError);
  assert.throws(() => createConcurrencyLimit(1.5), RangeError);
  assert.throws(() => createConcurrencyLimit(Number.NaN), RangeError);
});
