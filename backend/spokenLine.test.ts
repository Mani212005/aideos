/**
 * File Description: Tests that a film can still be changed after new spoken words are in it: the design follows the words it is timed to, the scene stays as long as the film, and a line the pictures cannot follow changes nothing.
 * Inputs and outputs: a copy of a stored film whose second scene got other words, spoken by a stand-in voice -> its files, its next design build, and what an agent is told when a build fails.
 * Used by: npm test.
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm } from "../src/dl/convertFilm";
import { buildDesign, buildFaults } from "./designSpec/build";
import { followPhrase, followWords } from "./designSpec/followWords";
import { applyEditProgram } from "./editPlanner/interpreter";
import type { LineSynthesizer } from "./endCard/voice";
import { RespeakError } from "./filmRespeak";
import { afterFailedBuild } from "./mcp/filmFileTools";
import { distributeWordTimings } from "./pcm";
import { FILMS_DIR, readStoredFilm, writeFilm } from "./pipeline/filmStore";
import { speakLine } from "./spokenLine";
import { describeChange } from "./studioChat/changes";
import { filesOf, voiceWav } from "./testSupport/designedFilm";
import { filmFrom } from "./testSupport/fixtureFilms";
import { forAll, pick, randInt } from "./testSupport/propertyTest";

const STORED = "the-keeper-of-a-small";
const LINE = "One foggy night he counted a ship that nobody else saw. It had one bright lamp, and it stood still. He waited until morning, but it never came closer.";

// The stored film under its own id, with a voice that can be cut, built once so that the build has a record of it.
function keeper(t: test.TestContext) {
  const { id, pkg } = filmFrom(t, STORED, "spoken-line");
  t.after(() => fs.rmSync(path.join(FILMS_DIR, `${id}.ts`), { force: true }));
  // Its first scene is named after the film and keeps that name. Its music and its sound are ones a test has.
  const sounds: Record<string, string> = { "mk-184": "test-music-a", "hit-soft": "test-sfx-impact" };
  for (const file of ["film.json", "design/base-film.json", "design/unedited-film.json", "design/look.json", "design/design.json"].map((name) => path.join(pkg, name))) {
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").split(`"${STORED}"`).join(`"${id}"`).split(`videos/${STORED}/`).join(`videos/${id}/`)
      .replace(/"item": "([a-z0-9-]+)",(\s*"sha256": "[0-9a-f]+",)?/g, (_, item: string) => `"item": "${sounds[item]}",`));
  }
  fs.writeFileSync(path.join(pkg, "voiceover.wav"), voiceWav(24.565, 3000));
  const status = buildDesign(id);
  assert.equal(status.state, "passed", buildFaults(status).join("\n"));
  const stored = () => readStoredFilm(id)!;
  const read = (rel: string) => fs.readFileSync(path.join(pkg, rel), "utf8");
  // A voice that says every line in a steady rhythm.
  const synthesize = (async (text: string, dir: string) => {
    const seconds = text.split(" ").length * 0.3, voiceoverPath = path.join(dir, "line.wav");
    fs.writeFileSync(voiceoverPath, voiceWav(seconds, 3000));
    return { voiceoverPath, words: distributeWordTimings(text, seconds) };
  }) as unknown as LineSynthesizer;
  return { id, pkg, stored, read, say: (after: string) => speakLine(id, { before: LINE, after }, { synthesize }) };
}

test("after new words the design builds again, with its cues on the new words, also in a film with a picture that stands longer", async (t) => {
  const { id, stored, read, say } = keeper(t);
  const was = stored().film;
  const { film: held, rejected } = applyEditProgram(convertFilmToLayeredFilm(was), [{ op: "hold_picture", atSec: 7.3, seconds: 1 }]);
  assert.deepEqual(rejected, []);
  writeFilm(id, convertLayeredFilmToFilm(held, was), { owner: true, baseRev: stored().rev });
  await say(LINE.replace("nobody else saw", "nobody notices"));
  const { film } = stored();
  assert.match(film.shots[1].scriptText ?? "", /nobody notices/);
  assert.ok(Math.abs(film.scene!.audioDurationMs - (film.scene!.durationFrames / film.fps) * 1000) < 50, `${film.scene!.audioDurationMs} ms for ${film.scene!.durationFrames} frames`);
  const status = buildDesign(id);
  assert.equal(status.state, "passed", buildFaults(status).join("\n"));
  assert.match(read("design/design.json"), /:\\"nobody notices\\"/);
  assert.match(read("design/look.json"), /"cue": "nobody notices"/);
  // The next change of the first scene is told as one of the first scene.
  const next = structuredClone(stored().film);
  next.scene!.props.find(({ assetId }) => assetId === "logbook")!.animation!.clips[0].durationFrames += 6;
  assert.equal(describeChange(stored().film, next)?.title, "Scene 1");
});

test("new words the pictures cannot follow are refused, and every file is as it was", async (t) => {
  const { pkg, read, say } = keeper(t);
  const files = () => ({ ...filesOf(pkg), script: read("script.md"), voice: fs.readFileSync(path.join(pkg, "voiceover.wav")).toString("base64") });
  const before = files();
  await assert.rejects(say("Fog came in the night."), RespeakError);
  const after: Record<string, string> = files();
  assert.deepEqual([...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => after[name] !== (before as Record<string, string>)[name]), []);

});

test("a build names a sound that is not on this computer", (t) => {
  const { id, pkg, read } = keeper(t);
  fs.writeFileSync(path.join(pkg, "design/design.json"), read("design/design.json").replace("test-sfx-impact", "hit-soft"));
  assert.match((buildDesign(id).notes ?? []).join("\n"), /"hit-soft" is not on this computer .*aideos audio fetch/);
});

test("an agent whose build fails is told what does not fit, and only a stricter check makes a film old", (t) => {
  const { id, pkg, read } = keeper(t);
  const design = path.join(pkg, "design/design.json"), statusFile = path.join(pkg, "design/status.json");
  fs.writeFileSync(design, read("design/design.json").split("nobody else saw").join("nobody has said this"));
  const told = afterFailedBuild(id, undefined, false, true).join("\n");
  assert.match(told, /nobody has said this/);
  assert.doesNotMatch(told, /older version/);
  // The same design passed once: what refuses it now is the check.
  const { inputHash } = buildDesign(id, "agent", { checkOnly: true });
  fs.writeFileSync(statusFile, JSON.stringify({ ...JSON.parse(read("design/status.json")), state: "passed", inputHash }));
  assert.match(afterFailedBuild(id, undefined, false, true).join("\n"), /older version/);
});

test("a cue on changed words always names words that are said, and one beside them keeps its own", () => {
  const words = ["fog", "came", "the", "ship", "and", "lamp", "nobody", "saw"];
  forAll("followed cues are said", (rand) => {
    const sentence = (least: number) => Array.from({ length: randInt(rand, least, 9) }, () => pick(rand, words));
    const [lead, old, now, trail] = [sentence(0), sentence(1), sentence(1), sentence(0)];
    const before = [...lead, ...old, ...trail], from = randInt(rand, 0, before.length - 1);
    return { before: before.join(" "), after: [...lead, ...now, ...trail].join(" "), phrase: before.slice(from, randInt(rand, from + 1, before.length)).join(" "), edge: pick(rand, ["start", "end"] as const) };
  }, ({ before, after, phrase, edge }) => assert.ok(` ${after} `.includes(` ${followPhrase(phrase, { before, after }, edge)} `)));
  const scenes = new Map([["night", { before: LINE, after: LINE.replace("nobody else saw", "nobody notices") }]]);
  assert.deepEqual(followWords(["night:\"nobody else saw\"@end+6", "night:\"bright lamp\"", "day:\"nobody else saw\"", "night@0.4"], scenes), ["night:\"nobody notices\"@end+6", "night:\"bright lamp\"", "day:\"nobody else saw\"", "night@0.4"]);
});
