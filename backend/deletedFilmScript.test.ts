/**
 * File Description: A script saved late for a deleted film must not bring its folder back, or Undo can no longer restore the film.
 * Inputs and outputs: a fixture film in the test videos folder, its delete and restore, and a POST to the script route -> assertions on the reply and the disk.
 * Used by: bun run test and CI unit test suite.
 */

import "./testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { REPO_ROOT } from "./paths";
import { deleteFilm, restoreDeletedFilm } from "./pipeline/filmTrash";
import { handleScriptsRoute } from "./server/routes/scripts";
import { getVideosDir } from "./videoPackageLoader";

// Posts a script to the route as the Script page does, and answers with the status.
function saveScript(id: string): Promise<number> {
  return new Promise((resolve) => {
    const req = Readable.from([Buffer.from(JSON.stringify({ script: "[NARRATION]\nTyped late." }))]) as unknown as IncomingMessage;
    req.method = "POST";
    req.url = `/api/scripts/${id}`;
    const res = { statusCode: 200, setHeader: () => {}, end: () => resolve(res.statusCode) };
    assert.equal(handleScriptsRoute(req, res as unknown as ServerResponse, req.url), true);
  });
}

test("a script saved after its film was deleted is refused, and Undo still restores the film", async () => {
  const id = "late-script-film";
  const dir = path.join(getVideosDir(), id);
  fs.cpSync(path.join(REPO_ROOT, "examples", "hello-scene"), dir, { recursive: true });
  const filmFile = path.join(dir, "film.json");
  fs.writeFileSync(filmFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(filmFile, "utf8")), id }, null, 2));

  const deleted = deleteFilm(id, {});
  assert.equal(await saveScript(id), 404);
  assert.equal(fs.existsSync(dir), false);
  restoreDeletedFilm(id, deleted.restore);
  assert.equal(fs.existsSync(filmFile), true);
  assert.equal(await saveScript(id), 200);
});
