/**
 * File Description: Unit and integration tests for look plan schema validation, checker rules, brief generation, and LOOK.md rendering.
 * Inputs and outputs: Test fixtures and raw look plan objects -> assertion results.
 * Used by: npm test.
 */

import fs from "node:fs";
import path from "node:path";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import { shortToolList } from "../toolbox/catalog";
import test from "node:test";
import {
  parseLookPlan,
  safeParseLookPlan,
  type LookPlan,
} from "./schema";
import {
  checkLookPlan,
  checkLookPlanById,
  formatLookReport,
} from "./check";
import {
  renderLookMd,
  writeLookMd,
} from "./render";
import {
  renderLookBrief,
  writeLookBrief,
} from "./brief";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../../src/dl/convertFilm";
import { parseFilm } from "../../src/dl/schema";
import { writeDesignBrief } from "../designSpec/brief";
import { applyEditProgram } from "../editPlanner/interpreter";
import { filmFrom } from "../testSupport/fixtureFilms";

const VALID_LOOK_PLAN: LookPlan = {
  schema: "aideos.look/1",
  decidedBy: {
    agent: "claude",
    model: "claude-sonnet-5-5",
    at: "2026-10-11T12:00:00Z",
    how: "hand-written test plan",
  },
  film: {
    mode: "scene",
    stage: "One server rack seen from the front with memory shelves and an accelerator chip.",
    cast: [
      {
        id: "disk",
        what: "slow spinning disk on the bottom shelf",
        enters: "beat-01",
        changes: [
          {
            at: "beat-02",
            how: "spins down and dims as the cache takes over",
            state: "disk dimmed while the cache serves requests",
            magnitude: "moderate",
          },
        ],
      },
      {
        id: "cache",
        what: "fast solid state cache card",
        enters: "beat-02",
        changes: [
          {
            at: "beat-04",
            how: "lights up and routes requests directly to the chip",
            state: "cache lit and routing requests to the chip",
            magnitude: "major",
          },
        ],
      },
    ],
    camera: [
      {
        at: "beat-01",
        pose: "wide establishing view of the whole server rack",
        why: "establish the scene",
      },
      {
        at: "beat-02",
        pose: "push in to the slow disk",
        why: "highlight the bottleneck",
        focus: "disk",
      },
      {
        at: "beat-04",
        pose: "wide payoff showing the full cache-accelerated path",
        why: "payoff view",
      },
    ],
    palette: {
      bg: "#0A0A0B",
      accent: "#635BFF",
    },
    captions: {
      position: "bottom",
      kineticColumn: false,
    },
    headlines: "none",
  },
  shots: [
    {
      id: "beat-01",
      treatment: "scene",
      carries: ["disk"],
      cue: "spinning",
      criterion: "1-mechanism",
      why: "disk spinning mechanism is shown",
    },
    {
      id: "beat-02",
      treatment: "scene+card",
      carries: ["disk", "cache"],
      cue: "bottleneck",
      criterion: "1-mechanism",
      why: "cache enters alongside disk",
    },
    {
      id: "beat-03",
      treatment: "scene",
      carries: ["cache"],
      cue: "accelerated",
      criterion: "1-mechanism",
      why: "fast hits bypass the slow disk",
    },
    {
      id: "beat-04",
      treatment: "device",
      device: "StatCounter",
      carries: ["cache"],
      cue: "hundred times",
      criterion: "3-precise-number",
      why: "stat counter highlights throughput number",
    },
  ],
  approval: {
    captain: null,
  },
};

test("schema accept: accepts a valid look.json plan", () => {
  const parsed = parseLookPlan(VALID_LOOK_PLAN);
  assert.equal(parsed.schema, "aideos.look/1");
  assert.equal(parsed.film.cast.length, 2);
  assert.equal(parsed.shots.length, 4);

  const report = checkLookPlan(VALID_LOOK_PLAN, "test-film");
  assert.equal(report.ok, true);
  assert.equal(report.findings.filter((finding) => finding.severity === "error").length, 0);
  assert.equal(report.stats.shots, 4);
});

test("schema: legacy extra palette values are ignored and not retained", () => {
  const legacy = JSON.parse(JSON.stringify(VALID_LOOK_PLAN));
  legacy.film.palette.extra = { "#3DDC97": "cached hits" };
  const parsed = parseLookPlan(legacy);
  assert.deepEqual(parsed.film.palette, { bg: "#0A0A0B", accent: "#635BFF" });
});

