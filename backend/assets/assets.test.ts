/**
 * File Description: The executable contract of slice 1 of the user-assets feature (the asset store and intake): every master is exactly what the native footage loader draws (checked here against the loader's own rules by an independent probe, and against the loader itself in backend/journeys/user_asset_masters.journey.ts), the original is kept byte for byte, the same bytes are the same asset, nothing is deleted, every refusal names its reason, the streamed upload is capped and cleans up after itself, and the base64 media upload never overwrites. Media is synthetic ffmpeg lavfi material only.
 * Inputs and outputs: generated fixtures in a temporary directory, ffmpeg and ffprobe on PATH -> assertions on the written asset folders, records and refusals.
 * Used by: npm test (found by glob), the CI unit job.
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test, { after, before } from "node:test";
import { frameTiming, probeFrameTimes, probeMedia } from "../media/probe";
import { storeUploadedMedia, versionedName } from "../media/uploadStore";
import { bodyLimitFor } from "../studioRequest";
import { expectedQuadrants, INTAKE_FORMS, makeAudioOnlyMp4, makeClip, makeJpegWithOrientation, makeTransparentPng, quadrantColors, makeIntakeForm } from "../testSupport/assetFixtures";
import { forAll, pick, randFloat, randInt } from "../testSupport/propertyTest";
import { ASSET_UPLOAD_BODY_LIMIT_BYTES, ASSET_LIMITS, AssetRefusal, type AssetLimits } from "./limits";
import { evenRound, imageMasterSize, masterSize, planVideoMaster } from "./master";
import { soundFilter } from "./sound";
import { addAsset, listAssets, packageAssetBytes, retireAsset } from "./store";
import { assetFiles, assetIdFor, assetRecordSchema, type AssetRecord } from "./schema";
import { receiveAssetUpload } from "./upload";
import { jpegOrientation } from "./exif";

let work: string;
let media: string;
let packageCount = 0;

before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-assets-test-"));
  media = path.join(work, "media");
  fs.mkdirSync(media);
});

after(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

// Makes a fresh empty film package directory.
function freshPackage(): string {
  const pkg = path.join(work, `pkg-${(packageCount += 1)}`);
  fs.mkdirSync(pkg, { recursive: true });
  return pkg;
}

// The sha256 of a file's bytes.
function sha256(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// Every file path under a folder, relative to it, sorted.
function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(dir, full));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out.sort();
}

// Adds a file and returns its record and the folder holding its files.
async function intake(pkg: string, file: string): Promise<{ record: AssetRecord; folder: string }> {
  const { record, created } = await addAsset(pkg, file);
  assert.equal(created, true, `${path.basename(file)} should be new`);
  return { record, folder: path.join(pkg, assetFiles(record.id, record.extension, record.kind).folder) };
}

// Awaits a refusal and returns it, failing when the call succeeds or throws something else.
async function refusal(promise: Promise<unknown>): Promise<AssetRefusal> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof AssetRefusal, `expected an AssetRefusal, got ${error instanceof Error ? error.stack : String(error)}`);
    return error;
  }
  throw new Error("expected a refusal, but the call succeeded");
}

/**
 * The rules the native footage loader enforces at load (native/aideos-render/src/footage.rs `Footage::open`) and the intake's own,
 * read with an independent probe of the master and checked against the original.
 */
function assertMasterContract(folder: string, record: AssetRecord, expected: { width: number; height: number; frames?: number }): void {
  const master = path.join(folder, "master.mp4");
  const facts = probeMedia(master);
  assert.ok(facts.video, "the master has a video stream");
  assert.equal(facts.videoStreamCount, 1, "exactly one video stream");
  assert.equal(facts.audio.length, 0, "no sound track in the master");
  assert.equal(facts.video.pixFmt, "yuv420p", "8-bit 4:2:0");
  assert.equal(facts.video.bitDepth, 8);
  assert.deepEqual([facts.video.width, facts.video.height], [expected.width, expected.height]);
  assert.equal(facts.video.width % 2 + (facts.video.height % 2), 0, "even size");
  assert.ok(Math.max(facts.video.width, facts.video.height) <= 1920, "long edge at most 1920");
  assert.equal(facts.video.sar[0], facts.video.sar[1], "square pixels");
  assert.equal(facts.video.rotation, 0, "no rotation flag");
  assert.equal(facts.video.hdr, false, "SDR");
  assert.deepEqual([facts.video.colorSpace, facts.video.colorPrimaries, facts.video.colorTransfer, facts.video.colorRange], ["bt709", "bt709", "bt709", "tv"]);
  const times = probeFrameTimes(master);
  assert.equal(times.pts[0], 0, "the first frame is at time 0");
  assert.equal(times.sound, false);
  if (expected.frames !== undefined) assert.equal(times.pts.length, expected.frames, "every source frame is kept");
  assert.equal(record.master.sha256, sha256(master), "the record pins the master bytes");
  assert.equal(record.master.frames, times.pts.length);
  assert.deepEqual([record.master.width, record.master.height], [expected.width, expected.height]);
}

