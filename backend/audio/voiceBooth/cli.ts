/**
 * File Description: Register the local voice polish command and format its A/B report.
 * Inputs and outputs: CLI file arguments and cleanup mode -> mastered audio and optional metrics.
 * Used by: backend/cli.ts.
 */
import path from "node:path";
import { Option, type Command } from "commander";
import { environment } from "../../env";
import { callerWorkingDirectory } from "../../paths";
import type { RoomAnalysis } from "./analyzeRoom";
import { studioPolish, type PolishMode } from "./studioPolish";

// Keep measured programme levels distinct from room estimates.
function metrics(room: RoomAnalysis): string {
  return `${room.integratedLufs.toFixed(1)} LUFS | ${room.lraLu.toFixed(1)} LU LRA | ${room.truePeakDbtp.toFixed(1)} dBTP | estimated floor ${room.noiseFloorDb.toFixed(1)} dBFS | estimated SNR ${room.snrDb.toFixed(1)} dB`;
}

// Resolve paths relative to the invocation directory even when launched from outside the checkout.
export function registerVoicePolish(program: Command): void {
  program.command("voice-polish <input>")
    .description("Clean and master speech to -14 LUFS at 48 kHz")
    .requiredOption("--out <output>", "destination WAV or MP3")
    .addOption(new Option("--mode <mode>", "cleanup strength").choices(["adaptive", "quiet", "max-dry"]).default("adaptive"))
    .option("--report", "show before and after measurements")
    .action((input: string, options: { out: string; mode: PolishMode; report?: boolean }) => {
      const cwd = environment.AIDEOS_CALLER_CWD || callerWorkingDirectory();
      const output = path.resolve(cwd, options.out);
      const { before, after, strength } = studioPolish(path.resolve(cwd, input), output, options.mode);
      console.log(`Voice Booth (${options.mode}, ${strength}) -> ${output}`);
      if (options.report) console.log(`Before  ${metrics(before)}\nAfter   ${metrics(after)}`);
    });
}