test("context check: validates film shots, spoken cues, and cast design targets", () => {
  const film = {
    shots: [
      { id: "beat-01", scriptText: "The disk is spinning." },
      { id: "beat-02", scriptText: "The bottleneck slows the cache." },
      { id: "beat-03", scriptText: "The cache is accelerated." },
      { id: "beat-04", scriptText: "One hundred times faster." },
    ],
  } as Film;
  const passing = checkLookPlan(VALID_LOOK_PLAN, "context-film", {
    film,
    castTargets: new Set(["disk", "cache"]),
  });
  assert.equal(passing.ok, true, JSON.stringify(passing.findings));

  const invalid = JSON.parse(JSON.stringify(VALID_LOOK_PLAN));
  invalid.shots[0].id = "beat-99";
  invalid.shots[0].cue = "never spoken";
  invalid.film.cast[0].enters = "beat-99";
  const failing = checkLookPlan(invalid, "context-film", {
    film,
    castTargets: new Set(["cache"]),
  });
  assert.equal(failing.ok, false);
  assert.ok(failing.findings.some((finding) => finding.message.includes('unknown film shot "beat-99"')));
  assert.ok(failing.findings.some((finding) => finding.message.includes('cue "never spoken"')));
  assert.ok(failing.findings.some((finding) => finding.message.includes('cast id "disk"')));
});

test("context check: reports unavailable inputs in plain language", () => {
  const report = checkLookPlan(VALID_LOOK_PLAN, "early-look");
  assert.ok(report.findings.some((finding) => finding.message.includes("not checked yet: shot and cast beat ids need film.json")));
  assert.ok(report.findings.some((finding) => finding.message.includes("not checked yet: cast ids need design.json")));
});

test("schema reject: rejects invalid schema version or missing fields", () => {
  const invalidVersion = { ...VALID_LOOK_PLAN, schema: "aideos.look/99" };
  const res1 = safeParseLookPlan(invalidVersion);
  assert.equal(res1.success, false);
  assert.deepEqual(res1.error?.issues.map((issue) => issue.path.join(".")), ["schema"]);

  const missingStage = {
    ...VALID_LOOK_PLAN,
    film: { ...VALID_LOOK_PLAN.film, stage: "" },
  };
  const res2 = safeParseLookPlan(missingStage);
  assert.equal(res2.success, false);

  const report = checkLookPlan(invalidVersion, "bad-version");
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((f) => f.rule === "schema"));
});

test("checker rule: duplicate cast ids are rejected", () => {
  const plan = JSON.parse(JSON.stringify(VALID_LOOK_PLAN));
  plan.film.cast.push({
    id: "disk",
    what: "another disk object",
    enters: "beat-02",
    changes: [],
  });

  const report = checkLookPlan(plan, "dup-cast-film");
  assert.equal(report.ok, false);
  const f = report.findings.find((x) => x.rule === "cast" && x.severity === "error");
  assert.ok(f, "should flag duplicate cast id");
  assert.ok(f?.message.includes("duplicate cast id"));
});

test("checker rule: duplicate shot ids are rejected", () => {
  const plan = JSON.parse(JSON.stringify(VALID_LOOK_PLAN));
  plan.shots.push({
    id: "beat-01",
    treatment: "scene",
    carries: ["disk"],
    cue: "duplicate",
    criterion: "1-mechanism",
    why: "duplicate beat id",
  });

  const report = checkLookPlan(plan, "dup-shot-film");
  assert.equal(report.ok, false);
  const f = report.findings.find((x) => x.rule === "shot" && x.severity === "error");
  assert.ok(f, "should flag duplicate shot id");
  assert.ok(f?.message.includes("duplicate shot id"));
});

test("checker rule: carried object must exist in declared cast", () => {
  const plan = JSON.parse(JSON.stringify(VALID_LOOK_PLAN));
  plan.shots[0].carries = ["disk", "ghost-object"];

  const report = checkLookPlan(plan, "ghost-carries-film");
  assert.equal(report.ok, false);
  const f = report.findings.find((x) => x.rule === "carries");
  assert.ok(f, "should flag unknown carried cast id");
  assert.ok(f?.message.includes("ghost-object"));
});

