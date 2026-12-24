/**
 * File Description: Discover and run the optional local Resemble Enhance worker.
 * Inputs and outputs: Local media, scratch directory and engine choice -> restored WAV, or FFmpeg fallback with the plain reason the neural engine did not run.
 * Used by: studioPolish for voice-clean, voice-polish and the Studio Voice Booth.
 */
import path from "node:path";
import { environment } from "../../env";
import { spawnSyncBounded } from "../../proc";
import { runAudio } from "./analyzeRoom";
import { enhancerPython } from "./enhancerHome";

export type VoiceEngine = "auto" | "ffmpeg" | "neural";
export type VoiceBackend = "ffmpeg" | "mps" | "cpu";

/** Outcome of one neural attempt: the device that ran, or the plain reason it did not. */
export interface NeuralOutcome {
  device?: "mps" | "cpu";
  skipped?: string;
}

// Finds the local enhancer Python, or says why there is none. CI and unit tests never use installed ML packages or hardware.
function neuralPython(): { python?: string; reason?: string } {
  if (environment.NODE_TEST_CONTEXT || environment.NODE_ENV === "test" || environment.CI === "true") {
    return { reason: "the neural enhancer is not used in tests or CI" };
  }
  return enhancerPython();
}

// A forced neural run should report a missing runtime instead of silently changing engines.
function unavailable(engine: VoiceEngine, reason: string): NeuralOutcome {
  if (engine === "neural") throw new Error("Neural enhancement requires a local Python, resemble-enhance and cached stage 2 weights");
  return { skipped: reason };
}

// Decode arbitrary media locally, run inference, then restore the exact 48 kHz edit clock; says why when the neural engine did not run.
export function neuralEnhance(source: string, clean: string, engine: VoiceEngine): NeuralOutcome {
  if (engine === "ffmpeg") return { skipped: "the FFmpeg engine was chosen" };
  const { python, reason } = neuralPython();
  if (!python) return unavailable(engine, reason ?? "the neural enhancer is not installed on this machine");
  const work = path.dirname(clean);
  const mono = path.join(work, "mono.wav");
  const restored = path.join(work, "restored.wav");
  runAudio(["-v", "error", "-i", source, "-map", "0:a:0", "-map_metadata", "-1", "-ac", "1",
    "-ar", "48000", "-c:a", "pcm_f32le", mono]);
  const result = spawnSyncBounded(python, [path.join(__dirname, "neural_enhance.py"), mono, restored], {
    encoding: "utf8", timeout: 1800000, maxBuffer: 4 * 1024 * 1024,
  });
  if (result.status === 3) return unavailable(engine, "the neural enhancer is installed but its packages or model weights are missing (run: aideos voice-setup)");
  if (result.error || result.status !== 0) {
    // A crash must not cost the owner the take: automatic runs finish with FFmpeg and say so.
    const detail = result.error?.message ?? String(result.stderr ?? "").trim().split("\n").pop()?.slice(0, 300) ?? "";
    if (engine === "neural") throw new Error(`Neural enhancement failed: ${detail}`);
    return { skipped: `the neural enhancer stopped with an error (${detail || `exit ${result.status ?? result.signal}`})` };
  }
  const match = result.stdout.trim().match(/(mps|cpu) (\d+)$/);
  const samples = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(samples) || samples <= 0) throw new Error("Invalid neural enhancement result");
  runAudio(["-v", "error", "-i", restored, "-af", `aresample=48000,apad=whole_len=${samples},atrim=end_sample=${samples}`,
    "-c:a", "pcm_f32le", clean]);
  return { device: match[1] === "mps" ? "mps" : "cpu" };
}
