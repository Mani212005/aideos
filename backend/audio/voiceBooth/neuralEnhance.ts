/**
 * File Description: Discover and run the optional local Resemble Enhance worker.
 * Inputs and outputs: Local media, scratch directory and engine choice -> restored WAV or FFmpeg fallback.
 * Used by: studioPolish for voice-clean and voice-polish.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { environment } from "../../env";
import { spawnSyncBounded } from "../../proc";
import { runAudio } from "./analyzeRoom";

export type VoiceEngine = "auto" | "ffmpeg" | "neural";
export type VoiceBackend = "ffmpeg" | "mps" | "cpu";

// Keep CI and unit tests independent of installed ML packages and hardware.
function neuralPython(): string | undefined {
  if (environment.NODE_TEST_CONTEXT || environment.NODE_ENV === "test" || environment.CI === "true") return undefined;
  const python = environment.AIDEOS_NEURAL_PYTHON || path.join(os.homedir(), ".aideos/voice-booth-venv/bin/python");
  try {
    fs.accessSync(python, fs.constants.X_OK);
    if (fs.statSync(python).isFile()) return python;
  } catch {
    return undefined;
  }
}

// A forced neural run should report a missing runtime instead of silently changing engines.
function unavailable(engine: VoiceEngine): undefined {
  if (engine === "neural") throw new Error("Neural enhancement requires a local Python, resemble-enhance and cached stage 2 weights");
  return undefined;
}

// Decode arbitrary media locally, run inference, then restore the exact 48 kHz edit clock.
export function neuralEnhance(source: string, clean: string, engine: VoiceEngine): "mps" | "cpu" | undefined {
  if (engine === "ffmpeg") return undefined;
  const python = neuralPython();
  if (!python) return unavailable(engine);
  const work = path.dirname(clean);
  const mono = path.join(work, "mono.wav");
  const restored = path.join(work, "restored.wav");
  runAudio(["-v", "error", "-i", source, "-map", "0:a:0", "-map_metadata", "-1", "-ac", "1",
    "-ar", "48000", "-c:a", "pcm_f32le", mono]);
  const result = spawnSyncBounded(python, [path.join(__dirname, "neural_enhance.py"), mono, restored], {
    encoding: "utf8", timeout: 1800000, maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status === 3) return unavailable(engine);
  if (result.status !== 0) throw new Error(`Neural enhancement failed: ${result.stderr.slice(-1200)}`);
  const match = result.stdout.trim().match(/(mps|cpu) (\d+)$/);
  const samples = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(samples) || samples <= 0) throw new Error("Invalid neural enhancement result");
  runAudio(["-v", "error", "-i", restored, "-af", `aresample=48000,apad=whole_len=${samples},atrim=end_sample=${samples}`,
    "-c:a", "pcm_f32le", clean]);
  return match[1] === "mps" ? "mps" : "cpu";
}
