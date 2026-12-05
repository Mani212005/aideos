/**
 * File Description: Parity journey for slice 4 of the Remotion removal: films with timeline audio (legacy `film.music` and `film.audio` beds, `film.audioClips` on every channel with trims, volumes, retiming and the end card run-on, legacy `film.sfx`, and path-only soundtrack sections and effects) are mixed by the native renderer instead of falling back to Remotion. Each tone fixture, in the j14 soundtrack style, is rendered by Remotion (the delivered Long or Reel composition, as a WAV) and by `aideos-render video` (the delivered mp4). The two audio tracks must agree within 0.5 dB on sample peak, integrated loudness and RMS, and on the RMS of every steady audible half second; a half second holding a ramp (a head or tail fade, a duck) within 1.5 dB, because Remotion holds each frame's volume for a whole decoder packet (about 43 ms of a mono 16-bit WAV) at the packet's starting value and rounds it to steps of 1/97, where the native mixer applies the per-frame curve to every sample; and their 10 ms level envelopes must correlate. Samples are not correlated one by one: Remotion starts an Audio tag whose first audible frame is not on a whole millisecond up to 0.5 ms early (its `adelay` is rounded to milliseconds), so two clips of one mix can be offset differently; the log reports the sample correlation at the best lag within 1 ms for the record.
 * Inputs and outputs: sine tone stems written with ffmpeg, examples/hello-scene, the release binaries and Remotion -> pass, or a failure naming every fixture and measure outside the bar with both tracks saved under .ci-artifacts/.
 * Used by: npm run test:journeys and the CI journeys job (which builds the binaries first). Skips when the binary is not built unless CI or AIDEOS_NATIVE_TESTS_REQUIRED=1.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { journey, REPO_ROOT } from "./harness";
import { nativeJourneyProblem, nativeJourneysRequired } from "./nativeFrames";
import { ensureGenerated, packageDir, setActiveFilm, writeFilm } from "../pipeline/filmStore";
import { emitFilmIr, nativeRendererBinary, stageRenderPackage } from "../nativeRenderer";
import { retimeAudioSync } from "../audio";
import { measureLoudness } from "../review/media";
import { nativeSupport, type NativeFormat } from "../renderIr/emit";
import { parseFilm, type Film } from "../../src/dl/schema";

const SLUG = "journey-legacy-audio";
/** The parity bar of slice 4: peak, loudness and RMS within 0.5 dB of Remotion. */
const LEVEL_DB_MAX = 0.5;
/** A half second holding a ramp: Remotion's packet-held, 1/97-stepped volume moves a fade by up to a packet. */
const RAMP_WINDOW_DB_MAX = 1.5;
/** A half second whose Remotion level is within this of both neighbours is steady (no fade or duck in it). */
const STEADY_DB = 0.25;
/** Waveform agreement: the Pearson correlation of the two tracks' 10 ms RMS envelopes. */
const ENVELOPE_CORRELATION_MIN = 0.98;
/** Half-second windows quieter than this in the Remotion track are not compared (silence). */
const WINDOW_FLOOR_DB = -60;
const RATE = 48_000;

const problem = nativeJourneyProblem();
const skip = problem && !nativeJourneysRequired() ? problem : false;

/** One fixture: a film built on hello-scene and the formats it is rendered in. */
interface Fixture {
  name: string;
  formats: NativeFormat[];
  film: (src: (file: string) => string) => Partial<Film>;
}

