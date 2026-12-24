/**
 * File Description: Discover an offline whisper.cpp installation and align its word output to local speech.
 * Inputs and outputs: Decoded WAV and measured pauses -> word timings, or undefined when unavailable (with the reason from localWhisperStatus).
 * Used by: Voice Booth autoTrim and followVoice, backend/preview/voiceBoothRoutes.ts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { environment } from "../../env";
import { execFileSyncBounded } from "../../proc";
import type { TranscribedWord } from "../../transcribe";
import { runAudio } from "./analyzeRoom";
import type { Span } from "./trimPlan";

const resultSchema = z.object({ transcription: z.array(z.object({
  text: z.string(),
  offsets: z.object({ from: z.number(), to: z.number() }),
  tokens: z.array(z.object({ text: z.string(), t_dtw: z.number().optional() })).optional(),
})) });

// Look for a regular executable or a readable model, including symlinked Homebrew installations.
function available(file: string, mode: number): boolean {
  try {
    fs.accessSync(file, mode);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// Prefer an explicit model, then the local recorder model, then other cached Whisper weights.
export function cachedModel(home: string, override?: string): string | undefined {
  if (override) {
    const file = path.resolve(override);
    if (!available(file, fs.constants.R_OK)) throw new Error("AIDEOS_WHISPER_MODEL is not a readable file");
    return file;
  }
  const recorder = path.join(home, ".local/share/bolo/models/ggml-small.en.bin");
  if (available(recorder, fs.constants.R_OK)) return recorder;
  for (const dir of [".local/share/whisper", ".cache/whisper"]) {
    const root = path.join(home, dir);
    if (!fs.existsSync(root)) continue;
    for (const name of fs.readdirSync(root).sort()) {
      const file = path.join(root, name);
      if (/\.bin$/i.test(name) && !/silero|vad/i.test(name) && available(file, fs.constants.R_OK)) return file;
    }
  }
  return undefined;
}

// Place a boundary inside a nearby pause when a token straddles it.
function boundary(time: number, silence: Span[]): number {
  const gap = silence.find((item) => item.start <= time && item.end >= time);
  return gap ? (gap.start + gap.end) / 2 : time;
}

// Full JSON uses milliseconds for segment edges and centiseconds for aligned token anchors.
export function whisperWords(data: unknown, duration: number, silence: Span[]): TranscribedWord[] {
  const entries = resultSchema.parse(data).transcription.filter((item) => /[\p{L}\p{N}]/u.test(item.text));
  const anchors = entries.map((entry) => entry.tokens?.find((token) => /[\p{L}\p{N}]/u.test(token.text))?.t_dtw ?? -1);
  const words: TranscribedWord[] = [];
  let previous = 0;
  for (const [i, entry] of entries.entries()) {
    const current = anchors[i];
    const next = anchors[i + 1];
    const aligned = current >= 0 && next >= current;
    const start = i > 0 && anchors[i - 1] >= 0 && current >= anchors[i - 1]
      ? previous : Math.max(previous, entry.offsets.from / 1000);
    const edge = aligned ? (current + next) / 200 : entry.offsets.to / 1000;
    const end = Math.min(duration, boundary(edge, silence));
    if (end <= start) continue;
    previous = end;
    words.push({ word: entry.text.trim(), start, end });
  }
  return words;
}

/** Whether offline whisper.cpp alignment can run here, and the plain reason when it cannot. */
export interface LocalWhisperStatus {
  binary?: string;
  model?: string;
  reason?: string;
}

// Finds a whisper.cpp tool and a cached model without running anything; tests never use a real recognizer.
export function localWhisperStatus(tool: "whisper-cli" | "whisper-server" = "whisper-cli"): LocalWhisperStatus {
  if (environment.NODE_TEST_CONTEXT || environment.NODE_ENV === "test") return { reason: "local speech recognition is not used in tests" };
  const dirs = [...(environment.PATH ?? "").split(path.delimiter).filter(Boolean), "/opt/homebrew/bin"];
  const binary = dirs.map((dir) => path.join(dir, tool)).find((file) => available(file, fs.constants.X_OK));
  if (!binary) return { reason: `${tool} is not installed on this machine` };
  const model = cachedModel(os.homedir(), environment.AIDEOS_WHISPER_MODEL);
  if (!model) return { binary, reason: `${tool} has no cached model on this machine` };
  return { binary, model };
}

// Do not invoke a real recognizer from tests or download models. Installed decoder errors propagate.
export function localWhisper(wav: string, duration: number, silence: Span[]): TranscribedWord[] | undefined {
  const { binary, model } = localWhisperStatus();
  if (!binary || !model) return undefined;
  const prefix = path.join(path.dirname(wav), "recognition");
  runAudio(["-v", "error", "-i", wav, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", prefix + ".wav"]);
  // DTW needs flash attention disabled. Other model families still provide word offsets via -ml 1.
  const preset = path.basename(model).match(/^ggml-((?:tiny|base|small|medium)(?:\.en)?)(?:-q\w+)?\.bin$/)?.[1];
  const alignment = preset ? ["-nfa", "-dtw", preset] : [];
  execFileSyncBounded(binary, ["-m", model, "-f", prefix + ".wav", "-ml", "1", "-sow", "-ojf", "-of", prefix,
    ...alignment, "--prompt", "Um, uh, I, I think, um, that, that is, uh, well, hmm, a test."],
    { stdio: ["ignore", "ignore", "pipe"], timeout: 600000 });
  const words = whisperWords(JSON.parse(fs.readFileSync(prefix + ".json", "utf8")), duration, silence);
  if (!words.length) throw new Error("Local Whisper returned no timed speech. Use --no-whisper for silence only.");
  return words;
}
