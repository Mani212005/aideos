/**
 * File Description: Render a non-destructive spoken recording edit with short crossfades.
 * Inputs and outputs: Local media, timing hints and polish options -> WAV or MP3 and source-to-preview map.
 * Used by: voice-clean and Voice Booth preview callers.
 */
import fs from "node:fs";
import path from "node:path";
import { environment } from "../../env";
import { execFileSyncBounded } from "../../proc";
import { analyzeRoom, runAudio } from "./analyzeRoom";
import { localWhisper } from "./localWhisper";
import type { VoiceEngine } from "./neuralEnhance";
import { studioPolish, type PolishMode } from "./studioPolish";
import { planTrim, RATE, transcriptWords, type KeptSegment, type Span, type Transcript, type TrimReport } from "./trimPlan";

export type { TrimReport, Transcript, KeptSegment } from "./trimPlan";
export interface TrimOptions {
  transcript?: Transcript;
  expectedLines?: string[];
  whisper?: boolean;
  polish?: boolean;
  mode?: PolishMode;
  engine?: VoiceEngine;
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
    const wav = path.join(work, "source.wav");
    const { duration, silence } = scan(source, wav);
    const local = options.transcript === undefined && options.whisper !== false
      ? localWhisper(wav, duration, silence) : undefined;
    const transcript = options.transcript ?? local ?? (options.whisper ? whisperTranscript(wav) : []);
    const words = transcriptWords(transcript, duration);
    const report = planTrim(duration, words, silence, options.expectedLines);
    report.transcriptSource = options.transcript !== undefined ? "supplied" : local ? "whisper-cli"
      : options.whisper ? "faster-whisper" : "silence-only";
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
      const originalRange = report.trimmedSilenceSec > 0 ? analyzeRoom(wav).lraLu : undefined;
      report.polishBackend = studioPolish(edit, target, options.mode, originalRange, options.engine).backend;
    } else fs.renameSync(edit, target);
    return report;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
