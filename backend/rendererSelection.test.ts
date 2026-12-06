/**
 * File Description: Behavioural tests of the renderer choice, encoding the native renderer Phase 1 wiring decision (firstmate decision p1-wire-step0, option A: native does the real work for every film it supports, Remotion is the kill switch, refusals are logged, a native failure on a supported film is an error): `auto` is the default and draws a supported film natively; it renders a refused film on Remotion with every reason (including a missing binary, a chapter no shot belongs to and an asset with no SVG source); `remotion` keeps every film on Remotion; `native` refuses a film it cannot draw; the job-level renderer chooses on the film the job actually renders, records the renderer in the sidecar, and fails, without trying Remotion, when native fails.
 * Inputs and outputs: argument lists, environments, the synthetic scene film, fake renderers and a RenderJob with stub services -> asserted choices, reasons, sidecars and failures.
 * The illustrated stage (phase 1) adds: a film the native loader refuses while the job prepares (a picture or SVG content it cannot draw yet) renders on Remotion in `auto`, with the refusal as the logged reason, and still fails under `native`.
 * Film-only picture animation refusals are logged before selection and fail in forced-native mode.
 * Used by: npm test (Node test runner).
 */

import "./testSupport/fixtureVideosDir";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSelectedRenderer, rendererModeFromEnv, requestedRenderer, requestedShowRail, selectRenderer } from "./rendererSelection";
import { createRenderJob, type Renderer, type RenderServices } from "./renderJob";
import { nativeSceneFilm } from "./testSupport/nativeSceneFilm";
import { NativeLoadRefusal } from "./nativeRenderer";

/** A renderer stand-in that writes a file on render, tagged with a name, plus a log of which factories ran. */
function factories(options: { nativeFails?: boolean; nativeRefusesAtLoad?: string } = {}) {
  const made: string[] = [];
  const make = (name: "remotion" | "native") => () => {
    made.push(name);
    return {
      name,
      profileSettingsApplied: { codec: true },
      // The native loader refusing the staged film (`aideos-render check`) while the job prepares.
      prepare: () => {
        if (name === "native" && options.nativeRefusesAtLoad) throw new NativeLoadRefusal(options.nativeRefusesAtLoad);
      },
      checkDiskBudget: async () => {},
      render: async (request) => {
        if (name === "native" && options.nativeFails) throw new Error("aideos-render exited with code 1: frame 3 was refused");
        fs.writeFileSync(request.outPath, `${name} mp4`);
      },
    } as Renderer;
  };
  return { made, remotion: make("remotion"), native: make("native") };
}

/** A film part native still refuses (a lower-third overlay card, P2.7b); imported footage sound and legacy music played this role until native mixed them. */
const LOWER_THIRD = { id: "clip-lower-third", kind: "text", position: 0, start: 0, end: 2, opacity: 1, payload: { text: "A name", subtitle: "A role", size: "kicker", lowerThird: true } } as const;

/** Stub delivery services so a RenderJob runs without ffmpeg. */
const services: RenderServices = {
  checkDeliverable: () => {},
  checkBroll: () => {},
  retimeAudio: () => {},
  master: () => ({ status: "skipped", reason: "stub" }),
  probe: (format, file) => ({ format, path: file, width: 1920, height: 1080, fps: 30, durationSec: 2, sizeBytes: fs.statSync(file).size }),
};

/** A throwaway output path. */
function outPath(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-selection-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "renders", "long.mp4");
}

test("auto is the default; remotion and native are asked for by the flag or the environment", () => {
  assert.deepEqual(requestedRenderer([], {}), { name: "auto", rest: [] });
  assert.equal(rendererModeFromEnv({}), "auto");
  assert.equal(rendererModeFromEnv({ AIDEOS_RENDERER: "remotion" }), "remotion");
  assert.equal(requestedRenderer([], { AIDEOS_RENDERER: "native" }).name, "native");
  assert.deepEqual(requestedRenderer(["--concurrency=2", "--renderer", "native", "--log=verbose"], { AIDEOS_RENDERER: "remotion" }), {
    name: "native",
    rest: ["--concurrency=2", "--log=verbose"],
  });
  assert.equal(requestedRenderer(["--renderer=remotion"], { AIDEOS_RENDERER: "native" }).name, "remotion", "the argument wins over the environment");
  assert.throws(() => requestedRenderer(["--renderer", "chrome"], {}), /Unknown renderer "chrome"/);
  assert.throws(() => rendererModeFromEnv({ AIDEOS_RENDERER: "chrome" }), /Unknown renderer "chrome"/);
  assert.throws(() => requestedRenderer(["--renderer"], {}), /needs a value/);
});

