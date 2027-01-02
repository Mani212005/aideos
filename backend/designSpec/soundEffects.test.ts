/**
 * File Description: Tests for studio sound-effect controls, real-foley-only library enforcement, cached audio preview streaming, legacy/clip preservation, beat-timing unshifting, proportional leveling, and MCP model sound-effect placement on cuts and hits.
 * Inputs and outputs: Fixture films, real/test audio library items, Render IR audio resolver, and MCP edit tool calls -> verified sound-effect add/move/volume/remove behaviour and safety refusals.
 * Used by: npm test.
 */

import "../testSupport/fixtureVideosDir";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import committedLibrary from "../../src/dl/audio/library.json";
import { DEFAULT_SFX_VOLUME, findRealSoundEffect, isRealSoundEffect, realSoundEffects } from "../../src/dl/audio/foleyLibrary";
import { deliveryTimeline } from "../../src/dl/delivery";
import { parseFilm } from "../../src/dl/schema";
import { withoutGenerated } from "../filmEdits";
import { readFilm } from "../pipeline/filmStore";
import { resolveAudio } from "../renderIr/emitAudio";
import { handleMediaRoute } from "../server/routes/media";
import { loadFixtureFilm } from "../testSupport/fixtureFilms";
import { toolText, withMcpClient } from "../testSupport/mcpClient";
import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import { removeFilmPackage, writeFixtureFilm } from "../testSupport/writeFixtureFilm";
import { rebuildStudioSoundtrack } from "./soundtrackStudio";

function seedPlainFilm(slug: string, extra?: Record<string, unknown>): void {
  const base = loadFixtureFilm("fixture-canvas-a");
  const film = parseFilm({
    ...base,
    id: slug,
    title: "Sound Effects Test",
    soundtrack: undefined,
    voiceover: undefined,
    shots: base.shots.slice(0, 3).map((shot, idx) => ({
      ...shot,
      id: `s${idx + 1}`,
      dur: 3,
      ch: idx === 0 ? "Intro" : "Body",
    })),
    ...(extra ?? {}),
  });
  writeFixtureFilm(slug, film);
}

test("committed sound-effects catalog includes only real recorded foley with clear no-credit licence and excludes every non-foley sound", () => {
  const catalog = realSoundEffects(committedLibrary.items);
  assert.ok(catalog.length >= 10, `expected real foley recordings, got ${catalog.length}`);
  const ids = new Set(catalog.map((item) => item.id));

  // Real Mixkit foley recordings are present.
  for (const realId of ["whoosh-soft", "page-turn", "safe-lock", "typewriter-click", "paper-slide"]) {
    assert.ok(ids.has(realId), `expected real foley recording "${realId}" in catalog`);
  }

  // Every non-foley SFX item in the committed library (including synthetic/tech/UI sounds) is excluded and refused.
  const nonFoleySfx = committedLibrary.items.filter((item) => item.kind === "sfx" && item.foley !== true);
  assert.ok(nonFoleySfx.length >= 10, `expected non-foley synthetic items to verify against, got ${nonFoleySfx.length}`);
  for (const item of nonFoleySfx) {
    assert.equal(ids.has(item.id), false, `non-foley sound "${item.id}" must not be offered`);
    assert.equal(findRealSoundEffect(item.id, committedLibrary.items), undefined);
  }
  for (const syntheticId of ["sweep-tech", "glitch-small", "ui-select", "pop-card", "confirm"]) {
    assert.ok(nonFoleySfx.some((item) => item.id === syntheticId), `expected "${syntheticId}" in committed library`);
    assert.equal(ids.has(syntheticId), false);
  }

  // Every offered item is foley=true and attribution=null.
  for (const entry of catalog) {
    const raw = committedLibrary.items.find((item) => item.id === entry.id);
    assert.ok(raw);
    assert.equal(isRealSoundEffect(raw), true);
    assert.equal(raw.licence.attribution, null);
    assert.equal(raw.foley, true);
  }
});