// The record, the original and the small pictures of a video asset: what every video intake must leave behind.
function assertAssetFolder(folder: string, record: AssetRecord, source: string, hasSound: boolean): void {
  assert.deepEqual(assetRecordSchema.parse(JSON.parse(fs.readFileSync(path.join(folder, "asset.json"), "utf8"))), record, "asset.json is the returned record");
  assert.equal(record.id, assetIdFor(sha256(source)), "the id is a- and the first 12 hex digits of the original's sha256");
  assert.equal(sha256(path.join(folder, `original.${record.extension}`)), sha256(source), "the original is stored byte for byte");
  assert.equal(record.sha256, sha256(source));
  assert.equal(record.retired, false);
  assert.deepEqual([record.cuts, record.segments, record.tags], [[], [], []], "the tag slots are empty at intake");
  assert.deepEqual(record.rights, { class: "unknown" });
  const names = tree(folder);
  for (const required of ["asset.json", "master.mp4", "poster.jpg", "sheet.jpg", "proxy.mp4"]) assert.ok(names.includes(required), `${required} exists`);
  assert.equal(names.includes("sound.wav"), hasSound, "sound.wav exists exactly when the original has sound");
  assert.equal(record.audio.present, hasSound);
  for (const picture of ["poster.jpg", "sheet.jpg"]) {
    const facts = probeMedia(path.join(folder, picture));
    assert.ok(facts.video && facts.video.width > 0, `${picture} decodes`);
  }
  const proxy = probeMedia(path.join(folder, "proxy.mp4")).video;
  assert.ok(proxy && Math.min(proxy.width, proxy.height) <= 540, "the proxy's short side is at most 540");
}

// Captain's decision, user-assets slice 1: the master is what the native footage loader draws. The source forms are INTAKE_FORMS (shared with the loader journey); these are the extra checks of each.
const EXTRA_CHECKS: Record<string, (record: AssetRecord, source: string) => void> = {
  "an HDR (PQ, BT.2020, 10-bit) clip": (r) => assert.equal(r.source.hdr, true),
  "an HLG clip": (r) => assert.equal(r.source.hdr, true),
  "a variable frame rate clip": (r) => assert.equal(r.source.variableFrameRate, true),
  "a clip with a sound track": (r) => assert.ok(r.audio.lufs !== null && r.audio.lufs < -5 && r.audio.lufs > -60, "its loudness is measured"),
};

for (const form of INTAKE_FORMS) {
  test(`intake of ${form.name} makes a master the native footage loader draws and keeps the original`, async () => {
    const source = makeIntakeForm(media, form);
    // ffmpeg builds differ in which interlaced order they report (tt locally, tb on CI); the intake treats all four as interlaced.
    if (form.spec.interlaced) assert.match(probeMedia(source).video?.fieldOrder ?? "", /^(tt|bb|tb|bt)$/, "the fixture really is interlaced");
    const sourceFrames = probeFrameTimes(source).pts.length;
    const before = probeMedia(source);
    const pkg = freshPackage();
    const { record, folder } = await intake(pkg, source);
    assertMasterContract(folder, record, { width: form.expected[0], height: form.expected[1], frames: sourceFrames });
    assertAssetFolder(folder, record, source, Boolean(form.spec.sound));
    assert.equal(record.kind, "video");
    assert.equal(record.source.rotation, form.rotate ?? 0);
    assert.equal(record.source.hdr, before.video?.hdr);
    if (form.rotate) assert.deepEqual(quadrantColors(path.join(folder, "master.mp4")), expectedQuadrants(form.rotate), "the rotation is baked in the right way up");
    if (form.spec.quadrants && !form.rotate) assert.deepEqual(quadrantColors(path.join(folder, "master.mp4")), expectedQuadrants(0));
    EXTRA_CHECKS[form.name]?.(record, source);
  });
}