test("the native renderer reads showRail from Remotion's --props, inline or from a JSON file, and refuses a malformed value", () => {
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

test("auto draws a supported film natively when the binary is built", () => {
  const f = factories();
  const choice = selectRenderer(nativeSceneFilm(), "reel", "auto", f, { binaryProblem: () => null });
  assert.equal(choice.name, "native");
  assert.equal(choice.fallbackReason, undefined);
  assert.deepEqual(f.made, ["native"]);
});

test("auto renders a refused film on Remotion with every reason native cannot draw it", () => {
  const f = factories();
  const film = nativeSceneFilm({ overlayClips: [LOWER_THIRD] });
  const choice = selectRenderer(film, "long", "auto", f, { binaryProblem: () => "the native renderer binary is not built" });
  assert.equal(choice.name, "remotion");
  assert.match(choice.fallbackReason ?? "", /lower-third/);
  assert.match(choice.fallbackReason ?? "", /binary is not built/);
  assert.deepEqual(f.made, ["remotion"], "the native renderer is never constructed");
});

test("a chapter with no shots or an asset with no SVG source renders on Remotion instead of failing the render", () => {
  const base = nativeSceneFilm();
  const film = nativeSceneFilm({ chapters: [...base.chapters, "Unreached"] });
  const scene = film.scene as { props: Array<{ svgSource?: string }> };
  delete scene.props[0].svgSource;
  const f = factories();
  const choice = selectRenderer(film, "long", "auto", f, { binaryProblem: () => null });
  assert.equal(choice.name, "remotion");
  assert.match(choice.fallbackReason ?? "", /chapters with no shots cannot be drawn on the native rail: Unreached/);
  assert.match(choice.fallbackReason ?? "", /asset probe has no SVG source/);
  assert.deepEqual(f.made, ["remotion"]);
});

test("a picture animation the native IR refuses selects Remotion and logs its reason", async (t) => {
  const film = nativeSceneFilm();
  const asset = film.scene!.props[0];
  delete asset.svgSource;
  asset.raster = { src: "test_fixtures/picture.png", width: 100, height: 100, sha256: "a".repeat(64) };
  asset.animation = { timelineId: "picture-motion", clips: [{ clipId: "line", targets: [asset.assetId], property: "x1", from: 0, to: 1, startFrame: 0, durationFrames: 20 }] };
  const f = factories();
  const messages: string[] = [];
  const out = outPath(t);
  const renderer = createSelectedRenderer({ mode: "auto", ...f, binaryProblem: () => null, onChoice: (_choice, message) => messages.push(message) });
  await createRenderJob({ film, format: "long", outPath: out, profile: "draft" }, renderer, { services }).run();
  assert.equal(fs.readFileSync(out, "utf8"), "remotion mp4");
  assert.deepEqual(f.made, ["remotion"]);
  assert.match(messages[0], /picture's x1 cannot be animated/);
  assert.equal(JSON.parse(fs.readFileSync(`${out}.render.json`, "utf8")).renderer, "remotion");
  const strict = factories();
  assert.throws(() => selectRenderer(film, "reel", "native", strict, { binaryProblem: () => null }), /picture's x1 cannot be animated/);
  assert.deepEqual(strict.made, []);
});

test("remotion is the kill switch: a supported film stays on Remotion", () => {
  const f = factories();
  const choice = selectRenderer(nativeSceneFilm(), "long", "remotion", f, { binaryProblem: () => null });
  assert.equal(choice.name, "remotion");
  assert.equal(choice.fallbackReason, undefined);
  assert.deepEqual(f.made, ["remotion"]);
});

test("native is required when asked for: a film it cannot draw is refused with every reason and nothing renders", () => {
  const f = factories();
  const film = nativeSceneFilm({ overlayClips: [LOWER_THIRD] });
  assert.throws(
    () => selectRenderer(film, "long", "native", f, { binaryProblem: () => "the native renderer binary is not built" }),
    (error: Error) => /AIDEOS_RENDERER=native/.test(error.message) && /lower-third/.test(error.message) && /binary is not built/.test(error.message),
  );
  assert.deepEqual(f.made, []);
});

test("a render job chooses on the film it actually renders and records the renderer in its sidecar", async (t) => {
  for (const [label, prepared, expected] of [
    ["supported", nativeSceneFilm(), "native"],
    ["refused after preparation", nativeSceneFilm({ overlayClips: [LOWER_THIRD] }), "remotion"],
  ] as const) {
    const f = factories();
    const messages: string[] = [];
    const out = outPath(t);
    const renderer = createSelectedRenderer({ mode: "auto", ...f, binaryProblem: () => null, onChoice: (_c, message) => messages.push(message) });
    // The job renders the prepared film, not the one it was handed.
    await createRenderJob({ film: nativeSceneFilm(), format: "long", outPath: out, profile: "final" }, renderer, { services, prepareFilm: async () => prepared }).run();
    assert.equal(fs.readFileSync(out, "utf8"), `${expected} mp4`, label);
    assert.deepEqual(f.made, [expected], label);
    const sidecar = JSON.parse(fs.readFileSync(`${out}.render.json`, "utf8"));
    assert.equal(sidecar.renderer, expected, label);
    assert.equal(sidecar.profileSettingsApplied.codec, true, `${label}: the chosen renderer's applied settings are recorded`);
    assert.equal(messages.length, 1, label);
    if (expected === "remotion") assert.match(messages[0], /Remotion renders "native-probe"; the native renderer cannot: .*lower-third/);
    else assert.match(messages[0], /native renderer draws "native-probe"/);
  }
});

test("a native failure on a supported film fails the job and never falls back to Remotion", async (t) => {
  const f = factories({ nativeFails: true });
  const out = outPath(t);
  const renderer = createSelectedRenderer({ mode: "auto", ...f, binaryProblem: () => null });
  await assert.rejects(
    createRenderJob({ film: nativeSceneFilm(), format: "long", outPath: out, profile: "final" }, renderer, { services }).run(),
    /frame 3 was refused/,
  );
  assert.deepEqual(f.made, ["native"]);
  assert.equal(fs.existsSync(out), false);
});

// Captain's decision, illustrated stage phase 1 (option A), item 2: a film with pictures (or SVG content) the native renderer cannot yet draw falls back to Remotion visibly instead of failing.
test("auto renders a film the native loader refuses at load on Remotion, saying why; native mode still fails it", async (t) => {
  const refusal = 'svg asset "svg-label": unsupported element <image>';
  const f = factories({ nativeRefusesAtLoad: refusal });
  const messages: string[] = [];
  const out = outPath(t);
  const renderer = createSelectedRenderer({ mode: "auto", ...f, binaryProblem: () => null, onChoice: (_c, message) => messages.push(message) });
  await createRenderJob({ film: nativeSceneFilm(), format: "long", outPath: out, profile: "final" }, renderer, { services }).run();
  assert.equal(fs.readFileSync(out, "utf8"), "remotion mp4");
  assert.deepEqual(f.made, ["native", "remotion"]);
  assert.equal(JSON.parse(fs.readFileSync(`${out}.render.json`, "utf8")).renderer, "remotion");
  assert.equal(messages.length, 1);
  assert.match(messages[0], /Remotion renders "native-probe"; the native renderer cannot: the native loader refused it: svg asset "svg-label": unsupported element <image>/);

  const required = factories({ nativeRefusesAtLoad: refusal });
  const strict = createSelectedRenderer({ mode: "native", ...required, binaryProblem: () => null });
  await assert.rejects(createRenderJob({ film: nativeSceneFilm(), format: "long", outPath: outPath(t), profile: "final" }, strict, { services }).run(), /unsupported element <image>/);
  assert.deepEqual(required.made, ["native"]);
});
