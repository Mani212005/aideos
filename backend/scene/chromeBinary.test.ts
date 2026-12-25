/**
 * File Description: Holds every Chrome launch to the mock keychain (owner decision, 2026-12-25: a test Chrome must never put a macOS keychain dialog on the screen).
 * Inputs and outputs: the tracked source files -> pass, or the launcher that misses the flags.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../paths";
import { headlessChromeArgs } from "./chromeBinary";

/** Flags only a Chrome launch passes. */
const LAUNCH_FLAG = /["'`]--(?:headless|user-data-dir|remote-debugging-p|dump-dom|screenshot=)/;
/** Where the shared flags are written, and this test. */
const SHARED = ["backend/scene/chromeBinary.ts", "backend/scene/chromeBinary.test.ts"];

test("a headless Chrome launch uses a mock keychain", () => {
  const args = headlessChromeArgs(["about:blank"]);
  for (const flag of ["--headless=new", "--use-mock-keychain", "--password-store=basic", "about:blank"]) assert.ok(args.includes(flag), flag);
});

test("every file that launches Chrome takes its arguments from headlessChromeArgs", () => {
  const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "*.ts", "*.tsx", "*.mts", "*.js", "*.mjs", "*.cjs"], { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const launchers = tracked.split("\n").filter((file) => file && !SHARED.includes(file) && fs.existsSync(path.join(REPO_ROOT, file)))
    .map((file) => ({ file, text: fs.readFileSync(path.join(REPO_ROOT, file), "utf8") }))
    .filter(({ text }) => LAUNCH_FLAG.test(text));
  assert.ok(launchers.some(({ file }) => file === "backend/testSupport/studioDriver.ts"), "the scan finds the Studio driver");
  const missing = launchers.filter(({ text }) => !text.includes("headlessChromeArgs([") || /["'`]--headless/.test(text)).map(({ file }) => file);
  assert.deepEqual(missing, [], "these files launch Chrome without the shared arguments");
});
