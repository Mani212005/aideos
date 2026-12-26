/**
 * File Description: Tests of what plain bin/aideos and `aideos studio` do: the Studio starts unless it runs already, then the browser opens, and nothing is asked and no agent is started.
 * Inputs and outputs: bin/aideos run against shimmed server, browser and agent commands -> ordered launch events and terminal output.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(__dirname, "..");

type Channel = "dev" | "stable";

interface Sandbox {
  project: string;
  events: string;
  session: string;
  env: NodeJS.ProcessEnv;
}

// Writes an executable shim script that stands in for a system command.
function writeShim(dir: string, name: string, body: string): void {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  fs.chmodSync(file, 0o755);
}

// Builds a disposable checkout plus shims so the launcher's server, browser, agent and tmux steps are observable without side effects.
function makeSandbox(tmp: string, channel: Channel): Sandbox {
  const project = path.join(tmp, "project");
  const home = path.join(tmp, "home");
  const shims = path.join(tmp, "shims");
  const events = path.join(tmp, "events.log");
  const started = path.join(tmp, "server-started");
  const session = path.join(project, ".aideos_session.json");
  for (const dir of [path.join(project, "bin"), path.join(project, "editor"), path.join(project, "scripts"), path.join(project, "node_modules/.bin"), home, shims]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.mkdirSync(path.join(project, "backend"), { recursive: true });
  fs.writeFileSync(path.join(project, "backend/cli.ts"), "");
  fs.writeFileSync(path.join(project, "scripts/channel.ts"), "");
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "fake-aideos" }));
  fs.copyFileSync(path.join(ROOT, "bin/aideos"), path.join(project, "bin/aideos"));
  fs.chmodSync(path.join(project, "bin/aideos"), 0o755);
  fs.writeFileSync(events, "");

  const port = channel === "stable" ? 3002 : 3001;
  const banner = channel === "stable" ? "AIDEOS STABLE v9.9.9 (commit abc1234)" : "AIDEOS DEV main@abc1234";
  writeShim(path.join(project, "node_modules/.bin"), "tsx", `echo "${banner}" >&2\nprintf ${port}`);
  writeShim(shims, "npm", `touch "${started}"\necho "SERVER_START $*" >> "${events}"`);
  writeShim(shims, "lsof", `if [ -n "\${AIDEOS_TEST_FOREIGN:-}" ] || [ -n "\${AIDEOS_TEST_RUNNING:-}" ]; then echo "node 1 u IPv4 TCP *:${port} (LISTEN)"; exit 0; fi\nexit 1`);
  writeShim(shims, "curl", `if [ -n "\${AIDEOS_TEST_FOREIGN:-}" ]; then echo '{"root":"/somewhere/else"}'; exit 0; fi\nif [ -f "${started}" ] || [ -n "\${AIDEOS_TEST_RUNNING:-}" ]; then echo '{"root":"${project}"}'; exit 0; fi\nexit 22`);
  // The launcher opens the browser with `open` on macOS and `xdg-open` elsewhere, so both record the same event.
  writeShim(shims, "open", `echo "BROWSER_OPEN $*" >> "${events}"`);
  writeShim(shims, "xdg-open", `echo "BROWSER_OPEN $*" >> "${events}"`);
  for (const agent of ["claude", "agy", "pi", "codex", "tmux"]) writeShim(shims, agent, `echo "AGENT_START ${agent} $*" >> "${events}"`);

  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PATH: `${shims}:${process.env.PATH}`, NO_COLOR: "1" };
  return { project, events, session, env };
}

// Runs fn with a fresh sandbox and removes it afterwards.
function withSandbox(channel: Channel, fn: (box: Sandbox) => void): void {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "aideos-studio-")));
  try {
    fn(makeSandbox(tmp, channel));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Runs the launcher to its end. Without a terminal behind it a question would end the run, so none can hide.
function launch(box: Sandbox, args: string[] = [], extraEnv: NodeJS.ProcessEnv = {}) {
  return spawnSync("bash", [path.join(box.project, "bin/aideos"), ...args], { cwd: box.project, encoding: "utf8", env: { ...box.env, ...extraEnv }, input: "", timeout: 30000 });
}

// Returns the ordered event lines the shims and the pty driver recorded.
function eventNames(box: Sandbox): string[] {
  return fs.readFileSync(box.events, "utf8").split("\n").filter(Boolean);
}

// Returns the index of the first event with the given prefix, failing the test when it never happened.
function indexOfEvent(events: string[], prefix: string): number {
  const index = events.findIndex((event) => event.startsWith(prefix));
  assert.notEqual(index, -1, `expected a '${prefix}' event, got: ${events.join(", ")}`);
  return index;
}

for (const channel of ["dev", "stable"] as const) {
  for (const args of [[], ["studio"]]) {
    test(`${["aideos", ...args].join(" ")} (${channel}) starts Studio, then opens the browser, and starts no agent`, () => {
      withSandbox(channel, (box) => {
        const port = channel === "stable" ? 3002 : 3001;
        // A pairing left by the menu of an earlier version must not keep receiving this Studio's tasks.
        fs.writeFileSync(box.session, JSON.stringify({ agent: "claude", tmuxPane: "%99" }));
        const result = launch(box, args);
        assert.equal(result.status, 0, result.stderr + result.stdout);
        const events = eventNames(box);
        assert.ok(indexOfEvent(events, "SERVER_START") < indexOfEvent(events, "BROWSER_OPEN"), `browser opened before Studio was up: ${events.join(", ")}`);
        assert.equal(events.some((event) => event.startsWith("AGENT_")), false, events.join(", "));
        assert.ok(result.stderr.startsWith(channel === "stable" ? "AIDEOS STABLE v9.9.9" : "AIDEOS DEV main@abc1234"), result.stderr);
        assert.match(result.stdout, new RegExp(`http://localhost:${port}/`));
        assert.equal(fs.existsSync(box.session), false);
      });
    });
  }
}

test("aideos with a running Studio only opens the browser and starts no second server", () => {
  for (const args of [[], ["studio"]]) {
    withSandbox("dev", (box) => {
      const result = launch(box, args, { AIDEOS_TEST_RUNNING: "1" });
      assert.equal(result.status, 0, result.stderr + result.stdout);
      assert.deepEqual(eventNames(box), ["BROWSER_OPEN http://localhost:3001/"]);
    });
  }
});

test("aideos refuses another checkout's server and starts nothing", () => {
  withSandbox("dev", (box) => {
    const result = launch(box, [], { AIDEOS_TEST_FOREIGN: "1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Port 3001 belongs to another checkout/);
    assert.deepEqual(eventNames(box), []);
  });
});
