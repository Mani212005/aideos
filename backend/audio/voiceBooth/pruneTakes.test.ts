/**
 * File Description: Exhaustive safety tests for post-export Voice Booth take cleanup, per-shape take numbering/listing, and export lifecycle hooks.
 * Inputs and outputs: Invented temporary film packages and synthetic WAV bytes -> assertions covering every safety invariant in 9-takes.md.
 * Used by: `bun test backend/audio/voiceBooth/pruneTakes.test.ts` and `npm test`.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createExportJobs } from "../../exportJobs";
import type { Renderer } from "../../renderJob";
import { encodeWav } from "../../pcm";
import { sha256File } from "../../sha256";
import { loadFixtureFilm } from "../../testSupport/fixtureFilms";
import { pruneUnusedTakesAfterExport } from "./pruneTakes";
import { recordedTakes, shapeTakes } from "./recordedTakes";

function withTempPkg(fn: (pkgDir: string, parentDir: string) => void | Promise<void>): Promise<void> {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-prune-takes-"));
  const pkgDir = path.join(parent, "invented-film");
  fs.mkdirSync(path.join(pkgDir, "voice-booth", "takes"), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "film.json"), JSON.stringify({ id: "invented-film", title: "Invented Film" }));
  return Promise.resolve()
    .then(() => fn(pkgDir, parent))
    .finally(() => fs.rmSync(parent, { recursive: true, force: true }));
}

function makeWav(freqHz: number, sec = 0.25): Buffer {
  const sr = 48000;
  const n = Math.round(sr * sec);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = 0.2 * Math.sin((2 * Math.PI * freqHz * i) / sr);
  return encodeWav(samples, sr);
}

interface FixtureTakeOpts {
  takeId: string;
  takeKind?: "long" | "short";
  takeNumber?: number;
  createdAt: string;
  cleanableAfterExport?: boolean;
  withMaster?: boolean;
  freqHz?: number;
  source?: string;
}

function writeFixtureTake(pkgDir: string, opts: FixtureTakeOpts): { dir: string; raw: string; upload: string; master: string } {
  const takeKind = opts.takeKind ?? (opts.takeId.startsWith("short-") ? "short" : "long");
  const dir = path.join(pkgDir, "voice-booth", "takes", opts.takeId);
  fs.mkdirSync(dir, { recursive: true });
  const rawBuf = makeWav(opts.freqHz ?? 240);
  const raw = path.join(dir, "raw.wav");
  const upload = path.join(dir, "upload.wav");
  const master = path.join(dir, "master.wav");
  fs.writeFileSync(raw, rawBuf);
  fs.writeFileSync(upload, rawBuf);
  if (opts.withMaster) {
    fs.writeFileSync(master, makeWav((opts.freqHz ?? 240) + 40));
  }
  const meta: Record<string, unknown> = {
    takeId: opts.takeId,
    takeKind,
    filmId: "invented-film",
    source: opts.source ?? "recording",
    state: opts.withMaster ? "processed" : "raw",
    createdAt: opts.createdAt,
    rawDurationSec: 0.25,
  };
  if (opts.takeNumber !== undefined) meta.takeNumber = opts.takeNumber;
  if (opts.cleanableAfterExport) meta.cleanableAfterExport = true;
  fs.writeFileSync(path.join(dir, "take.json"), JSON.stringify(meta, null, 2));
  return { dir, raw, upload, master };
}

function recordAttach(pkgDir: string, takeId: string, takeKind: "long" | "short", at: string): void {
  const destDir = takeKind === "short" ? path.join(pkgDir, "reel") : pkgDir;
  fs.mkdirSync(destDir, { recursive: true });
  const master = path.join(pkgDir, "voice-booth", "takes", takeId, "master.wav");
  fs.copyFileSync(master, path.join(destDir, "voiceover.wav"));
  const logPath = path.join(pkgDir, "voice-booth", "attach-log.jsonl");
  fs.appendFileSync(logPath, `${JSON.stringify({ at, filmId: "invented-film", takeId, takeKind, attachedPath: takeKind === "short" ? "reel/voiceover.wav" : "voiceover.wav" })}\n`);
}

describe("pruneUnusedTakesAfterExport safety invariants", () => {
  it("removes only marked unused takes of the exported shape and keeps the chosen take (raw, upload, master) whole", async () => {
    await withTempPkg((pkgDir) => {
      const t1 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100001Z-aaa001", takeNumber: 1, createdAt: "2027-01-02T10:00:01.000Z", cleanableAfterExport: true, freqHz: 210 });
      const t2 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", takeNumber: 2, createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true, withMaster: true, freqHz: 250 });
      const t3 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100003Z-aaa003", takeNumber: 3, createdAt: "2027-01-02T10:00:03.000Z", cleanableAfterExport: true, freqHz: 290 });
      const s1 = writeFixtureTake(pkgDir, { takeId: "short-20270102T100004Z-bbb001", takeKind: "short", takeNumber: 1, createdAt: "2027-01-02T10:00:04.000Z", cleanableAfterExport: true, freqHz: 330 });

      recordAttach(pkgDir, "long-20270102T100002Z-aaa002", "long", "2027-01-02T10:00:10.000Z");

      const rawBefore = fs.readFileSync(t2.raw);
      const uploadBefore = fs.readFileSync(t2.upload);
      const masterBefore = fs.readFileSync(t2.master);

      const res = pruneUnusedTakesAfterExport(pkgDir, "long");
      assert.equal(res.skippedReason, undefined);
      assert.deepEqual(res.removed.sort(), ["long-20270102T100001Z-aaa001", "long-20270102T100003Z-aaa003"]);
      assert.equal(fs.existsSync(t1.dir), false);
      assert.equal(fs.existsSync(t3.dir), false);
      assert.equal(fs.existsSync(t2.dir), true);
      assert.deepEqual(fs.readFileSync(t2.raw), rawBefore);
      assert.deepEqual(fs.readFileSync(t2.upload), uploadBefore);
      assert.deepEqual(fs.readFileSync(t2.master), masterBefore);
      // Exporting Full film never removes Short takes.
      assert.equal(fs.existsSync(s1.dir), true);
    });
  });

  it("never removes takes from before this change (no cleanableAfterExport marker)", async () => {
    await withTempPkg((pkgDir) => {
      const legacy = writeFixtureTake(pkgDir, { takeId: "long-20270102T100001Z-aaa001", createdAt: "2027-01-02T10:00:01.000Z", cleanableAfterExport: false });
      const marked = writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true });
      writeFixtureTake(pkgDir, { takeId: "long-20270102T100003Z-aaa003", createdAt: "2027-01-02T10:00:03.000Z", cleanableAfterExport: true, withMaster: true });
      recordAttach(pkgDir, "long-20270102T100003Z-aaa003", "long", "2027-01-02T10:00:10.000Z");

      const res = pruneUnusedTakesAfterExport(pkgDir, "long");
      assert.deepEqual(res.removed, ["long-20270102T100002Z-aaa002"]);
      assert.equal(fs.existsSync(legacy.dir), true, "legacy take without marker must stay forever");
      assert.equal(fs.existsSync(marked.dir), false);
    });
  });

  it("never removes a take still used by any line in own-voice.json (usedTakes)", async () => {
    await withTempPkg((pkgDir) => {
      const t1 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100001Z-aaa001", createdAt: "2027-01-02T10:00:01.000Z", cleanableAfterExport: true, withMaster: true, freqHz: 200 });
      const t2 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true, withMaster: true, freqHz: 240 });
      const t3 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100003Z-aaa003", createdAt: "2027-01-02T10:00:03.000Z", cleanableAfterExport: true, freqHz: 280 });
      fs.writeFileSync(
        path.join(pkgDir, "voice-booth", "own-voice.json"),
        JSON.stringify({ lines: [{ text: "Line one.", takeId: "long-20270102T100001Z-aaa001" }, { text: "Line two.", takeId: "long-20270102T100002Z-aaa002" }] }),
      );
      recordAttach(pkgDir, "long-20270102T100002Z-aaa002", "long", "2027-01-02T10:00:10.000Z");

      const res = pruneUnusedTakesAfterExport(pkgDir, "long");
      assert.deepEqual(res.removed, ["long-20270102T100003Z-aaa003"]);
      assert.equal(fs.existsSync(t1.dir), true, "take referenced by own-voice.json must stay");
      assert.equal(fs.existsSync(t2.dir), true);
      assert.equal(fs.existsSync(t3.dir), false);
    });
  });

  it("never removes a take needed to restore a saved version (via own-voice.json or voiceover sha256)", async () => {
    await withTempPkg((pkgDir) => {
      const t1 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100001Z-aaa001", createdAt: "2027-01-02T10:00:01.000Z", cleanableAfterExport: true, withMaster: true, freqHz: 200 });
      const t2 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true, withMaster: true, freqHz: 240 });
      const t3 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100003Z-aaa003", createdAt: "2027-01-02T10:00:03.000Z", cleanableAfterExport: true, withMaster: true, freqHz: 280 });
      const t4 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100004Z-aaa004", createdAt: "2027-01-02T10:00:04.000Z", cleanableAfterExport: true, freqHz: 320 });
      recordAttach(pkgDir, "long-20270102T100003Z-aaa003", "long", "2027-01-02T10:00:10.000Z");

      // Saved version v1 references t1 via stored own-voice.json and t2 via stored voiceover.wav sha256.
      const vDir = path.join(pkgDir, "versions", "v-20270102T100005Z-abcdef");
      fs.mkdirSync(path.join(vDir, "files", "voice-booth"), { recursive: true });
      fs.writeFileSync(path.join(vDir, "files", "voice-booth", "own-voice.json"), JSON.stringify({ lines: [{ text: "Old line", takeId: "long-20270102T100001Z-aaa001" }] }));
      fs.writeFileSync(
        path.join(vDir, "meta.json"),
        JSON.stringify({
          files: [
            { rel: "voice-booth/own-voice.json", storage: "clone", sha256: sha256File(path.join(vDir, "files", "voice-booth", "own-voice.json")) },
            { rel: "voiceover.wav", storage: "blob", sha256: sha256File(t2.master) },
          ],
        }),
      );

      const res = pruneUnusedTakesAfterExport(pkgDir, "long");
      assert.deepEqual(res.removed, ["long-20270102T100004Z-aaa004"]);
      assert.equal(fs.existsSync(t1.dir), true, "take in saved version own-voice.json must stay");
      assert.equal(fs.existsSync(t2.dir), true, "take matching saved version voiceover.wav must stay");
      assert.equal(fs.existsSync(t3.dir), true);
      assert.equal(fs.existsSync(t4.dir), false);
    });
  });

  it("never removes a take recorded after the yes", async () => {
    await withTempPkg((pkgDir) => {
      const before = writeFixtureTake(pkgDir, { takeId: "long-20270102T100001Z-aaa001", createdAt: "2027-01-02T10:00:01.000Z", cleanableAfterExport: true });
      writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true, withMaster: true });
      recordAttach(pkgDir, "long-20270102T100002Z-aaa002", "long", "2027-01-02T10:00:10.000Z");
      const after = writeFixtureTake(pkgDir, { takeId: "long-20270102T100015Z-aaa003", createdAt: "2027-01-02T10:00:15.000Z", cleanableAfterExport: true });

      const res = pruneUnusedTakesAfterExport(pkgDir, "long");
      assert.deepEqual(res.removed, ["long-20270102T100001Z-aaa001"]);
      assert.equal(fs.existsSync(before.dir), false);
      assert.equal(fs.existsSync(after.dir), true, "take recorded after the yes must never be removed");
    });
  });

  it("removes nothing while recording, saving, polishing, or attaching is active", async () => {
    await withTempPkg((pkgDir) => {
      const t1 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100001Z-aaa001", createdAt: "2027-01-02T10:00:01.000Z", cleanableAfterExport: true });
      writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true, withMaster: true });
      recordAttach(pkgDir, "long-20270102T100002Z-aaa002", "long", "2027-01-02T10:00:10.000Z");

      for (const deps of [
        { isRecording: () => true },
        { isSaving: () => true },
        { isProcessing: () => true },
        { isAttaching: () => true },
      ]) {
        const res = pruneUnusedTakesAfterExport(pkgDir, "long", deps);
        assert.deepEqual(res.removed, []);
        assert.equal(res.skippedReason, "activity_in_progress");
        assert.equal(fs.existsSync(t1.dir), true);
      }
    });
  });

  it("fails closed and removes nothing when any file is corrupt or unclear", async () => {
    await withTempPkg((pkgDir) => {
      const t1 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100001Z-aaa001", createdAt: "2027-01-02T10:00:01.000Z", cleanableAfterExport: true });
      const t2 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true, withMaster: true });
      const t3 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100003Z-aaa003", createdAt: "2027-01-02T10:00:03.000Z", cleanableAfterExport: true });
      recordAttach(pkgDir, "long-20270102T100002Z-aaa002", "long", "2027-01-02T10:00:10.000Z");

      // Corrupt take.json on t3 -> removes nothing (not even t1).
      fs.writeFileSync(path.join(t3.dir, "take.json"), "{corrupt");
      const r1 = pruneUnusedTakesAfterExport(pkgDir, "long");
      assert.deepEqual(r1.removed, []);
      assert.match(r1.skippedReason ?? "", /^unreadable_take_json:/);
      assert.equal(fs.existsSync(t1.dir), true);

      // Restore t3, corrupt own-voice.json -> removes nothing.
      writeFixtureTake(pkgDir, { takeId: "long-20270102T100003Z-aaa003", createdAt: "2027-01-02T10:00:03.000Z", cleanableAfterExport: true });
      fs.writeFileSync(path.join(pkgDir, "voice-booth", "own-voice.json"), "{bad");
      const r2 = pruneUnusedTakesAfterExport(pkgDir, "long");
      assert.deepEqual(r2.removed, []);
      assert.equal(r2.skippedReason, "unreadable_own_voice");
      assert.equal(fs.existsSync(t1.dir), true);
      assert.equal(fs.existsSync(t2.dir), true);
    });
  });

  it("never follows symlinks inside voice-booth or voice-booth/takes", async () => {
    await withTempPkg((pkgDir, parentDir) => {
      const outside = path.join(parentDir, "outside-dir");
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(outside, "precious.txt"), "keep me");

      writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true, withMaster: true });
      recordAttach(pkgDir, "long-20270102T100002Z-aaa002", "long", "2027-01-02T10:00:10.000Z");

      // Symlinked take entry inside takes/ pointing outside must never be followed or deleted.
      fs.symlinkSync(outside, path.join(pkgDir, "voice-booth", "takes", "long-20270102T100001Z-aaa001"));
      const r1 = pruneUnusedTakesAfterExport(pkgDir, "long");
      assert.deepEqual(r1.removed, []);
      assert.equal(fs.existsSync(path.join(outside, "precious.txt")), true);

      // Symlinked takes directory itself aborts the whole pass.
      const realTakes = path.join(pkgDir, "voice-booth", "takes");
      const movedTakes = path.join(parentDir, "moved-takes");
      fs.renameSync(realTakes, movedTakes);
      fs.symlinkSync(movedTakes, realTakes);
      const r2 = pruneUnusedTakesAfterExport(pkgDir, "long");
      assert.deepEqual(r2.removed, []);
      assert.equal(r2.skippedReason, "symlink_takes_dir");
    });
  });

  it("exporting Short removes only Short unused takes and leaves Full film takes untouched", async () => {
    await withTempPkg((pkgDir) => {
      const l1 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100001Z-aaa001", createdAt: "2027-01-02T10:00:01.000Z", cleanableAfterExport: true });
      const l2 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true, withMaster: true });
      const s1 = writeFixtureTake(pkgDir, { takeId: "short-20270102T100003Z-bbb001", takeKind: "short", createdAt: "2027-01-02T10:00:03.000Z", cleanableAfterExport: true });
      const s2 = writeFixtureTake(pkgDir, { takeId: "short-20270102T100004Z-bbb002", takeKind: "short", createdAt: "2027-01-02T10:00:04.000Z", cleanableAfterExport: true, withMaster: true });
      recordAttach(pkgDir, "long-20270102T100002Z-aaa002", "long", "2027-01-02T10:00:10.000Z");
      recordAttach(pkgDir, "short-20270102T100004Z-bbb002", "short", "2027-01-02T10:00:11.000Z");

      const res = pruneUnusedTakesAfterExport(pkgDir, "short");
      assert.deepEqual(res.removed, ["short-20270102T100003Z-bbb001"]);
      assert.equal(fs.existsSync(s1.dir), false);
      assert.equal(fs.existsSync(s2.dir), true);
      assert.equal(fs.existsSync(l1.dir), true, "Full film unused take must stay when only Short was exported");
      assert.equal(fs.existsSync(l2.dir), true);
    });
  });

  it("leaves the film and chosen take whole if a crash happens mid-cleanup", async () => {
    await withTempPkg((pkgDir) => {
      writeFixtureTake(pkgDir, { takeId: "long-20270102T100001Z-aaa001", createdAt: "2027-01-02T10:00:01.000Z", cleanableAfterExport: true });
      const t2 = writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true, withMaster: true });
      writeFixtureTake(pkgDir, { takeId: "long-20270102T100003Z-aaa003", createdAt: "2027-01-02T10:00:03.000Z", cleanableAfterExport: true });
      recordAttach(pkgDir, "long-20270102T100002Z-aaa002", "long", "2027-01-02T10:00:10.000Z");

      const filmBefore = fs.readFileSync(path.join(pkgDir, "film.json"));
      const voiceBefore = fs.readFileSync(path.join(pkgDir, "voiceover.wav"));
      const rawBefore = fs.readFileSync(t2.raw);
      const masterBefore = fs.readFileSync(t2.master);

      let calls = 0;
      assert.throws(() => {
        pruneUnusedTakesAfterExport(pkgDir, "long", {
          removeDir: (dir) => {
            calls += 1;
            if (calls === 1) fs.rmSync(dir, { recursive: true, force: false });
            else throw new Error("Simulated crash mid-cleanup");
          },
        });
      }, /Simulated crash mid-cleanup/);

      assert.deepEqual(fs.readFileSync(path.join(pkgDir, "film.json")), filmBefore);
      assert.deepEqual(fs.readFileSync(path.join(pkgDir, "voiceover.wav")), voiceBefore);
      assert.deepEqual(fs.readFileSync(t2.raw), rawBefore);
      assert.deepEqual(fs.readFileSync(t2.master), masterBefore);
    });
  });

  it("shapeTakes returns all unattached takes in chronological order with real numbers across reloads", async () => {
    await withTempPkg((pkgDir) => {
      writeFixtureTake(pkgDir, { takeId: "long-20270102T100001Z-aaa001", takeNumber: 1, createdAt: "2027-01-02T10:00:01.000Z", cleanableAfterExport: true });
      writeFixtureTake(pkgDir, { takeId: "long-20270102T100002Z-aaa002", takeNumber: 2, createdAt: "2027-01-02T10:00:02.000Z", cleanableAfterExport: true });
      writeFixtureTake(pkgDir, { takeId: "long-20270102T100003Z-aaa003", takeNumber: 3, createdAt: "2027-01-02T10:00:03.000Z", cleanableAfterExport: true });

      const listed = shapeTakes(pkgDir, "invented-film", "long");
      assert.deepEqual(listed.map((t) => [t.takeNumber, t.takeId, t.state]), [
        [1, "long-20270102T100001Z-aaa001", "raw"],
        [2, "long-20270102T100002Z-aaa002", "raw"],
        [3, "long-20270102T100003Z-aaa003", "raw"],
      ]);

      // Legacy takes without persisted takeNumber still get real 1..N chronological numbers.
      fs.writeFileSync(
        path.join(pkgDir, "voice-booth", "takes", "long-20270102T100003Z-aaa003", "take.json"),
        JSON.stringify({ takeId: "long-20270102T100003Z-aaa003", takeKind: "long", source: "recording", state: "raw", createdAt: "2027-01-02T10:00:03.000Z", rawDurationSec: 0.25 }),
      );
      const fallback = shapeTakes(pkgDir, "invented-film", "long");
      assert.equal(fallback[2]?.takeNumber, 3);

      // Once a processed take's master.wav is attached as voiceover.wav (even without own-voice.json), recordedTakes must not offer it again.
      writeFixtureTake(pkgDir, { takeId: "long-20270102T100004Z-aaa004", takeNumber: 4, state: "processed", hasMaster: true, createdAt: "2027-01-02T10:00:04.000Z", cleanableAfterExport: true });
      fs.copyFileSync(path.join(pkgDir, "voice-booth", "takes", "long-20270102T100004Z-aaa004", "master.wav"), path.join(pkgDir, "voiceover.wav"));
      assert.ok(!recordedTakes(pkgDir).some((t) => t.id === "long-20270102T100004Z-aaa004"));
    });
  });

  it("createExportJobs runs onDone only on successful export, never on failed or cancelled export", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-exp-ondone-"));
    try {
      const dummyFilm = loadFixtureFilm("fixture-canvas-a");
      const runWithRenderer = async (behavior: "succeed" | "fail" | "cancel") => {
        let onDoneCalls = 0;
        const renderer: Renderer = {
          name: "stub",
          checkDiskBudget: async () => {},
          render: ({ outPath }, { signal }) => new Promise((resolve, reject) => {
            if (behavior === "succeed") {
              fs.mkdirSync(path.dirname(outPath), { recursive: true });
              fs.writeFileSync(outPath, "mp4");
              resolve();
            } else if (behavior === "fail") {
              reject(new Error("render boom"));
            } else {
              signal.addEventListener("abort", () => reject(new Error("aborted")));
            }
          }),
        };
        const jobs = createExportJobs({
          renderer: () => renderer,
          services: {
            checkDeliverable: () => {},
            checkRights: () => null,
            checkFootage: () => {},
            retimeAudio: () => {},
            checkFinished: () => null,
            master: async () => ({ status: "skipped", reason: "test" }),
            probe: async (_format, file) => ({ format: "long", path: file, sizeBytes: 3, durationSec: 1, width: 1920, height: 1080, fps: 30 }),
          },
        });
        const { job } = jobs.start({
          film: dummyFilm,
          filmId: "invented-film",
          format: "long",
          filmTitle: "Invented Film",
          fps: 30,
          durationInFrames: 30,
          filename: "long.mp4",
          outPath: path.join(tmp, `${behavior}.mp4`),
          onDone: () => { onDoneCalls += 1; },
        });
        if (behavior === "cancel") {
          await jobs.cancel(job.id);
        } else {
          for (let i = 0; i < 50; i++) {
            const cur = jobs.get(job.id);
            if (cur && ["done", "failed", "cancelled"].includes(cur.status)) break;
            await new Promise((r) => setTimeout(r, 20));
          }
        }
        return onDoneCalls;
      };

      assert.equal(await runWithRenderer("succeed"), 1, "onDone must run on successful export");
      assert.equal(await runWithRenderer("fail"), 0, "onDone must never run on failed export");
      assert.equal(await runWithRenderer("cancel"), 0, "onDone must never run on cancelled export");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
