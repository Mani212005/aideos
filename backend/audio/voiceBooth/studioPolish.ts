/**
 * File Description: Adaptive voice cleanup, tonal shaping and measured broadcast mastering.
 * Inputs and outputs: Local audio or video and mode -> verified WAV or MP3 plus A/B metrics.
 * Used by: aideos voice-polish, autoTrim (voice-clean and the Studio Voice Booth).
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSyncBounded } from "../../proc";
import { analyzeRoom, runAudio, type RoomAnalysis, type Strength } from "./analyzeRoom";
import { filterHasOption } from "./ffmpegCaps";
import { readSamples, writeFloatWav } from "./sampleFiles";
import { findPauses, hushPauses } from "./speechPauses";
import { deEss, planTone, type ToneReport } from "./voiceTone";
import { voiceLevels } from "./voiceContinuity";
import { neuralEnhance, type VoiceBackend, type VoiceEngine } from "./neuralEnhance";

/** adaptive follows the measured room; clean follows it but never goes lighter than moderate, so every recorded voiceover is really denoised; quiet and max-dry force the lightest and strongest cleanup. */
export type PolishMode = "adaptive" | "clean" | "quiet" | "max-dry";
const profiles = {
  quiet: { reduction: 3, range: 0.85, ratio: 1.1, release: 320 },
  moderate: { reduction: 9, range: 0.4, ratio: 2, release: 155 },
  "noisy-room": { reduction: 18, range: 0.18, ratio: 2.4, release: 135 },
};

// Apply overrides without changing the measured room classification.
export function cleanupStrength(mode: PolishMode, room: RoomAnalysis): Strength {
  if (mode === "adaptive") return room.strength;
  if (mode === "clean") return room.strength === "quiet" ? "moderate" : room.strength;
  if (mode === "quiet") return "quiet";
  if (mode === "max-dry") return "noisy-room";
  throw new Error("Unknown voice polish mode");
}

// Build stages 1 through 6. The downward expander shortens low-level room tails between syllables.
// With the source length in 48 kHz samples, the result is trimmed to exactly that length.
export function polishFilters(room: RoomAnalysis, mode: PolishMode, sourceSamples?: number): string {
  const profile = profiles[cleanupStrength(mode, room)];
  const floor = Math.max(-80, Math.min(-30, room.noiseFloorDb, room.integratedLufs - 16));
  const threshold = Math.max(0.0001, 10 ** ((floor + 6) / 20));
  // The afftdn rewritten in FFmpeg 5.1 (the one with gain smoothing, gs) delays the signal by 25 ms at 48 kHz:
  // flush the tail and restore sync. The older afftdn (4.x) has no delay but drops the last 25 ms plus any
  // partial 600-sample block: flush that much, then trim back to the source length.
  const modernDenoise = filterHasOption("afftdn", "gs");
  return [
    "aresample=48000", "aformat=channel_layouts=mono|stereo", "highpass=f=80:p=2", "lowshelf=f=110:g=-1.5",
    `apad=pad_len=${modernDenoise ? 1200 : 1800}`,
    `afftdn=nr=${profile.reduction}:nf=${floor}${modernDenoise ? ":gs=5" : ""}`,
    ...(modernDenoise ? ["atrim=start_sample=1200", "asetpts=PTS-STARTPTS"] : []),
    `agate=threshold=${threshold}:range=${profile.range}:ratio=${profile.ratio}:attack=4:release=${profile.release}:knee=3`,
    "equalizer=f=170:t=q:w=1:g=2.5",
    "equalizer=f=360:t=q:w=1.4:g=-3", "equalizer=f=1250:t=q:w=2:g=-2",
    "equalizer=f=3500:t=q:w=1:g=2.25", "equalizer=f=6750:t=q:w=2:g=-2.5", "highshelf=f=10500:g=2.25",
    "acompressor=threshold=0.18:ratio=1.35:knee=3:attack=30:release=240:detection=rms",
    ...(sourceSamples !== undefined && Number.isSafeInteger(sourceSamples) && sourceSamples > 0
      ? [`atrim=end_sample=${sourceSamples}`, "asetpts=PTS-STARTPTS"] : []),
  ].join(",");
}

