/**
 * File Description: Exercises Studio package reads and save acknowledgements without a network listener.
 * Inputs and outputs: Isolated package files and in-process requests -> Studio status codes and JSON responses.
 * Used by: npm test.
 */
import { TEST_VIDEOS_DIR } from "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import dotenv from "dotenv";
import { readFilm } from "./pipeline/filmStore";
import { persistFilm } from "../editor/src/state/useFilmProject";
import { readStory } from "../editor/src/state/readStory";

type Handler = (req: object, res: object, next: () => void) => void;

// Mounts the same plugin Studio uses, with dotenv disabled before loading the server configuration.
test("Studio distinguishes absent package files from corrupt scripts and reel inputs", async (t) => {
  t.mock.method(dotenv, "config", () => ({}));
  const file = path.resolve(__dirname, "../editor/vite.config.ts");
  const { loadConfigFromFile } = createRequire(file)("vite");
  const { config } = await loadConfigFromFile({ command: "serve", mode: "test" }, file);
  const plugin = config.plugins.find((entry: { name?: string }) => entry.name === "film-api");
  let handle: Handler;
  // HTTP reads need no background observer of the fixture tree.
  t.mock.method(fs, "watch", () => ({ unref() {} }));
  plugin.configureServer({ middlewares: { use(handler: Handler) { handle = handler; } } });

  // Captures the synchronous GET response from the real route.
  function get(url: string) {
    const req = { method: "GET", url, headers: { host: "localhost:3001" }, socket: { remoteAddress: "127.0.0.1" } };
    let body = "";
    const res = { statusCode: 0, getHeader() { return undefined; }, setHeader() {}, end(json: string) { body = json; } };
    handle(req, res, () => assert.fail("unhandled " + url));
    return { status: res.statusCode, body: JSON.parse(body) };
  }

  await t.test("a damaged film must not open as a blank screenplay", async () => {
    const dir = path.join(TEST_VIDEOS_DIR, "broken-script");
    fs.mkdirSync(dir);
    assert.equal(get("/api/scripts/broken-script").body.script, "");
    fs.writeFileSync(path.join(dir, "film.json"), "{");
    const result = get("/api/scripts/broken-script");
    assert.equal(result.status, 500);
    assert.equal(result.body.code, "corrupt_film");
    await assert.rejects(readStory(Response.json(result.body, { status: result.status })), /film.json/);
    fs.writeFileSync(path.join(dir, "script.md"), "Saved narration");
    const saved = get("/api/scripts/broken-script");
    assert.equal(saved.body.script, "Saved narration");
    assert.equal((await readStory(Response.json(saved.body)))[0].paragraphs[0].narration, "Saved narration");
  });

  // Checks the two independent reel records, each optional until a reel is authored.
  for (const file of ["status.json", "cut.json"]) {
    await t.test("a malformed reel " + file + " must not look absent", () => {
      const dir = path.join(TEST_VIDEOS_DIR, "anchor-panels", "reel");
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, file);
      assert.equal(get("/api/reel/anchor-panels").status, 200);
      fs.writeFileSync(target, "{");
      try {
        const result = get("/api/reel/anchor-panels");
        assert.equal(result.status, 400);
        assert.match(result.body.error, new RegExp(file));
      } finally {
        fs.unlinkSync(target);
      }
    });
  }
});

// A proxy can serve an HTML page or an unrelated JSON object with HTTP 200 when the Studio route is unavailable.
test("Studio keeps edits unsaved until the server confirms a revision", async (t) => {
  const film = readFilm("anchor-panels");
  assert.ok(film);
  const responses = [
    new Response("<html>Offline</html>"),
    Response.json({ ok: true }),
    Response.json({ ok: false, error: "Write refused" }),
    Response.json({ ok: true, rev: "confirmed", order: 2 }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  for (const reason of ["HTML", "missing revision", "refused write"]) {
    assert.equal((await persistFilm(film, "base")).kind, "failed", reason);
  }
  assert.deepEqual(await persistFilm(film, "base"), { kind: "saved", rev: "confirmed", order: 2 });
});
