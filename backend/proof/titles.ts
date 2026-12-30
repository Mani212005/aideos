/**
 * File Description: Isolated title settings drawn together on a four-column grid.
 * Inputs and outputs: One mutation per cell -> paired titles and the exact screen region and IR expected for each.
 * Used by: backend/proof/pictures.ts.
 */
import assert from "node:assert/strict";
import { glyphTrackSchema, keyframeSchema } from "../../src/dl/filmEffects";
import type { Film } from "../../src/dl/schema";
import type { RenderIr } from "../renderIr/schema";

type Title = NonNullable<NonNullable<Film["effects"]>["titles"]>[number];
type Track = Title["glyphTracks"][number];
type Mutation = (title: Title) => void;
const edits: Record<string, Mutation> = {
  text: t => { t.text = "W"; },
  color: t => { t.color = "#00FF00"; },
  size: t => { t.size = 0.12; },
  x: t => { t.x += 0.05; },
  y: t => { t.y += 0.045; },
  fromFrame: t => { t.fromFrame = 41; },
  toFrame: t => { t.toFrame = 40; },
  "glyphTracks[].glyph": t => { t.glyphTracks[0].glyph = 1; },
  "glyphTracks[].keyframes[].frame": t => { t.glyphTracks[0].keyframes[1].frame = 44; },
  "glyphTracks[].keyframes[].value": t => { t.glyphTracks[0].keyframes[1].value = -80; },
};
const values = { x: 60, y: 42, rotation: 75, scale: 0.5, opacity: 0 } satisfies Record<Track["property"], number>;
for (const property of glyphTrackSchema.shape.property.options) {
  edits[`glyphTracks[].property="${property}"`] = t => {
    t.glyphTracks = [{ glyph: 0, property, keyframes: [{ frame: 0, value: values[property] }] }];
  };
}
for (const ease of keyframeSchema.shape.ease.unwrap().options) {
  edits[`glyphTracks[].keyframes[].ease="${ease}"`] = t => {
    t.glyphTracks = [{ glyph: 0, property: "x", keyframes: [
      { frame: 0, value: -90, ease }, { frame: 60, value: 90, ease: "linear" }, { frame: 80, value: -60 },
    ] }];
  };
}

export const rowHeight = 30;
export const cells = Object.entries(edits).map(([field, change], i) => {
  const column = i % 4;
  const row = Math.floor(i / 4);
  const title: Title = {
    text: "F", x: (column + 0.5) / 4, y: (row + 0.5) / 6, size: 0.08, color: "#FF00FF",
    fromFrame: 0, toFrame: 80, glyphTracks: [{ glyph: 0, property: "opacity", keyframes: [{ frame: field === "fromFrame" ? 41 : 0, value: 1 }] }],
  };
  if (field === "glyphTracks[].glyph") {
    title.text = "FX";
    title.glyphTracks[0].keyframes[0].value = 0;
  }
  if (field.startsWith("glyphTracks[].keyframes")) {
    title.glyphTracks = [{ glyph: 0, property: "x", keyframes: [
      { frame: 0, value: -90, ease: "linear" }, { frame: 60, value: 90, ease: "linear" }, { frame: 80, value: -60 },
    ] }];
  }
  const changed = structuredClone(title);
  change(changed);
  if (field.includes(".ease=")) {
    title.glyphTracks[0].keyframes[0].ease = changed.glyphTracks[0].keyframes[0].ease === "hold" ? "linear" : "hold";
  }
  return { key: "film.effects.titles[]." + field, column, row, title, changed };
});
assert(cells.length <= 24, "title grid overflow");

export function titleBatch(film: Film, on: boolean) {
  film.effects = { titles: cells.map(cell => on ? cell.changed : cell.title) };
}

export function checkTitles(ir: RenderIr, on: boolean) {
  for (const [i, cell] of cells.entries()) {
    const t = on ? cell.changed : cell.title;
    const n = ir.overlay.find(node => node.id === `effect-title-${i}`);
    assert(n?.kind === "text", cell.key);
    const box = n.placement.long!;
    const { width, height } = ir.formats.long!;
    assert.deepEqual([n.text, n.color, n.visible, n.glyphTracks, box.x, box.y, box.fontSize], [
      t.text, t.color, { fromFrame: t.fromFrame, toFrame: t.toFrame }, t.glyphTracks,
      (t.x - 0.5) * width, t.y * height - t.size * height * 1.2 / 2, t.size * height,
    ], cell.key);
  }
}
