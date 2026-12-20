/**
 * File Description: Exercises Cinema authoring, explicit exports, review and independent short reel edits.
 * Inputs and outputs: Recorded fixture cadence and registered shot manifests -> real MP4, WAV and review assertions.
 * Used by: bun run test via the backend test glob.
 */
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { encodeWav } from "../pcm";
import { runDirector } from "../pipeline/director";
import { runProduction } from "../pipeline/run";
import { resolvePackageDir } from "../videoPackageLoader";
import { resolveTarget, reviewVideo } from "../review/review";
import { synthesizeCadenceNarration } from "./craft/audioSynth";
import { computeFileSha256 } from "./evidence";
import { loadCinemaManifest, loadTimedWords } from "./runner";

const fixture = path.resolve(__dirname, "../../test_fixtures/cinema/cartridge-swap");

// Seeds only synthetic recordings so the real narration resume path stays offline.
function seedRecording(dir: string): string {
  const words = loadTimedWords(path.join(fixture, "words.json"));
  const text = words.map((word) => word.punctuated_word).join(" ");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "voiceover.wav"), encodeWav(synthesizeCadenceNarration(words, 11.1, 48000), 48000));
  fs.writeFileSync(path.join(dir, "voiceover_words.json"), JSON.stringify({ words }));
  fs.writeFileSync(path.join(dir, "captions.vtt"), "WEBVTT\n");
  fs.writeFileSync(path.join(dir, "narration.json"), JSON.stringify({
    segments: [{ text }], shotDurations: [11.1], totalAudioDuration: 11.1, ttsBackend: "tone",
  }));
  return `# Adapter demo\n\n## One\n\n[NARRATION] ${text}\n`;
}

test("Cinema director resumes the recorded script, gates export, verifies sidecars and isolates reel edits on a short film", async () => {
  const slug = "cinema-production-proof";
  const dir = resolvePackageDir(slug);
  const script = seedRecording(dir);
  const request = { slug, title: "Adapter demo", direction: "cinema" as const, prompt: "Explain adapters",
    formats: ["long", "reel"] as ("long" | "reel")[], generateScreenplay: async () => script };
  const first = await runDirector(request);
  assert.equal(first.status, "needs_cinema");
  assert.ok(fs.existsSync(path.join(dir, "cinema/BRIEF.md")));
  const manifest = loadCinemaManifest(path.join(fixture, "manifest.json"));
  const longFile = path.join(dir, "cinema/manifest.json");
  fs.writeFileSync(longFile, JSON.stringify({ ...manifest, width: 1920, height: 1080 }));
  const missing = await runDirector(request);
  assert.equal(missing.draftAttempts, 0);
  assert.equal(missing.status, "needs_cinema");
  assert.match(missing.nextSteps!.join(" "), /reel\/cinema/);
  const reelFile = path.join(dir, "reel/cinema/manifest.json");
  fs.mkdirSync(path.dirname(reelFile), { recursive: true });
  fs.writeFileSync(reelFile, JSON.stringify(manifest));
  const draft = await runProduction({ script, slug, title: request.title, production: { direction: "cinema", formats: request.formats } });
  assert.equal(draft.stoppedAfter, "assemble");
  assert.equal(fs.existsSync(path.join(dir, "renders")), false);

  const exported = await runDirector({ ...request, finalExport: true });
  assert.equal(exported.status, "completed");
  const [long, reel] = exported.outputs;
  assert.ok(long.durationSec < 179);
  const protectedFiles = [longFile, path.join(dir, "voiceover.wav"), long.path, path.join(path.dirname(long.path), "stems/master.wav")];
  const hashes = protectedFiles.map(computeFileSha256);
  const original = computeFileSha256(reel.path);
  const reelDir = path.dirname(reelFile);
  const words = loadTimedWords(path.join(fixture, "words.json"));
  fs.writeFileSync(path.join(reelDir, "words.json"), JSON.stringify({ words }));
  fs.copyFileSync(path.join(dir, "voiceover.wav"), path.join(reelDir, "voiceover.wav"));
  manifest.shots[0].ground = "ink";
  manifest.score.seed += 1;
  fs.writeFileSync(reelFile, JSON.stringify(manifest));
  const updatedDraft = await runProduction({ ...request, script });
  assert.equal(updatedDraft.stoppedAfter, "assemble");
  const edited = await runProduction({ ...request, script, finalExport: true });
  assert.deepEqual(protectedFiles.map(computeFileSha256), hashes);
  assert.notEqual(computeFileSha256(edited.outputs[1].path), original);
  const target = resolveTarget({ target: slug, format: "reel" });
  assert.equal(target.mp4, reel.path);
  assert.equal(target.words, reel.cinema!.words);
  assert.equal(edited.outputs[0].path, long.path);
  const report = JSON.parse(fs.readFileSync(reel.cinema!.report, "utf8"));
  assert.equal(report.sources.cinemaEvidenceStatus, "verified");
  assert.deepEqual(report.gateFailures, []);
  const evidence = JSON.parse(fs.readFileSync(reel.cinema!.evidence, "utf8"));
  fs.writeFileSync(reel.cinema!.evidence, JSON.stringify({ ...evidence, mp4Sha256: "0".repeat(64) }));
  const rejected = await reviewVideo({ target: slug, format: "reel", direction: "cinema", noWrite: true });
  assert.equal(rejected.sources.cinemaEvidenceStatus, "stale");
  assert.equal(rejected.passed, false);
});
