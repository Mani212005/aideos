/**
 * File Description: Holds the toolbox to the owner's rule of 2026-12-25: no creative tool exists without its entry in the
 * list. The compiler already refuses a theme, block, treatment, transition or voice without a card; this covers what it
 * cannot see: lens folders, card files, library sounds and characters. It also keeps the list short and plain.
 * Inputs and outputs: the source tree and the gathered cards -> assertions.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { areaOf, CREATIVE_AREAS, type CreativeArea, type ToolCard } from "../../src/toolbox/card";
import { loadAudioLibrary } from "../audioLibrary/library";
import { CHARACTER_LIBRARY } from "../characters/library";
import { isLensRegistered } from "../cinema/lenses/registry";
import { REPO_ROOT } from "../paths";
import { answerToolboxQuestion, shortToolList, toolCards } from "./catalog";

/** The most text the short list may put in front of an agent. */
const SHORT_LIST_MAX_BYTES = 12_000;

/** The most lines one area may take. Past it, tools that are versions of each other become a family (`partOf`). */
const AREA_MAX_LINES = 12;

const cards = toolCards();
const ids = new Set<string>(cards.map((card) => card.id));

// Lists the files below a folder whose name ends in the given suffix.
const filesEndingIn = (dir: string, suffix: string) =>
  (fs.readdirSync(path.join(REPO_ROOT, dir), { recursive: true }) as string[]).filter((file) => file.endsWith(suffix)).map((file) => path.join(REPO_ROOT, dir, file));

// Finds every tool card inside an exported value, however the table is shaped.
function cardsIn(value: unknown): ToolCard[] {
  if (!value || typeof value !== "object") return [];
  if ("id" in value && "goodFor" in value && "use" in value) return [value as ToolCard];
  return Object.values(value).flatMap(cardsIn);
}

test("owner rule 2026-12-25: every lens, card table, library sound and character is in the toolbox", async () => {
  const lensDir = path.join(REPO_ROOT, "backend/cinema/lenses");
  for (const entry of fs.readdirSync(lensDir, { withFileTypes: true }).filter((item) => item.isDirectory())) {
    assert.ok(isLensRegistered(entry.name), `the lens "${entry.name}" is not registered, so the toolbox does not list it`);
  }
  for (const file of [...filesEndingIn("src", ".cards.ts"), ...filesEndingIn("backend", ".cards.ts")]) {
    for (const card of cardsIn(Object.values(await import(file)))) {
      assert.ok(ids.has(card.id), `${path.relative(REPO_ROOT, file)} describes "${card.id}", but backend/toolbox/catalog.ts does not gather it`);
    }
  }
  for (const item of loadAudioLibrary().items) {
    assert.ok(ids.has(`${item.kind === "music" ? "music" : "effects"}/${item.id}`), `the sound "${item.id}" has no entry`);
  }
  for (const file of filesEndingIn(CHARACTER_LIBRARY, ".character.json")) {
    const id = path.basename(file, ".character.json");
    assert.ok(ids.has(`characters/${id}`), `the character "${id}" has no entry: does "aideos character check ${id}" pass?`);
  }
});

test("owner rule 2026-12-25: every entry says plainly what the tool does, when it fits, when not and how to use it", () => {
  assert.equal(ids.size, cards.length, "two tools share an id");
  for (const card of cards) {
    for (const field of ["name", "does", "goodFor", "notFor", "use"] as const) assert.ok(card[field].trim(), `${card.id} has no ${field}`);
    if (!card.partOf) assert.ok(card.does.length <= 100 && card.does.endsWith("."), `${card.id}: "does" must be one short sentence`);
    assert.doesNotMatch(JSON.stringify(card), /[\u2013\u2014]/, `${card.id} has a long dash`);
    assert.ok(!card.partOf || ids.has(card.partOf), `${card.id} is part of "${card.partOf}", which does not exist`);
  }
  for (const area of Object.keys(CREATIVE_AREAS) as CreativeArea[]) {
    const usable = cards.filter((card) => areaOf(card) === area && card.reach === "film");
    assert.ok(usable.length >= 2, `an agent has no real choice of ${area}: only ${usable.length} usable tool(s)`);
  }
});

test("owner rule 2026-12-25: the short list stays short, and details come on request", () => {
  const list = shortToolList(cards);
  assert.ok(Buffer.byteLength(list) <= SHORT_LIST_MAX_BYTES, `the short list is ${Buffer.byteLength(list)} bytes`);
  for (const card of cards.filter((item) => !item.partOf)) assert.ok(list.includes(`- ${card.id}`), `${card.id} is missing`);
  for (const area of Object.keys(CREATIVE_AREAS) as CreativeArea[]) {
    const lines = cards.filter((card) => areaOf(card) === area && !card.partOf).length;
    assert.ok(lines <= AREA_MAX_LINES, `"${area}" takes ${lines} lines: gather tools that are versions of each other into a family with partOf`);
  }
  for (const folded of ["parchment", "ranked-chances", "noir-grain"]) assert.ok(list.includes(folded), `${folded} is hidden inside its family`);
  const [music, one, horror] = ["music", "light/dots", "horror"].map((question) => answerToolboxQuestion(question, cards));
  assert.match(music, /music\/mk-615 - Tapis/);
  assert.match(one, /Good for: .*\n {2}Not for: .*\n {2}Use: /);
  assert.match(horror, /ending\/last-image/);
  assert.throws(() => answerToolboxQuestion("no-such-tool", cards), /Areas: look, light/);
});
