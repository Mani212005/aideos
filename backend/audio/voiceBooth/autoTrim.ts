/**
 * File Description: Render a non-destructive spoken recording edit: room tone over digital gaps, lowered breaths, crossfaded cuts and optional mastering. The input is never written.
 * Inputs and outputs: Local media, timing hints and polish options -> WAV or MP3, source-to-output map and a report of what really ran.
 * Used by: aideos voice-clean, the Studio Voice Booth (backend/preview/voiceBoothRoutes.ts) and its film-narration cleanup.
 */
import fs from "node:fs";
import path from "node:path";
import { environment } from "../../env";
import { execFileSyncBounded } from "../../proc";
import { analyzeRoom, runAudio } from "./analyzeRoom";
import { hearInPieces, localWhisper, localWhisperStatus } from "./localWhisper";
import type { VoiceEngine } from "./neuralEnhance";
import { readSamples, writeFloatWav } from "./sampleFiles";
import { alignWordsToAcousticPauses, findPauses, findQuietValleys, hushPauses } from "./speechPauses";
import { studioPolish, type PolishMode } from "./studioPolish";
import { addFalseStarts, mergeVerbatimIslands, planTrim, RATE, transcriptWords, type CleanupStep, type KeptSegment, type Span, type Transcript, type TrimReport } from "./trimPlan";
import { improveContinuity, mapSpansThroughEdit, measureCleanliness, type CleanlinessMetrics } from "./voiceContinuity";

export interface TrimOptions {
  onStep?: (step: CleanupStep) => void;
  /** Optional plain-language progress note (e.g., when running the second hearing on short pauses). */
  onProgress?: (detail: string) => void;
  transcript?: Transcript;
  expectedLines?: string[];
  restoredStarts?: number[];
  onTranscript?: (words: Transcript) => void;
  whisper?: boolean;
  polish?: boolean;
  mode?: PolishMode;
  engine?: VoiceEngine;
  /** Make no cut at all, so the output keeps the source timing exactly (for a narration a film is already timed to). */
  keepTiming?: boolean;
  /** Full narration treatment (Voice Booth and film narration): quiet pauses of natural length and a broadcast voice tone. */
  narration?: boolean;
  /** Enforce Pause-Only Cut snapping on every speech cut (also enabled automatically for local ASR and narration). */
  pauseOnly?: boolean;
}

// Retain the explicit offline Python fallback for installations without whisper.cpp.
function whisperTranscript(wav: string): Transcript {
  if (environment.NODE_TEST_CONTEXT || environment.NODE_ENV === "test") throw new Error("Real ASR is disabled in tests");
  const python = environment.AIDEOS_STT_PYTHON || "python3";
  const result = execFileSyncBounded(python, [path.join(__dirname, "whisper.py"), wav], {
    encoding: "utf8", maxBuffer: 32 * 1024 * 1024, env: { ...environment, HF_HUB_OFFLINE: "1" },
  });
  return JSON.parse(result);
}

// Decode once to a known sample clock and measure quiet intervals across all channels.
function scan(source: string, wav: string): { duration: number; silence: Span[] } {
  const { stderr } = runAudio(["-i", source, "-map", "0:a:0", "-map_metadata", "-1",
    "-af", "aresample=48000,aformat=channel_layouts=mono|stereo,silencedetect=noise=-45dB:d=0.06",
    "-c:a", "pcm_f32le", "-rf64", "auto", wav]);
  const samples = Number(execFileSyncBounded("ffprobe", ["-v", "error", "-select_streams", "a:0",
    "-show_entries", "stream=duration_ts", "-of", "csv=p=0", wav], { encoding: "utf8" }));
  if (!Number.isSafeInteger(samples) || samples <= 0) throw new Error("Recording has no audio samples");
  const duration = samples / RATE;
  const silence: Span[] = [];
  let start: number | undefined;
  for (const match of stderr.matchAll(/silence_(start|end):\s*([\d.e+-]+)/g)) {
    if (match[1] === "start") start = Number(match[2]);
    else if (start !== undefined) {
      silence.push({ start, end: Math.min(duration, Number(match[2])) });
      start = undefined;
    }
  }
  if (silence.some((gap) => gap.start === 0 && duration - gap.end < 1 / RATE)) throw new Error("Recording is silent");
  return { duration, silence };
}