test("studio soundtrack edits add, move, set individual volume, scale proportionally, reject past-end times, clear generated, and remove sound effects", async (t) => {
  const slug = `sfx-studio-${Date.now().toString(36)}`;
  seedPlainFilm(slug);
  t.after(() => removeFilmPackage(slug));

  const initial = readFilm(slug);
  assert.ok(initial);
  assert.equal(initial.soundtrack, undefined);

  // Synthetic, music, or past-end-of-film requests are refused.
  await assert.rejects(
    () => rebuildStudioSoundtrack(initial, { kind: "add_sfx", item: "sweep-tech", timeSec: 1.5 }, "long"),
    /real recorded sound effect/i,
  );
  await assert.rejects(
    () => rebuildStudioSoundtrack(initial, { kind: "add_sfx", item: "mk-1167", timeSec: 1.5 }, "long"),
    /real recorded sound effect/i,
  );
  await assert.rejects(
    () => rebuildStudioSoundtrack(initial, { kind: "add_sfx", item: "test-sfx-click", timeSec: 9999 }, "long"),
    /past the end of the film/i,
  );

  // Add a real foley effect at 3.0s (shot boundary): defaults to quiet volume under voice.
  const added = await rebuildStudioSoundtrack(
    initial,
    { kind: "add_sfx", item: "test-sfx-transition", timeSec: 3.0 },
    "long",
  );
  assert.equal(added.soundtrack?.sfx.length, 1);
  assert.equal(added.soundtrack?.sfx[0].item, "test-sfx-transition");
  assert.equal(added.soundtrack?.sfx[0].timeSec, 3);
  assert.equal(added.soundtrack?.sfx[0].volume, DEFAULT_SFX_VOLUME);
  assert.equal(added.soundtrack?.sfx[0].event, "chapter-cut");

  // Add a second effect earlier at 1.25s and verify chronological sorting.
  const withTwo = await rebuildStudioSoundtrack(
    added,
    { kind: "add_sfx", item: "test-sfx-click", timeSec: 1.25, volume: 0.5 },
    "long",
  );
  assert.deepEqual(
    withTwo.soundtrack?.sfx.map((entry) => [entry.item, entry.timeSec, entry.volume]),
    [
      ["test-sfx-click", 1.25, 0.5],
      ["test-sfx-transition", 3, DEFAULT_SFX_VOLUME],
    ],
  );

  // Global Effects level scales individual volumes proportionally instead of flattening them.
  const scaled = await rebuildStudioSoundtrack(
    withTwo,
    { kind: "level", channel: "sfx", volume: 0.6 },
    "long",
  );
  assert.deepEqual(
    scaled.soundtrack?.sfx.map((entry) => entry.volume),
    [0.4, 0.6],
  );

  // Move the first effect past the second (to 6.0s) and verify order + event update.
  const moved = await rebuildStudioSoundtrack(
    withTwo,
    { kind: "move_sfx", index: 0, timeSec: 6.0 },
    "long",
  );
  assert.deepEqual(
    moved.soundtrack?.sfx.map((entry) => [entry.item, entry.timeSec]),
    [
      ["test-sfx-transition", 3],
      ["test-sfx-click", 6],
    ],
  );
  assert.equal(moved.soundtrack?.sfx[1].event, "text-card");

  // Touching an auto-generated effect clears `generated` so rebuilds (withoutGenerated) keep the owner's edit.
  const withGenerated = parseFilm({
    ...moved,
    soundtrack: {
      ...moved.soundtrack!,
      sfx: moved.soundtrack!.sfx.map((entry, idx) => (idx === 1 ? { ...entry, generated: true } : entry)),
    },
  });
  const leveled = await rebuildStudioSoundtrack(
    withGenerated,
    { kind: "set_sfx_volume", index: 1, volume: 0.35 },
    "long",
  );
  assert.equal(leveled.soundtrack?.sfx[1].generated, undefined);
  assert.equal(withoutGenerated(leveled).soundtrack?.sfx.length, 2);

  // Remove the first effect.
  const removed = await rebuildStudioSoundtrack(
    leveled,
    { kind: "remove_sfx", index: 0 },
    "long",
  );
  assert.deepEqual(
    removed.soundtrack?.sfx.map((entry) => [entry.item, entry.timeSec, entry.volume]),
    [["test-sfx-click", 6, 0.35]],
  );
});