test("intake of a late-start clip moves its first frame to time 0 and keeps the gaps between frames", async () => {
  const source = makeClip(media, "late", { size: [160, 90], startSec: 1.5 });
  const sourceTimes = probeFrameTimes(source);
  assert.ok(sourceTimes.pts[0] > 0, "the fixture really starts late");
  const { folder } = await intake(freshPackage(), source);
  const master = frameTiming(probeFrameTimes(path.join(folder, "master.mp4")));
  const original = frameTiming(sourceTimes);
  assert.equal(master.firstSec, 0);
  assert.ok(Math.abs(master.lastSec - (original.lastSec - original.firstSec)) < 0.05, "the clip keeps its length");
});

test("the sound of a clip is split to a 48 kHz sound.wav and the master stays silent", async () => {
  const source = makeClip(media, "voiced", { size: [160, 90], sound: true });
  const { folder, record } = await intake(freshPackage(), source);
  const sound = probeMedia(path.join(folder, "sound.wav"));
  assert.equal(sound.audio[0].sampleRate, 48000);
  assert.equal(sound.audio[0].codec, "pcm_s16le");
  assert.equal(sound.video, null);
  assert.equal(record.audio.channels, sound.audio[0].channels);
  assert.equal(record.audio.speech, null, "whether it is speech is the tagging pass's to say");
});

// Captain's decision, user-assets slice 1: images go to a PNG master (the picture layer reads it like an exhibit).
test("a transparent PNG keeps its alpha and an EXIF-turned JPEG becomes upright, both as PNG masters the picture layer decodes", async () => {
  const { decodePng, readPngHeader } = await import("../pictures/png");
  const pkg = freshPackage();
  const png = await intake(pkg, makeTransparentPng(media, "glass"));
  const header = readPngHeader(fs.readFileSync(path.join(png.folder, "master.png")));
  assert.equal(header.colorType, 6, "RGBA");
  assert.ok(Math.abs(decodePng(fs.readFileSync(path.join(png.folder, "master.png"))).rgba[3] - 128) <= 1, "alpha survives (half transparent)");
  assert.deepEqual([png.record.kind, png.record.master.frames, png.record.master.fps], ["image", 1, 0]);
  assert.deepEqual(tree(png.folder), ["asset.json", "master.png", "original.png", "poster.jpg", "sheet.jpg"], "an image has no sound or proxy");

  for (const orientation of [1, 3, 6, 8]) {
    const jpeg = makeJpegWithOrientation(media, `phone-${orientation}`, orientation);
    assert.equal(jpegOrientation(fs.readFileSync(jpeg)), orientation);
    const { folder, record } = await intake(pkg, jpeg);
    const turned = orientation === 6 || orientation === 8;
    assert.deepEqual([record.master.width, record.master.height], turned ? [64, 96] : [96, 64], `orientation ${orientation} size`);
    assert.equal(sha256(path.join(folder, "original.jpg")), sha256(jpeg), "the original JPEG keeps its EXIF tag untouched");
    const expectedTurn: Record<number, 0 | 90 | 180 | 270> = { 1: 0, 3: 180, 6: 90, 8: 270 };
    assert.deepEqual(quadrantColors(path.join(folder, "master.png")), expectedQuadrants(expectedTurn[orientation]), `orientation ${orientation} upright`);
  }
});

