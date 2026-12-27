/**
 * File Description: Tests that a card names only the scenes whose picture is another one: a part drawn anew counts while it is seen, and artwork that followed a cut or a held picture has not changed.
 * Inputs and outputs: a designed fixture film with small edits -> assertions about the described change.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../../src/dl/convertFilm";
import { parseFilm } from "../../src/dl/schema";
import { applyEditProgram } from "../editPlanner/interpreter";
import type { EditOp } from "../editPlanner/schema";
import { drawingsIn } from "../filmWatch/filmCopy";
import { describeChange } from "./changes";

const PACKAGE = "test_fixtures/packages/speculative-decoding-designed";
const FILM = parseFilm(JSON.parse(fs.readFileSync(`${PACKAGE}/film.json`, "utf8")));

test("one word of a drawing that is redrawn changes only the moments that show it", () => {
  const was = drawingsIn(PACKAGE), now = new Map(was).set("tokens.svg", was.get("tokens.svg")!.replace(">rug<", ">sofa<"));
  const shows = FILM.scene!.props.find(({ assetId }) => assetId === "tokens")!.animation!.clips.filter(({ targets }) => targets.some((id) => id.startsWith("fix-4")));
  const change = describeChange(FILM, FILM, [was, now])!;
  assert.ok(shows.length > 0 && change.stretches!.length > 0);
  assert.ok(change.stretches!.every(({ fromSec }) => fromSec >= Math.min(...shows.map(({ startFrame }) => startFrame)) / FILM.fps), JSON.stringify(change));
  assert.match(change.title, /^Scenes? \d+( to \d+)?$/);
});

test("a pause taken out and a picture held longer name the scene they are in, and nothing that only moved along", () => {
  const edited = (op: EditOp) => {
    const { film, rejected } = applyEditProgram(convertFilmToLayeredFilm(FILM), [op]);
    assert.deepEqual(rejected, []);
    return describeChange(FILM, parseFilm(convertLayeredFilmToFilm(film, FILM)));
  };
  assert.equal(edited({ op: "trim_range", fromSec: 40, toSec: 40.25 })?.title, "Scenes 5 to 6: their timing, the voice");
  const held = edited({ op: "hold_picture", atSec: 40, seconds: 1 });
  assert.equal(held?.title, "Scene 5: its timing, the voice");
  assert.equal(held?.stretches?.length, 1);
  assert.equal(edited({ op: "set_accent", hex: FILM.accent! }), null, "a film that is only written out in full has not changed");
});
