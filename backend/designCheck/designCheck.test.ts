/**
 * File Description: Tests for the design check.
 * Still Talking, the reference scene film, must pass cleanly; a copy of it broken one way per rule
 * must fail with that rule named, so every standard-layer rule is proven to fire.
 * Inputs and outputs: reference scene films and perturbed variants -> design check rule assertions.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { converter, formatCss } from "culori";
import { deliveryTimeline } from "../../src/dl/delivery";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import { checkFilmDesign, checkFilmDesignById, foreignAccentColours, offPaletteColours, type DesignRule } from "./designCheck";
import { Mesh, MeshBasicMaterial, BoxGeometry, Color } from "three";
import { undeclaredMaterialColours } from "../../src/dl/scene/stageGeometry";
import { assetFiles } from "../assets/schema";
import { declareRights, readRightsLog, rightsLogPath, type RightsDeclaration } from "../assets/rights";
import { addFakeAsset, filmUsingAssets, GREEN_SOURCE, makeRightsPackage } from "../testSupport/rightsFixtures";

const ROOT = path.resolve(__dirname, "../..");
const TMP = path.join(ROOT, ".tmp_design_check");

// Loads a fresh deep copy of the reference film.
function stillTalking(): any {
  return JSON.parse(fs.readFileSync(path.join(TEST_VIDEOS_DIR, "still-talking/film.json"), "utf8"));
}

// Returns the distinct error rules a film trips.
function errorRules(film: unknown): DesignRule[] {
  return [...new Set(checkFilmDesign(film).findings.filter((f) => f.severity === "error").map((f) => f.rule))];
}

test("DesignCheck: the reference scene film passes with no findings", () => {
  const report = checkFilmDesignById("still-talking");
  assert.equal(report.ok, true);
  assert.deepEqual(report.findings, []);
  assert.ok(report.stats.clips > 200);
});

test("DesignCheck: a visible snap and a second transform origin are both caught", () => {
  const film = stillTalking();
  const probe = film.scene.props.find((p: any) => p.assetId === "probe");
  const moving = probe.animation.clips.find((c: any) => c.property === "translateX" || c.property === "rotate");
  const second = { ...moving, clipId: "snap-test", startFrame: moving.startFrame + moving.durationFrames + 5, durationFrames: 10, from: moving.to + 40, to: moving.to + 40 };
  probe.animation.clips.push(second);
  const scaled = probe.animation.clips.find((c: any) => c.origin);
  probe.animation.clips.push({ ...scaled, clipId: "origin-test", origin: { x: scaled.origin.x + 7, y: scaled.origin.y } });
  const rules = errorRules(film);
  assert.ok(rules.includes("continuity"), rules.join(","));
  assert.ok(rules.includes("origin"), rules.join(","));
});

test("DesignCheck: a counter must show a number that is actually spoken", () => {
  const film = stillTalking();
  const shot = film.shots.find((s: any) => s.blocks.some((b: any) => b.c === "StatCounter"));
  shot.blocks.find((b: any) => b.c === "StatCounter").to = 23;
  assert.deepEqual(errorRules(film), ["honest-data"]);
});

test("DesignCheck: the scene must run exactly as long as the narrated shots", () => {
  const film = stillTalking();
  film.scene.durationFrames += 100;
  assert.ok(errorRules(film).includes("audio-lock"));
});

test("DesignCheck: closing footage after the voice is a warning, a voiceover that disagrees is an error", () => {
  const film = JSON.parse(fs.readFileSync(path.join(TEST_VIDEOS_DIR, "speculative-decoding-designed/design/base-film.json"), "utf8"));
  const last = film.shots[film.shots.length - 1];
  film.shots.push({ ...last, id: "closing-footage", dur: 5, scriptText: undefined });
  const report = checkFilmDesign(film);
  assert.ok(!report.findings.some((f) => f.severity === "error" && f.rule === "audio-lock"), JSON.stringify(report.findings));
  assert.ok(report.findings.some((f) => f.severity === "warning" && /closing-footage/.test(f.message)));
  film.voiceover.durationSec -= 10;
  assert.ok(errorRules(film).includes("audio-lock"));
});

test("DesignCheck: artwork must be static, self-contained, on palette and in the house typefaces", () => {
  fs.mkdirSync(TMP, { recursive: true });
  const file = path.join(TMP, "bad.svg");
  fs.writeFileSync(
    file,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400"><g id="a"><rect id="r" fill="#FF3B30" width="10" height="10"/>` +
      `<text id="t" font-family="Arial">hi</text><image id="i" href="https://example.com/x.png"/><animate id="m" attributeName="x"/></g></svg>`,
  );
  try {
    const film = stillTalking();
    const prop = film.scene.props.find((p: any) => p.assetId === "sun");
    prop.svgSource = path.relative(ROOT, file);
    prop.animation = undefined;
    const rules = errorRules(film);
    for (const rule of ["palette", "typography", "static-art"] as DesignRule[]) assert.ok(rules.includes(rule), `${rule} missing from ${rules.join(",")}`);
  } finally {
    fs.rmSync(TMP, { recursive: true, force: true });
  }
});

test("DesignCheck: an invalid manifest reports the schema error instead of throwing", () => {
  const film = stillTalking();
  film.theme = { ...film.theme, background: "neon" };
  const report = checkFilmDesign(film);
  assert.equal(report.ok, false);
  assert.equal(report.findings[0].rule, "schema");
});

test("DesignCheck: palette allows neutrals and the film accent, and flags other colours", () => {
  assert.deepEqual(offPaletteColours(`<rect fill="#141416"/><rect fill="#635BFF"/><rect fill="rgba(245,245,245,0.2)"/>`), []);
  assert.deepEqual(offPaletteColours(`<rect fill="#00C2A8"/>`), ["#00C2A8"]);
  assert.deepEqual(offPaletteColours(`<rect fill="#00C2A8"/>`, "#00C2A8"), []);
});

test("DesignCheck: bound accents reject foreign named SVG and palette-declared Three colours", () => {
  assert.deepEqual(foreignAccentColours('<path fill="purple"/>', "#FF6B00"), ["purple"]);
  assert.deepEqual(foreignAccentColours('<path style="fill: purple"/>', "#FF6B00"), ["purple"]);
  assert.deepEqual(foreignAccentColours('<path fill="purple"/>', "#635BFF"), []);
  assert.deepEqual(offPaletteColours('<path fill="blue"/>', "#FF6B00", "#FF6B00"), ["blue"]);
  assert.deepEqual(offPaletteColours('<path fill="hsl(240, 100%, 50%)"/>', "#FF6B00", "#FF6B00"), ["hsl(240, 100%, 50%)"]);
  const blue = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ color: new Color("blue") }));
  const purple = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ color: new Color("#635BFF") }));
  assert.deepEqual(undeclaredMaterialColours([blue], ["blue"], "#FF6B00"), [": #0000ff"]);
  assert.deepEqual(undeclaredMaterialColours([purple], ["#635BFF"], "#FF6B00"), [": #635bff"]);
  assert.deepEqual(undeclaredMaterialColours([purple], ["#635BFF"], "#635BFF"), []);
  assert.deepEqual(undeclaredMaterialColours([purple], ["#635BFF"]), []);
});

test("DesignCheck: CSS Color 4 forms share bound-accent normalization in attributes and styles", () => {
  const modes = ["hsl", "hwb", "lab", "lch", "oklab", "oklch", "rgb", "lrgb", "p3", "a98", "prophoto", "rec2020", "xyz50", "xyz65"] as const;
  const accentForms = ["#ff6b00", "#ff6b0080", "rgb(255 107 0 / 45%)", "color(srgb 1 0.4196078431 0)", ...modes.map((mode) => formatCss(converter(mode)("#FF6B00")!))];
  for (const form of accentForms) {
    assert.deepEqual(offPaletteColours(`<path fill="${form}"/>`, "#FF6B00", "#FF6B00"), [], `${form} is the bound accent`);
    assert.deepEqual(offPaletteColours(`<svg><style>.mark { fill: ${form}; }</style><path class="mark"/></svg>`, "#FF6B00", "#FF6B00"), [], `${form} is the bound accent in a style block`);
  }
  assert.deepEqual(offPaletteColours('<path fill="oklch(0.65 0.3 260)"/>', "#FF6B00", "#FF6B00"), ["oklch(0.65 0.3 260)"]);
  assert.deepEqual(offPaletteColours('<path style="fill: color(display-p3 0 0 1)"/>', "#FF6B00", "#FF6B00"), ["color(display-p3 0 0 1)"]);
  assert.deepEqual(offPaletteColours('<path fill="currentColor"/><path fill="var(--accent)"/>', "#FF6B00", "#FF6B00"), []);
  assert.deepEqual(offPaletteColours('<path fill="#abc"/>', "#aabbcc", "#aabbcc"), []);
  assert.deepEqual(offPaletteColours('<path fill="#abcd"/>', "#aabbcc", "#aabbcc"), []);
});

test("DesignCheck: camera moves must be present and speed-capped", () => {
  const film = { ...JSON.parse(JSON.stringify(stillTalking())), id: "camera-test" };
  
  // Valid camera
  film.scene.camera = {
    keyframes: [
      { frame: 0, center: { x: 500, y: 500 }, zoom: 1 },
      { frame: 100, center: { x: 550, y: 500 }, zoom: 1.2 }
    ]
  };
  const valid = checkFilmDesign(film);
  assert.equal(valid.findings.find(f => f.rule === "camera"), undefined);

  // No moves
  film.scene.camera = {
    keyframes: [
      { frame: 0, center: { x: 500, y: 500 }, zoom: 1 },
      { frame: 100, center: { x: 500, y: 500 }, zoom: 1 }
    ]
  };
  const nomove = checkFilmDesign(film);
  assert.ok(nomove.findings.some(f => f.rule === "camera" && f.message.includes("no moves")));

  // Too fast
  film.scene.camera = {
    keyframes: [
      { frame: 0, center: { x: 0, y: 0 }, zoom: 1 },
      { frame: 30, center: { x: 1000, y: 0 }, zoom: 1 }
    ]
  };
  // 1000 pixels in 30 frames = 1000 pixels in 1 second.
  // 20% of 1920 = 384 pixels/second. So it should fail.
  const fast = checkFilmDesign(film);
  assert.ok(fast.findings.some(f => f.rule === "camera" && f.message.includes("speed limit")));

  // Unsorted keyframes that exceed speed limit when ordered chronologically
  film.scene.camera = {
    keyframes: [
      { frame: 30, center: { x: 1000, y: 0 }, zoom: 1 },
      { frame: 0, center: { x: 0, y: 0 }, zoom: 1 }
    ]
  };
  const unsortedFast = checkFilmDesign(film);
  assert.ok(unsortedFast.findings.some(f => f.rule === "camera" && f.message.includes("speed limit")));
});

test("DesignCheck: an always-moving camera warns, while short moves separated by holds pass the motion-shape check", () => {
  const film = { ...JSON.parse(JSON.stringify(stillTalking())), id: "camera-hold-test" };
  const end = film.scene.durationFrames - 1;
  film.scene.camera = {
    keyframes: [
      { frame: 0, center: { x: 500, y: 500 }, zoom: 1 },
      { frame: Math.floor(end / 2), center: { x: 900, y: 500 }, zoom: 1.1 },
      { frame: end, center: { x: 1300, y: 500 }, zoom: 1.2 },
    ],
  };
  const alwaysMoving = checkFilmDesign(film).findings.filter((f) => f.rule === "camera");
  assert.ok(alwaysMoving.some((f) => /holds for/.test(f.message)), JSON.stringify(alwaysMoving));
  assert.ok(alwaysMoving.some((f) => /moves continuously/.test(f.message)), JSON.stringify(alwaysMoving));

  film.scene.camera = {
    keyframes: [
      { frame: 0, center: { x: 500, y: 500 }, zoom: 1 },
      { frame: 45, center: { x: 540, y: 500 }, zoom: 1.02 },
      { frame: 300, center: { x: 540, y: 500 }, zoom: 1.02 },
      { frame: 345, center: { x: 580, y: 500 }, zoom: 1.04 },
      { frame: end, center: { x: 580, y: 500 }, zoom: 1.04 },
    ],
  };
  const moveThenHold = checkFilmDesign(film).findings.filter((f) => f.rule === "camera" && /holds for|moves continuously/.test(f.message));
  assert.deepEqual(moveThenHold, []);
});

test("DesignCheck: camera arrivals warn when they miss the planned cue or framed object", () => {
  const film = stillTalking();
  film.scene.camera = { keyframes: [
    { frame: 0, center: { x: 500, y: 500 }, zoom: 1 },
    { frame: 100, center: { x: 510, y: 500 }, zoom: 1 },
  ] };
  const report = checkFilmDesign(film, { cameraTargets: [
    { frame: 0 },
    { frame: 300, focus: "probe", authoredFocus: "probe" },
  ] });
  assert.ok(report.findings.some((f) => f.rule === "camera" && /planned cue/.test(f.message)));
  assert.ok(report.findings.some((f) => f.rule === "camera" && /does not land near focused object/.test(f.message)));
});

test("DesignCheck: camera arrival warnings report the matched keyframe index, not target index", () => {
  const film = stillTalking();
  film.scene.camera = { keyframes: [
    { frame: 0, center: { x: 500, y: 500 }, zoom: 1 },
    { frame: 100, center: { x: 510, y: 500 }, zoom: 1 },
  ] };
  const report = checkFilmDesign(film, { cameraTargets: [
    { frame: 300, focus: "probe", authoredFocus: "probe" },
  ] });
  const arrival = report.findings.find((f) => f.rule === "camera" && /planned cue/.test(f.message));
  assert.ok(arrival);
  assert.equal(arrival.where, "scene.camera keyframe 2");
});

test("DesignCheck: a planned carry-over change warns when it is brief or outside the held frame", () => {
  const film = stillTalking();
  const prop = film.scene.props.find((item: any) => item.assetId === "probe");
  const original = prop.animation.clips[0];
  const plan: any = {
    film: { cast: [{ id: "probe", what: "probe", enters: film.shots[0].id, changes: [{ at: film.shots[0].id, how: "moves clearly to the right", state: "probe settled on the right", magnitude: "major" }] }] },
    shots: film.shots.map((shot: any) => ({ id: shot.id })),
  };
  const end = film.scene.durationFrames - 1;
  // Makes a fixed camera track centered on the selected test subject.
  const camera = (center: { x: number; y: number }) => ({ keyframes: [
    { frame: 0, center, zoom: 1 },
    { frame: end, center, zoom: 1 },
  ] });
  prop.animation.clips = [{ ...original, clipId: "test-change", targets: [original.targets[0]], property: "translateX", from: 0, to: 140, startFrame: 10, durationFrames: 1 }];
  film.scene.camera = camera(prop.position);
  const passes = checkFilmDesign(film, { lookPlan: plan });
  assert.equal(passes.findings.some((f) => f.rule === "carry-over"), false, JSON.stringify(passes.findings));

  plan.film.cast[0].changes[0].at = film.shots[film.shots.length - 1].id;
  prop.animation.clips[0].startFrame = end - 40;
  const brief = checkFilmDesign(film, { lookPlan: plan });
  assert.ok(brief.findings.some((f) => f.rule === "carry-over" && /at least 2 seconds/.test(f.message)), JSON.stringify(brief.findings));

  prop.animation.clips[0].startFrame = end - 40;
  film.scene.camera = camera({ x: 0, y: 0 });
  const offCamera = checkFilmDesign(film, { lookPlan: plan });
  assert.ok(offCamera.findings.some((f) => f.rule === "carry-over" && /at least 2 seconds/.test(f.message)), JSON.stringify(offCamera.findings));
});

test("DesignCheck: a planned carry-over change finishing exactly 2 seconds before film end passes", () => {
  const film = stillTalking();
  const prop = film.scene.props.find((item: any) => item.assetId === "probe");
  const original = prop.animation.clips[0];
  const lastShot = film.shots[film.shots.length - 1];
  const plan: any = {
    film: { cast: [{ id: "probe", what: "probe", enters: film.shots[0].id, changes: [{ at: lastShot.id, how: "moves right", state: "probe on right", magnitude: "major" }] }] },
    shots: film.shots.map((shot: any) => ({ id: shot.id })),
  };
  const fps = film.scene.fps || 30;
  const holdFrames = 2 * fps;
  const finish = film.scene.durationFrames - holdFrames;
  prop.animation.clips = [{ ...original, clipId: "boundary-change", targets: [original.targets[0]], property: "translateX", from: 0, to: 140, startFrame: finish - 10, durationFrames: 10 }];
  film.scene.camera = { keyframes: [
    { frame: 0, center: prop.position, zoom: 1 },
    { frame: film.scene.durationFrames - 1, center: prop.position, zoom: 1 },
  ] };
  const report = checkFilmDesign(film, { lookPlan: plan });
  assert.equal(report.findings.some((f) => f.rule === "carry-over" && /at least 2 seconds/.test(f.message)), false);
});

test("DesignCheck: a carried change that translates across the stage passes when the camera holds on the new position", () => {
  const film = stillTalking();
  const prop = film.scene.props.find((item: any) => item.assetId === "probe");
  const original = prop.animation.clips[0];
  const plan: any = {
    film: { cast: [{ id: "probe", what: "probe", enters: film.shots[0].id, changes: [{ at: film.shots[0].id, how: "moves 600px right", state: "probe on far right", magnitude: "major" }] }] },
    shots: film.shots.map((shot: any) => ({ id: shot.id })),
  };
  const end = film.scene.durationFrames - 1;
  const deltaX = 600;
  prop.animation.clips = [{ ...original, clipId: "test-large-move", targets: [original.targets[0]], property: "translateX", from: 0, to: deltaX, startFrame: 10, durationFrames: 10 }];
  film.scene.camera = { keyframes: [
    { frame: 0, center: { x: prop.position.x + deltaX, y: prop.position.y }, zoom: 1 },
    { frame: end, center: { x: prop.position.x + deltaX, y: prop.position.y }, zoom: 1 },
  ] };
  const tracked = checkFilmDesign(film, { lookPlan: plan });
  assert.equal(tracked.findings.some((f) => f.rule === "carry-over"), false, JSON.stringify(tracked.findings));

  film.scene.camera = { keyframes: [
    { frame: 0, center: prop.position, zoom: 1 },
    { frame: end, center: prop.position, zoom: 1 },
  ] };
  const leftBehind = checkFilmDesign(film, { lookPlan: plan });
  assert.ok(leftBehind.findings.some((f) => f.rule === "carry-over" && /at least 2 seconds/.test(f.message)));
});

test("DesignCheck: a camera eased at every keyframe is caught as a jerk, the same poses un-eased pass", () => {
  const film = { ...JSON.parse(JSON.stringify(stillTalking())), id: "camera-jerk-test" };
  // The look-first proof film's poses: peak speed stays under the 384 px/s cap but each move bursts then stops.
  const poses: Array<[number, number, number, number]> = [
    [0, 960, 960, 1.0], [120, 840, 980, 1.22], [286, 845, 985, 1.25], [382, 960, 960, 1.0],
    [481, 960, 900, 1.15], [616, 960, 960, 1.0], [777, 975, 965, 1.02], [1017, 1000, 990, 1.05],
    [1095, 1070, 1020, 1.35], [1166, 1075, 1025, 1.37], [1226, 1030, 1010, 1.22], [1328, 960, 960, 1.02],
  ];
  const withEasing = (easing?: string) => ({
    keyframes: poses.map(([frame, x, y, zoom]) => ({ frame, center: { x, y }, zoom, ...(easing ? { easing } : {}) })),
  });

  film.scene.camera = withEasing("expoInOut");
  const jerky = checkFilmDesign(film).findings.filter((f) => f.rule === "camera");
  assert.ok(jerky.some((f) => f.message.includes("single frame")), "zoom burst not caught");
  assert.ok(jerky.some((f) => f.message.includes("accelerates")), "pan acceleration not caught");

  film.scene.camera = withEasing();
  assert.deepEqual(checkFilmDesign(film).findings.filter((f) => f.rule === "camera" && f.severity === "error"), []);
});

test("DesignCheck: scene camera survives parseFilm in schema", () => {
  const film = { ...JSON.parse(JSON.stringify(stillTalking())), id: "camera-schema-test" };
  film.scene.camera = {
    keyframes: [
      { frame: 0, center: { x: 500, y: 500 }, zoom: 1 },
      { frame: 100, center: { x: 550, y: 500 }, zoom: 1.2 }
    ]
  };
  const report = checkFilmDesign(film);
  assert.equal(report.findings.find(f => f.rule === "schema"), undefined);
  assert.equal(report.findings.find(f => f.rule === "camera"), undefined);
});

// Protects the default band only when both caption visibility switches permit rendering.
test("DesignCheck: placing an asset in the caption band of a captioned film is an error", () => {
  const film = stillTalking();
  // still-talking is a scene film. We place an asset low in the frame (e.g. y = 1300)
  const prop = film.scene.props[0];
  prop.position.y = 1300;
  
  // With captions disabled, it passes
  film.captions = "off";
  assert.ok(!errorRules(film).includes("safe-area"));
  
  // The separate subtitles switch still keeps the band clear of caption checks.
  film.captions = "bottom";
  film.subtitles = false;
  assert.ok(!errorRules(film).includes("safe-area"));

  // With captions enabled by both switches, it fails.
  film.subtitles = true;
  assert.ok(errorRules(film).includes("safe-area"));
});

// Loads a fresh deep copy of the inset fixture: a scene film whose middle shot is a counter inset.
function insetStage(): any {
  return JSON.parse(fs.readFileSync(path.join(TEST_VIDEOS_DIR, "inset-stage/film.json"), "utf8"));
}

// Returns the inset-rule error messages a film trips.
function insetErrors(film: unknown): string[] {
  return checkFilmDesign(film).findings.filter((f) => f.rule === "inset" && f.severity === "error").map((f) => f.message);
}

// Creates a discontinuous SVG move whose visibility can be placed in chosen output crops.
function continuityAtPositions(before: { x: number; y: number }, after: { x: number; y: number }): ReturnType<typeof checkFilmDesign> {
  const film = stillTalking();
  const probe = film.scene.props.find((asset: any) => asset.assetId === "probe");
  const target = "probe-body";
  probe.position = before;
  probe.scale = 0.1;
  probe.animation.clips = [
    { clipId: "x-before", targets: [target], property: "translateX", from: 0, to: 0, startFrame: 10, durationFrames: 10 },
    { clipId: "x-after", targets: [target], property: "translateX", from: after.x - before.x, to: after.x - before.x, startFrame: 60, durationFrames: 1 },
    { clipId: "y-before", targets: [target], property: "translateY", from: 0, to: 0, startFrame: 10, durationFrames: 10 },
    { clipId: "y-after", targets: [target], property: "translateY", from: after.y - before.y, to: after.y - before.y, startFrame: 60, durationFrames: 1 },
  ];
  film.scene.camera = { keyframes: [
    { frame: 0, center: { x: 960, y: 960 }, zoom: 1 },
    { frame: film.scene.durationFrames - 1, center: { x: 960, y: 960 }, zoom: 1 },
  ] };
  return checkFilmDesign(film);
}

test("DesignCheck: continuity visibility must overlap in the same output format", () => {
  const crossFormat = continuityAtPositions({ x: -100, y: 960 }, { x: 960, y: 100 });
  assert.equal(crossFormat.findings.some((finding) => finding.rule === "continuity" && finding.where.includes("probe-body")), false);
  const sameFormat = continuityAtPositions({ x: 960, y: 960 }, { x: 1060, y: 960 });
  assert.ok(sameFormat.findings.some((finding) => finding.rule === "continuity" && finding.where.includes("probe-body")));
});

test("DesignCheck: an inset shot over a stage that keeps clear of the region passes", () => {
  const report = checkFilmDesignById("inset-stage");
  assert.equal(report.ok, true, JSON.stringify(report.findings));
  assert.deepEqual(report.findings.filter((f) => f.severity === "error"), []);
});

test("DesignCheck: art in the inset region during an inset shot fails, naming the format", () => {
  // Scene (1500, 700) is the wide cut's right third, and outside the reel's window.
  const wide = insetStage();
  wide.scene.props[0].position = { x: 1500, y: 700 };
  const wideErrors = insetErrors(wide);
  assert.ok(wideErrors.length > 0 && wideErrors.every((m) => /wide cut/.test(m) && /inset region/.test(m)), wideErrors.join("\n"));
  assert.equal(checkFilmDesign(wide).findings.find((f) => f.rule === "inset")!.where, "shot counter");

  // Scene (700, 1250) puts the rack in the reel's lower-middle band as well as the wide cut's right third.
  const reel = insetStage();
  reel.scene.props[0].position = { x: 960, y: 1250 };
  assert.ok(insetErrors(reel).some((m) => /reel cut/.test(m)), insetErrors(reel).join("\n"));
});

test("DesignCheck: the inset rule counts only art that is visible while the inset shot plays", () => {
  // Same offending placement, but the shot is a plain spine shot, so nothing is shared with a device.
  const spine = insetStage();
  spine.scene.props[0].position = { x: 1500, y: 700 };
  spine.shots[1].stage = "none";
  spine.shots[1].blocks = [];
  assert.deepEqual(insetErrors(spine), []);

  // Art that is faded out before the inset shot starts (frame 90) no longer occupies the region.
  const hidden = insetStage();
  hidden.scene.props[0].position = { x: 1500, y: 700 };
  hidden.scene.props[0].animation.clips.push({ clipId: "rack-out", targets: ["rack"], property: "opacity", from: 1, to: 0, startFrame: 80, durationFrames: 8, easing: "expoOut" });
  hidden.scene.props[0].animation.clips.push({ clipId: "rack-back", targets: ["rack"], property: "opacity", from: 0, to: 1, startFrame: 215, durationFrames: 8, easing: "expoOut" });
  assert.deepEqual(insetErrors(hidden), []);

  const faint = insetStage();
  faint.scene.props[0].position = { x: 1500, y: 700 };
  faint.scene.props[0].opacity = 0.1;
  assert.ok(insetErrors(faint).some((message) => /wide cut/.test(message)), "opacity 0.1 is visible under the shared cutoff");
});

test("DesignCheck: a camera that pushes art into the inset region is caught", () => {
  const film = insetStage();
  // The rack sits clear at the identity camera; a held zoom centred left of it slides it into the wide cut's right third.
  film.scene.camera = {
    keyframes: [
      { frame: 0, center: { x: 960, y: 960 }, zoom: 1 },
      { frame: 90, center: { x: 960, y: 960 }, zoom: 1 },
      { frame: 150, center: { x: 600, y: 960 }, zoom: 1.5 },
      { frame: 300, center: { x: 600, y: 960 }, zoom: 1.5 },
    ],
  };
  assert.ok(insetErrors(film).some((m) => /wide cut/.test(m)), "the zoomed rack should reach the region");
});

test("DesignCheck: stage inset is a scene-film device stage, not a card stage", () => {
  const cardInset = insetStage();
  cardInset.shots[1].blocks = [{ c: "TextReveal", text: "Three servers", size: "headline" }];
  assert.ok(errorRules(cardInset).includes("schema"));

  const twoDevices = insetStage();
  twoDevices.shots[1].blocks = [...twoDevices.shots[1].blocks, { c: "StatCounter", to: 3, label: "again" }];
  assert.ok(errorRules(twoDevices).includes("schema"));

  const nodeGraph = JSON.parse(fs.readFileSync(path.join(TEST_VIDEOS_DIR, "sample-explainer/film.json"), "utf8"));
  nodeGraph.shots[0].stage = "inset";
  nodeGraph.shots[0].blocks = [{ c: "StatCounter", to: 3, label: "x" }];
  const report = checkFilmDesign(nodeGraph);
  assert.ok(report.findings.some((f) => f.rule === "schema" && /only a scene film/.test(f.message)), JSON.stringify(report.findings).slice(0, 400));
});

// Returns a valid soundtrack for the still-talking reference film.
function validSoundtrack(): any {
  const film = stillTalking();
  const totalSec = deliveryTimeline(film, "long").totalFrames / film.fps;
  return {
    sections: [
      { role: "hook", item: "mk-556", from: 0, to: 72.03, crossfadeSec: 3, offsetSec: 0 },
      { role: "outro", item: "mk-1023", from: 72.03, to: totalSec, crossfadeSec: 3, offsetSec: 0 },
    ],
    sfx: [
      { item: "whoosh-soft", timeSec: 0, gainDb: 0, event: "shot-boundary" },
      { item: "swoosh-chapter", timeSec: 36.6, gainDb: 0, event: "chapter-cut" },
      { item: "pop-card", timeSec: 72.03, gainDb: 0, event: "chapter-cut" },
      { item: "reveal-sparkle", timeSec: 118.80, gainDb: 0, event: "chapter-cut" },
    ],
  };
}

// Returns only the soundtrack error messages for a film.
function soundtrackErrors(film: unknown, context?: any): string[] {
  return checkFilmDesign(film, context)
    .findings.filter((f) => f.rule === "soundtrack" && f.severity === "error")
    .map((f) => f.message);
}

test("DesignCheck (D6): a valid soundtrack passes design check with no soundtrack findings", () => {
  const film = stillTalking();
  const soundtrack = validSoundtrack();
  soundtrack.sections = [
    { role: "hook", item: "mk-556", from: 0, to: 36.6, crossfadeSec: 3, offsetSec: 0 },
    { role: "explain", item: "mk-554", from: 36.6, to: 118.8, crossfadeSec: 3, offsetSec: 0 },
    { role: "outro", item: "mk-1023", from: 118.8, to: deliveryTimeline(film, "long").totalFrames / film.fps, crossfadeSec: 3, offsetSec: 0 },
  ];
  film.soundtrack = soundtrack;
  const errors = soundtrackErrors(film);
  assert.deepEqual(errors, []);
});

test("DesignCheck (D6): soundtrack item must exist in library and require no credit", () => {
  const missing = stillTalking();
  missing.soundtrack = validSoundtrack();
  missing.soundtrack.sections[0].item = "nonexistent-track";
  missing.soundtrack.sfx[0].item = "nonexistent-sfx";
  const missingErrors = soundtrackErrors(missing);
  assert.ok(missingErrors.some((m) => m.includes('track "nonexistent-track" does not exist in the audio library')));
  assert.ok(missingErrors.some((m) => m.includes('sound effect "nonexistent-sfx" does not exist in the audio library')));

  const creditFilm = stillTalking();
  creditFilm.soundtrack = validSoundtrack();
  const mockLibrary = {
    schemaVersion: "1.0.0",
    generatedAt: new Date().toISOString(),
    items: [
      {
        id: "mk-556",
        title: "Test Track",
        kind: "music",
        durationSec: 232,
        licence: { source: "test", name: "CC-BY", canMonetize: true, attribution: "Must credit author" },
        roles: ["hook"],
        moods: [],
        energy: "mid",
        loudness: { integratedLufs: -14, peakDb: -1, lra: 5 },
        sha256: "0".repeat(64),
        bytes: 1000,
        filename: "mk-556.mp3",
        url: null,
      },
    ],
  };
  const creditErrors = soundtrackErrors(creditFilm, { library: mockLibrary });
  assert.ok(creditErrors.some((m) => m.includes("requires credit attribution, which is not permitted under Decision D2")));
});

test("DesignCheck (D6): music and effect roles must match library item kinds", () => {
  const film = stillTalking();
  film.soundtrack = validSoundtrack();
  film.soundtrack.sections[0].item = "whoosh-soft";
  film.soundtrack.sfx[0].item = "mk-556";
  const errors = soundtrackErrors(film);
  assert.ok(errors.some((m) => m.includes('item "whoosh-soft" is a sound effect, not a music track')));
  assert.ok(errors.some((m) => m.includes('item "mk-556" is a music track, not a sound effect')));
});

test("DesignCheck (D6): soundtrack section must not exceed track length (no silent looping)", () => {
  const film = stillTalking();
  film.soundtrack = validSoundtrack();
  // mk-556 is 232.0s long; section runs 300s -> exceeds track length
  film.soundtrack.sections[0].to = 300;
  const errors = soundtrackErrors(film);
  assert.ok(errors.some((m) => m.includes("exceeding track length 232.0s; no silent looping allowed")));
});

test("DesignCheck (D6): soundtrack section changes only at chapter cuts", () => {
  const film = stillTalking();
  film.soundtrack = validSoundtrack();
  // Shot 1 starts at 10.23s, which is not a chapter cut (ch is still "departure")
  film.soundtrack.sections[0].to = 10.23;
  film.soundtrack.sections[1].from = 10.23;
  const errors = soundtrackErrors(film);
  assert.ok(errors.some((m) => m.includes("which is not a chapter cut; section changes are only allowed at chapter cuts")));
});

test("DesignCheck (D6): soundtrack sections cover opening, joins, and ending", () => {
  const film = stillTalking();
  film.soundtrack = validSoundtrack();
  film.soundtrack.sections[1].from += 10;
  const gapErrors = soundtrackErrors(film);
  assert.ok(gapErrors.some((m) => m.includes("must meet without gaps or overlaps")));

  film.soundtrack = validSoundtrack();
  film.soundtrack.sections[0].from = 1;
  film.soundtrack.sections[1].to -= 1;
  const edgeErrors = soundtrackErrors(film);
  assert.ok(edgeErrors.some((m) => m.includes("must cover the opening from 0s")));
  assert.ok(edgeErrors.some((m) => m.includes("must cover the ending through")));
});

test("DesignCheck (D6): section track length includes crossfade source spans", () => {
  const film = stillTalking();
  film.soundtrack = validSoundtrack();
  film.soundtrack.sections[0].offsetSec = 159.97;
  const errors = soundtrackErrors(film);
  assert.ok(errors.some((m) => m.includes("exceeding track length 232.0s; no silent looping allowed")));
});

test("DesignCheck (D6): soundtrack crossfade lengths must match format standards", () => {
  const film = stillTalking();
  film.soundtrack = validSoundtrack();
  film.soundtrack.sections[0].crossfadeSec = 1.0;
  const errors = soundtrackErrors(film);
  assert.ok(errors.some((m) => m.includes("crossfade length is 1s; expected 3s on long format")));

  // Duration shorter than crossfade
  film.soundtrack.sections[0].crossfadeSec = 3.0;
  film.soundtrack.sections[0].to = 2.0;
  film.soundtrack.sections[1].from = 2.0;
  const shortErrors = soundtrackErrors(film);
  assert.ok(shortErrors.some((m) => m.includes("is shorter than crossfade length 3s")));
});

test("DesignCheck (D6): every sound effect must land within 2 frames of a real visual event", () => {
  const film = stillTalking();
  film.soundtrack = validSoundtrack();
  // 5.0s has no shot boundary, chapter cut, or scene clip start
  film.soundtrack.sfx.push({ item: "pop-card", timeSec: 5.0, gainDb: 0, event: "unknown" });
  const errors = soundtrackErrors(film);
  assert.ok(errors.some((m) => m.includes("does not land within +/- 2 frames of a real visual event")));

  const mislabeled = stillTalking();
  mislabeled.soundtrack = validSoundtrack();
  mislabeled.soundtrack.sfx[2].event = "end-card";
  const labelErrors = soundtrackErrors(mislabeled);
  assert.ok(labelErrors.some((m) => m.includes('labeled "end-card" but no matching visual event')));
});

test("DesignCheck (D6): sound effect density caps on long and reel formats, spacing and families", () => {
  // Density cap: > 1 effect per 8s on long format
  const denseFilm = stillTalking();
  denseFilm.soundtrack = validSoundtrack();
  denseFilm.soundtrack.sfx = [];
  // 25 effects in 155s = ~6.2s average interval (< 8s limit)
  for (let i = 0; i < 25; i++) {
    denseFilm.soundtrack.sfx.push({ item: "pop-card", timeSec: 0, gainDb: 0 });
  }
  const denseErrors = soundtrackErrors(denseFilm);
  assert.ok(denseErrors.some((m) => m.includes("sound effect density too high")));

  // Spacing < 0.5s between non-tick effects
  const spacedFilm = stillTalking();
  spacedFilm.soundtrack = validSoundtrack();
  spacedFilm.soundtrack.sfx = [
    { item: "whoosh-soft", timeSec: 0, gainDb: 0 },
    { item: "pop-card", timeSec: 0.2, gainDb: 0 },
  ];
  const spacedErrors = soundtrackErrors(spacedFilm);
  assert.ok(spacedErrors.some((m) => m.includes("occur within 0.20s; never two effects within 0.5s except a tick run")));

  // Tick run exception: two tick effects within 0.5s do NOT trip the spacing error
  const tickFilm = stillTalking();
  tickFilm.soundtrack = validSoundtrack();
  tickFilm.soundtrack.sfx = [
    { item: "tick", timeSec: 0, gainDb: 0 },
    { item: "tick", timeSec: 0.1, gainDb: 0 },
  ];
  const tickErrors = soundtrackErrors(tickFilm);
  assert.ok(!tickErrors.some((m) => m.includes("except a tick run")));

  // Effect families > 4: 5 families
  const familyFilm = stillTalking();
  familyFilm.soundtrack = validSoundtrack();
  familyFilm.soundtrack.sfx = [
    { item: "whoosh-soft", timeSec: 0, gainDb: 0 },
    { item: "zoom-in", timeSec: 36.6, gainDb: 0 },
    { item: "pop-card", timeSec: 72.03, gainDb: 0 },
    { item: "hit-soft", timeSec: 102.07, gainDb: 0 },
    { item: "glitch-small", timeSec: 118.80, gainDb: 0 },
  ];
  const familyErrors = soundtrackErrors(familyFilm);
  assert.ok(familyErrors.some((m) => m.includes("exceeding cap of at most 4 effect families per film")));
});

test("DesignCheck (D6): reel soundtrack allows at most 2 tracks", () => {
  const film = stillTalking();
  film.soundtrack = {
    sections: [
      { role: "hook", item: "mk-556", from: 0, to: 36.6, crossfadeSec: 1.5, offsetSec: 0 },
      { role: "explain", item: "mk-554", from: 36.6, to: 72.03, crossfadeSec: 1.5, offsetSec: 0 },
      { role: "outro", item: "mk-1023", from: 72.03, to: 155.23, crossfadeSec: 1.5, offsetSec: 0 },
    ],
    sfx: [],
  };
  const errors = soundtrackErrors(film, { formats: ["reel"] });
  assert.ok(errors.some((m) => m.includes("at most 2 tracks allowed in reel format (Decision D3)")));
});

test("DesignCheck (D6): explicit long format overrides reel-like film ids", () => {
  const film = stillTalking();
  film.id = "reel-explainer";
  const soundtrack = validSoundtrack();
  soundtrack.sections = [
    { role: "hook", item: "mk-556", from: 0, to: 36.6, crossfadeSec: 3, offsetSec: 0 },
    { role: "explain", item: "mk-554", from: 36.6, to: 118.8, crossfadeSec: 3, offsetSec: 0 },
    { role: "outro", item: "mk-1023", from: 118.8, to: deliveryTimeline(film, "long").totalFrames / film.fps, crossfadeSec: 3, offsetSec: 0 },
  ];
  film.soundtrack = soundtrack;
  assert.deepEqual(soundtrackErrors(film, { formats: ["long"] }), []);
});

test("DesignCheck (D6): high-LRA tracks are only allowed in payoff or outro sections", () => {
  const film = stillTalking();
  film.soundtrack = validSoundtrack();
  // mk-543 has LRA 17.8 > 10; role is set to explain
  film.soundtrack.sections[0].item = "mk-543";
  film.soundtrack.sections[0].role = "explain";
  const errors = soundtrackErrors(film);
  assert.ok(errors.some((m) => m.includes("has high loudness range (LRA 17.8 > 10) and is only allowed in payoff or outro sections, not in \"explain\"")));

  // In payoff role, it passes
  film.soundtrack.sections[0].role = "payoff";
  const okErrors = soundtrackErrors(film);
  assert.ok(!okErrors.some((m) => m.includes("high loudness range")));
});

test("DesignCheck (D6): music roles must match library roles and actual story position", () => {
  const unsupported = stillTalking();
  unsupported.soundtrack = validSoundtrack();
  unsupported.soundtrack.sections[0].item = "mk-554";
  assert.ok(soundtrackErrors(unsupported).some((message) => message.includes('does not support role "hook"')));

  const mislabeled = stillTalking();
  mislabeled.soundtrack = validSoundtrack();
  mislabeled.soundtrack.sections[0].role = "payoff";
  mislabeled.soundtrack.sections[0].item = "mk-634";
  assert.ok(soundtrackErrors(mislabeled).some((message) => message.includes('role "payoff" does not match its story position')));
});

test("DesignCheck (D6): music sections cover the opening, joins and end card without gaps", () => {
  for (const gap of ["opening", "join", "ending"]) {
    const film = stillTalking();
    film.soundtrack = validSoundtrack();
    if (gap === "opening") film.soundtrack.sections[0].from = 0.01;
    if (gap === "join") film.soundtrack.sections[0].to -= 0.01;
    if (gap === "ending") film.soundtrack.sections[1].to -= 0.01;
    assert.ok(soundtrackErrors(film).some((message) => /cover the opening|without gaps or overlaps|cover the ending/.test(message)), gap);
  }
});

test("DesignCheck (D6): odd-frame reel crossfades require the entire rounded source span", () => {
  const film = stillTalking();
  const end = deliveryTimeline(film, "reel").totalFrames / film.fps;
  film.soundtrack = { sections: [
    { role: "hook", item: "mk-615", from: 0, to: 36.6, offsetSec: 125.8, crossfadeSec: 1.5 },
    { role: "payoff", item: "mk-634", from: 36.6, to: end, offsetSec: 0, crossfadeSec: 1.5 },
  ], sfx: [] };
  assert.ok(soundtrackErrors(film, { formats: ["reel"] }).some((message) => message.includes('section "mk-615"') && message.includes("exceeding track length")));
});

test("DesignCheck (D6): the final source span is back-timed including the incoming crossfade", () => {
  const film = stillTalking();
  const totalSec = deliveryTimeline(film, "long").totalFrames / film.fps;
  film.soundtrack = {
    sections: [
      { role: "hook", item: "mk-556", from: 0, to: 36.6, crossfadeSec: 3, offsetSec: 0 },
      { role: "explain", item: "mk-554", from: 36.6, to: 118.8, crossfadeSec: 3, offsetSec: 0 },
      { role: "outro", item: "mk-1023", from: 118.8, to: totalSec, crossfadeSec: 3, offsetSec: 0 },
    ],
    sfx: [],
  };
  const final = film.soundtrack.sections[2];
  final.offsetSec = 139.68 - (final.to - final.from + 1.5);
  assert.deepEqual(soundtrackErrors(film), []);
});

test("DesignCheck: a hold push-in outside 1 to 3 percent of zoom is caught", () => {
  const film = { ...JSON.parse(JSON.stringify(stillTalking())), id: "camera-push-range-test" };
  const end = film.scene.durationFrames - 1;
  const keyframes = [
    { frame: 0, center: { x: 500, y: 500 }, zoom: 1 },
    { frame: 45, center: { x: 540, y: 500 }, zoom: 1.02 },
    { frame: end, center: { x: 540, y: 500 }, zoom: 1.02 },
  ];
  film.scene.camera = { keyframes, holdPush: 0.02 };
  assert.deepEqual(checkFilmDesign(film).findings.filter((f) => f.rule === "camera" && f.severity === "error"), []);
  for (const holdPush of [0.08, 0.001]) {
    film.scene.camera = { keyframes, holdPush };
    assert.ok(checkFilmDesign(film).findings.some((f) => f.rule === "schema" && f.severity === "error" && /holdPush/.test(f.message)), String(holdPush));
  }
});

test("DesignCheck: the hold push-in counts as the camera at rest, so a film of short holds still reads as holding", () => {
  const film = { ...JSON.parse(JSON.stringify(stillTalking())), id: "camera-push-rest-test" };
  const end = film.scene.durationFrames - 1;
  // A gentle move then a two second hold, over and over: the shape where the push is fastest.
  const keyframes: Array<{ frame: number; center: { x: number; y: number }; zoom: number }> = [{ frame: 0, center: { x: 500, y: 500 }, zoom: 1 }];
  for (let frame = 45, flip = 1; frame + 60 < end; frame += 105, flip = -flip) {
    const center = { x: 500 + 30 * flip, y: 500 };
    keyframes.push({ frame, center, zoom: 1 }, { frame: frame + 60, center, zoom: 1 });
  }
  film.scene.camera = { keyframes };
  assert.deepEqual(checkFilmDesign(film).findings.filter((f) => f.rule === "camera"), []);
  film.scene.camera = { keyframes, holdPush: 0.03 };
  assert.deepEqual(checkFilmDesign(film).findings.filter((f) => f.rule === "camera"), []);
});

test("DesignCheck: a carried change still counts as held while the camera slowly pushes in on it", () => {
  const film = stillTalking();
  const prop = film.scene.props.find((item: any) => item.assetId === "probe");
  const original = prop.animation.clips[0];
  const plan: any = {
    film: { cast: [{ id: "probe", what: "probe", enters: film.shots[0].id, changes: [{ at: film.shots[0].id, how: "moves 600px right", state: "probe on far right", magnitude: "major" }] }] },
    shots: film.shots.map((shot: any) => ({ id: shot.id })),
  };
  const end = film.scene.durationFrames - 1;
  prop.animation.clips = [{ ...original, clipId: "test-large-move", targets: [original.targets[0]], property: "translateX", from: 0, to: 600, startFrame: 10, durationFrames: 10 }];
  const center = { x: prop.position.x + 600, y: prop.position.y };
  // The change finishes at frame 20 and the camera holds on it for three seconds before leaving.
  const keyframes = [
    { frame: 0, center: { x: center.x - 50, y: center.y }, zoom: 1 },
    { frame: 20, center, zoom: 1 },
    { frame: 110, center, zoom: 1 },
    { frame: end, center: { x: center.x + 50, y: center.y }, zoom: 1 },
  ];
  film.scene.camera = { keyframes };
  assert.equal(checkFilmDesign(film, { lookPlan: plan }).findings.some((f) => f.rule === "carry-over"), false);
  film.scene.camera = { keyframes, holdPush: 0.03 };
  const report = checkFilmDesign(film, { lookPlan: plan });
  assert.equal(report.findings.some((f) => f.rule === "carry-over"), false, JSON.stringify(report.findings));
});

// The rights findings of a film (the one rule these tests read), as "where: message" lines.
function rightsFindings(film: unknown): Array<{ where: string; message: string; severity: string }> {
  return checkFilmDesign(film).findings.filter((f) => f.rule === "rights");
}

// Declares rights for the single asset of a fresh package and returns its film and asset.
function filmWithAsset(slug: string, declaration: RightsDeclaration | null) {
  const pkg = makeRightsPackage(slug);
  const asset = addFakeAsset(pkg, "clip");
  if (declaration) declareRights(pkg, asset.id, declaration);
  return { pkg, asset, film: filmUsingAssets(slug, [asset]) };
}

// Captain's decision, user-assets slice 2 (version 1 allows only the owner's own material and green-list material): an asset whose rights are unknown never passes the design check, and the refusal names the asset, the shot and what to do.
test("DesignCheck rights: an asset with unknown rights fails, naming the asset, the shot and the way to declare it", () => {
  const { asset, film } = filmWithAsset("rights-dc-unknown", null);
  const found = rightsFindings(film);
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, "error");
  assert.equal(found[0].where, `asset ${asset.id}`);
  const shot = film.shots[0].id;
  assert.equal(
    found[0].message,
    `Asset ${asset.id} ("clip.mp4") is used in shot ${shot} (shots[0].blocks[${film.shots[0].blocks.length - 1}].src); videoClips[0].src but its rights are unknown: nothing declares it as your own material or as green-listed licensed material, and only those render. Declare it with: aideos assets rights rights-dc-unknown ${asset.id} --rights own (or --rights green with --basis, --license, --credit and --url), or take it out of the film.`,
  );
  const explicit = filmWithAsset("rights-dc-unknown-set", { class: "unknown" });
  assert.match(rightsFindings(explicit.film)[0].message, /its rights are unknown/, "declaring unknown is the same as declaring nothing");
});

// Captain's decision, user-assets slice 2 (never film, TV, music or news agency clips): a blocked asset never passes, whatever else is true of the film.
test("DesignCheck rights: a blocked asset fails with the reason, who set it and when", () => {
  const { asset, film } = filmWithAsset("rights-dc-blocked", { class: "blocked", reason: "a clip from a TV show", by: "the owner" });
  const found = rightsFindings(film);
  assert.equal(found.length, 1);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(
    found[0].message,
    `Asset ${asset.id} ("clip.mp4") is used in shot ${film.shots[0].id} (shots[0].blocks[${film.shots[0].blocks.length - 1}].src); videoClips[0].src but its rights are blocked (a clip from a TV show; set by the owner on ${today}). Blocked material never renders. Take it out of the film.`,
  );
});

// Captain's decision, user-assets slice 2: own and green are the two states that render, so neither adds a finding.
test("DesignCheck rights: an own asset and a green asset pass", () => {
  assert.deepEqual(rightsFindings(filmWithAsset("rights-dc-own", { class: "own", reason: "I filmed it" }).film), []);
  assert.deepEqual(rightsFindings(filmWithAsset("rights-dc-green", { class: "green", source: GREEN_SOURCE }).film), []);
});

// Captain's decision, user-assets slice 2: the rights log decides. A forged copy in asset.json, a changed file, a retired asset, a missing asset and a damaged log all fail.
test("DesignCheck rights: a forged record, a changed master, a retired asset, a missing asset and a damaged log all fail", () => {
  // The record claims own but the log never said so.
  const forged = filmWithAsset("rights-dc-forged", null);
  const recordFile = path.join(forged.pkg, assetFiles(forged.asset.id, "mp4", "video").record);
  fs.writeFileSync(recordFile, JSON.stringify({ ...forged.asset, rights: { class: "own" } }));
  assert.match(rightsFindings(forged.film)[0].message, /its rights are unknown \(asset\.json says own, but only the rights log counts\)/);

  // The master that would render is not the file that was cleared.
  const changed = filmWithAsset("rights-dc-changed", { class: "own" });
  fs.writeFileSync(path.join(changed.pkg, assetFiles(changed.asset.id, "mp4", "video").master), "swapped bytes");
  assert.match(rightsFindings(changed.film)[0].message, /its working copy assets\/a-[0-9a-f]{12}\/master\.mp4 differs from the sha256 in its record/);

  // Retired, even though it was cleared.
  const retired = filmWithAsset("rights-dc-retired", { class: "own" });
  const retiredFile = path.join(retired.pkg, assetFiles(retired.asset.id, "mp4", "video").record);
  fs.writeFileSync(retiredFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(retiredFile, "utf8")), retired: true, retiredAt: "2026-12-06T10:00:00.000Z" }));
  assert.match(rightsFindings(retired.film)[0].message, /but it is retired \(taken out of use\)\. Take it out of the film\.$/);

  // A film that names an asset the package does not hold.
  const missing = filmWithAsset("rights-dc-missing", { class: "own" });
  fs.rmSync(path.join(missing.pkg, assetFiles(missing.asset.id, "mp4", "video").folder), { recursive: true });
  assert.match(rightsFindings(missing.film)[0].message, /holds no such asset, so it has no rights record/);

  // A log with a line edited after it was written clears nothing.
  const damaged = filmWithAsset("rights-dc-damaged", { class: "own", reason: "I filmed it" });
  declareRights(damaged.pkg, damaged.asset.id, { class: "own", reason: "I filmed it again" });
  fs.writeFileSync(rightsLogPath(damaged.pkg), fs.readFileSync(rightsLogPath(damaged.pkg), "utf8").replace("I filmed it\"", "I did not film it\""));
  assert.notEqual(readRightsLog(damaged.pkg).problem, null);
  assert.match(rightsFindings(damaged.film)[0].message, /the rights log of film "rights-dc-damaged" is damaged \(line 2 does not follow the line before it/);
});

// Captain's decision, user-assets slice 2: a film without user assets is unaffected by the rights rule.
test("DesignCheck rights: a film without user assets has no rights finding", () => {
  assert.deepEqual(rightsFindings(stillTalking()), []);
  assert.deepEqual(rightsFindings(filmUsingAssets("rights-dc-none", [])), []);
});