// Chain sample-accurate linear crossfades, avoiding gain spikes on correlated material.
function stitchGraph(segments: KeptSegment[]): string {
  const filters: string[] = [];
  if (segments.length > 1) {
    filters.push(`[0:a]asplit=${segments.length}` + segments.map((_, i) => `[s${i}]`).join(""));
  }
  for (const [i, segment] of segments.entries()) {
    const source = segments.length === 1 ? "[0:a]" : `[s${i}]`;
    const trim = `atrim=start_sample=${Math.round(segment.start * RATE)}:end_sample=${Math.round(segment.end * RATE)}`;
    filters.push(`${source}${trim},asetpts=PTS-STARTPTS[${i ? "part" : "mix"}${i}]`);
    if (i) {
      const samples = Math.round(segment.crossfadeSec * RATE);
      const join = samples ? `acrossfade=ns=${samples}:c1=tri:c2=tri` : "concat=n=2:v=0:a=1";
      filters.push(`[mix${i - 1}][part${i}]${join}[mix${i}]`);
    }
  }
  return filters.join(";");
}

// Publish only after a complete edit and optional mastering pass have succeeded.
export function autoTrim(input: string, output: string, options: TrimOptions = {}): TrimReport {
  const source = fs.realpathSync(input);
  const target = path.resolve(output);
  const ext = path.extname(target).toLowerCase();
  if (![".wav", ".mp3"].includes(ext)) throw new Error("Output must be .wav or .mp3");
  if (fs.existsSync(target) && fs.realpathSync(target) === source) throw new Error("Choose a separate output file");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const work = fs.mkdtempSync(path.join(path.dirname(target), ".voice-clean-"));
  try {
    const decoded = path.join(work, "source.wav");
    const { duration, silence } = scan(source, decoded);
    const autoWhisper = options.transcript === undefined && options.whisper !== false;
    options.onStep?.("words");
    options.onProgress?.("Hearing the full recording");
    const local = autoWhisper ? localWhisper(decoded, duration, silence) : undefined;
    const transcript = options.transcript ?? local ?? (options.whisper ? whisperTranscript(decoded) : []);
    let words = transcriptWords(transcript, duration);
    const { samples, channels } = readSamples(decoded);
    const acousticPauses = findPauses(samples, RATE, channels, words);
    const valleys = findQuietValleys(samples, RATE, channels);
    if (local && !options.keepTiming) {
      if (options.expectedLines?.length) {
        options.onProgress?.("Checking short pieces for repeated starts (second hearing)");
        words = addFalseStarts(words, hearInPieces(decoded, duration, silence, acousticPauses), options.expectedLines);
      } else if (acousticPauses.length > 0) {
        options.onProgress?.("Checking short pauses for repeated starts (second hearing)");
        words = mergeVerbatimIslands(words, hearInPieces(decoded, duration, silence, acousticPauses, true), acousticPauses);
      }
      words = alignWordsToAcousticPauses(words, acousticPauses, valleys, duration);
    } else if (options.pauseOnly && words.length > 0) {
      words = alignWordsToAcousticPauses(words, acousticPauses, valleys, duration);
    }
    options.onTranscript?.(words);
    options.onStep?.("cuts");
    const useAcousticPauses = Boolean(options.narration || options.pauseOnly || local);
    const pauses = useAcousticPauses ? acousticPauses : [];
    const snapValleys = useAcousticPauses && (pauses.length > 0 || valleys.length > 0) ? valleys : undefined;
    // Cuts come from the pauses of the recording as it was; keepTiming makes none at all.
    const report = options.keepTiming ? planTrim(duration, [], [])
      : planTrim(duration, words, silence, options.expectedLines, pauses.length ? pauses : undefined, options.restoredStarts, snapValleys);
    if (options.keepTiming) report.keptTiming = true;
    report.transcriptSource = options.transcript !== undefined ? "supplied" : local ? "whisper-cli"
      : options.whisper ? "faster-whisper" : "silence-only";
    if (report.transcriptSource === "silence-only") {
      report.whisperSkipped = autoWhisper ? localWhisperStatus().reason ?? "whisper-cli was not used" : "local recognition was turned off";
    }
    // Room tone over digital gaps and lowered breaths, always, on a scratch copy of the decoded take.
    let wav = decoded;
    const continuity = improveContinuity(samples, RATE, channels, words);
    report.continuity = continuity.report;
    report.breaths = continuity.breaths.map(({ start, end }) => ({ start, end }));
    const hush = hushPauses(continuity.samples, RATE, channels, pauses);
    if (hush.hushed > 0) report.hushedPauses = { count: hush.hushed, maxReductionDb: Number(hush.maxReductionDb.toFixed(1)) };
    if (continuity.report.breathsLowered > 0 || continuity.report.digitalGapsFilled > 0 || hush.hushed > 0) {
      wav = path.join(work, "continuity.wav");
      writeFloatWav(hush.samples, channels, wav);
    }
    const edit = path.join(work, options.polish ? "trim.wav" : "trim" + ext);
    const codec = options.polish ? ["pcm_f32le"] : ext === ".mp3" ? ["libmp3lame", "-b:a", "256k"] : ["pcm_s24le"];
    const graph = stitchGraph(report.keptSegments);
    const filters = ["-filter_complex", graph];
    // Large sessions can exceed the OS argument limit. Use FFmpeg's file option for those.
    if (graph.length > 96000) {
      const file = path.join(work, "stitch.txt");
      fs.writeFileSync(file, graph);
      filters.splice(0, 2, "-/filter_complex", file);
    }
    runAudio(["-v", "error", "-i", wav, ...filters,
      "-map", `[mix${report.keptSegments.length - 1}]`, "-c:a", ...codec, edit]);
    if (options.polish) {
      options.onStep?.("sound");
      // Shortened pauses hide the room and change the R128 windows: measure both on the uncut take.
      const original = report.trimmedSilenceSec > 0 ? analyzeRoom(wav) : undefined;
      const polished = studioPolish(edit, target, options.mode, options.engine, original, options.narration);
      report.polishBackend = polished.backend;
      if (polished.tone) report.tone = polished.tone;
      if (polished.neuralSkipped) report.neuralSkipped = polished.neuralSkipped;
      if (polished.backend === "ffmpeg") report.polishStrength = polished.strength;
    } else fs.renameSync(edit, target);
    return report;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** One Booth cleanup: what ran, and the raw take and master measured the same way. */
export interface BoothCleanResult {
  report: TrimReport;
  measured: { raw: CleanlinessMetrics; master: CleanlinessMetrics };
}

// The Voice Booth's whole cleanup for one take: autoTrim with polish (quiet room: never lighter than moderate, busy room: strongest),
// a 48 kHz mono 16-bit master (the narration format films read), and raw and master measured alike. The input is only read.
export function cleanBoothTake(
  input: string,
  output: string,
  options: Pick<TrimOptions, "whisper" | "keepTiming" | "transcript" | "onTranscript" | "expectedLines" | "restoredStarts" | "onStep" | "onProgress"> & { room: "quiet" | "busy" },
): BoothCleanResult {
  if (path.extname(output).toLowerCase() !== ".wav") throw new Error("The Booth master must be a .wav file");
  const target = path.resolve(output);
  const cleaned = path.join(path.dirname(target), `.${path.basename(target, ".wav")}.cleaning.wav`);
  try {
    const report = autoTrim(input, cleaned, {
      polish: true, narration: true, engine: "auto", mode: options.room === "busy" ? "max-dry" : "clean",
      ...options,
    });
    options.onStep?.("check");
    runAudio(["-v", "error", "-y", "-i", cleaned, "-af", "aresample=48000:dither_method=triangular",
      "-ac", "1", "-c:a", "pcm_s16le", target]);
    const breaths = report.breaths ?? [];
    const raw = readSamples(input);
    const master = readSamples(target);
    return {
      report,
      measured: {
        raw: measureCleanliness(raw.samples, RATE, raw.channels, breaths),
        master: measureCleanliness(master.samples, RATE, master.channels, mapSpansThroughEdit(breaths, report.keptSegments)),
      },
    };
  } finally {
    fs.rmSync(cleaned, { force: true });
  }
}