// The fixtures cover every legacy path Soundtrack.tsx plays; tones at distinct frequencies keep each part identifiable in the artifacts.
const FIXTURES: Fixture[] = [
  {
    // j14 scenarios 1 and 4: a ducked legacy bed, a primary music clip that repeats it (played once), a second music clip, and legacy effects (one with its own length, one at the 1 s default under the end card).
    name: "bed",
    formats: ["long", "reel"],
    film: (src) => ({
      voiceover: { src: src("narration_440.wav"), volume: 1 },
      music: { src: src("music_1000.wav"), volume: 0.5, duckUnderVoiceover: true },
      audioClips: [
        { id: "clip-music-main", src: src("music_1000.wav"), position: 0, start: 0, end: 20, volume: 0.5, channel: "music" },
        { id: "clip-music-b", src: src("music_2000.wav"), position: 6, start: 0, end: 3, volume: 0.5, channel: "music" },
      ],
      sfx: [{ src: src("effect_3000.wav"), timeSec: 2, volume: 0.8, durationSec: 0.5 }, { src: src("effect_3000.wav"), timeSec: 11, volume: 1 }],
    }),
  },
  {
    // j14 scenario 3 and the clip lanes: voiceover clips replace the spine (one trimmed, one retimed), a music clip runs on under the end card,
    // a `film.audio` bed starts into its source, and an effect clip and an external clip play on the narration ramps.
    name: "clips",
    formats: ["long"],
    film: (src) => ({
      voiceover: { src: src("narration_440.wav"), volume: 0.9 },
      audio: { src: src("music_2000.wav"), trimBefore: 1.5 },
      audioClips: [
        { id: "clip-vo-a", src: src("narration_440.wav"), position: 0.5, start: 1, end: 4, volume: 1, channel: "voiceover" },
        { id: "clip-vo-b", src: src("narration_440.wav"), position: 5, start: 0, end: 3, volume: 0.8, speed: 1.25, retimedSrc: src("narration_440.x1.25.wav"), channel: "voiceover" },
        { id: "clip-bed", src: src("music_1000.wav"), position: 0, start: 0, end: 10, volume: 0.6, channel: "music" },
        { id: "clip-hit", src: src("effect_3000.wav"), position: 7, start: 0, end: 0.6, volume: 0.9, channel: "sfx" },
        { id: "clip-room", src: src("effect_2500.wav"), position: 8, start: 0.2, end: 1.2, volume: 0.7, channel: "external" },
      ],
    }),
  },
  {
    // Path-only soundtrack sections (only the first plays, from frame 0, as Remotion plays them) under measured speech, and a path-only effect.
    name: "sections",
    formats: ["long"],
    film: (src) => ({
      voiceover: { src: src("narration_440.wav"), volume: 1 },
      soundtrack: {
        sections: [
          { role: "explain", item: src("music_1000.wav"), src: src("music_1000.wav"), from: 0, to: 6, offsetSec: 0.5, crossfadeSec: 0, volume: 0.7, duckUnderVoiceover: true },
          { role: "payoff", item: src("music_2000.wav"), src: src("music_2000.wav"), from: 6, to: 10, offsetSec: 0, crossfadeSec: 0 },
        ],
        speech: [{ startSec: 1, endSec: 3 }, { startSec: 5, endSec: 8 }],
        mix: { targetLufs: -16, duckDb: -18, pauseGainDb: -10, musicOnlyGainDb: -8 },
        sfx: [{ item: src("effect_3000.wav"), src: src("effect_3000.wav"), timeSec: 4, gainDb: 0, volume: 0.6, durationSec: 0.4 }],
        credits: [],
      },
    }),
  },
];

