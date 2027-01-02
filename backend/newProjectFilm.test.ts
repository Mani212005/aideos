/**
 * File Description: Tests of the first film of a new project (the Start box): a story under the minimum film length (8.3 s at the 1.2x house pace) keeps a title-only film with no invented content, short and long scripts (16, 26, and 52 scenes) compile without hitting artificial chapter/node/edge caps, and a genuine schema violation still throws the Invalid film error.
 * Inputs and outputs: tagged and plain-text story scripts -> assertions on the compiled film, Render IR support, or thrown error.
 * Used by: npm test (backend/**\/*.test.ts).
 */

import { generateWordsFromFilm } from "../src/dl/captionsParser";
import assert from "node:assert/strict";
import test from "node:test";
import { emitRenderIr, nativeSupport } from "./renderIr/emit";
import { validateRenderIr } from "./renderIr/validate";
import { fakeMeasurer } from "./testSupport/nativeSceneFilm";
import { parseFilm } from "../src/dl/schema";
import { newProjectFilmTheme } from "../src/projectTheme";
import { buildNewProjectFilm } from "./newProjectFilm";
import { plainTextToTaggedScript } from "./scriptIntake";
import { buildFilmPartsFromScript, sceneFilmParts, withBuiltScenes } from "./scriptToFilm";

const SENTENCE = "A load balancer shares incoming requests across several servers so that no single machine is overwhelmed by the traffic that arrives every second.";

/** A tagged story with `sections` sections of `sentences` narrated sentences each. */
function story(sections: number, sentences: number): string {
  return Array.from({ length: sections }, (_, i) =>
    [`## ${i}:00 - Part ${i + 1}`, `[NARRATION] ${Array.from({ length: sentences }, () => SENTENCE).join(" ")}`, "[VISUAL] A row of servers"].join("\n"),
  ).join("\n");
}

/** The input for a story with fixed id, title and theme. */
function input(storyScript: string) {
  return { id: "start-test", title: "Start test", accent: "#635BFF", theme: newProjectFilmTheme(undefined, undefined), storyScript, autoCompile: true };
}

test("a story under 10 s keeps a film of one title shot with no invented content", () => {
  const film = buildNewProjectFilm(input("## 0:00 - Idea\n[NARRATION] A cache keeps recent answers close.\n[VISUAL] A cache"));
  assert.equal(film.shots.length, 1);
  // The title stands once, on the card the shot looks at: no block, no chapter and so no caption says it again.
  assert.deepEqual([film.shots[0].blocks, film.shots[0].stage, film.canvas.nodes[0].label, film.chapters], [[], "none", "Start test", ["Start"]]);
  assert.deepEqual(generateWordsFromFilm(film), []);
  assert.doesNotThrow(() => parseFilm(film));
});

test("a story with one long section gets an end node and compiles", () => {
  const film = buildNewProjectFilm(input(story(1, 3)));
  assert.equal(film.canvas.nodes.length, 2);
  assert.ok(film.shots.length >= 1);
  assert.doesNotThrow(() => parseFilm(film));
});

test("building the scenes again from a story of one paragraph gives a film that can be saved", () => {
  const parts = buildFilmPartsFromScript(story(1, 3));
  assert.equal(parts.nodes.length, 1, "one paragraph is one scene on the canvas");
  const film = { ...buildNewProjectFilm(input(story(1, 3))), ...sceneFilmParts(parts) };
  assert.doesNotThrow(() => parseFilm(film));
});

test("a new film can be watched before it is designed: every chapter has a scene", () => {
  for (const sections of [1, 3, 16, 26, 52]) {
    const film = parseFilm(buildNewProjectFilm(input(story(sections, 2))));
    assert.equal(film.chapters.length, sections, `${sections} chapters kept`);
    assert.equal(film.canvas.nodes.length, sections === 1 ? 2 : sections, `${sections} canvas nodes kept`);
    assert.equal(film.canvas.edges.length, sections === 1 ? 1 : sections - 1, `${sections} canvas edges kept`);
    assert.deepEqual(nativeSupport(film, "long"), [], `${sections} section(s) long`);
    assert.deepEqual(nativeSupport(film, "reel"), [], `${sections} section(s) reel`);
  }
});

test("a pasted 16-scene and 26-scene plain script starts cleanly, keeps every line, and emits valid Render IR", () => {
  for (const count of [16, 26]) {
    const paragraphs = Array.from(
      { length: count },
      (_, i) => `Part ${i + 1} explains how the coastal signal tower guides ships safely through thick evening fog and rough autumn currents.`,
    );
    const tagged = plainTextToTaggedScript(paragraphs.join("\n\n"));
    const film = parseFilm(buildNewProjectFilm(input(tagged)));
    assert.equal(film.chapters.length, count);
    assert.equal(film.canvas.nodes.length, count);
    assert.equal(film.shots.length, count);
    assert.deepEqual(
      film.shots.map((s) => s.scriptText),
      paragraphs,
      `all ${count} spoken paragraphs preserved word for word`,
    );
    const rebuilt = parseFilm(withBuiltScenes(film, buildFilmPartsFromScript(tagged)));
    assert.equal(rebuilt.chapters.length, count, "withBuiltScenes keeps all chapters on long scripts");
    const ir = emitRenderIr({ film, format: "long", svgSources: {}, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}` }).ir;
    assert.equal(validateRenderIr(ir).ok, true, `valid Render IR emitted for ${count} scenes`);
  }
});

test("a story that breaks a real schema rule still throws the Invalid film error", () => {
  // Any schema failure other than being under the minimum film length must throw Invalid film instead of falling back to titleOnlyFilm.
  assert.throws(() => buildNewProjectFilm({ ...input(story(2, 3)), accent: "not-a-hex" }), /Invalid film:[\s\S]*accent/);
});
