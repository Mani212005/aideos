/**
 * File Description: Exercise the local posting routes with one broken film and one delivered film.
 * Inputs and outputs: Disposable packages and HTTP requests -> reminders, exact edits and file checks.
 * Used by: the backend test suite.
 */
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { deliverMaster } from "../deliveredMaster";
import { execFileSyncBounded } from "../proc";
import { handleMediaRoute } from "../server/routes/media";
import { renderFilmHash } from "../renderFilmHash";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import { removeFilmPackage, writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { handlePostingRoute } from "./routes";
import type { CalendarData } from "./schema";
import { defaults, filmFolder, posts } from "./store";

test("Studio keeps the other film on the calendar and prepares only the requested revision", async t => {
  const id = "posts-ready";
  const broken = "posts-unreadable";
  const film = writeFixtureFilm(id, { ...loadFixtureFilm("fixture-canvas-a"), id });
  writeFixtureFilm(broken, { ...film, id: broken });
  t.after(() => { removeFilmPackage(id); removeFilmPackage(broken); });
  const damaged = path.join(filmFolder(broken), "posts.json");
  fs.writeFileSync(damaged, "{broken");

  const server = createServer((req, res) => {
    if (!handlePostingRoute(req, res, req.url!) && !handleMediaRoute(req, res, req.url!)) res.writeHead(404).end();
  });
  t.after(() => server.close());
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const send = (url: string, body?: unknown, site = "same-origin") => fetch(origin + "/api/posting" + url, {
    method: body ? "POST" : "GET", body: JSON.stringify(body),
    headers: { origin, "Sec-Fetch-Site": site, "Content-Type": "application/json" },
  });
  const draft = { ...defaults(id), platform: "youtube", format: "long", at: "2032-01-10T01:00:00+05:30" };
  const input = { id: randomUUID(), revision: 0, draft };
  const url = "/" + id;
  assert.equal((await send(url, input, "cross-site")).status, 403);
  assert.equal((await send("/" + broken, input)).status, 409);
  assert.equal(fs.readFileSync(damaged, "utf8"), "{broken");
  assert.equal((await send(url, input)).status, 200);
  assert.equal((await send(url, input)).status, 409);
  const version = { id: input.id, revision: 1 };
  assert.equal((await send(url + "/prepare", version)).status, 400);
  const raw = path.join(filmFolder(id), "clip.mp4");
  execFileSyncBounded("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=blue:s=64x36:d=1", raw]);
  const record = { filmId: id, renderer: "native", profile: "final", filmHash: renderFilmHash(film),
    output: { format: "long" }, gate: { schema: "aideos.export-gate/1", format: "long", finished: true } };
  fs.writeFileSync(raw + ".render.json", JSON.stringify(record));
  const master = await deliverMaster(id, film.title, raw, "long", new AbortController().signal);
  fs.writeFileSync(master.path + ".render.json", JSON.stringify({ ...record, outputHash: master.delivery.sha256 }));

  const data = await (await send("")).json() as CalendarData;
  assert.ok(data.unavailable.includes(broken));
  assert.deepEqual(data.films.find(item => item.film === id)?.formats, ["long"]);
  assert.equal(data.entries.find(item => item.id === input.id)?.at, draft.at);
  assert.equal((await send(url + "/prepare", version)).status, 200);
  const folder = url + "/" + input.id + "/1/";
  assert.match(await (await send(folder + "post.txt")).text(), /Fixture canvas film A/);
  assert.equal((await send(folder + "cover.png")).headers.get("content-type"), "image/png");
  assert.equal((await send(folder + "video.mp4")).headers.get("content-type"), "video/mp4");
  assert.equal(posts(id)[0].state, "reminder");
  assert.equal((await send(url + "/mark", { ...version, revision: 2 })).status, 409);
  const updated = { ...version, revision: 2 };
  assert.equal((await send(url, { ...version, draft: { ...draft, title: "New title" } })).status, 200);
  assert.equal((await send(url + "/" + input.id + "/2/post.txt")).status, 409);
  assert.equal((await fetch(origin + "/videos/" + id + "/posts.json")).status, 404);
  assert.equal((await fetch(origin + "/videos/" + id + "/post-packages/" + input.id + "/post.txt")).status, 404);
  assert.equal((await send(url + "/mark", updated)).status, 200);
  assert.equal(posts(id)[0].state, "posted");
  assert.equal((await send(folder + "video.mp4")).status, 409);
});
