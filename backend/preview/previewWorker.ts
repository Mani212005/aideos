/**
 * File Description: Client of the Studio preview worker (`aideos-render preview`, native/aideos-render/src/preview.rs): starts the worker on first use, writes one JSON request line per call and reads back the JSON header line and the raw bytes it announces, in order. Requests are sent to the worker one at a time and each time limit starts when its request is sent, not when it was queued; a worker that exits, fails to start or misses a deadline rejects every waiting request with the reason and is started again on the next call, so one crash never wedges the Studio server.
 * Inputs and outputs: the renderer binary path and request objects -> replies `{ header, body }` (the header's own `ok: false` replies come back as rejected promises carrying the worker's error text).
 * Used by: backend/preview/previewEngine.ts.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

/** One worker reply: its JSON header and the raw bytes that followed it. */
export interface WorkerReply {
  header: Record<string, unknown>;
  body: Buffer;
}

/** A request the worker refused (its own error text), as opposed to a worker that failed. */
export class PreviewWorkerRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewWorkerRefusal";
  }
}

/** The preview worker as the engine uses it. */
export interface PreviewWorker {
  /** Sends one request and resolves with its reply; `timeoutMs` bounds the wait. */
  request: (message: Record<string, unknown>, timeoutMs: number) => Promise<WorkerReply>;
  /** Stops the worker; later requests start a new one. */
  close: () => void;
}

/** How a worker process is started (injectable so tests and the farm can supply their own). */
export type SpawnWorker = (binary: string) => ChildProcessWithoutNullStreams;

/** The most stderr text kept to explain a worker that died. */
const STDERR_TAIL = 4000;

/** Starts `aideos-render preview` with piped stdio. */
function spawnPreview(binary: string): ChildProcessWithoutNullStreams {
  return spawn(binary, ["preview"], { stdio: ["pipe", "pipe", "pipe"] });
}

/** Creates the worker client; nothing starts until the first request. */
export function createPreviewWorker(binary: string, spawnWorker: SpawnWorker = spawnPreview): PreviewWorker {
  type Pending = {
    message: Record<string, unknown>;
    timeoutMs: number;
    resolve: (reply: WorkerReply) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout | null;
  };
  let child: ChildProcessWithoutNullStreams | null = null;
  let pending: Pending[] = [];
  let buffer: Buffer = Buffer.alloc(0);
  let header: Record<string, unknown> | null = null;
  let stderr = "";

  // Rejects every waiting request and forgets the process, so the next request starts a fresh one.
  const fail = (reason: string) => {
    const waiting = pending;
    pending = [];
    buffer = Buffer.alloc(0);
    header = null;
    const dead = child;
    child = null;
    if (dead && dead.exitCode === null && dead.signalCode === null) dead.kill("SIGKILL");
    for (const p of waiting) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
  };

  // Sends the oldest waiting request to the worker and starts its own time limit; only that request is ever in flight.
  const dispatch = () => {
    const head = pending[0];
    if (!head || head.timer || !child) return;
    head.timer = setTimeout(
      () => fail(`the preview worker did not answer ${String(head.message.op)} within ${head.timeoutMs} ms`),
      head.timeoutMs,
    );
    child.stdin.write(`${JSON.stringify(head.message)}\n`);
  };

  // Parses as many complete replies as the buffer holds and settles their requests in order.
  const drain = () => {
    for (;;) {
      if (!header) {
        const newline = buffer.indexOf(0x0a);
        if (newline < 0) return;
        const line = buffer.subarray(0, newline).toString("utf8");
        buffer = buffer.subarray(newline + 1);
        try {
          header = JSON.parse(line) as Record<string, unknown>;
        } catch {
          fail(`the preview worker wrote a line that is not JSON: ${line.slice(0, 200)}`);
          return;
        }
      }
      const bytes = Number(header.bytes ?? 0);
      if (!Number.isInteger(bytes) || bytes < 0) {
        fail(`the preview worker announced ${String(header.bytes)} bytes`);
        return;
      }
      if (buffer.length < bytes) return;
      const body = Buffer.from(buffer.subarray(0, bytes));
      buffer = buffer.subarray(bytes);
      const done = header;
      header = null;
      const next = pending.shift();
      if (!next) {
        fail("the preview worker answered a request nobody sent");
        return;
      }
      if (next.timer) clearTimeout(next.timer);
      if (done.ok === true) next.resolve({ header: done, body });
      else next.reject(new PreviewWorkerRefusal(typeof done.error === "string" ? done.error : "the preview worker refused the request"));
      dispatch();
    }
  };

  // Starts the worker process and wires its output, exit and error events.
  const start = (): ChildProcessWithoutNullStreams => {
    const proc = spawnWorker(binary);
    stderr = "";
    proc.stdout.on("data", (chunk: Buffer) => {
      if (child !== proc) return;
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      drain();
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL);
    });
    proc.on("error", (error) => {
      if (child === proc) fail(`the preview worker could not start (${binary}): ${error.message}`);
    });
    proc.on("exit", (code, signal) => {
      if (child === proc) fail(`the preview worker exited (${signal ?? `code ${code}`})${stderr.trim() ? `: ${stderr.trim()}` : ""}`);
    });
    proc.stdin.on("error", () => {
      /* A worker that died mid-write is reported by its exit event. */
    });
    return proc;
  };

  return {
    request: (message, timeoutMs) =>
      new Promise<WorkerReply>((resolve, reject) => {
        if (!child) child = start();
        pending.push({ message, timeoutMs, resolve, reject, timer: null });
        dispatch();
      }),
    close: () => {
      const proc = child;
      fail("the preview worker was stopped");
      proc?.stdin.end();
    },
  };
}
