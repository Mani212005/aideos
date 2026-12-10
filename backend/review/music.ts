/**
 * File Description: Measures the music-to-narration gap from isolated production mixer stems during speech, as the shared voice activity machine defines it. The stems come from the native mixer: the emitter's own audio resolution (`resolveAudio`, the one description of every gain and duck the delivered film carries, legacy music, timeline clips and effects included) is split into a narration bus and a music bus and mixed by `aideos-encode --mix-wav` with the delivered film's mono upmix, with no Remotion and no browser. A film the native renderer does not draw (nativeSupport refuses it) is delivered by Remotion, so it, and any machine without the built native binaries, keeps the Remotion ReviewAudio render as its fallback.
 * Inputs and outputs: Film and delivery format -> measured 400 ms speech-window level gaps or an explicit unavailable reason.
 * Used by: backend/review/review.ts, backend/review/music.test.ts (D6), backend/soundtrack.golden.test.ts and backend/soundtrackEffectDuck.test.ts (the D6 mixer measurements).
 */

import { REPO_ROOT as repositoryRoot } from "../paths";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeFilmSoundtrack, type Film } from "../../src/dl/schema";
import { deliveryTimeline, type DeliveryFormat } from "../../src/dl/delivery";
import { stagePublicDir } from "../pipeline/render";
import { nativeSupport, resolveAudio } from "../renderIr/emit";
import { nativeBinaryProblem, nativeRendererBinary, resolveRepoPath, summarizeRefusals } from "../nativeRenderer";
import {
  ACTIVITY_FRAME_SEC, activeRunsFromLevels, buildVoiceTimeline, isActiveLevel, rollupLevels, speechWindowFlags,
} from "../../src/dl/audio/voiceActivity";

const execute = promisify(execFile);
const ROOT = repositoryRoot;
// Length of one music-under-voice comparison window in seconds, and its size in 48 kHz samples.
const WINDOW_SEC = 0.4;
const WINDOW_SAMPLES = 19200;
const FRAME_SAMPLES = 480;

export type MusicUnderVoice =
  | { status: "absent" }
  | { status: "unavailable"; reason: string }
  | { status: "measured"; gapDb: number; minimumGapDb: number; worstTimeSec: number; speechWindows: number };

// Compares equally timed stereo stem energies only in windows flagged as speech (by default, windows above the shared speech floor).
export function compareStemLevels(
  voiceDb: number[], musicDb: number[], isSpeech: boolean[] = voiceDb.map(isActiveLevel),
): MusicUnderVoice {
  let voiceEnergy = 0;
  let musicEnergy = 0;
  let minimumGapDb = Infinity;
  let worstTimeSec = 0;
  let speechWindows = 0;
  for (let i = 0; i < voiceDb.length; i++) {
    const voice = voiceDb[i];
    const music = musicDb[i];
    if (!isSpeech[i]) continue;
    if (music === undefined || Number.isNaN(music)) return { status: "unavailable", reason: "music stem does not cover the narration timeline" };
    speechWindows++;
    voiceEnergy += 10 ** (voice / 10);
    musicEnergy += 10 ** (music / 10);
    const gap = voice - music;
    if (gap < minimumGapDb) {
      minimumGapDb = gap;
      worstTimeSec = i * WINDOW_SEC;
    }
  }
  if (!speechWindows) return { status: "unavailable", reason: "no audible narration windows in the stem" };
  // Finite floor represents an inaudible music stem without putting Infinity in JSON reports.
  return { status: "measured", gapDb: Math.min(120, 10 * Math.log10(voiceEnergy / musicEnergy)),
    minimumGapDb: Math.min(120, minimumGapDb), worstTimeSec, speechWindows };
}

