/**
 * File Description: Verifies that an open Studio preview session refreshes automatically without a manual refresh whenever external inputs outside film.json (channel youtubeHandle or package approval channel) change, matching the export's end card pixels.
 * Inputs and outputs: temporary code-cards package + channel profiles -> open PreviewEngine session assertions on session identity and rendered end-card frames.
 * Used by: bun test.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initChannelProfile, resolveChannelProfilePath } from "../channels/store";
import { emitFilmIr, nativeBinaryProblem, readExternalEmitInputs } from "../nativeRenderer";
import { readFilm } from "../pipeline/filmStore";
import { createPreviewEngine } from "./previewEngine";
import type { PreviewWorker } from "./previewWorker";

// Updates a channel profile's publishing.youtubeHandle on disk.
function setChannelHandle(slug: string, handle: string): void {
  const file = resolveChannelProfilePath(slug);
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { publishing: Record<string, unknown> };
  raw.publishing.youtubeHandle = handle;
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
}

test("preview cache keys follow shared readExternalEmitInputs without needing manual refresh", async () => {
  const prevVideos = process.env.AIDEOS_VIDEOS_DIR;
  const prevChannels = process.env.AIDEOS_CHANNELS_DIR;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-preview-ext-unit-"));
  const videosDir = path.join(tmpRoot, "videos");
  const channelsDir = path.join(tmpRoot, "channels");
  const slug = "code-cards";
  fs.mkdirSync(videosDir, { recursive: true });
  fs.mkdirSync(channelsDir, { recursive: true });
  fs.cpSync(path.resolve("backend/testSupport/fixtures/packages/code-cards"), path.join(videosDir, slug), { recursive: true });
  const fakeBinary = path.join(tmpRoot, "fake-render");
  fs.writeFileSync(fakeBinary, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  process.env.AIDEOS_VIDEOS_DIR = videosDir;
  process.env.AIDEOS_CHANNELS_DIR = channelsDir;

  const emittedHandles: string[] = [];
  const worker: PreviewWorker = {
    async request(message) {
      if (message.op === "load") {
        return { header: { ok: true, fps: 30, durationFrames: 120, formats: { long: [1920, 1080], reel: null } }, body: Buffer.alloc(0) };
      }
      return { header: { ok: true }, body: Buffer.alloc(0) };
    },
    close() {},
  };

  const engine = createPreviewEngine({
    binary: fakeBinary,
    worker,
    emit(film) {
      const external = readExternalEmitInputs(film);
      emittedHandles.push(external.endCardHandle);
      return {
        ir: {
          schema: "aideos.render/14",
          film: { id: film.id, fps: 30, durationFrames: 120 },
          formats: { long: { width: 1920, height: 1080 } },
          assets: [],
          audio: [],
          stage: [],
          overlay: [],
        } as unknown as ReturnType<typeof emitFilmIr>["ir"],
        files: [],
      };
    },
  });

  try {
    initChannelProfile("sunrise", "tech-explainer", { youtubeHandle: "@sunrise" });
    const film = readFilm(slug)!;
    const s1 = await engine.openSession(film, "long");
    assert.equal(s1.supported, true);
    assert.deepEqual(emittedHandles, ["@sunrise"]);

    setChannelHandle("sunrise", "@bluesky");
    const s2 = await engine.openSession(film, "long");
    assert.equal(s2.supported, true);
    if (s1.supported && s2.supported) assert.notEqual(s2.session, s1.session);
    assert.deepEqual(emittedHandles, ["@sunrise", "@bluesky"]);

    initChannelProfile("aurora", "tech-explainer", { youtubeHandle: "@aurora" });
    fs.writeFileSync(path.join(videosDir, slug, "approval.json"), JSON.stringify({ channel: "aurora" }));
    const s3 = await engine.openSession(film, "long");
    assert.equal(s3.supported, true);
    if (s2.supported && s3.supported) assert.notEqual(s3.session, s2.session);
    assert.deepEqual(emittedHandles, ["@sunrise", "@bluesky", "@aurora"]);
  } finally {
    engine.close();
    if (prevVideos === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideos;
    if (prevChannels === undefined) delete process.env.AIDEOS_CHANNELS_DIR;
    else process.env.AIDEOS_CHANNELS_DIR = prevChannels;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("open preview session refreshes automatically when channel youtubeHandle or approval channel changes", { skip: nativeBinaryProblem() ?? false }, async () => {
  const prevVideos = process.env.AIDEOS_VIDEOS_DIR;
  const prevChannels = process.env.AIDEOS_CHANNELS_DIR;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-preview-external-"));
  const videosDir = path.join(tmpRoot, "videos");
  const channelsDir = path.join(tmpRoot, "channels");
  const slug = "code-cards";
  fs.mkdirSync(videosDir, { recursive: true });
  fs.mkdirSync(channelsDir, { recursive: true });
  fs.cpSync(path.resolve("backend/testSupport/fixtures/packages/code-cards"), path.join(videosDir, slug), { recursive: true });

  process.env.AIDEOS_VIDEOS_DIR = videosDir;
  process.env.AIDEOS_CHANNELS_DIR = channelsDir;

  const engine = createPreviewEngine();
  try {
    initChannelProfile("sunrise", "tech-explainer", { youtubeHandle: "@sunrise" });
    const base = readFilm(slug)!;
    const film = {
      ...base,
      plainGround: { reason: "test card deck" },
      production: { ...base.production, music: "off" as const, sfx: "off" as const },
    };

    const s1 = await engine.openSession(film, "long");
    assert.equal(s1.supported, true, s1.supported ? "" : s1.reasons.join("; "));
    if (!s1.supported) return;
    const endCardFrame = s1.durationFrames - 30;
    const f1 = await engine.frame(s1.session, endCardFrame, { encoding: "png" });

    // Reopening with nothing changed reuses the exact same session.
    const s1Again = await engine.openSession(film, "long");
    assert.equal(s1Again.supported, true);
    if (s1Again.supported) assert.equal(s1Again.session, s1.session);

    // 1. Change the only channel's youtubeHandle without touching film.json or passing refresh.
    setChannelHandle("sunrise", "@bluesky");
    const s2 = await engine.openSession(film, "long");
    assert.equal(s2.supported, true, s2.supported ? "" : s2.reasons.join("; "));
    if (!s2.supported) return;
    assert.notEqual(s2.session, s1.session, "preview session must refresh when channel youtubeHandle changes");
    const f2 = await engine.frame(s2.session, endCardFrame, { encoding: "png" });
    assert.notEqual(Buffer.compare(f1.bytes, f2.bytes), 0, "rendered end-card frame pixels must change when channel handle changes");

    // Verify emitted IR agrees with the updated handle.
    const emitted = emitFilmIr(film, "long");
    const endCardNode = emitted.ir.overlay.find((n) => n.kind === "endCard");
    assert.ok(endCardNode && endCardNode.kind === "endCard");
    assert.equal(endCardNode.copy.handle.trim(), "@bluesky");

    // 2. Add a second channel and switch the package's approval.json to it without changing film.json.
    initChannelProfile("aurora", "tech-explainer", { youtubeHandle: "@aurora" });
    fs.writeFileSync(path.join(videosDir, slug, "approval.json"), JSON.stringify({ channel: "aurora" }));
    const s3 = await engine.openSession(film, "long");
    assert.equal(s3.supported, true, s3.supported ? "" : s3.reasons.join("; "));
    if (!s3.supported) return;
    assert.notEqual(s3.session, s2.session, "preview session must refresh when approval.json switches channel");
    const f3 = await engine.frame(s3.session, endCardFrame, { encoding: "png" });
    assert.notEqual(Buffer.compare(f2.bytes, f3.bytes), 0, "rendered end-card frame pixels must change when approval channel switches");
  } finally {
    engine.close();
    if (prevVideos === undefined) delete process.env.AIDEOS_VIDEOS_DIR;
    else process.env.AIDEOS_VIDEOS_DIR = prevVideos;
    if (prevChannels === undefined) delete process.env.AIDEOS_CHANNELS_DIR;
    else process.env.AIDEOS_CHANNELS_DIR = prevChannels;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
