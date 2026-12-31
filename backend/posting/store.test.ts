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
import { calendar, CorruptPostsError, defaults, filmFolder, posts, saveDraft } from "./store";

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
  const validReceipt = () => JSON.stringify({
    filmId: film, renderer: "native", profile: "final", output: { format: "long" }, filmHash: renderFilmHash(readFilm(film)!),
    outputHash: sha256File(file), gate: { schema: "aideos.export-gate/1", format: "long", finished: true },
  });
  // Unfinished or corrupt receipts are refused before preparing.
  fs.writeFileSync(file + ".render.json", "{not-json");
  await assert.rejects(prepare(film, next), /Export/);
  fs.writeFileSync(file + ".render.json", JSON.stringify({
    filmId: film, renderer: "native", profile: "final", output: { format: "long" }, filmHash: renderFilmHash(readFilm(film)!),
    outputHash: sha256File(file), gate: { schema: "aideos.export-gate/1", format: "long", finished: true, videoNotChecked: true },
  }));
  await assert.rejects(prepare(film, next), /Export/);
  fs.writeFileSync(file + ".render.json", validReceipt());
  const { folder } = await prepare(film, next);
  assert.equal(fs.statSync(path.join(folder, "video.mp4")).ino, fs.statSync(file).ino);
  assert.ok(fs.statSync(path.join(folder, "cover.png")).size > 0);
  assert.match(fs.readFileSync(path.join(folder, "post.txt"), "utf8"), /Music by Example/);
  t.diagnostic(`Prepared ${item.platform}: ${fs.readdirSync(folder).join(", ")}. Video links: ${fs.statSync(file).nlink}.`);
  // Re-preparing keeps working cleanly, while extra user files inside the package are never deleted.
  await prepare(film, next);
  fs.writeFileSync(path.join(folder, "notes.txt"), "keep me");
  await assert.rejects(prepare(film, next), /extra files/i);
  assert.equal(fs.readFileSync(path.join(folder, "notes.txt"), "utf8"), "keep me");
  fs.rmSync(path.join(folder, "notes.txt"));
  // Editing the film makes the previous export stale and preparation is refused.
  writeFixtureFilm(film, { ...source, title: "Changed" });
  await assert.rejects(prepare(film, next), /Export/);
  t.diagnostic("Changed the film. Preparation refused until a new export.");
  removeFilmPackage(film);
  assert.ok(!calendar().some(p => p.film === film));
  await assert.rejects(prepare(film, next), /not found/);
});

test("safe folder names, untouched overdue posts, and broken posts.json never lose data", async t => {
  const film = "posting-safety";
  const source = { ...loadFixtureFilm("fixture-canvas-a"), id: film };
  writeFixtureFilm(film, source);
  t.after(() => removeFilmPackage(film));

  // Unsafe film ids and post ids cannot escape the film folder.
  assert.throws(() => filmFolder("../escape"), /invalid film id/i);
  assert.throws(() => filmFolder("a/b"), /invalid film id/i);
  assert.throws(() => filmFolder(".hidden"), /invalid film id/i);
  assert.throws(
    () => saveDraft(film, "../escape", 0, { ...defaults(film), platform: "youtube", format: "long", at: null }),
    /uuid|invalid/i,
  );
  // Instagram and TikTok require a Short.
  assert.throws(
    () => saveDraft(film, randomUUID(), 0, { ...defaults(film), platform: "instagram", format: "long", at: null }),
    /Short/,
  );

  // Editing another post never mutates an untouched overdue reminder on disk.
  const pastAt = new Date(Date.now() - 60_000).toISOString();
  const futureAt = new Date(Date.now() + 60_000).toISOString();
  const overdue = saveDraft(film, randomUUID(), 0, { ...defaults(film), platform: "linkedin", format: "long", at: pastAt });
  const other = saveDraft(film, randomUUID(), 0, { ...defaults(film), platform: "x", format: "long", at: futureAt });
  assert.equal(posts(film).find(p => p.id === overdue.id)?.state, "missed");
  const rawAfter = JSON.parse(fs.readFileSync(path.join(filmFolder(film), "posts.json"), "utf8")) as { posts: Array<{ id: string; state: string; revision: number }> };
  const storedOverdue = rawAfter.posts.find(p => p.id === overdue.id);
  assert.equal(storedOverdue?.state, "reminder");
  assert.equal(storedOverdue?.revision, 1);
  assert.equal(other.state, "reminder");

  // A dangling symlink at post-packages is refused.
  const pkgRoot = path.join(filmFolder(film), "post-packages");
  fs.symlinkSync(path.join(filmFolder(film), "does-not-exist"), pkgRoot);
  const rendersDir = path.join(filmFolder(film), "renders");
  fs.mkdirSync(rendersDir, { recursive: true });
  const mp4 = path.join(rendersDir, "long.mp4");
  execFileSyncBounded("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=green:s=64x36:d=1", mp4]);
  fs.writeFileSync(mp4 + ".render.json", JSON.stringify({
    filmId: film, renderer: "native", profile: "final", output: { format: "long" }, filmHash: renderFilmHash(readFilm(film)!),
    outputHash: sha256File(mp4), gate: { schema: "aideos.export-gate/1", format: "long", finished: true },
  }));
  await assert.rejects(prepare(film, other), /Invalid package folder/);
  fs.unlinkSync(pkgRoot);

  // A broken posts.json refuses reads and writes and keeps every byte untouched.
  const postsFile = path.join(filmFolder(film), "posts.json");
  const brokenBytes = "{\"schema\":\"aideos.posts/1\",\"posts\":[broken";
  fs.writeFileSync(postsFile, brokenBytes);
  assert.throws(() => posts(film), CorruptPostsError);
  assert.throws(() => calendar(), CorruptPostsError);
  assert.throws(
    () => saveDraft(film, randomUUID(), 0, { ...defaults(film), platform: "youtube", format: "long", at: null }),
    CorruptPostsError,
  );
  assert.equal(fs.readFileSync(postsFile, "utf8"), brokenBytes);

  // Invalid schema in posts.json is also preserved without loss.
  const badSchemaBytes = JSON.stringify({ schema: "aideos.posts/1", posts: [{ id: "not-a-uuid" }] });
  fs.writeFileSync(postsFile, badSchemaBytes);
  assert.throws(
    () => saveDraft(film, randomUUID(), 0, { ...defaults(film), platform: "youtube", format: "long", at: null }),
    CorruptPostsError,
  );
  assert.equal(fs.readFileSync(postsFile, "utf8"), badSchemaBytes);
  t.diagnostic("Safe folder names enforced and broken posts.json preserved untouched.");
});
