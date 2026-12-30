/**
 * File Description: Register local voice cleanup and polish commands with preview reports, including the hidden Booth clean-up and word recognition the Studio runs in child processes.
 * Inputs and outputs: CLI file arguments and cleanup mode -> mastered audio and optional metrics (with --booth-room: a 16-bit master plus one JSON report of what ran and the measured before/after levels on stdout; voice-words: the timed words, or the reason there are none, as JSON on stdout).
 * Used by: backend/cli.ts and backend/preview/voiceBoothRoutes.ts (spawns `voice-clean --booth-room`) and takeWords.ts (spawns `voice-words`).
 */
import fs from "node:fs";
import { z } from "zod";
import { transcriptSchema } from "./trimPlan";
import type { VoiceEngine } from "./neuralEnhance";
import { localWhisper } from "./localWhisper";
import { autoTrim, cleanBoothTake } from "./autoTrim";
import { setupEnhancer } from "./setupEnhancer";
import { scriptSplit } from "./scriptSplit";
import path from "node:path";
import { Option, type Command } from "commander";
import { callerDirectory } from "../../paths";
import type { RoomAnalysis } from "./analyzeRoom";
import { studioPolish, type PolishMode } from "./studioPolish";

// Keep measured programme levels distinct from room estimates.
function metrics(room: RoomAnalysis): string {
  return `${room.integratedLufs.toFixed(1)} LUFS | ${room.lraLu.toFixed(1)} LU LRA | ${room.truePeakDbtp.toFixed(1)} dBTP | estimated floor ${room.noiseFloorDb.toFixed(1)} dBFS | estimated SNR ${room.snrDb.toFixed(1)} dB`;
}