test("checker rule: device shot must name a template device", () => {
  const plan = JSON.parse(JSON.stringify(VALID_LOOK_PLAN));
  plan.shots[3].treatment = "device";
  delete plan.shots[3].device;

  const report = checkLookPlan(plan, "no-device-named");
  assert.equal(report.ok, false);
  const f = report.findings.find((x) => x.rule === "device");
  assert.ok(f, "should flag unnamed device");
  assert.ok(f?.message.includes("must name its device"));
});

test("owner rule 2026-12-25: the look check does not judge how a film should look", () => {
  const plan = JSON.parse(JSON.stringify(VALID_LOOK_PLAN));
  plan.film.camera = [{ at: "beat-01", pose: "tight closeup on disk", why: "start inside the story" }];
  plan.film.cast[0].changes = [{ at: "beat-02", how: "a faint shift", magnitude: "minor" }];
  plan.shots[1] = { ...plan.shots[1], treatment: "device", device: "Plot" };
  plan.shots[2] = { ...plan.shots[2], treatment: "footage" };
  assert.deepEqual(checkLookPlan(plan, "free").findings.filter((f) => f.severity === "error"), []);
});

test("a plan needs neither cast nor camera, and a shot names only a declared world", () => {
  const { cast: _cast, camera: _camera, headlines: _headlines, ...film } = VALID_LOOK_PLAN.film;
  const shots = [{ id: "beat-01", sees: "a door opens by itself", why: "the fear starts here", cue: "door", world: "hall" }];
  const plan = { ...VALID_LOOK_PLAN, film: { ...film, feeling: "dread", worlds: [{ id: "hall", what: "a dark hall", colours: ["#101014"] }] }, shots };
  const parsed = parseLookPlan(plan);
  assert.equal(checkLookPlan(plan, "small").ok, true);
  assert.match(renderLookMd(parsed), /dread[\s\S]*a dark hall[\s\S]*a door opens by itself/);
  assert.match(formatLookReport(checkLookPlan({ ...plan, shots: [{ ...shots[0], world: "attic" }] }, "small")), /unknown world "attic"/);
});

test("schema reject: captions position must be bottom", () => {
  const badPos = {
    ...VALID_LOOK_PLAN,
    film: {
      ...VALID_LOOK_PLAN.film,
      captions: { position: "top", kineticColumn: false },
    },
  };
  const res = safeParseLookPlan(badPos);
  assert.equal(res.success, false);
});

test("render: renderLookMd produces markdown with stage, cast, camera and shots", () => {
  const plan = JSON.parse(JSON.stringify(VALID_LOOK_PLAN));
  plan.film.camera[1].focus = "disk";
  const md = renderLookMd(plan, "Test Film Title");
  assert.ok(md.includes("# Look Plan: Test Film Title"));
  assert.ok(md.includes("## Stage"));
  assert.ok(md.includes("## Cast (Persistent Elements)"));
  assert.ok(md.includes("`disk`"));
  assert.ok(md.includes("`cache`"));
  assert.ok(md.includes("## Camera"));
  assert.ok(md.includes("wide establishing view"));
  assert.ok(md.includes("[focus: disk]"));
  assert.ok(md.includes("disk dimmed while the cache serves requests"));
  assert.ok(md.includes("## Shots & Beat Treatments"));
  assert.ok(md.includes("`beat-01` **scene**"));
  assert.ok(md.includes("`beat-04` **device** (StatCounter)"));
});

import type { Film } from "../../src/dl/schema";

