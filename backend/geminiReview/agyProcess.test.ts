/**
 * File Description: Executable regressions for agy JSON replies and process-tree cleanup.
 * Inputs and outputs: local agy stand-ins -> review results, failures, and surviving process checks.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { defaultAgyRunner, reviewVideo } from "./geminiReview";
import { taskkillArgs } from "./agyProcess";

test("Windows process-tree cleanup preserves staged termination", () => {
  assert.deepEqual(taskkillArgs(123, "SIGTERM"), ["/PID", "123", "/T"]);
  assert.deepEqual(taskkillArgs(123, "SIGKILL"), ["/PID", "123", "/T", "/F"]);
});

// Reports whether a fixture process is still alive.
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// Installs a local executable and reaps every fixture process even when the regression fails.
function fakeAgy(t: TestContext, body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-agy-process-"));
  fs.writeFileSync(path.join(dir, "agy"), `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
  const savedPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${savedPath ?? ""}`;
  t.after(() => {
    process.env.PATH = savedPath;
    for (const name of ["child.pid", "leader.pid"]) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) {
        try {
          process.kill(Number(fs.readFileSync(file, "utf8")), "SIGKILL");
        } catch (err) {
          // A process that already exited is the normal case; anything else is a real cleanup failure.
          if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
        }
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

// Waits a bounded time for an observable process state.
async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await delay(30);
  }
  assert.fail("fixture process state did not converge within three seconds");
}

// Waits for a set of fixture markers without fixed-delay polling.
function watchForFiles(dir: string, names: string[]): { promise: Promise<void>; close: () => void } {
  let resolveFiles: () => void = () => {};
  let rejectFiles: (error: Error) => void = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    resolveFiles = resolve;
    rejectFiles = reject;
  });
  // Resolves once all fixture files exist.
  const check = () => {
    try {
      if (names.every((name) => fs.existsSync(path.join(dir, name)))) {
        watcher?.close();
        resolveFiles();
      }
    } catch (error) {
      watcher?.close();
      rejectFiles(error as Error);
    }
  };
  const watcher = fs.watch(dir, check);
  watcher.once("error", (error) => {
    watcher?.close();
    rejectFiles(error);
  });
  check();
  return { promise, close: () => watcher?.close() };
}

const stubbornTree = `
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const dir = __dirname;
process.on('SIGTERM', () => {});
fs.writeFileSync(path.join(dir, 'leader.pid'), String(process.pid));
spawn(process.execPath, ['-e', \`process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(\${JSON.stringify(path.join(dir, 'child.pid'))}, String(process.pid)); setInterval(() => {}, 1000);\`], {stdio: 'inherit'});
setInterval(() => {}, 1000);
`;

test("agy runner requests text JSON without the broken schema flag", async (t) => {
  const dir = fakeAgy(t, `
require('node:fs').writeFileSync(require('node:path').join(__dirname, 'args.json'), JSON.stringify(process.argv.slice(2)));
console.log(JSON.stringify({status: 'SUCCESS', response: '\`\`\`json\\n{"rating":7.5}\\n\`\`\`', conversation_id: 'watch-1'}));
`);
  const result = JSON.parse(await defaultAgyRunner("Watch video.mp4", { model: "configured-judge", schema: { type: "object" }, timeoutSeconds: 5 }));
  assert.equal(result.rating, 7.5);
  assert.equal(result.conversation_id, "watch-1");
  const args: string[] = JSON.parse(fs.readFileSync(path.join(dir, "args.json"), "utf8"));
  assert.equal(args.includes("--json-schema"), false);
  assert.equal(args[args.indexOf("--model") + 1], "configured-judge");
  assert.match(args[args.indexOf("-p") + 1], /JSON/);
});

test("reviewVideo rejects an empty SUCCESS runner envelope immediately", async (t) => {
  const dir = fakeAgy(t, "");
  const video = path.join(dir, "video.mp4");
  fs.writeFileSync(video, Buffer.alloc(10));
  let calls = 0;
  await assert.rejects(reviewVideo(video, {
    skipFacts: true,
    runner: async () => { calls++; return { status: "SUCCESS", response: "" }; },
  }), /empty response/i);
  assert.equal(calls, 1);
});

test("agy runner rejects empty SUCCESS from the executable", async (t) => {
  fakeAgy(t, `console.log(JSON.stringify({status: 'SUCCESS', response: ''}));`);
  await assert.rejects(defaultAgyRunner("Review", { timeoutSeconds: 5 }), /empty response/i);
});

test("agy timeout kills a SIGTERM-resistant process tree and removes parent hooks", { skip: process.platform === "win32" }, async (t) => {
  const dir = fakeAgy(t, stubbornTree);
  const exits = process.listenerCount("exit");
  const terms = process.listenerCount("SIGTERM");
  const result = defaultAgyRunner("Review", { timeoutSeconds: 5 });
  const guard = setTimeout(() => {
    for (const name of ["child.pid", "leader.pid"]) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) process.kill(Number(fs.readFileSync(file, "utf8")), "SIGKILL");
    }
  }, 8000);
  try {
    await until(() => ["leader.pid", "child.pid"].every((name) => fs.existsSync(path.join(dir, name))));
    await assert.rejects(result, /timed out/i);
    for (const name of ["leader.pid", "child.pid"]) {
      const pid = Number(fs.readFileSync(path.join(dir, name), "utf8"));
      await until(() => !alive(pid));
    }
    assert.equal(process.listenerCount("exit"), exits);
    assert.equal(process.listenerCount("SIGTERM"), terms);
  } finally {
    clearTimeout(guard);
  }
});

test("agy idle watchdog reaps a quiet tree when explicitly enabled", { skip: process.platform === "win32" }, async (t) => {
  const dir = fakeAgy(t, stubbornTree);
  const savedIdle = process.env.AIDEOS_AGY_IDLE_TIMEOUT;
  process.env.AIDEOS_AGY_IDLE_TIMEOUT = "0.3";
  t.after(() => {
    if (savedIdle === undefined) delete process.env.AIDEOS_AGY_IDLE_TIMEOUT;
    else process.env.AIDEOS_AGY_IDLE_TIMEOUT = savedIdle;
  });
  // The idle clock starts at spawn, so a slow node start would be reaped before the tree exists. A shell launcher keeps stdout busy until the tree is up, then the tree goes quiet.
  fs.renameSync(path.join(dir, "agy"), path.join(dir, "tree.js"));
  fs.writeFileSync(path.join(dir, "agy"), `#!/bin/sh
dir=$(dirname "$0")
while [ ! -e "$dir/quiet" ]; do printf ' '; sleep 0.05; done &
exec "$dir/tree.js"
`, { mode: 0o755 });
  const reaped = assert.rejects(defaultAgyRunner("Review", { timeoutSeconds: 10 }), /appears wedged: no stdout or CPU growth/i);
  try {
    await until(() => ["leader.pid", "child.pid"].every((name) => fs.existsSync(path.join(dir, name))));
  } finally {
    fs.writeFileSync(path.join(dir, "quiet"), "");
  }
  await reaped;
  for (const name of ["leader.pid", "child.pid"]) {
    const pid = Number(fs.readFileSync(path.join(dir, name), "utf8"));
    await until(() => !alive(pid));
  }
});

test("agy runner lets a quiet model request continue by default", async (t) => {
  fakeAgy(t, `setTimeout(() => console.log(JSON.stringify({status: 'SUCCESS', response: '{"rating":8}'})), 1500);`);
  const savedIdle = process.env.AIDEOS_AGY_IDLE_TIMEOUT;
  delete process.env.AIDEOS_AGY_IDLE_TIMEOUT;
  t.after(() => {
    if (savedIdle !== undefined) process.env.AIDEOS_AGY_IDLE_TIMEOUT = savedIdle;
  });
  assert.equal(JSON.parse(await defaultAgyRunner("Review", { timeoutSeconds: 5 })).rating, 8);
});

for (const activity of ["stdout", "CPU"]) {
  test(`agy idle watchdog allows continuing ${activity} progress`, { skip: process.platform === "win32" }, async (t) => {
    let dir: string | undefined;
    if (activity === "CPU") {
      const cpuWorker = `
const fs = require('node:fs');
const path = require('node:path');
const dir = process.argv[1];
const stopFile = path.join(dir, 'stop');
fs.writeFileSync(path.join(dir, 'child.pid'), String(process.pid));
fs.writeFileSync(path.join(dir, 'ready'), 'ready');
// Extra burner threads raise the CPU rate above one second per second, so whole-second ps time ticks well inside the idle window.
const burnThreads = () => {
  const { Worker } = require('node:worker_threads');
  const body = "const fs = require('node:fs'); const stop = process.argv[1]; while (!fs.existsSync(stop)) process.cpuUsage();";
  for (let n = 0; n < 3; n += 1) new Worker(body, { eval: true, argv: [stopFile] }).unref();
};
// Burns for two wall-clock seconds, then keeps burning until the test releases the worker.
const burnUntilReleased = () => {
  burnThreads();
  const started = Date.now();
  while (Date.now() - started < 2000 && !fs.existsSync(stopFile)) process.cpuUsage();
  fs.writeFileSync(path.join(dir, 'burn-complete'), 'done');
  while (!fs.existsSync(stopFile)) process.cpuUsage();
  console.log(JSON.stringify({ status: 'SUCCESS', response: '{"rating":8}' }));
};
const watcher = fs.watch(dir, (_event, filename) => {
  if (filename === 'start') { watcher.close(); burnUntilReleased(); }
});
if (fs.existsSync(path.join(dir, 'start'))) { watcher.close(); burnUntilReleased(); }
`;
      dir = fakeAgy(t, `
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const dir = __dirname;
fs.writeFileSync(path.join(dir, 'leader.pid'), String(process.pid));
spawn(process.execPath, ['-e', ${JSON.stringify(cpuWorker)}, dir], { stdio: 'inherit' });
// Keeps stdout busy only until the burn phase starts, so only CPU growth can satisfy the idle watchdog afterwards.
const timer = setInterval(() => {
  if (fs.existsSync(path.join(dir, 'start'))) clearInterval(timer);
  else process.stdout.write(' ');
}, 50);
`);
    } else {
      fakeAgy(t, `const timer = setInterval(() => process.stdout.write(' '), 50); setTimeout(() => {clearInterval(timer); console.log(JSON.stringify({status: 'SUCCESS', response: '{"rating":8}'}));}, 2000);`);
    }
    const savedIdle = process.env.AIDEOS_AGY_IDLE_TIMEOUT;
    process.env.AIDEOS_AGY_IDLE_TIMEOUT = "1";
    t.after(() => {
      if (savedIdle === undefined) delete process.env.AIDEOS_AGY_IDLE_TIMEOUT;
      else process.env.AIDEOS_AGY_IDLE_TIMEOUT = savedIdle;
    });
    const result = defaultAgyRunner("Review", { timeoutSeconds: 60 });
    if (dir !== undefined) {
      const runnerOutcome = result.then(
        (stdout) => ({ kind: "resolved" as const, stdout }),
        (error: unknown) => {
          fs.writeFileSync(path.join(dir, "stop"), "watchdog-verdict");
          return { kind: "rejected" as const, error };
        },
      );
      const readyFiles = ["leader.pid", "child.pid", "ready"];
      const readyWatcher = watchForFiles(dir, readyFiles);
      const readyOutcome = await Promise.race([
        readyWatcher.promise.then(() => ({ kind: "ready" as const })),
        runnerOutcome,
      ]);
      readyWatcher.close();
      assert.equal(readyOutcome.kind, "ready", readyOutcome.kind === "rejected" ? String(readyOutcome.error) : "runner returned before the process tree was ready");
      fs.writeFileSync(path.join(dir, "start"), "start");
      const burnFiles = ["burn-complete"];
      const burnWatcher = watchForFiles(dir, burnFiles);
      const burnOutcome = await Promise.race([
        burnWatcher.promise
          .then(() => ({ kind: "burn-complete" as const })),
        runnerOutcome,
      ]);
      burnWatcher.close();
      assert.equal(burnOutcome.kind, "burn-complete", burnOutcome.kind === "rejected" ? String(burnOutcome.error) : "runner returned before the CPU worker reached its milestone");
      fs.writeFileSync(path.join(dir, "stop"), "stop");
      const finalOutcome = await runnerOutcome;
      assert.equal(finalOutcome.kind, "resolved", finalOutcome.kind === "rejected" ? String(finalOutcome.error) : "runner did not return");
      if (finalOutcome.kind === "resolved") assert.equal(JSON.parse(finalOutcome.stdout).rating, 8);
    } else {
      assert.equal(JSON.parse(await result).rating, 8);
    }
  });
}

for (const termination of ["SIGTERM", "exit"]) {
  test(`review parent ${termination} kills its agy process group`, { skip: process.platform === "win32", timeout: 120000 }, async (t) => {
    const dir = fakeAgy(t, stubbornTree);
    const exitOnReady = termination === "exit" ? `const fs = require('node:fs'); setInterval(() => { if (fs.existsSync(${JSON.stringify(path.join(dir, "child.pid"))})) process.exit(0); }, 30);` : "";
    const parent = spawn(process.execPath, ["--import", "tsx", "-e", `require(${JSON.stringify(path.resolve("backend/geminiReview/geminiReview.ts"))}).defaultAgyRunner('Review', {timeoutSeconds: 60}); ${exitOnReady}`], { stdio: "ignore" });
    t.after(() => parent.kill("SIGKILL"));
    // The parent cold-starts tsx before it spawns agy, so wait for the fixture markers themselves instead of a fixed delay, and fail at once if the parent dies first.
    const ready = watchForFiles(dir, ["leader.pid", "child.pid"]);
    const parentExit = new Promise<never>((_resolve, reject) => {
      parent.once("exit", (code, signal) => reject(new Error(`review parent exited (${code ?? signal}) before agy was ready`)));
    });
    parentExit.catch(() => {});
    try {
      await (termination === "exit" ? ready.promise : Promise.race([ready.promise, parentExit]));
    } finally {
      ready.close();
    }
    if (termination === "SIGTERM") parent.kill("SIGTERM");
    for (const name of ["leader.pid", "child.pid"]) {
      const pid = Number(fs.readFileSync(path.join(dir, name), "utf8"));
      await until(() => !alive(pid));
    }
  });
}
