/**
 * File Description: Regression tests for the design stage and shared remake helper in runProduction:
 * designJudge is persisted to run-state.json before stopping for needs_design, a hand-edited film
 * with a clash or unrecorded edit stops with the expected error without overwriting film.json, and
 * an own recording keeps its voiceover.version across resumed look and design stages.
 * Inputs and outputs: isolated fixture film packages -> assertions on run-state.json, film.json bytes, errors, and voiceover.version.
 * Used by: bun run test / npm test (backend glob).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import "../testSupport/fixtureVideosDir";
import { installVoiceOfChoiceForTests } from "../testSupport/fakeVcd";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { removeFilmPackage, writeFixtureFilm as writeFilm } from "../testSupport/writeFixtureFilm";
import type { LookPlan } from "../lookPlan/schema";
import { buildDesign } from "../designSpec/build";
import { OWN_RECORDING } from "../voiceOfChoice";
import { packageDir, readFilm } from "./filmStore";
import { runStatePath } from "./runState";
import { ProductionError, type ProductionRequest, type RunState } from "./types";

installVoiceOfChoiceForTests();

const SCRIPT = `# Design Stage Probe

## 0:00 - 0:12 - Opening (opening)

[ON SCREEN] First beat
[NARRATION] First we introduce the mechanism clearly so the voice sets a steady rhythm.

## 0:12 - 0:24 - Payoff (payoff)

[ON SCREEN] Second beat
[NARRATION] Then we show the final outcome cleanly so the listener remembers the result.
`;

// Builds a minimal passing look plan + scene design matching the compiled shots of a probe package.
function writeProbeDesign(slug: string): void {
  const pkg = packageDir(slug);
  const film = readFilm(slug)!;
  const words = JSON.parse(fs.readFileSync(path.join(pkg, "voiceover_words.json"), "utf8")).words as Array<{
    word?: string;
    punctuated_word?: string;
    start: number;
  }>;
  let startSec = 0;
  const cues = film.shots.map((shot) => {
    const shotWords = words.filter((w) => w.start >= startSec && w.start < startSec + shot.dur);
    const normalize = (w: { word?: string; punctuated_word?: string }) =>
      (w.punctuated_word ?? w.word ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const candidates = shotWords.map(normalize);
    const counts = new Map<string, number>();
    for (const c of candidates) counts.set(c, (counts.get(c) ?? 0) + 1);
    const cue = candidates.find((c) => c.length >= 3 && counts.get(c) === 1);
    startSec += shot.dur;
    assert.ok(cue, `shot ${shot.id} must have a unique cue word`);
    return cue;
  });
  const shotIds = film.shots.map((s) => s.id);
  const look: LookPlan = {
    schema: "aideos.look/1",
    decidedBy: { agent: "fixture", model: "fake", at: new Date().toISOString() },
    film: {
      mode: "scene",
      stage: "One carrier moves across a clean dark stage.",
      cast: [{ id: "carrier", what: "a visible carrier", enters: shotIds[0], changes: [] }],
      camera: [
        { at: shotIds[0], pose: "wide establishing view", why: "establish" },
        { at: shotIds[shotIds.length - 1], pose: "wide payoff view", why: "payoff" },
      ],
      palette: { bg: "#0A0A0B", accent: "#635BFF" },
      captions: { position: "bottom", kineticColumn: false },
      headlines: "none",
    },
    shots: shotIds.map((id, i) => ({
      id,
      treatment: "scene",
      carries: ["carrier"],
      cue: cues[i],
      criterion: "1-mechanism",
      why: "the carrier moves on the spoken cue",
    })),
  };
  fs.mkdirSync(path.join(pkg, "design"), { recursive: true });
  fs.mkdirSync(path.join(pkg, "visuals"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "design/look.json"), JSON.stringify(look));
  fs.writeFileSync(
    path.join(pkg, "visuals/carrier.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-300 -200 600 400" preserveAspectRatio="xMidYMid meet"><rect id="carrier" x="-60" y="-40" width="120" height="80" fill="#635BFF"/></svg>',
  );
  fs.writeFileSync(
    path.join(pkg, "design/design.json"),
    JSON.stringify({
      brief: { concept: look.film.stage },
      accent: look.film.palette.accent,
      assets: [{ id: "carrier", file: "visuals/carrier.svg", position: [960, 760], scale: 1 }],
      clips: look.shots.map((shot, i) => ({
        id: `motion-${i}`,
        asset: "carrier",
        targets: ["carrier"],
        property: "translateX",
        from: i % 2 ? 20 : 0,
        to: i % 2 ? 0 : 20,
        start: `${shot.id}:"${shot.cue}"`,
        end: `${shot.id}@end`,
        easing: "expoOut",
      })),
      camera: [
        { at: shotIds[0], center: [960, 960], zoom: 1 },
        { at: shotIds[shotIds.length - 1], center: [980, 960], zoom: 1 },
      ],
      shots: Object.fromEntries(shotIds.map((id) => [id, { blocks: [], stage: "none" }])),
    }),
  );
}

function probeRequest(slug: string): ProductionRequest {
  return {
    script: SCRIPT,
    title: "Design Stage Probe",
    slug,
    ttsBackend: "vcd",
    design: "inline",
    formats: ["long"],
    broll: false,
    skipAgent: true,
    deviceCaller: null,
    stopAfter: "assemble",
    resume: true,
  };
}

test("runProduction: design saves designJudge to run-state.json before stopping for needs_design", async () => {
  const slug = `probe-design-judge-disk-${Date.now().toString(36)}`;
  try {
    const request = probeRequest(slug);
    await runProduction(request);
    writeProbeDesign(slug);

    const failed = await runProduction({
      ...request,
      designJudgeRunner: async () => ({ filmId: slug, passed: false }),
    });
    assert.equal(failed.status, "needs_design");
    assert.equal(failed.designJudge, "failed");

    const saved = JSON.parse(fs.readFileSync(runStatePath(slug), "utf8")) as RunState;
    assert.equal(saved.designJudge, "failed", "failed judge ruling must be persisted before returning needs_design");
    assert.equal(saved.stages.find((s) => s.stage === "design")?.status, "needs_input");

    const passed = await runProduction({
      ...request,
      designJudgeRunner: async () => ({ filmId: slug, passed: true }),
    });
    assert.equal(passed.status, "stopped");
    const savedPassed = JSON.parse(fs.readFileSync(runStatePath(slug), "utf8")) as RunState;
    assert.equal(savedPassed.designJudge, "passed");
  } finally {
    removeFilmPackage(slug);
  }
});

test("runProduction: a hand-edited film with a clash or unrecorded edit on resumed design stops without overwriting film.json", async () => {
  const slug = `probe-design-hand-clash-${Date.now().toString(36)}`;
  try {
    const request: ProductionRequest = {
      ...probeRequest(slug),
      designJudgeRunner: async () => ({ filmId: slug, passed: true }),
    };
    await runProduction(request);
    writeProbeDesign(slug);
    const done = await runProduction(request);
    assert.equal(done.status, "stopped", JSON.stringify(done.warnings));

    const pkg = packageDir(slug);
    const filmFile = path.join(pkg, "film.json");

    // 1. Hand-edit film.json directly on disk (unrecorded edit) and resume cached design without force.
    const handEdited = { ...readFilm(slug)!, title: "Hand-edited title kept safe" };
    fs.writeFileSync(filmFile, JSON.stringify(handEdited, null, 2) + "\n");
    const handEditedBytes = fs.readFileSync(filmFile, "utf8");
    await assert.rejects(
      runProduction(request),
      (err: unknown) =>
        err instanceof ProductionError &&
        err.stage === "design" &&
        /film\.json was edited by hand after the last tool write.*field "title"/.test(err.message),
    );
    assert.equal(fs.readFileSync(filmFile, "utf8"), handEditedBytes, "cached design resume must not overwrite hand-edited film.json");

    // 2. Restore via writeFilm, then create a tracked owner-edit clash against design.json on cached design resume.
    const clean = { ...handEdited, title: "Design Stage Probe" };
    writeFilm(slug, clean, { owner: true, generated: false });
    const uneditedFile = path.join(pkg, "design/unedited-film.json");
    const unedited = JSON.parse(fs.readFileSync(uneditedFile, "utf8"));
    unedited.accent = "#000000";
    unedited.theme = { ...unedited.theme, accent: "#000000" };
    fs.writeFileSync(uneditedFile, JSON.stringify(unedited, null, 2) + "\n");
    const ownerEdited = { ...readFilm(slug)!, accent: "#12AB34", theme: { ...readFilm(slug)!.theme, accent: "#12AB34" } };
    writeFilm(slug, ownerEdited, { owner: true });
    const clashBefore = fs.readFileSync(filmFile, "utf8");

    await assert.rejects(
      runProduction(request),
      (err: unknown) =>
        err instanceof ProductionError &&
        err.stage === "design" &&
        /edited since/i.test(err.message),
    );
    assert.equal(fs.readFileSync(filmFile, "utf8"), clashBefore, "a clashing cached design rebuild must leave film.json untouched");
  } finally {
    removeFilmPackage(slug);
  }
});

test("runProduction: an own recording keeps its voiceover.version after a resumed look and design", async () => {
  const slug = `probe-own-voice-version-${Date.now().toString(36)}`;
  try {
    const request: ProductionRequest = {
      ...probeRequest(slug),
      designJudgeRunner: async () => ({ filmId: slug, passed: true }),
    };
    await runProduction(request);
    writeProbeDesign(slug);
    const done = await runProduction(request);
    assert.equal(done.status, "stopped", JSON.stringify(done.warnings));

    const pkg = packageDir(slug);
    const narrationFile = path.join(pkg, "narration.json");
    const narration = JSON.parse(fs.readFileSync(narrationFile, "utf8"));
    narration.ttsBackend = OWN_RECORDING;
    fs.writeFileSync(narrationFile, JSON.stringify(narration, null, 2) + "\n");

    const current = readFilm(slug)!;
    assert.ok(current.voiceover, "probe film must carry a voiceover");
    const version = "booth-take-42";
    writeFilm(
      slug,
      { ...current, voiceover: { ...current.voiceover, version } },
      { owner: false, generated: true },
    );

    const afterLook = await runProduction({ ...request, force: ["look"], stopAfter: "look" });
    assert.equal(afterLook.status, "stopped", JSON.stringify(afterLook.warnings));
    assert.equal(readFilm(slug)?.voiceover?.version, version, "resumed look must preserve own-recording voiceover.version");

    const afterDesign = await runProduction({ ...request, stopAfter: "design" });
    assert.equal(afterDesign.status, "stopped", JSON.stringify(afterDesign.warnings));
    assert.equal(readFilm(slug)?.voiceover?.version, version, "resumed design must preserve own-recording voiceover.version");
    const baseFilm = JSON.parse(fs.readFileSync(path.join(pkg, "design/base-film.json"), "utf8")) as {
      voiceover?: { version?: string };
    };
    assert.equal(baseFilm.voiceover?.version, version, "design/base-film.json must carry voiceover.version for later rebuilds");
  } finally {
    removeFilmPackage(slug);
  }
});

test("runProduction: a design rebuild that clashes with an owner edit leaves film.json byte-for-byte identical to before", async () => {
  const slug = `probe-design-rerun-clash-${Date.now().toString(36)}`;
  try {
    const request: ProductionRequest = {
      ...probeRequest(slug),
      designJudgeRunner: async () => ({ filmId: slug, passed: true }),
    };
    await runProduction(request);
    writeProbeDesign(slug);
    const done = await runProduction(request);
    assert.equal(done.status, "stopped", JSON.stringify(done.warnings));

    const pkg = packageDir(slug);
    const filmFile = path.join(pkg, "film.json");
    const uneditedFile = path.join(pkg, "design/unedited-film.json");
    const specFile = path.join(pkg, "design/design.json");

    // Owner edits the film's accent in Studio (recorded owner write).
    const current = readFilm(slug)!;
    const ownerEdited = { ...current, accent: "#12AB34", theme: { ...current.theme, accent: "#12AB34" } };
    writeFilm(slug, ownerEdited, { owner: true });

    const beforeFilmBytes = fs.readFileSync(filmFile, "utf8");
    const beforeUneditedBytes = fs.readFileSync(uneditedFile, "utf8");

    // design.json changes the same field to a different value, triggering a clash on rerun.
    const spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
    spec.accent = "#FF5500";
    fs.writeFileSync(specFile, JSON.stringify(spec));

    const clashed = await runProduction(request);
    assert.equal(clashed.status, "needs_design");
    assert.match(clashed.warnings.join("\n"), /edited since/i);
    assert.equal(
      fs.readFileSync(filmFile, "utf8"),
      beforeFilmBytes,
      "after a stop for a design clash, film.json on disk must be byte-for-byte identical to before",
    );
    assert.equal(
      fs.readFileSync(uneditedFile, "utf8"),
      beforeUneditedBytes,
      "after a stop for a design clash, design/unedited-film.json must remain intact for the next build",
    );

    // Resolving the clash in design.json and re-running succeeds without spurious clashes.
    spec.accent = "#12AB34";
    fs.writeFileSync(specFile, JSON.stringify(spec));
    const resolved = await runProduction(request);
    assert.equal(resolved.status, "stopped", JSON.stringify(resolved.warnings));
    assert.equal(readFilm(slug)?.accent, "#12AB34");
    assert.equal(readFilm(slug)?.design?.source, "agent");
  } finally {
    removeFilmPackage(slug);
  }
});

test("runProduction: when both script and design.json change and clash, film/unedited/base stay on the new script for design build", async () => {
  const slug = `probe-design-script-clash-${Date.now().toString(36)}`;
  try {
    const request: ProductionRequest = {
      ...probeRequest(slug),
      designJudgeRunner: async () => ({ filmId: slug, passed: true }),
    };
    await runProduction(request);
    writeProbeDesign(slug);
    const done = await runProduction(request);
    assert.equal(done.status, "stopped", JSON.stringify(done.warnings));

    const pkg = packageDir(slug);
    const filmFile = path.join(pkg, "film.json");
    const uneditedFile = path.join(pkg, "design/unedited-film.json");
    const baseFile = path.join(pkg, "design/base-film.json");
    const specFile = path.join(pkg, "design/design.json");

    // Owner moves the carrier prop in Studio (a design-field edit that survives look and clashes with design.json).
    const current = readFilm(slug)!;
    const movedScene = {
      ...current.scene!,
      props: current.scene!.props.map((prop) =>
        prop.assetId === "carrier" ? { ...prop, position: { x: 1100, y: 760 } } : prop,
      ),
    };
    writeFilm(slug, { ...current, scene: movedScene }, { owner: true });

    // Both the script and design.json change so look replaces film.json with a new skeleton and design clashes on the prop.
    const updatedScript = SCRIPT.replace("remembers the result.", "remembers every updated detail.");
    assert.notEqual(updatedScript, SCRIPT);
    const spec = JSON.parse(fs.readFileSync(specFile, "utf8"));
    spec.assets[0].position = [800, 760];
    fs.writeFileSync(specFile, JSON.stringify(spec));

    const clashed = await runProduction({ ...request, script: updatedScript });
    assert.equal(clashed.status, "needs_design");
    assert.match(clashed.warnings.join("\n"), /edited since/i);

    // All three files must belong to the new script, never mixing the new skeleton with the old base-film.json.
    for (const [label, file] of [["film.json", filmFile], ["unedited-film.json", uneditedFile], ["base-film.json", baseFile]] as const) {
      const data = JSON.parse(fs.readFileSync(file, "utf8")) as { shots: Array<{ scriptText?: string }> };
      assert.match(data.shots[1]?.scriptText ?? "", /every updated detail/, `${label} must carry the new script's words`);
    }

    // Solving the clash in design.json and running design build produces the designed film with the new script's words.
    spec.assets[0].position = [1100, 760];
    fs.writeFileSync(specFile, JSON.stringify(spec));
    const built = buildDesign(slug, "agent");
    assert.equal(built.state, "passed", built.errors.join("; "));
    assert.match(readFilm(slug)?.shots[1]?.scriptText ?? "", /every updated detail/);
    assert.deepEqual(readFilm(slug)?.scene?.props[0]?.position, { x: 1100, y: 760 });
  } finally {
    removeFilmPackage(slug);
  }
});
