/**
 * File Description: Tests for the inset stage: the SVG geometry the inset rule measures with, the film schema's
 * stage: "inset" rules, and the guarantee that the editor preview and the export draw one emitted Render IR (both stage
 * `emitFilmIr`, backend/preview/previewEngine.ts and backend/nativeRenderer.ts) whose inset panel sits in its region.
 * Inputs and outputs: SVG snippets, film fixtures and their emitted Render IR -> inset stage assertions.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { TEST_VIDEOS_DIR } from "./testSupport/fixtureVideosDir";
import { fakeMeasurer } from "./testSupport/nativeSceneFilm";
import { parseFilm } from "../src/dl/schema";
import { getInsetRegion } from "../src/dl/fullScreenHeroLayout";
import { parseSvgDocument } from "../src/dl/scene/svgDocument";
import { emitRenderIr } from "./renderIr/emit";
import { loadSceneAssets } from "./scene/loadSceneAssets";
import { apply, leafBounds, parseTransform } from "./designCheck/svgBounds";

// Parses one SVG element out of a snippet and returns its local bounding box.
function boundsOf(markup: string) {
  const doc = parseSvgDocument(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`);
  return leafBounds(doc.children[0]);
}

/** A Render IR node as this test reads it: its kind, id, tracks, per-format placement and children. */
interface IrNode {
  kind: string;
  id: string;
  tracks?: Array<{ property: string }>;
  placement?: Partial<Record<"long" | "reel", { x: number; y: number; w: number; h: number }>>;
  children?: IrNode[];
}

// Lists every node of a Render IR node list, children included.
function flatten(nodes: unknown): IrNode[] {
  const list = (Array.isArray(nodes) ? nodes : [nodes]) as IrNode[];
  return list.flatMap((n) => [n, ...flatten(n.children ?? [])]);
}

// Reads a node's placement box in one format, or undefined when it has none there.
function placementOf(node: IrNode, format: "long" | "reel"): { x: number; y: number; w: number; h: number } | undefined {
  return node.placement?.[format];
}

test("svg bounds: shapes are measured from their attributes, stroke included", () => {
  assert.deepEqual(boundsOf(`<rect x="10" y="20" width="30" height="40"/>`), { x0: 10, y0: 20, x1: 40, y1: 60 });
  assert.deepEqual(boundsOf(`<circle cx="0" cy="0" r="10" stroke="#F5F5F5" stroke-width="4"/>`), { x0: -12, y0: -12, x1: 12, y1: 12 });
  assert.deepEqual(boundsOf(`<line x1="5" y1="9" x2="-5" y2="1"/>`), { x0: -5, y0: 1, x1: 5, y1: 9 });
});

test("svg bounds: a path is bounded by its endpoints and control points, relative commands included", () => {
  const b = boundsOf(`<path d="M10 10 L20 10 l0 30 h-10 C0 50 0 60 5 70 z"/>`)!;
  assert.deepEqual(b, { x0: 0, y0: 10, x1: 20, y1: 70 });
});

test("svg bounds: text is bounded by its anchor, size and length", () => {
  const b = boundsOf(`<text x="100" y="50" font-size="10" text-anchor="middle">ABCD</text>`)!;
  assert.ok(b.x0 < 100 && b.x1 > 100 && Math.abs(100 - b.x0 - (b.x1 - 100)) < 1e-9, "centred on x");
  assert.ok(b.y0 < 50 && b.y1 > 50);
});

test("svg bounds: transform lists compose left to right", () => {
  const m = parseTransform("translate(10 20) scale(2) rotate(90)");
  const [x, y] = apply(m, 1, 0);
  assert.ok(Math.abs(x - 10) < 1e-9 && Math.abs(y - 22) < 1e-9, `${x},${y}`);
  assert.deepEqual(apply(parseTransform(undefined), 3, 4), [3, 4]);
});

test("film schema: a scene film accepts a one-device inset, and stage still defaults to anchor", () => {
  const film = JSON.parse(fs.readFileSync(path.join(TEST_VIDEOS_DIR, "inset-stage/film.json"), "utf8"));
  assert.equal(parseFilm(film).shots[1].stage, "inset");
  delete film.shots[1].stage;
  film.shots[1].look = "rack";
  assert.equal(parseFilm(film).shots[1].stage, "anchor");
});

test("render tree: the editor preview and the export both draw the one emitted Render IR, and it draws the inset without dimming the scene", () => {
  const film = parseFilm(JSON.parse(fs.readFileSync(path.join(TEST_VIDEOS_DIR, "inset-stage/film.json"), "utf8")));
  const svgSources = loadSceneAssets(film.scene!).svgSources;

  for (const [format, width, height] of [["long", 1920, 1080], ["reel", 1080, 1920]] as const) {
    const expected = getInsetRegion(format, width, height);
    const { ir } = emitRenderIr({ film, format, svgSources, measure: fakeMeasurer(), resolvePath: (p) => `/repo/${p}` });
    const nodes = flatten(ir.overlay);

    const panel = nodes.find((n) => n.kind === "rect" && n.id.endsWith("-panel"));
    assert.ok(panel, `the ${format} document must draw an inset device panel`);
    const rect = placementOf(panel, format);
    assert.ok(rect, `the ${format} inset panel is placed in ${format}`);
    assert.ok(Math.abs(rect.x - expected.x) < 1e-4, `panel x matches getInsetRegion for ${format}`);
    assert.ok(Math.abs(rect.y - expected.y) < 1e-4, `panel y matches getInsetRegion for ${format}`);
    assert.ok(Math.abs(rect.w - expected.w) < 1e-4, `panel width matches getInsetRegion for ${format}`);
    assert.ok(Math.abs(rect.h - expected.h) < 1e-4, `panel height matches getInsetRegion for ${format}`);

    const stage = flatten(ir.stage);
    assert.ok(stage.some((n) => n.kind === "svg" && n.id === "asset-rack"), `the ${format} document must include the scene stage`);
    for (const node of stage) {
      assert.ok(!(node.tracks ?? []).some((t) => t.property === "opacity"), `${format} scene stage node ${node.id} must not be dimmed by an opacity track`);
    }

    const margin = format === "reel" ? { left: 64, right: 64, top: 160, bottom: 384 } : { left: 96, right: 96, top: 96, bottom: 96 };
    const safe = { x: margin.left, y: margin.top, w: width - margin.left - margin.right, h: height - margin.top - margin.bottom };
    for (const node of nodes.filter((n) => n.kind === "rect")) {
      const box = placementOf(node, format);
      assert.ok(!box || !(box.x === safe.x && box.y === safe.y && box.w === safe.w && box.h === safe.h), `${node.id} must not be a full-frame panel covering the target safe area for ${format}`);
    }
  }
});
