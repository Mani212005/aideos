/**
 * File Description: Adaptive voice cleanup, tonal shaping and measured broadcast mastering.
 * Inputs and outputs: Local audio or video and mode -> verified WAV or MP3 plus A/B metrics.
 * Used by: aideos voice-polish and Voice Booth previews.
 */
import fs from "node:fs";
import path from "node:path";
import { analyzeRoom, runAudio, type RoomAnalysis, type Strength } from "./analyzeRoom";
import { neuralEnhance, type VoiceBackend, type VoiceEngine } from "./neuralEnhance";

export type PolishMode = "adaptive" | "quiet" | "max-dry";
const profiles = {
  quiet: { reduction: 3, range: 0.85, ratio: 1.1, release: 320 },
  moderate: { reduction: 9, range: 0.4, ratio: 2, release: 155 },
  "noisy-room": { reduction: 18, range: 0.18, ratio: 2.4, release: 135 },
};

// Apply overrides without changing the measured room classification.
export function cleanupStrength(mode: PolishMode, room: RoomAnalysis): Strength {
  if (mode === "adaptive") return room.strength;
  if (mode === "quiet") return "quiet";
  if (mode === "max-dry") return "noisy-room";
  throw new Error("Unknown voice polish mode");
}

// Build stages 1 through 6. The downward expander shortens low-level room tails between syllables.
export function polishFilters(room: RoomAnalysis, mode: PolishMode): string {
  const profile = profiles[cleanupStrength(mode, room)];
  const floor = Math.max(-80, Math.min(-30, room.noiseFloorDb, room.integratedLufs - 16));
  const threshold = Math.max(0.0001, 10 ** ((floor + 6) / 20));
  return [
    "aresample=48000", "aformat=channel_layouts=mono|stereo", "highpass=f=80:p=2", "lowshelf=f=110:g=-1.5",
    // At 48 kHz afftdn delays the signal by 25 ms. Flush the tail and restore sync.
    "apad=pad_len=1200",
    `afftdn=nr=${profile.reduction}:nf=${floor}:gs=5`, "atrim=start_sample=1200", "asetpts=PTS-STARTPTS",
    `agate=threshold=${threshold}:range=${profile.range}:ratio=${profile.ratio}:attack=4:release=${profile.release}:knee=3`,
    "equalizer=f=170:t=q:w=1:g=2.5",
    "equalizer=f=360:t=q:w=1.4:g=-3", "equalizer=f=1250:t=q:w=2:g=-2",
    "equalizer=f=3500:t=q:w=1:g=2.25", "equalizer=f=6750:t=q:w=2:g=-2.5", "highshelf=f=10500:g=2.25",
    "acompressor=threshold=0.18:ratio=1.35:knee=3:attack=30:release=240:detection=rms",
  ].join(",");
}

// Use constant gain for natural dynamics and catch intersample peaks at four times output rate.
export function masterFilters(gainDb: number, ceilingDb: number, softenPeaks = false): string {
  const limit = 10 ** (ceilingDb / 20);
  return [
    `volume=${gainDb}dB`, "aresample=192000",
    // Round exceptional peaks before they can pull down an entire syllable in the limiter.
    ...(softenPeaks ? [`asoftclip=type=quintic:threshold=${limit}`] : []),
    `alimiter=limit=${limit}:attack=3:release=30:level=false:latency=true`,
    "aresample=48000",
  ].join(",");
}

// Verify the decoded delivery file, compensating for lossy overshoot before publishing it.
export function studioPolish(input: string, output: string, mode: PolishMode = "adaptive", originalLraLu?: number, engine: VoiceEngine = "auto") {
  const source = fs.realpathSync(input);
  const target = path.resolve(output);
  if (fs.existsSync(target) && fs.realpathSync(target) === source) throw new Error("Choose a separate output file");
  const extension = path.extname(target).toLowerCase();
  if (![".wav", ".mp3"].includes(extension)) throw new Error("Output must be .wav or .mp3");
  const before = analyzeRoom(source);
  const strength = cleanupStrength(mode, before);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const work = fs.mkdtempSync(path.join(path.dirname(target), ".voice-booth-"));
  try {
    const clean = path.join(work, "clean.wav");
    const encoded = path.join(work, "master" + extension);
    const codec = extension === ".mp3" ? ["libmp3lame", "-b:a", "256k"] : ["pcm_s24le"];
    const device = neuralEnhance(source, clean, engine);
    if (!device) {
      runAudio(["-v", "error", "-i", source, "-map", "0:a:0", "-map_metadata", "-1",
        "-af", polishFilters(before, mode), "-c:a", "pcm_f32le", clean]);
    }
    // Give the restored voice extra peak headroom and skip all tonal and dynamics processing.
    const targetLufs = device ? -15 : -14;
    const measured = analyzeRoom(clean);
    let gain = targetLufs - measured.integratedLufs;
    let ceiling = extension === ".mp3" ? -1.5 : -1.1;
    const softenPeaks = !device && measured.truePeakDbtp + gain > ceiling + 3;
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
    return { before, after: closest, strength, backend };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
