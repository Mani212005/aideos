/**
 * File Description: Exercises posting against a throwaway film and a tiny local video.
 * Inputs and outputs: Draft edits, clock jumps and export receipts -> calendar and folder assertions.
 * Used by: the backend test suite.
 */
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { deliverMaster } from "../deliveredMaster";
import { readFilm } from "../pipeline/filmStore";
import { execFileSyncBounded } from "../proc";
import { renderFilmHash } from "../renderFilmHash";
import { sha256File } from "../sha256";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import { removeFilmPackage, writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { prepare } from "./package";
import { calendar, defaults, filmFolder, saveDraft } from "./store";

test("two tabs, wake after a reminder, prepare a verified export, edit and delete", async t => {
  const film = "posting-store";
  const source = { ...loadFixtureFilm("fixture-canvas-a"), id: film };
  source.shots[0].scriptText = "Clouds above the mountains";
  writeFixtureFilm(film, source);
  t.after(() => removeFilmPackage(film));
  const dir = path.join(filmFolder(film), "renders");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "description-credits.txt"), "Music by Example");
  const input = { ...defaults(film), platform: "youtube", format: "long", at: new Date(Date.now() + 60000).toISOString() } as const;
  assert.match(input.description, /Clouds.*Music by Example/s);
  assert.ok(input.tags.includes("clouds"));
  const item = saveDraft(film, randomUUID(), 0, input);
  assert.throws(() => saveDraft(film, item.id, 0, input), /already exists/);
  for (let offset = -100; offset <= 100; offset++) {
    assert.equal(calendar(Date.parse(input.at) + offset).find(p => p.id === item.id)?.state, offset > 0 ? "missed" : "reminder");
  }
  t.diagnostic(`Calendar before deadline: ${item.state}. After wake: ${calendar(Date.parse(input.at) + 1).find(p => p.id === item.id)?.state}.`);
  const next = saveDraft(film, item.id, 1, input);
  assert.throws(() => saveDraft(film, item.id, 1, input), /changed/);
  await assert.rejects(prepare(film, next), /Export/);
  const raw = path.join(dir, "attempt.mp4");
  execFileSyncBounded("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=blue:s=64x36:d=1", raw]);
  fs.writeFileSync(raw + ".render.json", JSON.stringify({ filmId: film, profile: "final" }));
  const { path: file } = await deliverMaster(film, source.title, raw, "long", new AbortController().signal);
  fs.writeFileSync(file + ".render.json", JSON.stringify({
    filmId: film, renderer: "native", profile: "final", output: { format: "long" }, filmHash: renderFilmHash(readFilm(film)!),
    outputHash: sha256File(file), gate: { schema: "aideos.export-gate/1", format: "long", finished: true },
  }));
  const { folder } = await prepare(film, next);
  assert.equal(fs.statSync(path.join(folder, "video.mp4")).ino, fs.statSync(file).ino);
  assert.ok(fs.statSync(path.join(folder, "cover.png")).size > 0);
  assert.match(fs.readFileSync(path.join(folder, "post.txt"), "utf8"), /Music by Example/);
  t.diagnostic(`Prepared ${item.platform}: ${fs.readdirSync(folder).join(", ")}. Video links: ${fs.statSync(file).nlink}.`);
  writeFixtureFilm(film, { ...source, title: "Changed" });
  await assert.rejects(prepare(film, next), /Export/);
  t.diagnostic("Changed the film. Preparation refused until a new export.");
  removeFilmPackage(film);
  assert.ok(!calendar().some(p => p.film === film));
  await assert.rejects(prepare(film, next), /not found/);
});
