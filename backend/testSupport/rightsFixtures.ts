/**
 * File Description: Builds the film packages the rights tests need without ffmpeg: a package with a few user assets written as records with real file bytes (so the master hashes check out), and a valid film that names those assets in a shot block and in a video clip. The rights are declared by the real `declareRights`, never written by hand.
 * Inputs and outputs: a package slug and asset names -> a package under the test videos directory, the asset records, and a film JSON that uses them.
 * Used by: backend/designCheck/designCheck.test.ts, backend/assets/rights.test.ts.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assetFiles, assetIdFor, assetRecordSchema, type AssetRecord } from "../assets/schema";
import { TEST_VIDEOS_DIR } from "./fixtureVideosDir";

/** The sha256 hex of a string. */
function sha(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** Makes an empty film package `slug` under the test videos directory (a new, empty one each call) and returns its path. */
export function makeRightsPackage(slug: string): string {
  const pkg = path.join(TEST_VIDEOS_DIR, slug);
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "film.json"), "{}");
  return pkg;
}

/** Writes one user asset into a package the way intake leaves it (original, master, record), with rights `unknown`. The bytes are derived from `name`, so the same name is the same asset. */
export function addFakeAsset(pkg: string, name: string): AssetRecord {
  const original = `original bytes of ${name}`;
  const master = `master bytes of ${name}`;
  const id = assetIdFor(sha(original));
  const files = assetFiles(id, "mp4", "video");
  fs.mkdirSync(path.join(pkg, files.folder), { recursive: true });
  fs.writeFileSync(path.join(pkg, files.original), original);
  fs.writeFileSync(path.join(pkg, files.master), master);
  const record = assetRecordSchema.parse({
    schema: "aideos.asset/1",
    id,
    sha256: sha(original),
    originalName: `${name}.mp4`,
    extension: "mp4",
    bytes: original.length,
    kind: "video",
    addedAt: "2026-12-06T08:00:00.000Z",
    addedBy: "cli",
    retired: false,
    source: { container: "mov,mp4,m4a,3gp,3g2,mj2", codec: "h264", width: 160, height: 90, sar: [1, 1], rotation: 0, pixFmt: "yuv420p", hdr: false, durationSec: 4, fps: 24, variableFrameRate: false },
    master: { sha256: sha(master), bytes: master.length, width: 160, height: 90, frames: 96, fps: 24, durationSec: 4 },
    audio: { present: false, channels: 0, lufs: null, speech: null },
    cuts: [],
    segments: [],
    tags: [],
    rights: { class: "unknown" },
  });
  fs.writeFileSync(path.join(pkg, files.record), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** The green source record the tests declare. */
export const GREEN_SOURCE = { basis: "open-license", license: "CC BY 4.0", credit: "Jane Doe", url: "https://example.com/clip", capturedOn: "2026-12-01" } as const;

/**
 * A valid film (the imported-footage fixture) renamed `slug` that uses the assets: the first in a full-screen footage block of its first
 * shot (so the refusal can name the shot), and every one in a video clip, with the in and out seconds the clip carries.
 */
export function filmUsingAssets(slug: string, assets: readonly AssetRecord[]): Record<string, unknown> & { shots: Array<{ id: string; blocks: unknown[] }>; videoClips: Array<Record<string, unknown>> } {
  const film = JSON.parse(fs.readFileSync(path.join(TEST_VIDEOS_DIR, "imported-footage", "film.json"), "utf8"));
  film.id = slug;
  const src = (record: AssetRecord) => `videos/${slug}/${assetFiles(record.id, record.extension, record.kind).master}`;
  if (assets.length > 0) film.shots[0].blocks.push({ c: "AnalogyInset", caption: "my clip", src: src(assets[0]), fullScreenHero: true });
  film.videoClips = assets.map((record, index) => ({ id: `vc-${index}`, src: src(record), position: index * 4, start: 0.5, end: 3.5 }));
  film.audioClips = [];
  return film;
}