// Compares 10 ms narration frame levels with 400 ms music levels, judging speech by the shared voice activity machine
// and excluding silent pause windows whose rolled-up narration energy stays at or below the speech floor.
export function compareStemFrames(narrationFrameDb: number[], musicDb: number[]): MusicUnderVoice {
  const voiceDb = rollupLevels(narrationFrameDb, WINDOW_SAMPLES / FRAME_SAMPLES);
  const timeline = buildVoiceTimeline(activeRunsFromLevels(narrationFrameDb, ACTIVITY_FRAME_SEC));
  const flags = speechWindowFlags(timeline, WINDOW_SEC, voiceDb.length).map((flag, i) => flag && isActiveLevel(voiceDb[i]));
  return compareStemLevels(voiceDb, musicDb, flags);
}

// Decodes one stem into time-aligned RMS frames of the given sample count using the actual stereo samples.
async function levels(file: string, samples: number): Promise<number[]> {
  const { stdout } = await execute("ffmpeg", ["-v", "error", "-i", file, "-vn", "-af",
    `aresample=48000,aformat=channel_layouts=stereo,asetnsamples=n=${samples}:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`,
    "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
  const values = [...stdout.matchAll(/lavfi\.astats\.Overall\.RMS_level=([^\r\n]+)/g)].map((match) => {
    // FFmpeg spells zero energy "-inf"; Number only recognizes "-Infinity".
    const level = match[1].trim();
    return level === "-inf" ? -Infinity : Number(level);
  });
  if (!values.length) throw new Error("ffmpeg produced no stem RMS measurements");
  return values;
}

/** The two buses the review measures: the narration spine (with the end card's spoken line) and the music beds. */
type Stem = "narration" | "music";

/**
 * Why this film's stems are not measured on the native mixer (null when they are). The stems must be the mix that
 * ships: a film the native renderer draws is delivered with the native mixer's audio, so its stems come from the
 * emitter's resolution and `aideos-encode`; a film `nativeSupport` refuses (it includes the legacy audio the emitter
 * does not resolve) is delivered by Remotion, so its stems stay on the Remotion ReviewAudio render. Both mixers play a
 * mono narration at -3.01 dB on each channel (the pan law of Remotion's plain Audio tag).
 */
function nativeStemBlocker(film: Film, format: DeliveryFormat, binary = nativeRendererBinary()): string | null {
  const problem = nativeBinaryProblem(binary);
  if (problem) return problem;
  if (!fs.existsSync(encodeBinary(binary))) return `the native encoder binary is not built (${encodeBinary(binary)})`;
  const reasons = nativeSupport(film, format);
  return reasons.length ? `the native renderer does not draw this film (${summarizeRefusals(reasons)})` : null;
}

// Finds the aideos-encode binary, which `cargo build` places beside the renderer.
function encodeBinary(renderBinary: string): string {
  return path.join(path.dirname(renderBinary), "aideos-encode");
}

// Whether an emitted audio clip belongs to a bus, as Soundtrack.tsx splits its stems: the voiceover, the end card voice and voiceover clips are narration; library sections, the legacy bed and music clips are music; effects and external clips are neither.
function belongsToStem(clipId: string, stem: Stem): boolean {
  return stem === "narration" ? clipId === "voiceover" || clipId === "end-card-voice" || clipId.startsWith("voice-clip-") : clipId.startsWith("music-");
}

// Mixes one bus of the emitter's resolved audio to a stereo float WAV with aideos-encode, the way the delivered mp4's audio is mixed.
async function mixStemNatively(film: Film, format: DeliveryFormat, stem: Stem, output: string, work: string): Promise<void> {
  await mixFilmAudioNatively(film, format, output, work, { keep: (clipId) => belongsToStem(clipId, stem), name: stem });
}

/**
 * Mixes the emitter's resolved audio of one format (every clip, or those `keep` admits) to a stereo float WAV with
 * `aideos-encode --mix-wav`: the native mixer the delivered mp4's audio goes through, with the same envelopes and mono upmix.
 */
export async function mixFilmAudioNatively(film: Film, format: DeliveryFormat, output: string, work: string, options: { keep?: (clipId: string) => boolean; name?: string } = {}): Promise<void> {
  const delivery = deliveryTimeline(film, format);
  const audio = resolveAudio(film, delivery);
  const fps = film.fps;
  const keep = options.keep ?? (() => true);
  const clips = audio.clips.filter((clip) => keep(clip.id)).map((clip) => {
    const source = audio.sources.find((entry) => entry.path === audio.assets.find((asset) => asset.id === clip.asset)?.path);
    if (!source) throw new Error(`emitted audio clip ${clip.id} has no source file`);
    return {
      path: resolveRepoPath(source.source),
      role: "voice",
      startSec: clip.startFrame / fps,
      durationSec: clip.durationFrames / fps,
      sourceStartSec: clip.sourceStartMs / 1000,
      gain: clip.gain,
      gainEnvelope: clip.gainEnvelope.map((key) => ({ timeSec: key.frame / fps, gain: key.value })),
      // The delivered film's upmix (native/aideos-render/src/video.rs): a mono source at -3.01 dB on each channel.
      monoUpmix: "panLaw",
    };
  });
  // Every gain and duck is already in each clip's envelope, so no speech needs measuring and nothing ducks twice.
  const plan = path.join(work, `${options.name ?? "mix"}-plan.json`);
  fs.writeFileSync(plan, JSON.stringify({ speech: [], clips }));
  await execute(encodeBinary(nativeRendererBinary()), ["--mix-wav", output, "--audio-plan", plan,
    "--duration-sec", String(delivery.totalFrames / fps)], { maxBuffer: 4 * 1024 * 1024, timeout: 10 * 60 * 1000 });
}

// Renders one bus through the Remotion Soundtrack component (the fallback for films the native mixer does not resolve yet).
async function renderStemWithRemotion(film: Film, format: DeliveryFormat, stem: Stem, output: string, work: string, publicDir: ReturnType<typeof stagePublicDir>): Promise<void> {
  const props = path.join(work, "props.json");
  fs.writeFileSync(props, JSON.stringify({ film, format, stem }));
  await execute("npx", ["remotion", "render", "src/dl/reviewAudio.tsx", "ReviewAudio", output,
    `--props=${props}`, "--codec=wav", "--log=error", "--concurrency=2",
    ...(publicDir ? [`--public-dir=${publicDir.dir}`] : [])],
  { cwd: ROOT, maxBuffer: 4 * 1024 * 1024, timeout: 30 * 60 * 1000 });
}

// Renders both buses through the production mixer so trims, envelopes, retiming, ducking and chapter overlaps match delivery.
export async function measureMusicUnderVoice(film: Film, format: DeliveryFormat, onProgress?: (message: string) => void): Promise<MusicUnderVoice> {
  const soundtrack = normalizeFilmSoundtrack(film);
  if (!soundtrack.sections.length && !film.audioClips?.some((clip) => clip.channel === "music")) return { status: "absent" };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-review-stems-"));
  let publicDir: ReturnType<typeof stagePublicDir> = null;
  try {
    const blocker = nativeStemBlocker(film, format);
    if (blocker) {
      onProgress?.(`measuring ${format} stems on Remotion: ${blocker}`);
      // The Remotion fallback needs the staged public directory; the native mixer reads the package files directly.
      publicDir = stagePublicDir();
    }
    const measurements: Record<Stem, number[]> = { narration: [], music: [] };
    for (const stem of ["narration", "music"] as const) {
      onProgress?.(`measuring ${format} ${stem} stem through the production mixer`);
      const output = path.join(work, `${stem}.wav`);
      if (blocker) await renderStemWithRemotion(film, format, stem, output, work, publicDir);
      else await mixStemNatively(film, format, stem, output, work);
      // Narration is read as 10 ms frames so speech is judged by the shared voice activity machine.
      measurements[stem] = await levels(output, stem === "narration" ? FRAME_SAMPLES : WINDOW_SAMPLES);
      fs.rmSync(output);
    }
    return compareStemFrames(measurements.narration, measurements.music);
  } catch (error) {
    return { status: "unavailable", reason: error instanceof Error ? error.message.slice(-2000) : String(error) };
  } finally {
    publicDir?.cleanup();
    fs.rmSync(work, { recursive: true, force: true });
  }
}
