/**
 * File Description: Verifies that backend/cli.ts lazily loads only the requested command group,
 * keeps every command group's declared command names in sync with what its registrar attaches,
 * and keeps --help output from loading heavy action implementations.
 * Inputs and outputs: real child-process CLI invocations and Commander registration checks -> assertions.
 * Used by: npm test (found by glob under backend/).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { Command } from "commander";
import { COMMAND_GROUPS, resolveCommandGroupsForArgv } from "./cli";

const ROOT = path.resolve(__dirname, "..");

// Runs backend/cli.ts in a fresh Node+tsx child process and returns the repo-relative modules it loaded.
function loadedModulesForCliArgs(args: string[]): { status: number | null; stdout: string; stderr: string; loaded: string[] } {
  const cliPath = path.join(ROOT, "backend", "cli.ts");
  const sentinel = "__LOADED_MODULES_JSON__";
  const driver = [
    `const path = require("node:path");`,
    `const root = ${JSON.stringify(ROOT)} + path.sep;`,
    `process.argv = [process.execPath, ${JSON.stringify(cliPath)}, ...${JSON.stringify(args)}];`,
    `process.on("exit", () => {`,
    `  const loaded = Object.keys(require.cache)`,
    `    .filter((k) => k.startsWith(root) && !k.includes("node_modules"))`,
    `    .map((k) => k.slice(root.length).split(path.sep).join("/"))`,
    `    .sort();`,
    `  process.stderr.write("\\n" + ${JSON.stringify(sentinel)} + JSON.stringify(loaded));`,
    `});`,
    `require(${JSON.stringify(cliPath)});`,
  ].join("\n");

  const result = spawnSync("node", ["--import", "tsx", "-e", driver], {
    cwd: ROOT,
    encoding: "utf8",
  });
  const markerIdx = result.stderr.lastIndexOf(sentinel);
  assert.notEqual(markerIdx, -1, `Expected loaded-modules sentinel in stderr:\n${result.stderr}`);
  const loaded = JSON.parse(result.stderr.slice(markerIdx + sentinel.length)) as string[];
  const stderr = result.stderr.slice(0, markerIdx).replace(/\n$/, "");
  return { status: result.status, stdout: result.stdout, stderr, loaded };
}

test("every COMMAND_GROUPS entry matches the exact commands registered by its loader", async () => {
  const seen = new Set<string>();
  for (const entry of COMMAND_GROUPS) {
    const temp = new Command();
    const register = await entry.load();
    register(temp);
    const actual = temp.commands.map((cmd) => cmd.name());
    assert.deepEqual(
      actual,
      [...entry.commands],
      `COMMAND_GROUPS entry "${entry.id}" is out of sync with its registered commands`,
    );
    for (const name of actual) {
      assert.equal(seen.has(name), false, `duplicate CLI command "${name}" across groups`);
      seen.add(name);
    }
  }
});

test("resolveCommandGroupsForArgv routes single commands, help <cmd>, all-check subcommands and --version without loading everything", () => {
  const approval = resolveCommandGroupsForArgv(["node", "backend/cli.ts", "approval", "--help"]);
  assert.deepEqual(approval.groups.map((g) => g.id), ["approval"]);

  for (const command of ["beat", "vision"]) {
    const result = resolveCommandGroupsForArgv(["node", "backend/cli.ts", command, "--help"]);
    assert.deepEqual(result.groups.map((g) => g.id), [command]);
  }

  const helpApproval = resolveCommandGroupsForArgv(["node", "backend/cli.ts", "help", "approval"]);
  assert.deepEqual(helpApproval.groups.map((g) => g.id), ["approval"]);

  const allCheckRound = resolveCommandGroupsForArgv(["node", "backend/cli.ts", "all-check", "round", "--help"]);
  assert.equal(allCheckRound.argv[2], "all-check-round");
  assert.deepEqual(allCheckRound.groups.map((g) => g.id), ["all-check"]);

  const version = resolveCommandGroupsForArgv(["node", "backend/cli.ts", "--version"]);
  assert.deepEqual(version.groups.map((g) => g.id), []);

  const topHelp = resolveCommandGroupsForArgv(["node", "backend/cli.ts", "--help"]);
  assert.equal(topHelp.groups.length, COMMAND_GROUPS.length);
});

test("running `approval --help` does not load unrelated command modules or heavy action stores", () => {
  const run = loadedModulesForCliArgs(["approval", "--help"]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Usage: aideos-backend approval/);
  assert.ok(run.loaded.includes("backend/filmApproval/cli.ts"), "expected approval CLI module to load");
  for (const forbidden of [
    "backend/filmApproval/record.ts",
    "backend/cinema/cli.ts",
    "backend/cinema/runner.ts",
    "backend/audio/voiceBooth/cli.ts",
    "backend/channels/store.ts",
    "backend/youtube/store.ts",
    "src/dl/productionControls.ts",
  ]) {
    assert.equal(run.loaded.includes(forbidden), false, `approval --help must not load ${forbidden}`);
  }
});

test("running `cinema --help` and `review --help` only load their own command group", () => {
  const cinema = loadedModulesForCliArgs(["cinema", "--help"]);
  assert.equal(cinema.status, 0, cinema.stderr);
  assert.match(cinema.stdout, /Usage: aideos-backend cinema/);
  assert.equal(cinema.loaded.includes("backend/cinema/runner.ts"), false, "cinema --help must not load runner.ts");
  assert.equal(cinema.loaded.includes("backend/filmApproval/cli.ts"), false, "cinema --help must not load approval");

  const review = loadedModulesForCliArgs(["review", "--help"]);
  assert.equal(review.status, 0, review.stderr);
  assert.match(review.stdout, /Usage: aideos-backend review/);
  assert.equal(review.loaded.includes("backend/filmApproval/cli.ts"), false, "review --help must not load approval");
  assert.equal(review.loaded.includes("backend/cinema/cli.ts"), false, "review --help must not load cinema");
  assert.equal(review.loaded.includes("backend/audio/voiceBooth/cli.ts"), false, "review --help must not load voiceBooth");
});
