/**
 * File Description: Verifies review renders select the requested film and restore the active film.
 * Inputs and outputs: fixture films and intercepted render commands -> runtime film and duration assertions.
 * Used by: npm test.
 */

import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readActiveFilmSource, restoreActiveFilmSource, setActiveFilm, ROOT } from "../pipeline/filmStore";
import type { RenderCommand } from "../renderProcess";
import type { RemotionRendererDeps } from "../remotionRenderer";
import { renderVideoForSlug } from "./render";
import { TEXTURED_GROUND_FILE, writeTexturedGround } from "../testSupport/texturedGround";

const execFileSync = childProcess.execFileSync;

// Measures the real composition runtime in a fresh process, avoiding cached active-film imports.
function measureRuntime(): { id: string; frames: number; fps: number } {
  const output = execFileSync(process.execPath, [
    "--import", "tsx", "-e",
    'const { FILM, TOTAL_FRAMES, FPS } = require("./src/dl/runtime.ts"); console.log(JSON.stringify({ id: FILM.id, frames: TOTAL_FRAMES, fps: FPS }));',
  ], { cwd: ROOT, encoding: "utf8" });
  return JSON.parse(output);
}

for (const outcome of ["success", "failure", "missing-output"] as const) {
  test(`review render selects the requested film and restores active source after ${outcome}`, async (t) => {
    const original = readActiveFilmSource();
    t.after(() => restoreActiveFilmSource(original));
    // The intercepted command is Remotion's, so the kill switch keeps the film on Remotion; its timeline audio clips
    // used to send it there until the native renderer mixed them (slice 4), and with the binary built it now draws them.
    const renderer = process.env.AIDEOS_RENDERER;
    process.env.AIDEOS_RENDERER = "remotion";
    t.after(() => { if (renderer === undefined) delete process.env.AIDEOS_RENDERER; else process.env.AIDEOS_RENDERER = renderer; });
    setActiveFilm("still-talking");
    const previous = readActiveFilmSource();
    const before = measureRuntime();
    assert.equal(before.id, "still-talking");
    let calls = 0;
    const deps: RemotionRendererDeps = {
      checkDiskBudget: async () => ({ frameBytes: 0, outputBytes: 0, overheadBytes: 0, totalBytes: 0 }),
      run: async ({ command, args }: RenderCommand) => {
        calls++;
        assert.equal(command, "npx");
        assert.deepEqual(args.slice(0, 4), ["remotion", "render", "src/index.ts", "Reel"]);
        const selected = measureRuntime();
        assert.equal(selected.id, "hello-scene");
        assert.equal(selected.frames / selected.fps, 10);
        assert.equal(args.some((arg) => arg.startsWith("--props=")), false);
        assert.notEqual(selected.frames, before.frames);
        if (outcome === "failure") throw new Error("render subprocess failed");
        if (outcome === "success") execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=s=16x16:r=30:d=0.1", "-c:v", "libx264", args[4]]);
      },
    };
    // Keep output isolated from the committed example package.
    const { resolvePackageDir, getVideosDir } = await import("../videoPackageLoader");
    const target = path.join(getVideosDir(), "hello-scene");
    fs.cpSync(resolvePackageDir("hello-scene"), target, { recursive: true });
    // The review entry point now shares the delivery gate, so give the synthetic fixture both required lanes
    // and, since the owner's 2026-11-28 decision, its own textured ground (the shared test ground) instead of the plain default canvas.
    const manifest = path.join(target, "film.json");
    const film = JSON.parse(fs.readFileSync(manifest, "utf8"));
    film.audioClips = [
      { id: "music", src: "fixture.wav", channel: "music", position: 0, start: 0, end: 1, volume: 1 },
      { id: "sfx", src: "fixture.wav", channel: "sfx", position: 0, start: 0, end: 1, volume: 1 },
    ];
    writeTexturedGround(target);
    film.scene.background.svgSource = `videos/hello-scene/${TEXTURED_GROUND_FILE}`;
    fs.writeFileSync(manifest, JSON.stringify(film));
    t.after(() => fs.rmSync(target, { recursive: true, force: true }));
    if (outcome === "success") {
      assert.equal(await renderVideoForSlug("hello-scene", "reel", deps), path.join(target, "renders/reel.mp4"));
    } else {
      await assert.rejects(renderVideoForSlug("hello-scene", "reel", deps), outcome === "failure" ? /render subprocess failed/ : /Render failed to create output/);
    }
    assert.equal(calls, 1);
    assert.equal(readActiveFilmSource(), previous);
    assert.deepEqual(measureRuntime(), before);
  });
}