// Captain's decision, user-assets slice 1: assetId is a- plus the first 12 hex of the sha256, so a repeat add is an idempotent no-op.
test("adding the same bytes again changes nothing, even under another name, and a retired asset stays retired", async () => {
  const source = makeClip(media, "twice", { size: [160, 90], sound: true });
  const pkg = freshPackage();
  const first = await addAsset(pkg, source, { addedBy: "cli" });
  const snapshot = tree(path.join(pkg, "assets"));
  const bytes = packageAssetBytes(pkg);
  const modified = fs.statSync(path.join(pkg, "assets", first.record.id, "master.mp4")).mtimeMs;
  const again = await addAsset(pkg, source, { addedBy: "studio" });
  assert.equal(again.created, false);
  assert.deepEqual(again.record, first.record, "the stored record is returned unchanged");
  const renamed = path.join(media, "twice-renamed.mp4");
  fs.copyFileSync(source, renamed);
  const other = await addAsset(pkg, renamed, { originalName: "holiday.mp4" });
  assert.equal(other.created, false);
  assert.equal(other.record.id, first.record.id);
  assert.equal(other.record.originalName, "twice.mp4", "the first name stays");
  assert.deepEqual(tree(path.join(pkg, "assets")), snapshot, "no file was added, removed or left staged");
  assert.equal(packageAssetBytes(pkg), bytes);
  assert.equal(fs.statSync(path.join(pkg, "assets", first.record.id, "master.mp4")).mtimeMs, modified, "no file was rewritten");
  retireAsset(pkg, first.record.id);
  assert.equal((await addAsset(pkg, source)).record.retired, true, "an add of a retired asset does not bring it back");
});

// Captain's decision, user-assets slice 1: never delete user data; retire sets retired: true in the record.
test("retiring an asset only sets retired in its record: every file stays, and it leaves the default list", async () => {
  const pkg = freshPackage();
  const { record } = await intake(pkg, makeClip(media, "to-retire", { size: [160, 90], sound: true }));
  const keep = await intake(pkg, makeClip(media, "to-keep", { size: [96, 64] }));
  const filesBefore = tree(path.join(pkg, "assets"));
  const retired = retireAsset(pkg, record.id, () => new Date("2026-12-06T10:00:00.000Z"));
  assert.equal(retired.retired, true);
  assert.equal(retired.retiredAt, "2026-12-06T10:00:00.000Z");
  assert.deepEqual({ ...retired, retired: false, retiredAt: undefined }, { ...record, retiredAt: undefined }, "nothing else in the record changed");
  assert.deepEqual(tree(path.join(pkg, "assets")), filesBefore, "no file was deleted or added");
  assert.deepEqual(listAssets(pkg).assets.map((a) => a.id), [keep.record.id]);
  assert.deepEqual(listAssets(pkg, { includeRetired: true }).assets.map((a) => a.id).sort(), [record.id, keep.record.id].sort());
  assert.deepEqual(retireAsset(pkg, record.id), retired, "retiring twice changes nothing");
  assert.equal((await refusal(Promise.resolve().then(() => retireAsset(pkg, "a-000000000000")))).code, "unknown-asset");
});