test("brief: renderLookBrief produces complete briefing markdown", () => {
  const fakeFilm: Film = {
    schemaVersion: "1.0.0",
    id: "fake-film",
    title: "Fake Film",
    fps: 30,
    accent: "#635BFF",
    theme: { background: "smooth-dark", fontFamily: "geist", accent: "#635BFF" },
    chapters: ["Intro"],
    canvas: { nodes: [{ id: "n1", label: "node 1", sub: "", x: 0, y: 0, w: 100, h: 50 }, { id: "n2", label: "node 2", sub: "", x: 100, y: 0, w: 100, h: 50 }], edges: [] },
    shots: [
      {
        id: "beat-01",
        ch: "Intro",
        dur: 6.5,
        stage: "frame",
        look: "intro",
        move: "cut",
        drift: false,
        zoom: 1,
        scriptText: "This is the first narrated sentence.",
        visualDirection: "Show the opening diagram.",
        blocks: [],
      },
    ],
  };

  const briefMd = renderLookBrief(fakeFilm);
  assert.ok(briefMd.includes("# Look Brief: Fake Film (`fake-film`)"));
  assert.ok(briefMd.includes("SVG element id"));
  assert.ok(briefMd.includes(shortToolList()), "every tool is in front of the agent while it decides");
  assert.ok(!briefMd.includes("```json"), "no sample plan to copy");
  assert.ok(briefMd.includes("beat-01"));
  assert.ok(briefMd.includes("This is the first narrated sentence."));
});

test("integration: fixture package speculative-decoding-designed passes look check", () => {
  const report = checkLookPlanById("speculative-decoding-designed");
  assert.equal(report.ok, true);
  assert.equal(report.findings.length, 0);
  assert.equal(report.stats.shots, 21);
  assert.equal(report.stats.castCount, 4);
  assert.equal(report.stats.cameraPoses, 5);

  const formatted = formatLookReport(report);
  assert.ok(formatted.startsWith("PASS speculative-decoding-designed"));
});