test("adding a library effect preserves existing legacy film.sfx and explicit sfx audioClips in the rendered mix", async (t) => {
  const slug = `sfx-preserve-${Date.now().toString(36)}`;
  seedPlainFilm(slug, {
    sfx: [{ timeSec: 1.0, src: `videos/${slug}/legacy-ding.wav`, volume: 0.8 }],
    audioClips: [
      { id: "clip-custom-sfx", src: `videos/${slug}/custom-foley.wav`, position: 4.0, start: 0, end: 1.0, volume: 0.7, channel: "sfx" },
    ],
  });
  t.after(() => removeFilmPackage(slug));

  const initial = readFilm(slug);
  assert.ok(initial);
  const updated = await rebuildStudioSoundtrack(
    initial,
    { kind: "add_sfx", item: "test-sfx-click", timeSec: 2.5 },
    "long",
  );

  // Legacy film.sfx was carried into soundtrack.sfx (not dropped), and top-level film.sfx cleared to avoid duplicates.
  assert.equal(updated.sfx, undefined);
  assert.equal(updated.soundtrack?.sfx.length, 2);
  assert.equal(updated.soundtrack?.sfx[0].src, `videos/${slug}/legacy-ding.wav`);
  assert.equal(updated.soundtrack?.sfx[1].item, "test-sfx-click");

  // Render IR audio mix keeps all three sounds: legacy effect, new library effect, and explicit sfx audioClip.
  const delivery = deliveryTimeline(updated, "long");
  const resolved = resolveAudio(updated, delivery);
  const sources = resolved.sources.map((s) => s.source);
  assert.ok(sources.includes(`videos/${slug}/legacy-ding.wav`), `missing legacy effect in mix: ${JSON.stringify(sources)}`);
  assert.ok(sources.includes(`videos/${slug}/custom-foley.wav`), `missing sfx audioClip in mix: ${JSON.stringify(sources)}`);
  assert.ok(sources.some((s) => s.endsWith("test-sfx-click.wav")), `missing new library effect in mix: ${JSON.stringify(sources)}`);
});