// Length of the first audio stream in 48 kHz samples, or undefined when FFmpeg cannot say. duration_ts counts in time_base units, which are samples only in some containers.
function samplesAt48k(input: string): number | undefined {
  const result = spawnSyncBounded("ffprobe", ["-v", "error", "-select_streams", "a:0",
    "-show_entries", "stream=duration_ts,time_base", "-of", "default=noprint_wrappers=1", input], { encoding: "utf8" });
  const text = String(result.stdout ?? "");
  const ts = Number(/duration_ts=(\d+)/.exec(text)?.[1]);
  const base = /time_base=(\d+)\/(\d+)/.exec(text);
  const seconds = base ? (ts * Number(base[1])) / Number(base[2]) : NaN;
  return seconds > 0 && Number.isFinite(seconds) ? Math.round(seconds * 48000) : undefined;
}

// Use constant gain for natural dynamics and catch intersample peaks at four times output rate.
export function masterFilters(gainDb: number, ceilingDb: number, softenPeaks = false): string {
  const limit = 10 ** (ceilingDb / 20);
  // FFmpeg before 5.1 has no latency option: the limiter then delays the voice by one sample less than its
  // 3 ms attack (575 samples at 192 kHz). Padding and trimming exactly that much keeps the voice on its
  // original sample clock and gives the same samples as latency=true (measured on FFmpeg 4.4 against 9.0).
  const latency = filterHasOption("alimiter", "latency");
  const limiter = `alimiter=limit=${limit}:attack=3:release=30:level=false`;
  const delay = 575;
  return [
    `volume=${gainDb}dB`, "aresample=192000",
    // Round exceptional peaks before they can pull down an entire syllable in the limiter.
    ...(softenPeaks ? [`asoftclip=type=quintic:threshold=${limit}`] : []),
    ...(latency ? [`${limiter}:latency=true`]
      : [`apad=pad_len=${delay}`, limiter, `atrim=start_sample=${delay}`, "asetpts=PTS-STARTPTS"]),
    "aresample=48000",
  ].join(",");
}

// Denoise only: the FFmpeg stand-in for the neural enhancer before the narration tone stage, which does all equalizing and leveling itself.
export function denoiseFilters(room: RoomAnalysis, mode: PolishMode, sourceSamples?: number): string {
  return polishFilters(room, mode, sourceSamples).split(",")
    .filter((filter) => !/^(?:lowshelf|equalizer|highshelf|acompressor)=/.test(filter)).join(",");
}

// Give a cleaned voice its broadcast sound: match the measured tone to a clear narration balance, soften harsh "s" sounds, then even out loud words. Length and timing never change.
// The pauses come from the recording as edited, because restoring the voice can add a faint puff of its own before a word.
function shapeVoice(recorded: string, clean: string, work: string, denoised: boolean): ToneReport {
  const before = readSamples(recorded);
  const pauses = findPauses(before.samples, 48000, before.channels);
  const source = readSamples(clean);
  const voice = new Float32Array(source.samples.length / source.channels);
  for (let i = 0; i < voice.length; i++) voice[i] = source.samples[i * source.channels];
  const tone = planTone(voice, 48000);
  const equalized = path.join(work, "equalized.wav");
  runAudio(["-v", "error", "-y", "-i", clean, "-af", ["highpass=f=70:p=2", ...tone.filters].join(","), "-c:a", "pcm_f32le", equalized]);
  const { samples, channels } = readSamples(equalized);
  const speechDb = voiceLevels(samples, 48000, channels)?.speechDb ?? -20;
  let deEssDb = 0;
  for (let c = 0; c < channels; c++) {
    const one = channels === 1 ? samples : samples.filter((_, i) => i % channels === c);
    const soft = deEss(one, 48000, speechDb);
    deEssDb = Math.max(deEssDb, soft.maxReductionDb);
    for (let i = 0; i < soft.samples.length; i++) samples[i * channels + c] = soft.samples[i];
  }
  // Restoring and lifting the voice also lifts what is left in the pauses, so they are brought down to one steady level again.
  writeFloatWav(hushPauses(samples, 48000, channels, pauses, denoised).samples, channels, equalized);
  // The threshold follows the voice, so a quiet and a loud recording are leveled alike; makeup=1 adds no gain of its own.
  const threshold = Math.min(1, Math.max(0.001, 10 ** ((speechDb - 7) / 20)));
  runAudio(["-v", "error", "-y", "-i", equalized, "-af",
    `acompressor=threshold=${threshold}:ratio=2:knee=6:attack=12:release=150:detection=rms:makeup=1`, "-c:a", "pcm_f32le", clean]);
  return { gainsDb: tone.gainsDb, deEssDb };
}