// Writes a mono 16-bit sine tone at 48 kHz (lavfi's default amplitude, 1/8), as j14 does.
function tone(file: string, frequency: number, seconds = 20): void {
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=${RATE}:duration=${seconds}`, "-c:a", "pcm_s16le", file]);
}

// Renders a delivered composition's audio with Remotion, as j14 does.
function renderRemotion(composition: "Long" | "Reel", out: string, publicDir: string): void {
  execFileSync("npx", ["remotion", "render", "src/index.ts", composition, out, "--codec=wav", `--public-dir=${publicDir}`, "--log=error"], { cwd: REPO_ROOT, stdio: "pipe", maxBuffer: 16 * 1024 * 1024 });
}

// Renders the delivered mp4 with the native renderer from the film's emitted Render IR.
function renderNative(film: Film, format: NativeFormat, dir: string, out: string): void {
  const irPath = stageRenderPackage(emitFilmIr(film, format), dir);
  execFileSync(nativeRendererBinary(), ["video", irPath, "--package", dir, "--format", format, "--out", out, "--profile", "draft"], { stdio: "pipe", maxBuffer: 16 * 1024 * 1024 });
}

// Decodes a file's first audio track to interleaved stereo 48 kHz float samples.
function samples(file: string): Float32Array {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vn", "-map", "0:a:0", "-ac", "2", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 512 * 1024 * 1024 });
  return new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
}

// Converts a mean square to decibels.
function db(meanSquare: number): number {
  return 10 * Math.log10(Math.max(meanSquare, 1e-20));
}

// The Pearson correlation of two equally long series.
function pearson(x: ArrayLike<number>, y: ArrayLike<number>, n = Math.min(x.length, y.length), dx = 0, dy = 0): number {
  let sx = 0, sy = 0, sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i + dx];
    const b = y[i + dy];
    sx += a; sy += b; sxy += a * b; sxx += a * a; syy += b * b;
  }
  return (n * sxy - sx * sy) / Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy));
}

// The mean square of each consecutive block of `size` samples.
function blockPower(x: Float32Array, n: number, size: number): number[] {
  const out: number[] = [];
  for (let start = 0; start + size <= n; start += size) {
    let sum = 0;
    for (let i = start; i < start + size; i++) sum += x[i] * x[i];
    out.push(sum / size);
  }
  return out;
}

/** One half second of both tracks. */
interface Window {
  atSec: number;
  remotionDb: number;
  nativeDb: number;
  steady: boolean;
}

/** What the journey compares between the two tracks. */
interface Comparison {
  peakDb: [number, number];
  lufs: [number, number];
  rmsDb: [number, number];
  windows: Window[];
  envelopeCorrelation: number;
  sampleCorrelation: { value: number; lag: number };
}

// Measures both tracks over the common length: sample peak, integrated loudness, RMS, every audible half second, the 10 ms envelope correlation and, for the record, the sample correlation at the best lag within 1 ms.
function compare(remotionFile: string, nativeFile: string): Comparison {
  const a = samples(remotionFile);
  const b = samples(nativeFile);
  const n = Math.min(a.length, b.length);
  let peakA = 0, peakB = 0, sqA = 0, sqB = 0;
  for (let i = 0; i < n; i++) {
    peakA = Math.max(peakA, Math.abs(a[i]));
    peakB = Math.max(peakB, Math.abs(b[i]));
    sqA += a[i] * a[i];
    sqB += b[i] * b[i];
  }
  const halfA = blockPower(a, n, RATE).map(db); // RATE interleaved stereo samples are half a second
  const halfB = blockPower(b, n, RATE).map(db);
  const windows = halfA.flatMap((remotionDb, i) => remotionDb < WINDOW_FLOOR_DB ? [] : [{
    atSec: i / 2, remotionDb, nativeDb: halfB[i],
    steady: i > 0 && i < halfA.length - 1 && Math.abs(remotionDb - halfA[i - 1]) < STEADY_DB && Math.abs(remotionDb - halfA[i + 1]) < STEADY_DB,
  }]);
  const envelopeCorrelation = pearson(blockPower(a, n, RATE / 50).map(Math.sqrt), blockPower(b, n, RATE / 50).map(Math.sqrt));
  let sampleCorrelation = { value: -1, lag: 0 };
  for (let lag = -96; lag <= 96; lag += 2) {
    const value = pearson(a, b, n - Math.abs(lag), Math.max(0, -lag), Math.max(0, lag));
    if (value > sampleCorrelation.value) sampleCorrelation = { value, lag: lag / 2 };
  }
  const la = measureLoudness(remotionFile);
  const lb = measureLoudness(nativeFile);
  if (!la || !lb) throw new Error(`no loudness measurement for ${la ? nativeFile : remotionFile}`);
  return {
    peakDb: [20 * Math.log10(peakA), 20 * Math.log10(peakB)],
    lufs: [la.integratedLufs, lb.integratedLufs],
    rmsDb: [db(sqA / n), db(sqB / n)],
    windows,
    envelopeCorrelation,
    sampleCorrelation,
  };
}

// Lists every measure of one comparison outside the parity bar.
function failures(label: string, c: Comparison): string[] {
  const out: string[] = [];
  const level = (what: string, [remotion, native]: [number, number], bar = LEVEL_DB_MAX) => {
    if (!(Math.abs(native - remotion) <= bar)) out.push(`${label}: ${what} ${native.toFixed(2)} natively, ${remotion.toFixed(2)} on Remotion`);
  };
  level("sample peak dBFS", c.peakDb);
  level("integrated LUFS", c.lufs);
  level("RMS dBFS", c.rmsDb);
  for (const w of c.windows) level(`RMS dBFS of the ${w.steady ? "steady" : "ramp"} half second at ${w.atSec.toFixed(1)} s`, [w.remotionDb, w.nativeDb], w.steady ? LEVEL_DB_MAX : RAMP_WINDOW_DB_MAX);
  if (!(c.envelopeCorrelation >= ENVELOPE_CORRELATION_MIN)) out.push(`${label}: 10 ms envelope correlation ${c.envelopeCorrelation.toFixed(4)} is under ${ENVELOPE_CORRELATION_MIN}`);
  return out;
}

// The largest level gap among a comparison's steady or ramp half seconds.
function worstGap(c: Comparison, steady: boolean): string {
  const gaps = c.windows.filter((w) => w.steady === steady).map((w) => Math.abs(w.nativeDb - w.remotionDb));
  return gaps.length ? Math.max(...gaps).toFixed(2) : "none";
}

journey("legacy audio: timeline clips, legacy music beds, legacy effects and path-only soundtracks are mixed natively and match Remotion's mix", async (ctx) => {
  if (skip) return;
  const pkgDir = packageDir(SLUG);
  const publicDir = path.join(ctx.workDir, "public");
  const helloScene = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "examples/hello-scene/film.json"), "utf8")) as Film;
  try {
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene/visuals"), path.join(pkgDir, "visuals"), { recursive: true });
    for (const [file, frequency] of [["narration_440.wav", 440], ["music_1000.wav", 1000], ["music_2000.wav", 2000], ["effect_3000.wav", 3000], ["effect_2500.wav", 2500]] as const) {
      tone(path.join(pkgDir, file), frequency);
    }
    const src = (file: string) => `videos/${SLUG}/${file}`;
    retimeAudioSync(src("narration_440.wav"), 1.25, { outPath: path.join(pkgDir, "narration_440.x1.25.wav") });
    fs.cpSync(pkgDir, path.join(publicDir, "videos", SLUG), { recursive: true });

    const problems: string[] = [];
    for (const fixture of FIXTURES) {
      const film = parseFilm({ ...helloScene, id: SLUG, ...fixture.film(src) });
      writeFilm(SLUG, film);
      setActiveFilm(SLUG);
      for (const format of fixture.formats) {
        const label = `${fixture.name} (${format})`;
        assert.deepEqual(nativeSupport(film, format), [], `${label}: the native renderer must draw the film, audio included`);
        const remotionWav = path.join(ctx.workDir, `${fixture.name}-${format}-remotion.wav`);
        const nativeMp4 = path.join(ctx.workDir, `${fixture.name}-${format}-native.mp4`);
        renderRemotion(format === "long" ? "Long" : "Reel", remotionWav, publicDir);
        renderNative(film, format, path.join(ctx.workDir, `${fixture.name}-${format}-package`), nativeMp4);
        ctx.keep(remotionWav);
        ctx.keep(nativeMp4);
        const c = compare(remotionWav, nativeMp4);
        console.log(`# ${label}: peak ${c.peakDb.map((v) => v.toFixed(2)).join(" / ")} dBFS, LUFS ${c.lufs.map((v) => v.toFixed(2)).join(" / ")}, RMS ${c.rmsDb.map((v) => v.toFixed(2)).join(" / ")} dBFS (Remotion / native); worst steady half second ${worstGap(c, true)} dB, worst ramp half second ${worstGap(c, false)} dB; envelope correlation ${c.envelopeCorrelation.toFixed(5)}; sample correlation ${c.sampleCorrelation.value.toFixed(5)} at ${c.sampleCorrelation.lag} samples`);
        problems.push(...failures(label, c));
      }
    }
    assert.deepEqual(problems, [], `native audio outside the parity bar:\n${problems.join("\n")}`);
  } finally {
    fs.rmSync(pkgDir, { recursive: true, force: true });
    fs.rmSync(path.join(REPO_ROOT, "src/dl/films", `${SLUG}.ts`), { force: true });
    ensureGenerated();
  }
});
