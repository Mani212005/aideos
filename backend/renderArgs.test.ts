/**
 * File Description: Behavioural tests of the manual render's command-line options: named film selection without touching the active film, `--channel`, and `--props` carrying `showRail` inline or from a JSON file, with malformed values refused.
 * Inputs and outputs: argument lists, a props file and a named package slug -> asserted parsed options, resolved target film, `showRail` values and errors.
 * Used by: npm test (Node test runner).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseRenderOptions, requestedShowRail, resolveRenderTarget } from "./renderArgs";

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

test("a manual render accepts a named film (positional or --film) alongside --channel and --props, and refuses duplicates or invalid ids", () => {
  assert.deepEqual(parseRenderOptions([]), { film: undefined, channel: undefined, propArgs: [] });
  assert.deepEqual(parseRenderOptions(["hello-scene"]), { film: "hello-scene", channel: undefined, propArgs: [] });
  assert.deepEqual(parseRenderOptions(["--film", "hello-scene", "--channel=tech"]), { film: "hello-scene", channel: "tech", propArgs: [] });
  assert.deepEqual(parseRenderOptions(["--channel", "tech", "hello-scene", '--props={"showRail":false}']), {
    film: "hello-scene",
    channel: "tech",
    propArgs: ['--props={"showRail":false}'],
  });
  assert.deepEqual(parseRenderOptions(["--film=hello-scene"]), { film: "hello-scene", channel: undefined, propArgs: [] });

  assert.throws(() => parseRenderOptions(["hello-scene", "diagram-parts"]), /Film specified twice/);
  assert.throws(() => parseRenderOptions(["hello-scene", "--film", "diagram-parts"]), /Film specified twice/);
  assert.throws(() => parseRenderOptions(["--film"]), /Missing film slug/);
  assert.throws(() => parseRenderOptions(["--film="]), /Missing film slug/);
  assert.throws(() => parseRenderOptions(["Bad_Slug"]), /Invalid film id/);
  assert.throws(() => parseRenderOptions(["--bogus"]), /Unknown render argument/);
});

test("resolving a named film loads that package directly without reading or switching the active film", () => {
  let activeLookupCalls = 0;
  const named = resolveRenderTarget("hello-scene", {
    activeSlug: () => {
      activeLookupCalls += 1;
      return "diagram-parts";
    },
  });
  assert.equal(named.slug, "hello-scene");
  assert.equal(named.film.id, "hello-scene");
  assert.equal(activeLookupCalls, 0, "a named film must not touch active-film resolution");

  const fallback = resolveRenderTarget(undefined, {
    activeSlug: () => {
      activeLookupCalls += 1;
      return "hello-scene";
    },
  });
  assert.equal(fallback.slug, "hello-scene");
  assert.equal(fallback.film.id, "hello-scene");
  assert.equal(activeLookupCalls, 1);

  assert.throws(() => resolveRenderTarget("no-such-film-xyz"), /No film found for "no-such-film-xyz"/);
});