// Captain's decision, user-assets slice 1: every refusal reason, and a refusal leaves nothing behind.
test("every refusal names its reason and leaves the package and the source untouched", async () => {
  const good = makeClip(media, "refusal-base", { size: [160, 90], seconds: 2 });
  const goodBytes = fs.readFileSync(good);
  const pkg = freshPackage();
  const limits = (patch: Partial<AssetLimits>): AssetLimits => ({ ...ASSET_LIMITS, ...patch });
  // Fixed bytes for each way a file can be broken. Random bytes now and then looked like a lyrics file to ffprobe, which is another refusal text.
  const garbage = path.join(media, "garbage.mp4");
  fs.writeFileSync(garbage, Buffer.alloc(2048, Buffer.from([0, 1, 2, 3])));
  const cutShort = path.join(media, "cut-short.mp4");
  fs.writeFileSync(cutShort, goodBytes.subarray(0, 1024));
  const lyrics = path.join(media, "lyrics.mp4");
  fs.writeFileSync(lyrics, "[00:01.00]first line\n[00:02.00]second line\n");
  const empty = path.join(media, "empty.mp4");
  fs.writeFileSync(empty, "");
  const note = path.join(media, "notes.txt");
  fs.writeFileSync(note, "hello");
  const gif = path.join(media, "anim.gif");
  fs.writeFileSync(gif, "GIF89a");
  const pngAsMp4 = path.join(media, "image-as-video.mp4");
  fs.copyFileSync(makeTransparentPng(media, "labelled"), pngAsMp4);
  const mp4AsPng = path.join(media, "video-as-image.png");
  fs.copyFileSync(good, mp4AsPng);
  const hdr = makeClip(media, "refusal-hdr", { size: [160, 90], pixFmt: "yuv420p10le", tags: { colorspace: "bt2020nc", primaries: "bt2020", trc: "smpte2084" } });
  const cases: Array<[string, () => Promise<unknown>, RegExp]> = [
    ["missing", () => addAsset(pkg, path.join(media, "no-such-file.mp4")), /no file at/],
    ["not-a-file", () => addAsset(pkg, media), /not a regular file/],
    ["empty", () => addAsset(pkg, empty), /is empty/],
    ["too-large", () => addAsset(pkg, good, { limits: limits({ maxFileBytes: goodBytes.length - 1 }) }), /limit is .* per file/],
    ["too-long", () => addAsset(pkg, good, { limits: limits({ maxVideoSeconds: 1 }) }), /2 seconds long; the limit is/],
    ["package-full", () => addAsset(pkg, good, { limits: limits({ maxPackageBytes: goodBytes.length - 1 }) }), /per film/],
    ["disk-full", () => addAsset(pkg, good, { freeBytes: () => 1024 }), /not enough free disk/],
    ["unsupported-type", () => addAsset(pkg, note), /not a video or image intake accepts/],
    ["unsupported-type", () => addAsset(pkg, gif), /not a video or image intake accepts/],
    ["unsupported-type", () => addAsset(pkg, pngAsMp4), /reads it as a still image/],
    ["unsupported-type", () => addAsset(pkg, mp4AsPng), /reads it as a video container/],
    ["undecodable", () => addAsset(pkg, garbage), /garbage\.mp4/],
    ["undecodable", () => addAsset(pkg, cutShort), /cut-short\.mp4/],
    ["undecodable", () => addAsset(pkg, lyrics), /lyrics\.mp4/],
    ["audio-only", () => addAsset(pkg, makeAudioOnlyMp4(media, "song")), /audio-only files are not supported/],
    ["no-zscale", () => addAsset(pkg, hdr, { host: { zscale: false } }), /no zscale filter/],
    ["bad-package", () => addAsset(path.join(work, "no-such-package"), good), /does not exist/],
  ];
  for (const [code, run, message] of cases) {
    const refused = await refusal(run());
    assert.equal(refused.code, code, refused.message);
    assert.match(refused.message, message);
    if (code === "undecodable") assert.ok(!refused.message.includes(media) && !refused.message.includes("@ 0x"), `a user can read it: ${refused.message}`);
  }
  assert.deepEqual(tree(path.join(pkg, "assets")), [], "no asset folder and no staging folder is left");
  assert.deepEqual(fs.readFileSync(good), goodBytes, "the source file is untouched");
  const odd = path.join(pkg, "assets", assetIdFor(sha256(good)));
  fs.mkdirSync(odd, { recursive: true });
  fs.writeFileSync(path.join(odd, "mystery.txt"), "owner's file");
  assert.equal((await refusal(addAsset(pkg, good))).code, "conflict", "a folder with no record is never overwritten");
  assert.equal(fs.readFileSync(path.join(odd, "mystery.txt"), "utf8"), "owner's file");
});

test("a master that breaks a loader rule is refused with the rule named and nothing is published", async () => {
  const pkg = freshPackage();
  const source = makeClip(media, "plain-for-verify", { size: [160, 90] });
  const { verifyVideoMaster } = await import("./master");
  const sound = makeClip(media, "has-sound-for-verify", { size: [160, 90], sound: true });
  assert.throws(() => verifyVideoMaster(sound, { width: 160, height: 90 }, 1920), (error: unknown) => error instanceof AssetRefusal && error.code === "master-invalid" && /sound track/.test(error.message));
  assert.throws(() => verifyVideoMaster(source, { width: 160, height: 90 }, 1920), (error: unknown) => error instanceof AssetRefusal && /bt709|colour/.test(error.message), "an untagged clip is not a master");
  assert.deepEqual(tree(path.join(pkg, "assets")), []);
});

