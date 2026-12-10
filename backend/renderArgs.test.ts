/**
 * File Description: Behavioural tests of the manual render's command-line options: `--props` carries the `showRail` switch, inline or from a JSON file, and a malformed value is refused.
 * Inputs and outputs: argument lists and a props file in a temporary directory -> asserted `showRail` values and errors.
 * Used by: npm test (Node test runner).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { requestedShowRail } from "./renderArgs";

test("a manual render reads showRail from --props, inline or from a JSON file, and refuses a malformed value", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-props-"));
  try {
    assert.equal(requestedShowRail([]), undefined, "no --props leaves the rail at its default");
    assert.equal(requestedShowRail(["--concurrency=2"]), undefined);
    assert.equal(requestedShowRail(['--props={"showRail":false}']), false);
    assert.equal(requestedShowRail(["--props", '{"showRail":true,"showGrid":false}']), true);
    assert.equal(requestedShowRail(['--props={"showGrid":false}']), undefined, "props without showRail leave the default");
    fs.writeFileSync(path.join(dir, "props.json"), JSON.stringify({ showRail: false }));
    assert.equal(requestedShowRail(["--props=props.json"], dir), false, "a path resolves against the working directory, as the Remotion CLI reads it");
    assert.throws(() => requestedShowRail(['--props={"showRail":"no"}']), /showRail must be true or false/);
    assert.throws(() => requestedShowRail(["--props=nope.json"], dir), /neither valid JSON nor a path/);
    assert.throws(() => requestedShowRail(["--props=[false]"]), /must be a JSON object/);
    assert.throws(() => requestedShowRail(["--props"]), /needs a value/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
