/**
 * File Description: Tests that the small picture of a film, or of one scene, follows the files it is drawn from, and that only the Studio on the owner's own machine may ask for one.
 * Inputs and outputs: a throwaway film package and an engine that counts its drawings -> which picture is answered, and to whom.
 * Used by: bun run test.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import test from "node:test";
import { parseFilm } from "../../src/dl/schema";
import { resolvePackageDir } from "../videoPackageLoader";
import type { CinemaPreviewEngine } from "./cinemaPreview";
import type { PreviewEngine } from "./previewEngine";
import { handlePreviewRoute } from "./previewRoutes";

const SLUG = "film-picture-test";
const LOCAL = { host: "localhost:3001" };

// A film with one drawing, and an engine whose picture is that drawing.
function filmWithDrawing(t: { after: (done: () => void) => void }) {
  const dir = resolvePackageDir(SLUG);
  const drawing = path.join(dir, "visuals", "fish.svg");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(drawing), { recursive: true });
  fs.writeFileSync(drawing, "<svg>first</svg>");
  const film = parseFilm({
    id: SLUG, title: "Picture", fps: 30, accent: "#635bff", chapters: ["One"],
    canvas: { nodes: [{ id: "a", label: "A", x: 0, y: 0 }, { id: "b", label: "B", x: 260, y: 0 }], edges: [{ from: "a", to: "b" }] },
    shots: [{ id: "s1", dur: 9, look: "a", move: "cut", stage: "none", blocks: [] }],
  });
  fs.writeFileSync(path.join(dir, "film.json"), JSON.stringify(film));
  let drawn = 0;
  const engine = {
    openSession: async () => ({ supported: true, session: "s" }),
    frame: async () => (drawn++, { bytes: fs.readFileSync(drawing) }),
  } as unknown as PreviewEngine;
  return { dir, drawing, engine, drawings: () => drawn };
}

// Asks for the picture the way the films list does.
async function ask(engine: PreviewEngine, headers: Record<string, string>, remoteAddress = "127.0.0.1", scene = ""): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, destroyed: false, setHeader: () => undefined,
      end(this: { statusCode: number }, body?: Buffer | string) { resolve({ status: this.statusCode, body: String(body ?? "") }); },
    } as unknown as ServerResponse;
    const req = { method: "GET", url: `/api/preview/picture?film=${SLUG}${scene ? `&scene=${scene}` : ""}`, headers, socket: { remoteAddress } } as unknown as IncomingMessage;
    assert.equal(handlePreviewRoute(req, res, "/api/preview/picture", {
      readBody: async () => ({}),
      sendJson: (r, status, body) => { r.statusCode = status; r.end(JSON.stringify(body)); },
      serveFile: () => undefined,
      engine: () => engine,
      cinemaEngine: () => ({ isCinemaFilm: () => false }) as unknown as CinemaPreviewEngine,
    }), true);
  });
}

test("the picture of a film is drawn again when a drawing changes and film.json does not, and only then", async (t) => {
  const { dir, drawing, engine, drawings } = filmWithDrawing(t);
  assert.equal((await ask(engine, LOCAL)).body, "<svg>first</svg>");
  fs.mkdirSync(path.join(dir, "chat"), { recursive: true });
  fs.writeFileSync(path.join(dir, "chat", "chat.json"), "{}");
  assert.equal((await ask(engine, LOCAL)).body, "<svg>first</svg>");
  assert.equal(drawings(), 1, "an unchanged film is drawn once");

  fs.writeFileSync(drawing, "<svg>changed</svg>");
  assert.equal((await ask(engine, LOCAL)).body, "<svg>changed</svg>");
  assert.equal(drawings(), 2);

  assert.equal((await ask(engine, LOCAL, undefined, "s1")).body, "<svg>changed</svg>");
  fs.writeFileSync(drawing, "<svg>scene again</svg>");
  assert.equal((await ask(engine, LOCAL, undefined, "s1")).body, "<svg>scene again</svg>", "the picture of a scene follows its drawing too");
  assert.equal((await ask(engine, LOCAL, undefined, "no-such-scene")).status, 204);
});

test("a visitor of a hosted Studio gets no picture of a film, and nothing is drawn", async (t) => {
  const { engine, drawings } = filmWithDrawing(t);
  const visitors: Array<[Record<string, string>, string?]> = [
    [{ ...LOCAL, "x-forwarded-for": "203.0.113.7" }],
    [{ ...LOCAL, "x-forwarded-host": "studio.example.com" }],
    [{ ...LOCAL, forwarded: "for=203.0.113.7" }],
    [{ host: "studio.example.com" }],
    [LOCAL, "203.0.113.7"],
  ];
  for (const [headers, from] of visitors) {
    for (const scene of ["", "s1"]) {
      const answer = await ask(engine, headers, from, scene);
      assert.equal(answer.status, 403, JSON.stringify([headers, scene]));
      assert.match(answer.body, /only in the Studio on your own machine/);
    }
  }
  assert.equal(drawings(), 0);
});