test("the pure plan: sizes are even, never enlarged, within the long edge and keep the picture's shape", () => {
  forAll(
    "masterSize",
    (rand) => ({
      width: randInt(rand, 2, 6000),
      height: randInt(rand, 2, 6000),
      sar: pick(rand, [[1, 1], [4, 3], [3, 4], [16, 9], [9, 16], [10, 11], [2, 1]] as Array<[number, number]>),
      rotation: pick(rand, [0, 90, 180, 270] as const),
      edge: pick(rand, [1920, 1280, 4096]),
    }),
    ({ width, height, sar, rotation, edge }) => {
      const size = masterSize({ width, height, sar, rotation }, edge);
      assert.equal(size.width % 2, 0);
      assert.equal(size.height % 2, 0);
      assert.ok(Math.max(size.width, size.height) <= edge, "within the long edge");
      assert.ok(size.width >= 2 && size.height >= 2);
      const turned = rotation === 90 || rotation === 270;
      const aspect = (turned ? height / width : width / height) * (turned ? sar[1] / sar[0] : sar[0] / sar[1]);
      assert.ok(Math.abs(size.width / size.height / aspect - 1) < 0.1 || Math.min(size.width, size.height) <= 4, `shape kept: ${size.width}x${size.height} for aspect ${aspect}`);
    },
    { cases: 300 },
  );
  forAll(
    "evenRound",
    (rand) => randFloat(rand, 0, 5000),
    (value) => {
      const rounded = evenRound(value);
      assert.equal(rounded % 2, 0);
      assert.ok(rounded >= 2 && Math.abs(rounded - value) <= Math.max(1.0001, 2 - value));
    },
  );
  forAll(
    "imageMasterSize",
    (rand) => ({ width: randInt(rand, 1, 9000), height: randInt(rand, 1, 9000), orientation: randInt(rand, 1, 8) }),
    ({ width, height, orientation }) => {
      const size = imageMasterSize(width, height, orientation, 4096);
      assert.ok(size.width >= 1 && size.height >= 1 && Math.max(size.width, size.height) <= 4096);
      assert.ok(size.width <= Math.max(width, height) && size.height <= Math.max(width, height), "never enlarged");
    },
  );
  assert.deepEqual(masterSize({ width: 3840, height: 2160, sar: [1, 1], rotation: 0 }, 1920), { width: 1920, height: 1080, turnedWidth: 3840, turnedHeight: 2160, squareWidth: 3840, squareHeight: 2160 });
  assert.equal(soundFilter(0.5, 0), "adelay=500:all=1,aresample=48000", "late sound is delayed to line up with the picture");
  assert.equal(soundFilter(0, 0.25), "atrim=start=0.250000,asetpts=PTS-STARTPTS,aresample=48000", "early sound is cut to line up with the picture");
  assert.equal(soundFilter(0.0004, 0), "aresample=48000");
  assert.equal(assetIdFor("ab".repeat(32)), "a-abababababab");
  assert.throws(() => assetIdFor("xyz"));
});

test("planning refuses a rotation that is not a quarter turn", () => {
  const stream = probeMedia(makeClip(media, "plan-source", { size: [160, 90] })).video!;
  assert.throws(() => planVideoMaster({ ...stream, rotation: null }, ASSET_LIMITS, { zscale: true }), (error: unknown) => error instanceof AssetRefusal && error.code === "bad-rotation");
  assert.throws(() => planVideoMaster({ ...stream, fieldOrder: "tt", rotation: 90 }, ASSET_LIMITS, { zscale: true }), (error: unknown) => error instanceof AssetRefusal && /interlaced and rotated/.test(error.message));
  assert.match(planVideoMaster({ ...stream, fieldOrder: "tt" }, ASSET_LIMITS, { zscale: true }).filter, /^yadif=/, "an interlaced clip is deinterlaced first");
  const plan = planVideoMaster({ ...stream, hdr: true, colorTransfer: "smpte2084", colorSpace: "bt2020nc", colorPrimaries: "bt2020" }, ASSET_LIMITS, { zscale: true });
  assert.equal(plan.color, "tonemap");
  assert.match(plan.filter, /tonemap=tonemap=hable/);
});

