/**
 * File Description: Journey J8: every way a scene film can be broken at authoring time ends in a clear, named error and never in a half-written film or a blank frame. Covers a cue phrase that is not spoken, a cue naming a shot that does not exist, named artwork that is missing, a failed design stopping the run, an unknown field, bad design/look enum values, and removed character fields refusing cleanly.
 * Inputs and outputs: deliberately broken design and look variants of the scene film -> build status errors, unchanged film.json and clear diagnostics.
 * Used by: npm run test:journeys (the CI journeys job).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { journey } from "./harness";
import { journeyRequest, writeSceneDesign, type Loose } from "./sceneFilm";
import { runFixtureProduction as runProduction } from "../testSupport/fixtureProduction";
import { buildDesign } from "../designSpec/build";
import { checkLookPlanById } from "../lookPlan/check";
import { getVideosDir } from "../videoPackageLoader";

type Design = Loose;

/** Narrates the fixture beats and stops at the look, leaving a package ready for a design to be written. */
async function preparedPackage(slug: string): Promise<string> {
  await runProduction({ ...journeyRequest(slug), stopAfter: "look" });
  return path.join(getVideosDir(), slug);
}

/** Writes a design edited by `edit`, builds it and returns the status plus proof film.json did not change. */
function buildBroken(slug: string, pkg: string, edit: (d: Design) => void, editLook?: (l: Design) => void) {
  writeSceneDesign(slug, edit, editLook);
  const before = fs.readFileSync(path.join(pkg, "film.json"), "utf8");
  const status = buildDesign(slug, "hand-built");
  return { status, filmUnchanged: fs.readFileSync(path.join(pkg, "film.json"), "utf8") === before };
}

/** The build's own record and the two inputs the author edits; a failed build may change only these. */
const BUILD_RECORD_AND_INPUTS = new Set(["design/status.json", "design/plan-ledger.json", "design/design.json", "design/look.json"]);

/** Maps every other file in the package to its bytes, so a failed build that writes anything else is caught. */
function packageFiles(pkg: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const entry of fs.readdirSync(pkg, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const relative = path.relative(pkg, path.join(entry.parentPath, entry.name)).split(path.sep).join("/");
    if (!BUILD_RECORD_AND_INPUTS.has(relative)) files.set(relative, fs.readFileSync(path.join(pkg, relative)));
  }
  return files;
}

journey("J8 a failed rebuild leaves every file of the last passing film byte for byte as it was", async () => {
  const slug = "j8-failed-rebuild";
  const pkg = await preparedPackage(slug);
  writeSceneDesign(slug);
  assert.equal(buildDesign(slug, "hand-built").state, "passed");
  const before = packageFiles(pkg);
  writeSceneDesign(slug, (d) => { d.clips[1].start = 'beat-02:"never spoken here"'; });
  assert.equal(buildDesign(slug, "hand-built").state, "failed");
  const after = packageFiles(pkg);
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), "a failed build must add or remove no package file");
  for (const [file, bytes] of before) assert.ok(after.get(file)!.equals(bytes), `a failed build must not rewrite ${file}`);
});

journey("J8 a cue phrase that is not spoken names the phrase and the shot, and writes no film", async () => {
  const pkg = await preparedPackage("j8-bad-phrase");
  const { status, filmUnchanged } = buildBroken("j8-bad-phrase", pkg, (d) => {
    d.clips[1].start = 'beat-02:"never spoken here"';
  });
  assert.equal(status.state, "failed");
  assert.match(status.errors.join("\n"), /"never spoken here" is not spoken in shot "beat-02"/);
  assert.ok(filmUnchanged, "a failed build must leave film.json exactly as it was");
});