test("audio preview endpoint prepares and serves cached audio files while dot-files and .deleted stay blocked", async (t) => {
  const server = http.createServer((req, res) => {
    const url = (req.url ?? "").split("?")[0];
    if (!handleMediaRoute(req, res, url)) {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Prepare preview for a cached foley effect.
  const prep = await fetch(`${baseUrl}/api/audio-library/test-sfx-click/preview`, { method: "POST" });
  assert.equal(prep.status, 200);
  const { src } = (await prep.json()) as { src: string };
  assert.equal(src, "/videos/.audio-library/test-sfx-click.wav");

  // The returned preview URL actually streams the WAV bytes (not 404).
  const audioRes = await fetch(`${baseUrl}${src}`);
  assert.equal(audioRes.status, 200);
  const bytes = Buffer.from(await audioRes.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF");

  // Dot-files and .deleted inside videos/ still return 404.
  fs.mkdirSync(path.join(TEST_VIDEOS_DIR, ".deleted", "secret-film"), { recursive: true });
  fs.writeFileSync(path.join(TEST_VIDEOS_DIR, ".deleted", "secret-film", "voice.wav"), bytes);
  fs.writeFileSync(path.join(TEST_VIDEOS_DIR, ".hidden-examples.json"), "{}");
  const deletedRes = await fetch(`${baseUrl}/videos/.deleted/secret-film/voice.wav`);
  assert.equal(deletedRes.status, 404);
  const hiddenRes = await fetch(`${baseUrl}/videos/.hidden-examples.json`);
  assert.equal(hiddenRes.status, 404);
  const dotInsideCache = await fetch(`${baseUrl}/videos/.audio-library/.secret.wav`);
  assert.equal(dotInsideCache.status, 404);
});

test("MCP edit tools expose cuts and real sound effects and let the model place, move, level, and remove them", async (t) => {
  const slug = `sfx-mcp-${Date.now().toString(36)}`;
  seedPlainFilm(slug);
  t.after(() => removeFilmPackage(slug));

  await withMcpClient({}, async (client) => {
    const ctx1 = JSON.parse(toolText(await client.callTool({ name: "aideos_edit_context", arguments: { slug } })));
    assert.ok(Array.isArray(ctx1.cuts) && ctx1.cuts.length === 3);
    assert.deepEqual(
      ctx1.cuts.map((c: { shotId: string; atSec: number; kind: string }) => [c.shotId, c.atSec, c.kind]),
      [
        ["s1", 0, "chapter-cut"],
        ["s2", 3, "chapter-cut"],
        ["s3", 6, "cut"],
      ],
    );
    assert.ok(Array.isArray(ctx1.soundEffects));
    assert.ok(ctx1.soundEffects.some((e: { id: string }) => e.id === "test-sfx-transition"));
    assert.equal(ctx1.soundEffects.some((e: { id: string }) => e.id === "sweep-tech"), false);

    // Refuses synthetic sound effect.
    const refused = JSON.parse(toolText(await client.callTool({
      name: "aideos_edit_film",
      arguments: {
        slug,
        rev: ctx1.rev,
        request: "Try a synthetic sweep",
        plan: "Attempt synthetic sweep",
        ops: [{ op: "add_sfx", item: "sweep-tech", atSec: 3 }],
      },
    })));
    assert.equal(refused.applied, false);
    assert.match(JSON.stringify(refused), /real recorded foley/i);

    // Places real foley sound effects on a cut and a hit.
    const placed = JSON.parse(toolText(await client.callTool({
      name: "aideos_edit_film",
      arguments: {
        slug,
        rev: ctx1.rev,
        request: "Put a soft transition on the chapter cut and a click on the hit",
        plan: "Add two real recorded foley effects at 3s and 6s.",
        ops: [
          { op: "add_sfx", item: "test-sfx-transition", atSec: 3, event: "chapter-cut" },
          { op: "add_sfx", item: "test-sfx-click", atSec: 6, volume: 0.5, event: "hit" },
        ],
      },
    })));
    assert.equal(placed.applied, true, JSON.stringify(placed));

    const afterPlace = readFilm(slug);
    assert.equal(afterPlace?.soundtrack?.sfx.length, 2);
    assert.equal(afterPlace?.soundtrack?.sfx[0].item, "test-sfx-transition");
    assert.equal(afterPlace?.soundtrack?.sfx[0].timeSec, 3);
    assert.equal(afterPlace?.soundtrack?.sfx[0].volume, DEFAULT_SFX_VOLUME);
    assert.equal(afterPlace?.soundtrack?.sfx[1].item, "test-sfx-click");
    assert.equal(afterPlace?.soundtrack?.sfx[1].timeSec, 6);
    assert.equal(afterPlace?.soundtrack?.sfx[1].volume, 0.5);

    // Re-read context: placed SFX clips appear with item, event, and volume.
    const ctx2 = JSON.parse(toolText(await client.callTool({ name: "aideos_edit_context", arguments: { slug } })));
    const sfxClips = ctx2.clips.filter((c: { id: string }) => c.id.startsWith("clip-soundtrack-sfx-"));
    assert.equal(sfxClips.length, 2);
    assert.equal(sfxClips[0].item, "test-sfx-transition");
    assert.equal(sfxClips[1].item, "test-sfx-click");

    // Move the second effect, lower its volume, and remove the first effect in one atomic program.
    const edited = JSON.parse(toolText(await client.callTool({
      name: "aideos_edit_film",
      arguments: {
        slug,
        rev: ctx2.rev,
        request: "Move the click to 5.5s, make it quieter, and remove the transition",
        plan: "Move clip-soundtrack-sfx-1 to 5.5s at 0.3 volume and remove clip-soundtrack-sfx-0.",
        ops: [
          { op: "move_clip", clipId: "clip-soundtrack-sfx-1", toSec: 5.5 },
          { op: "set_volume", clipId: "clip-soundtrack-sfx-1", volume: 0.3 },
          { op: "remove_sfx", clipId: "clip-soundtrack-sfx-0" },
        ],
      },
    })));
    assert.equal(edited.applied, true, JSON.stringify(edited));

    const afterEdit = readFilm(slug);
    assert.equal(afterEdit?.soundtrack?.sfx.length, 1);
    assert.equal(afterEdit?.soundtrack?.sfx[0].item, "test-sfx-click");
    assert.equal(afterEdit?.soundtrack?.sfx[0].timeSec, 5.5);
    assert.equal(afterEdit?.soundtrack?.sfx[0].volume, 0.3);
  });
});