// The owner cut a scene in two; the build puts such a cut back afterwards, but the check refused the plan it had passed before.
test("a scene the owner split keeps its plan: the check and the briefs speak of the scenes a build starts from", (t) => {
  const { id, pkg } = filmFrom(t, "speculative-decoding-designed", "split-look");
  const file = path.join(pkg, "film.json"), film = parseFilm(JSON.parse(fs.readFileSync(file, "utf8")));
  const beats = (brief: string) => fs.readFileSync(brief, "utf8").match(/^- `[^`]+` \(.*$/gm);
  const [lookMd, ...briefs] = [fs.readFileSync(writeLookMd(id), "utf8"), beats(writeLookBrief(id)), beats(writeDesignBrief(id))];
  const { film: cut, rejected } = applyEditProgram(convertFilmToLayeredFilm(film), [{ op: "split_at", atSec: 4 }]);
  assert.deepEqual(rejected, []);
  const split = parseFilm(convertLayeredFilmToFilm(cut, film));
  assert.equal(split.shots.length, film.shots.length + 1);
  fs.writeFileSync(file, JSON.stringify(split));
  assert.deepEqual(checkLookPlanById(id).findings, []);
  assert.equal(fs.readFileSync(writeLookMd(id), "utf8"), lookMd);
  assert.deepEqual([beats(writeLookBrief(id)), beats(writeDesignBrief(id))], briefs);
});

test("writeLookMd: a film.json that cannot be read is an error, not a LOOK.md with made-up titles and times", () => {
  const pkg = path.join(TEST_VIDEOS_DIR, "unreadable-film-pkg");
  fs.mkdirSync(path.join(pkg, "design"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "design", "look.json"), JSON.stringify(VALID_LOOK_PLAN, null, 2));
  fs.writeFileSync(path.join(pkg, "film.json"), "{ broken json");
  assert.throws(() => writeLookMd("unreadable-film-pkg"));
  assert.equal(fs.existsSync(path.join(pkg, "design", "LOOK.md")), false);
});

test("spoken cue matching: normalizes typographic and straight apostrophes", () => {
  const film = {
    shots: [
      { id: "beat-01", scriptText: "That’s why the disk is spinning." },
      { id: "beat-02", scriptText: "Here's the bottleneck." },
      { id: "beat-03", scriptText: "The cache is accelerated." },
      { id: "beat-04", scriptText: "One hundred times faster." },
    ],
  } as Film;
  const plan = JSON.parse(JSON.stringify(VALID_LOOK_PLAN));
  plan.shots[0].cue = "that's why";
  plan.shots[1].cue = "here’s the";

  const report = checkLookPlan(plan, "apostrophe-film", {
    film,
    castTargets: new Set(["disk", "cache"]),
  });
  assert.equal(report.ok, true, JSON.stringify(report.findings));
});

test("context check: warns when film has no narration text", () => {
  const filmNoNarration = {
    shots: [
      { id: "beat-01", scriptText: "" },
      { id: "beat-02" },
      { id: "beat-03", scriptText: "   " },
      { id: "beat-04" },
    ],
  } as Film;
  const report = checkLookPlan(VALID_LOOK_PLAN, "no-narration-film", {
    film: filmNoNarration,
    castTargets: new Set(["disk", "cache"]),
  });
  assert.ok(report.findings.some((f) => f.rule === "shot" && f.where === "film.shots[].scriptText" && f.severity === "warning"));
});

test("checkLookPlanById: reports auxiliary film, design, and SVG parse errors against correct file", () => {
  const testPkg = path.join(TEST_VIDEOS_DIR, "auxiliary-errors-pkg");
  fs.mkdirSync(path.join(testPkg, "design"), { recursive: true });
  fs.mkdirSync(path.join(testPkg, "visuals"), { recursive: true });

  fs.writeFileSync(path.join(testPkg, "design", "look.json"), JSON.stringify(VALID_LOOK_PLAN, null, 2));

  fs.writeFileSync(path.join(testPkg, "film.json"), "{ invalid json");
  const filmReport = checkLookPlanById("auxiliary-errors-pkg");
  assert.equal(filmReport.ok, false);
  const filmErr = filmReport.findings.find((f) => f.where === "film.json");
  assert.ok(filmErr, "should report error against film.json");
  assert.ok(filmErr?.message.includes("failed to parse film.json"));
  assert.ok(!filmReport.findings.some((f) => f.where === "design/look.json" && f.message.includes("failed to parse look.json")));

  const validFilm: Film = {
    schemaVersion: "1.0.0",
    id: "auxiliary-errors-pkg",
    title: "Aux Test",
    fps: 30,
    accent: "#635BFF",
    theme: { background: "smooth-dark", fontFamily: "geist", accent: "#635BFF" },
    chapters: ["Intro"],
    canvas: { nodes: [], edges: [] },
    shots: [
      { id: "beat-01", ch: "Intro", dur: 1, stage: "frame", look: "intro", move: "cut", drift: false, zoom: 1, scriptText: "spinning", blocks: [] },
      { id: "beat-02", ch: "Intro", dur: 1, stage: "frame", look: "intro", move: "cut", drift: false, zoom: 1, scriptText: "bottleneck", blocks: [] },
      { id: "beat-03", ch: "Intro", dur: 1, stage: "frame", look: "intro", move: "cut", drift: false, zoom: 1, scriptText: "accelerated", blocks: [] },
      { id: "beat-04", ch: "Intro", dur: 1, stage: "frame", look: "intro", move: "cut", drift: false, zoom: 1, scriptText: "count", blocks: [] },
    ],
  };
  fs.writeFileSync(path.join(testPkg, "film.json"), JSON.stringify(validFilm, null, 2));
  fs.writeFileSync(path.join(testPkg, "design", "design.json"), "{ bad json");
  const designReport = checkLookPlanById("auxiliary-errors-pkg");
  assert.equal(designReport.ok, false);
  const designErr = designReport.findings.find((f) => f.where === "design/design.json");
  assert.ok(designErr, "should report error against design/design.json");
  assert.ok(designErr?.message.includes("failed to parse design/design.json"));
  assert.ok(!designReport.findings.some((f) => f.where === "design/look.json" && f.message.includes("failed to parse look.json")));

  fs.writeFileSync(path.join(testPkg, "design", "design.json"), JSON.stringify({
    assets: [{ id: "disk", file: "visuals/broken.svg" }, { id: "cache", file: "visuals/broken.svg" }],
  }, null, 2));
  fs.writeFileSync(path.join(testPkg, "visuals", "broken.svg"), "<svg><unclosed>");
  const svgReport = checkLookPlanById("auxiliary-errors-pkg");
  assert.equal(svgReport.ok, false);
  const svgErr = svgReport.findings.find((f) => f.where === "visuals/broken.svg");
  assert.ok(svgErr, "should report error against visuals/broken.svg");
  assert.ok(svgErr?.message.includes("failed to parse visuals/broken.svg"));
  assert.ok(!svgReport.findings.some((f) => f.where === "design/look.json" && f.message.includes("failed to parse look.json")));

  fs.rmSync(testPkg, { recursive: true, force: true });
});