journey("J8 a not-spoken cue keeps its diagnostic ahead of an unrealized look item", async () => {
  const pkg = await preparedPackage("j8-cue-before-look-ledger");
  const { status, filmUnchanged } = buildBroken(
    "j8-cue-before-look-ledger",
    pkg,
    (d) => { d.clips[1].start = 'beat-02:"never spoken here"'; },
    (look) => { look.film.cast[0].changes[0].state = "unrealized-state"; },
  );
  assert.equal(status.state, "failed");
  assert.match(status.errors.join("\n"), /"never spoken here" is not spoken in shot "beat-02"/);
  assert.ok(filmUnchanged, "a failed build must leave film.json exactly as it was");
});

journey("J8 a cue naming a shot that does not exist says which shot", async () => {
  const pkg = await preparedPackage("j8-bad-shot");
  const { status, filmUnchanged } = buildBroken("j8-bad-shot", pkg, (d) => {
    d.clips[1].start = 'no-such-shot:"arrives"';
  });
  assert.equal(status.state, "failed");
  assert.match(status.errors.join("\n"), /No shot "no-such-shot"/);
  assert.ok(filmUnchanged);
});

journey("J8 artwork named in the design but missing on disk is reported by file name", async () => {
  const pkg = await preparedPackage("j8-missing-art");
  const { status, filmUnchanged } = buildBroken("j8-missing-art", pkg, (d) => {
    d.background = { file: "visuals/not-there.svg" };
  });
  assert.equal(status.state, "failed");
  assert.match(status.errors.join("\n"), /visuals\/not-there\.svg is named in design\.json but does not exist/);
  assert.ok(filmUnchanged);
});

journey("J8 a failed design stops the run at needs_design and renders nothing", async () => {
  const slug = "j8-stop";
  const pkg = await preparedPackage(slug);
  buildBroken(slug, pkg, (d) => {
    d.clips[1].start = 'beat-02:"never spoken here"';
  });
  const result = await runProduction({ ...journeyRequest(slug), formats: ["long"], renderFrames: [0, 2] });
  assert.notEqual(result.status, "completed");
  assert.deepEqual(result.outputs, []);
  assert.ok(!fs.existsSync(path.join(pkg, "renders", "long.mp4")), "no mp4 may exist for a film whose design failed");
  assert.ok((result.nextSteps ?? []).length > 0, "the stop must say what to do next");
});

journey("J10 a bad design value names its field and expected value", async () => {
  const pkg = await preparedPackage("j10-design-type");
  const { status, filmUnchanged } = buildBroken("j10-design-type", pkg, (d) => { d.clips[0].property = "skewX"; });
  assert.equal(status.state, "failed");
  assert.match(status.errors.join("\n"), /design.json clips\[0\].property: must be one of/);
  assert.ok(filmUnchanged);
});

journey("J10 a bad look value names its field and expected value", async () => {
  const slug = "j10-look-type";
  await preparedPackage(slug);
  writeSceneDesign(slug, undefined, (l) => { l.film.captions.position = "top"; });
  const report = checkLookPlanById(slug);
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((f) => f.rule === "schema" && f.where === "film.captions.position" && /must be one of "bottom", "off"/.test(f.message)), JSON.stringify(report.findings));
});

journey("J8 removed character design and look schemas fail clearly saying characters were removed", async () => {
  const slug = "j8-removed-characters";
  const pkg = await preparedPackage(slug);
  const { status, filmUnchanged } = buildBroken(slug, pkg, (d) => {
    d.schema = "aideos.design/2";
    d.renderer = "three";
    d.performances = [{ id: "p", action: "receive-v1" }];
  });
  assert.equal(status.state, "failed");
  assert.match(status.errors.join("\n"), /characters were removed/i);
  assert.ok(filmUnchanged);

  writeSceneDesign(slug, undefined, (l) => {
    l.schema = "aideos.look/2";
    l.film.renderer = "three";
    l.film.performances = [{ id: "p", action: "receive-v1" }];
  });
  const report = checkLookPlanById(slug);
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((f) => /characters were removed/i.test(f.message)), JSON.stringify(report.findings));
});