// Resolve paths relative to the invocation directory even when launched from outside the checkout.
export function registerVoicePolish(program: Command): void {
  program.command("voice-clean <input>")
    .description("Trim pauses and timed speech mistakes, optionally master the result")
    .requiredOption("--out <output>", "destination WAV or MP3")
    .option("--script <file>", "expected script or Markdown for retake matching and reading decks")
    .option("--words <file>", "JSON words or segments with start and end seconds")
    .option("--whisper", "require local recognition, allowing cached faster-whisper as fallback")
    .option("--no-whisper", "disable automatic local whisper-cli recognition")
    .option("--polish", "master the cleaned audio for broadcast")
    .option("--keep-timing", "make no cuts, so the output keeps the input timing exactly (for a narration a film is timed to)")
    .addOption(new Option("--engine <engine>", "local enhancement engine").choices(["auto", "ffmpeg", "neural"]).default("auto"))
    .addOption(new Option("--mode <mode>", "polish strength").choices(["adaptive", "quiet", "max-dry"]).default("adaptive"))
    .option("--report", "print the edit map and optional reading decks as JSON")
    // The Studio Voice Booth runs this in a child process so its server never blocks; not a user option.
    .addOption(new Option("--booth-room <room>", "Voice Booth cleanup for this room").choices(["quiet", "busy"]).hideHelp())
    .addOption(new Option("--booth-edits <file>", "Reading deck and reversible edits for a Booth take").hideHelp())
    .action((input: string, options: { out: string; boothEdits?: string; script?: string; words?: string; whisper?: boolean;
      polish?: boolean; mode: PolishMode; engine: VoiceEngine; report?: boolean; keepTiming?: boolean; boothRoom?: "quiet" | "busy" }) => {
      const cwd = callerDirectory();
      const output = path.resolve(cwd, options.out);
      if (options.boothRoom) {
        const file = options.boothEdits && path.resolve(cwd, options.boothEdits);
        const edits = file ? z.object({
          expectedLines: z.array(z.string()), restoredStarts: z.array(z.number().nonnegative()), transcript: transcriptSchema.optional(),
        }).parse(JSON.parse(fs.readFileSync(file, "utf8"))) : undefined;
        const booth = cleanBoothTake(path.resolve(cwd, input), output, {
          ...edits,
          onTranscript: (transcript) => {
            if (file && edits && !edits.transcript) fs.writeFileSync(file, JSON.stringify({ ...edits, transcript }));
          },
          // Plain lines before the one JSON report.
          onStep: (step) => console.log(`step ${step}`),
          onProgress: (detail) => console.error(`[voice-clean] ${detail}`),
          room: options.boothRoom, whisper: options.whisper, keepTiming: options.keepTiming,
        });
        console.log(JSON.stringify(booth));
        return;
      }
      const decks = options.script ? scriptSplit(fs.readFileSync(path.resolve(cwd, options.script), "utf8")) : undefined;
      const transcript = options.words ? JSON.parse(fs.readFileSync(path.resolve(cwd, options.words), "utf8")) : undefined;
      const report = autoTrim(path.resolve(cwd, input), output, {
        transcript, expectedLines: decks?.longDeck.map((line) => line.text), whisper: options.whisper,
        polish: options.polish, mode: options.mode, engine: options.engine, keepTiming: options.keepTiming,
        onProgress: (detail) => console.error(`[voice-clean] ${detail}`),
      });
      if (options.report) console.log(JSON.stringify({ ...report, ...decks }, null, 2));
      else console.log(`Voice Booth ${report.rawDurationSec.toFixed(2)}s -> ${report.cleanedDurationSec.toFixed(2)}s (${output})`);
      if (report.transcriptSource === "silence-only" && !report.keptTiming) {
        console.error(`Silence only: ${report.whisperSkipped ?? "local Whisper disabled or unavailable"}.`);
      }
      if (report.continuity) {
        const c = report.continuity;
        console.error(`Room tone filled ${c.roomToneFilledSec.toFixed(2)}s in ${c.digitalGapsFilled} gap(s); lowered ${c.breathsLowered} breath(s).`);
      }
      if (report.neuralSkipped) console.error(`Polished with FFmpeg: ${report.neuralSkipped}.`);
    });
  // The Studio Voice Booth runs this in a child process so its server never waits for whisper-cli; not a user command.
  program.command("voice-words <input>", { hidden: true })
    .description("Print the timed words of a WAV as JSON; recognition files are written beside the input")
    .requiredOption("--duration <seconds>", "length of the input", Number)
    .action((input: string, options: { duration: number }) => {
      try {
        console.log(JSON.stringify({ words: localWhisper(input, options.duration, []) }));
      } catch (error) {
        console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    });
  program.command("voice-setup")
    .description("Install the local neural voice enhancer the Voice Booth uses (about 1.7 GB, stays on this machine)")
    .action(async () => {
      console.log(`Voice enhancer ready in ${await setupEnhancer()}`);
    });
  program.command("voice-polish <input>")
    .description("Clean and master speech for broadcast at 48 kHz")
    .requiredOption("--out <output>", "destination WAV or MP3")
    .addOption(new Option("--engine <engine>", "local enhancement engine").choices(["auto", "ffmpeg", "neural"]).default("auto"))
    .addOption(new Option("--mode <mode>", "cleanup strength").choices(["adaptive", "quiet", "max-dry"]).default("adaptive"))
    .option("--report", "show before and after measurements")
    .action((input: string, options: { out: string; mode: PolishMode; engine: VoiceEngine; report?: boolean }) => {
      const cwd = callerDirectory();
      const output = path.resolve(cwd, options.out);
      const { before, after, strength, backend } = studioPolish(path.resolve(cwd, input), output, options.mode, options.engine);
      const label = backend === "ffmpeg" ? `ffmpeg, ${options.mode}, ${strength}` : `neural, ${backend}`;
      console.log(`Voice Booth (${label}) -> ${output}`);
      if (options.report) console.log(`Before  ${metrics(before)}\nAfter   ${metrics(after)}`);
    });
}