// Captain's decision, user-assets slice 1: a streamed studio upload replaces the base64 route for assets, with the same limits.
test("a streamed upload becomes an asset byte for byte, in chunks, with no staging left behind", async () => {
  const source = makeClip(media, "uploaded", { size: [160, 90], sound: true });
  const bytes = fs.readFileSync(source);
  const pkg = freshPackage();
  const chunks = Readable.from((function* () {
    for (let at = 0; at < bytes.length; at += 4096) yield bytes.subarray(at, at + 4096);
  })());
  const result = await receiveAssetUpload(chunks, { pkg, filename: "My Holiday.MP4", declaredBytes: bytes.length });
  assert.equal(result.created, true);
  assert.equal(result.record.addedBy, "studio");
  assert.equal(result.record.originalName, "My Holiday.MP4");
  assert.equal(sha256(path.join(pkg, "assets", result.record.id, "original.mp4")), sha256(source));
  assert.deepEqual(tree(path.join(pkg, "assets")).filter((f) => f.startsWith(".")), [], "no staging file is left");
  const again = await receiveAssetUpload(Readable.from([bytes]), { pkg, filename: "again.mp4" });
  assert.equal(again.created, false, "the same upload twice is one asset");
  assert.deepEqual(fs.readdirSync(path.join(pkg, "assets")).filter((f) => f.startsWith(".")), [], "no staging folder is left");
});

test("a streamed upload is refused before its bytes are read when the name or the announced size is wrong, and while streaming when it passes the limit", async () => {
  const pkg = freshPackage();
  let pulled = 0;
  const watched = (): AsyncIterable<Buffer> =>
    (async function* () {
      pulled += 1;
      yield Buffer.alloc(10);
    })();
  assert.equal((await refusal(receiveAssetUpload(watched(), { pkg, filename: "notes.txt" }))).code, "unsupported-type");
  assert.equal((await refusal(receiveAssetUpload(watched(), { pkg, filename: "big.mp4", declaredBytes: ASSET_LIMITS.maxFileBytes + 1 }))).code, "too-large");
  assert.equal((await refusal(receiveAssetUpload(watched(), { pkg, filename: "x.mp4", declaredBytes: 10, freeBytes: () => 0 }))).code, "disk-full");
  assert.equal(pulled, 0, "the body was never read");
  const endless = (async function* () {
    for (;;) yield Buffer.alloc(1024);
  })();
  const refused = await refusal(receiveAssetUpload(endless, { pkg, filename: "endless.mp4", limits: { ...ASSET_LIMITS, maxFileBytes: 64 * 1024 } }));
  assert.equal(refused.code, "too-large");
  assert.equal((await refusal(receiveAssetUpload(Readable.from([]), { pkg, filename: "nothing.mp4" }))).code, "empty");
  assert.deepEqual(tree(path.join(pkg, "assets")), [], "every temporary file is gone");
  assert.equal(bodyLimitFor("/api/assets/upload?film=demo"), ASSET_UPLOAD_BODY_LIMIT_BYTES);
  assert.ok(ASSET_UPLOAD_BODY_LIMIT_BYTES >= ASSET_LIMITS.maxFileBytes, "a file at the limit is not refused by the body cap");
});

// Captain's decision, user-assets slice 1: /api/media/upload must refuse or version a same-named file, never overwrite it.
test("the timeline media upload never overwrites: the same bytes reuse the file, different bytes under a taken name get a versioned name", () => {
  const dir = path.join(work, "public-media");
  const first = Buffer.from("first version of the clip");
  const second = Buffer.from("a different clip with the same name");
  assert.deepEqual(storeUploadedMedia(dir, "clip.mp4", first), { name: "clip.mp4", written: true, versioned: false });
  assert.deepEqual(storeUploadedMedia(dir, "clip.mp4", first), { name: "clip.mp4", written: false, versioned: false }, "an identical repeat is a no-op");
  const versioned = storeUploadedMedia(dir, "clip.mp4", second);
  assert.equal(versioned.versioned, true);
  assert.equal(versioned.name, versionedName("clip.mp4", crypto.createHash("sha256").update(second).digest("hex")));
  assert.match(versioned.name, /^clip-[0-9a-f]{8}\.mp4$/);
  assert.deepEqual(fs.readFileSync(path.join(dir, "clip.mp4")), first, "the first file is intact");
  assert.deepEqual(fs.readFileSync(path.join(dir, versioned.name)), second);
  assert.deepEqual(storeUploadedMedia(dir, "clip.mp4", second), { name: versioned.name, written: false, versioned: true }, "the versioned repeat is a no-op too");
  assert.deepEqual(fs.readdirSync(dir).sort(), ["clip.mp4", versioned.name].sort());
});
