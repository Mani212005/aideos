/**
 * File Description: Tests for changing a finished film's accent and title: the drawings follow the colour without a change to their files, the design can still be built, and the first colour gives the film back.
 * Inputs and outputs: a copy of the designed fixture film with a chosen accent -> assertions on the film, its design build and its drawings as they are drawn.
 * Used by: unit tests.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../src/dl/convertFilm";
import type { Film } from "../src/dl/schema";
import { inFilmAccent, withAccent } from "../src/projectTheme";
import { buildDesign } from "./designSpec/build";
import { applyEditProgram } from "./editPlanner/interpreter";
import { editProgramSchema } from "./editPlanner/schema";
import { readStoredFilm, writeFilm } from "./pipeline/filmStore";
import { designedFilm } from "./testSupport/designedFilm";

test("a film started with a chosen colour can be recoloured and still take a new design", (t) => {
  const { film: id, pkg } = designedFilm(t);
  const drawing = path.join(pkg, "visuals", "accent-test.svg"), first = "#C2410C";
  // The film as New project makes it: its colour was chosen, and the design draws with it.
  const base = path.join(pkg, "design/base-film.json"), design = path.join(pkg, "design/design.json");
  fs.writeFileSync(design, JSON.stringify({ ...JSON.parse(fs.readFileSync(design, "utf8")), accent: first }, null, 2));
  const chosen = { background: "smooth-dark", accent: first, accentChosen: true };
  fs.writeFileSync(base, JSON.stringify({ ...JSON.parse(fs.readFileSync(base, "utf8")), accent: first, theme: chosen }, null, 2));
  for (const name of fs.readdirSync(path.join(pkg, "visuals"))) {
    const file = path.join(pkg, "visuals", name);
    if (name.endsWith(".svg")) fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/#635BFF/gi, first));
  }
  fs.writeFileSync(drawing, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect id="r" width="10" height="10" fill="${first}"/><circle id="paper" r="2" fill="#F5F5F5"/></svg>`);
  const stored = readStoredFilm(id)!;
  writeFilm(id, { ...stored.film, accent: first, theme: { ...stored.film.theme, ...chosen, background: "smooth-dark" } }, { owner: true, baseRev: stored.rev });
  const asMade = buildDesign(id, "agent");
  assert.equal(asMade.state, "passed", [...asMade.errors, ...asMade.findings.map((one) => one.message)].join("\n"));

  const before = readStoredFilm(id)!;
  writeFilm(id, withAccent(before.film, "#2A9D8F"), { owner: true, baseRev: before.rev });
  const built = buildDesign(id, "agent");
  assert.equal(built.state, "passed", built.errors.join("\n") + built.findings.map((one) => one.message).join("\n"));
  const film = readStoredFilm(id)!.film;
  assert.equal(film.accent, "#2A9D8F");
  assert.match(inFilmAccent(fs.readFileSync(drawing, "utf8"), film), /fill="#2A9D8F"/);
  assert.match(fs.readFileSync(drawing, "utf8"), new RegExp(first), "the file itself is not touched");

  // White is tried and built with, then a drawing is made in blue, then the owner picks green: both accents follow, the white shape stays white.
  const pick = (accent: string) => { const { film: now, rev } = readStoredFilm(id)!; writeFilm(id, withAccent(now, accent), { owner: true, baseRev: rev }); };
  const build = () => { const status = buildDesign(id, "agent"); assert.equal(status.state, "passed", [...status.errors, ...status.findings.map((one) => one.message)].join("\n")); };
  pick("#F5F5F5");
  build();
  pick("#3A86FF");
  const orange = fs.readFileSync(drawing, "utf8");
  fs.writeFileSync(drawing, orange.replace("</svg>", '<path id="new" d="M0 0h1v1z" fill="#3A86FF"/></svg>'));
  build();
  pick("#10B981");
  build();
  const shown = inFilmAccent(fs.readFileSync(drawing, "utf8"), readStoredFilm(id)!.film);
  assert.deepEqual([...shown.matchAll(/fill="([^"]+)"/g)].map(([, colour]) => colour), ["#10B981", "#F5F5F5", "#10B981"]);
  fs.writeFileSync(drawing, orange);

  // A film recoloured before it noted what its drawings were made with gets the note with its next build.
  const { drawnWith: _note, ...older } = film.theme!;
  const record = path.join(pkg, "design/unedited-film.json");
  fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(fs.readFileSync(record, "utf8")), theme: older }, null, 2));
  writeFilm(id, { ...film, theme: older }, { owner: true, baseRev: readStoredFilm(id)!.rev });
  assert.equal(buildDesign(id, "agent").state, "passed");
  assert.deepEqual(readStoredFilm(id)!.film.theme!.drawnWith, [first]);
});

test("a film whose colour came from its design, not from the owner, can be recoloured and still take a new design", (t) => {
  const { film: id, pkg } = designedFilm(t), design = path.join(pkg, "design/design.json"), drawing = path.join(pkg, "visuals/accent-test.svg"), amber = "#F2A93B";
  const build = () => { const status = buildDesign(id, "agent"); assert.equal(status.state, "passed", [...status.errors, ...status.findings.map((one) => one.message)].join("\n")); };
  fs.writeFileSync(design, JSON.stringify({ ...JSON.parse(fs.readFileSync(design, "utf8")), accent: amber }, null, 2));
  for (const name of fs.readdirSync(path.join(pkg, "visuals")).filter((one) => one.endsWith(".svg"))) {
    const file = path.join(pkg, "visuals", name);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/#635BFF/gi, amber));
  }
  fs.writeFileSync(drawing, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect id="r" width="10" height="10" fill="${amber}"/></svg>`);
  build();
  const { film, rev } = readStoredFilm(id)!;
  assert.deepEqual([film.accent, film.theme?.accentChosen], [amber, undefined]);
  writeFilm(id, withAccent(film, "#10B981"), { owner: true, baseRev: rev });
  build();
  const now = readStoredFilm(id)!.film;
  assert.equal(now.accent, "#10B981");
  assert.match(inFilmAccent(fs.readFileSync(drawing, "utf8"), now), /fill="#10B981"/);
});

test("a colour that was only tried is never drawn over: white and a red cross stay what they are", () => {
  const film: Pick<Film, "accent" | "theme"> = { accent: "#FF6B00", theme: { background: "smooth-dark", accent: "#FF6B00" } };
  const drawing = 'fill="#FF6B00" stroke="#FFFFFF" color="#D62828"';
  for (const tried of ["#FFFFFF", "#D62828", "#000000", "#2A9D8F"]) {
    assert.equal(inFilmAccent(drawing, withAccent(withAccent(film, tried), "#10B981")), 'fill="#10B981" stroke="#FFFFFF" color="#D62828"', tried);
  }
  // Drawings made with a white accent: which white is paper and which the accent nobody can tell, so white stays.
  const white = { accent: "#F5F5F5", theme: { ...film.theme, accent: "#F5F5F5" } } as typeof film;
  assert.equal(inFilmAccent('fill="#F5F5F5"', withAccent(white, "#10B981")), 'fill="#F5F5F5"');
});

test("drawings follow however often the colour is changed, and a colour is only replaced where it stands alone", () => {
  const film: Pick<Film, "accent" | "theme"> = { accent: "#FF6B00", theme: { background: "smooth-dark", accent: "#FF6B00" } };
  const twice = withAccent(withAccent(film, "#2A9D8F"), "#10B981");
  assert.deepEqual(withAccent(twice, "#FF6B00"), film, "the first colour picked again gives the film back");
  assert.equal(inFilmAccent('fill="#ff6b00" stroke="#FF6B0080" id="#ff6b00a"', twice), 'fill="#10B981" stroke="#10B98180" id="#ff6b00a"');
  // Recoloured before the note existed: the drawings still have the colour of the theme.
  const older = withAccent({ ...film, accent: "#FF5500" }, "#10B981");
  assert.equal(inFilmAccent('fill="#FF6B00"', older), 'fill="#10B981"');
  // Green, back to orange, and green again.
  assert.equal(inFilmAccent('fill="#FF6B00"', withAccent(withAccent(older, "#FF6B00"), "#10B981")), 'fill="#10B981"');
  assert.equal(inFilmAccent('fill="#ff6b00"', film), 'fill="#ff6b00"');
});

test("the edit steps change the title of the film and the accent of a film whose colour was chosen", () => {
  const film = JSON.parse(fs.readFileSync(path.join(__dirname, "../test_fixtures/packages/speculative-decoding-designed/film.json"), "utf8"));
  film.theme = { ...film.theme, accent: "#FF6B00", accentChosen: true };
  const { film: layered, rejected } = applyEditProgram(convertFilmToLayeredFilm(film), editProgramSchema.parse([{ op: "set_title", title: "Why it waits" }, { op: "set_accent", hex: "#2A9D8F" }]));
  const next = convertLayeredFilmToFilm(layered, film);
  assert.deepEqual([rejected, next.title, next.accent, next.theme?.accent, next.theme?.drawnWith], [[], "Why it waits", "#2A9D8F", "#2A9D8F", ["#FF6B00", film.accent]]);
  assert.deepEqual(next.overlayClips, film.overlayClips);
});
