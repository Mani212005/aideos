/**
 * File Description: Tests that a card names only the scenes whose picture is another one: a part drawn anew counts while it is seen, and artwork, voice and music that only moved along with a cut or a held picture have not changed.
 * Inputs and outputs: two designed fixture films with small edits -> assertions about the described change.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../../src/dl/convertFilm";
import { parseFilm, type Film } from "../../src/dl/schema";
import { applyEditProgram } from "../editPlanner/interpreter";
import type { EditOp } from "../editPlanner/schema";
import { drawingsIn } from "../filmWatch/filmCopy";
import { describeChange } from "./changes";

const PACKAGE = "backend/testSupport/fixtures/packages/speculative-decoding-designed";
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
  assert.equal(held?.title, "Scene 5: its timing");
  assert.equal(held?.stretches?.length, 1);
  assert.equal(edited({ op: "set_accent", hex: FILM.accent! }), null, "a film that is only written out in full has not changed");
});

// What requests to a real film once changed in it, each with a card that named too much.
const KEEPER_PACKAGE = "backend/testSupport/fixtures/packages/the-keeper-of-a-small";
const KEEPER = parseFilm(JSON.parse(fs.readFileSync(`${KEEPER_PACKAGE}/film.json`, "utf8")));
const DRAWINGS = drawingsIn(KEEPER_PACKAGE);
type Clip = NonNullable<NonNullable<Film["scene"]>["props"][number]["animation"]>["clips"][number];

// The film with other motions for its objects.
function withMotions(film: Film, motions: (clips: Clip[], assetId: string) => Clip[]): Film {
  const next = structuredClone(film);
  next.scene!.props.forEach(({ animation, assetId }) => { if (animation) animation.clips = motions(animation.clips, assetId); });
  return next;
}

test("a thing that slides in names its own scene, although its drawing got a group around it for the slide", () => {
  const before = withMotions(KEEPER, (clips) => clips.filter(({ clipId }) => !clipId.endsWith("-slide-in")));
  const unwrapped = new Map([...DRAWINGS].map(([name, svg]) => [name, svg.replace(/ {2}<g id="[a-z]+-slide">\n([\s\S]*) {2}<\/g>\n(?=<\/svg>)/, "$1")]));
  assert.notEqual(unwrapped.get("beam.svg"), DRAWINGS.get("beam.svg"));
  const change = describeChange(before, KEEPER, [unwrapped, DRAWINGS])!;
  assert.equal(change.title, "Scene 1");
  assert.ok(change.stretches!.every(({ toSec }) => toSec < 1.5), JSON.stringify(change.stretches));
});

test("marks with another colour name the scene that draws them, not the scenes before it", () => {
  const drawn = KEEPER.scene!.props.find(({ assetId }) => assetId === "logbook")!.animation!.clips.find(({ targets }) => targets.includes("p6"))!;
  const grey = DRAWINGS.get("logbook.svg")!.replace(/<path id="p[67]"/g, '$& stroke="#8A8A8E"');
  const change = describeChange(KEEPER, KEEPER, [DRAWINGS, new Map(DRAWINGS).set("logbook.svg", grey)])!;
  assert.equal(change.title, "Scene 3");
  assert.ok(change.stretches!.every(({ fromSec }) => fromSec >= drawn.startFrame / KEEPER.fps), JSON.stringify(change.stretches));
});

test("a drawing that grows and shrinks again names the scene it does it in", () => {
  const scale = { targets: ["logAll"], property: "scale" as const, origin: { x: 0, y: -115 } };
  const after = withMotions(KEEPER, (clips, assetId) => assetId === "logbook"
    ? [{ ...scale, clipId: "log-grows", from: 1, to: 1.35, startFrame: 160, durationFrames: 23 }, { ...scale, clipId: "log-shrinks", from: 1.35, to: 1, startFrame: 190, durationFrames: 16 }, ...clips] : clips);
  assert.equal(describeChange(KEEPER, after)?.title, "Scene 1");
});

test("a picture that stands longer leaves the voice and the music as they were, only later", () => {
  const { film, rejected } = applyEditProgram(convertFilmToLayeredFilm(KEEPER), [{ op: "hold_picture", atSec: 7.3, seconds: 1 }]);
  assert.deepEqual(rejected, []);
  const after = parseFilm(convertLayeredFilmToFilm(film, KEEPER));
  assert.equal(describeChange(KEEPER, after)?.title, "Scene 1: its timing");
  assert.equal(describeChange(KEEPER, { ...after, voiceover: { ...after.voiceover!, volume: 0.5 } })?.title, "Scene 1: its timing, the voice");
});

test("a time that was only rounded anew is no change, and a new sound is placed where it is heard", () => {
  const sound = KEEPER.soundtrack!;
  const rounded = { ...sound, sections: sound.sections.map((one) => ({ ...one, to: one.to! - 6e-15 })), sfx: sound.sfx.map((one) => ({ ...one, timeSec: one.timeSec + 0.003 })) };
  assert.equal(describeChange(KEEPER, { ...KEEPER, soundtrack: rounded }), null);
  assert.equal(describeChange(KEEPER, { ...KEEPER, title: "Why it waits", soundtrack: rounded })?.title, "The title");
  const change = describeChange(KEEPER, { ...KEEPER, soundtrack: { ...rounded, sfx: [{ ...sound.sfx[0], timeSec: 5.333, gainDb: -14 }, ...rounded.sfx] } })!;
  assert.equal(change.title, "The music and sounds");
  assert.ok(change.fromSec > 5 && change.toSec < 9, JSON.stringify(change));
});