// Verify the decoded delivery file, compensating for lossy overshoot before publishing it.
// originalRoom is the analysis of the uncut take: shortened pauses hide the room, so its noise floor and strength come from the take as recorded.
export function studioPolish(input: string, output: string, mode: PolishMode = "adaptive", originalLraLu?: number, engine: VoiceEngine = "auto", originalRoom?: RoomAnalysis, narration = false) {
  const source = fs.realpathSync(input);
  const target = path.resolve(output);
  if (fs.existsSync(target) && fs.realpathSync(target) === source) throw new Error("Choose a separate output file");
  const extension = path.extname(target).toLowerCase();
  if (![".wav", ".mp3"].includes(extension)) throw new Error("Output must be .wav or .mp3");
  const before = analyzeRoom(source);
  const room = originalRoom ?? before;
  const strength = cleanupStrength(mode, room);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const work = fs.mkdtempSync(path.join(path.dirname(target), ".voice-booth-"));
  try {
    const clean = path.join(work, "clean.wav");
    const encoded = path.join(work, "master" + extension);
    const codec = extension === ".mp3" ? ["libmp3lame", "-b:a", "256k"] : ["pcm_s24le"];
    const neural = neuralEnhance(source, clean, engine);
    const device = neural.device;
    if (!device) {
      runAudio(["-v", "error", "-i", source, "-map", "0:a:0", "-map_metadata", "-1",
        "-af", (narration ? denoiseFilters : polishFilters)(room, mode, samplesAt48k(source)), "-c:a", "pcm_f32le", clean]);
    }
    const tone = narration ? shapeVoice(source, clean, work, device !== undefined) : undefined;
    // Give the restored or shaped voice extra peak headroom.
    const targetLufs = device || narration ? -15 : -14;
    const measured = analyzeRoom(clean);
    let gain = targetLufs - measured.integratedLufs;
    let ceiling = extension === ".mp3" ? -1.5 : -1.1;
    const softenPeaks = !device && !narration && measured.truePeakDbtp + gain > ceiling + 3;
    const best = path.join(work, "verified" + extension);
    let closest: RoomAnalysis | undefined;
    let bestError = Infinity;
    let masterSource = clean;
    // Shortening breaths changes the three-second R128 windows. Reference the uncut take when available.
    const targetRange = Math.min(10, originalLraLu ?? before.lraLu);
    // Always re-encode from the float source. Prefer a safe master over forcing more compression.
    for (let attempt = 0; attempt < 4; attempt++) {
      runAudio(["-v", "error", "-y", "-i", masterSource, "-af", masterFilters(gain, ceiling, softenPeaks), "-c:a", ...codec, encoded]);
      const after = analyzeRoom(encoded);
      // EBU R128 reports tenths. Compare in those units to avoid rejecting -14.3 on rounding.
      const correction = targetLufs * 10 - Math.round(after.integratedLufs * 10);
      // Within 0.1 LU of target, prefer the render closer to the original dynamics.
      const error = Math.max(0, Math.abs(correction) - 1);
      if (after.truePeakDbtp <= -1 && (error < bestError || (error === bestError && closest
        && Math.abs(after.lraLu - targetRange) < Math.abs(closest.lraLu - targetRange)))) {
        bestError = error;
        fs.renameSync(encoded, best);
        closest = after;
      }
      if (after.truePeakDbtp > -1) ceiling -= after.truePeakDbtp + 1.2;
      // If high peaks pulled down whole phrases, restore contrast slowly before applying makeup.
      if (attempt === 0 && softenPeaks && targetRange >= 5 && after.lraLu < targetRange - 1) {
        // Account for the limiter attenuating the expanded phrases again on the next pass.
        const ratio = Math.min(1.6, 1 + 1.5 * (targetRange - after.lraLu) / Math.max(1, after.lraLu));
        const pivot = measured.integratedLufs + 6;
        const curve = `-100/-100|${pivot - 20}/${pivot - 20 * ratio}|${pivot}/${pivot}|0/0`;
        masterSource = path.join(work, "phrases.wav");
        runAudio(["-v", "error", "-i", clean, "-af",
          `compand=attacks=0.4:decays=0.8:points=${curve}:soft-knee=3:volume=${measured.integratedLufs}`,
          "-c:a", "pcm_f32le", masterSource]);
        gain = -14 - analyzeRoom(masterSource).integratedLufs;
        continue;
      }
      if (after.truePeakDbtp <= -1 && correction === 0) break;
      gain += correction / 10;
    }
    if (!closest) throw new Error("Encoded audio exceeds the -1 dBTP safety ceiling");
    fs.renameSync(best, target);
    const backend: VoiceBackend = device ?? "ffmpeg";
    return { before, after: closest, strength, backend, ...(tone ? { tone } : {}), ...(neural.skipped ? { neuralSkipped: neural.skipped } : {}) };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
