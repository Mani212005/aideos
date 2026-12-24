/**
 * File Description: The `aideos gate` command: says whether a film is finished, and in plain sentences what stops it.
 * Inputs and outputs: a slug or an mp4 with its side files -> printed gate reports; exit 0 finished, 1 not finished, 2 when the gate could not run.
 * Used by: backend/cli.ts.
 */

import type { Command } from "commander";

interface GateCliOptions {
  format?: string;
  film?: string;
  words?: string;
  evidence?: string;
  title?: string;
  voice?: string;
  music?: string;
  effects?: string;
  json?: boolean;
}

// Adds `gate` to the CLI.
export function registerGateCommand(program: Command): void {
  program
    .command("gate")
    .description("Is this film finished? Checks the spoken call to action, the first 3 seconds, pace, sound effects and delivery rules; exit 1 when it is not finished")
    .argument("<target>", "a film slug under videos/ or the path of an mp4")
    .option("--format <format>", "check only long or reel")
    .option("--film <film.json>", "film data of a canvas mp4")
    .option("--words <file>", "word timings of the narration")
    .option("--evidence <file>", "cinema evidence signed for the mp4 (found beside it when omitted)")
    .option("--title <title>", "the video's title, when the target is an mp4 without film data")
    .option("--voice <wav>", "voice stem, at its level in the mix")
    .option("--music <wav>", "music stem, at its level in the mix")
    .option("--effects <wav>", "sound effects stem, at its level in the mix")
    .option("--json", "print the reports as JSON on stdout")
    .action(async (target: string, options: GateCliOptions) => {
      try {
        const { format } = options;
        if (format !== undefined && format !== "long" && format !== "reel") throw new Error("--format must be long or reel");
        const { formatGateReport, runExportGate } = await import("./index.js");
        const reports = await runExportGate({
          target, format, film: options.film, words: options.words, evidence: options.evidence, title: options.title,
          stems: { voice: options.voice, music: options.music, effects: options.effects },
          onProgress: (message) => console.error(`[gate] ${message}`),
        });
        console.log(options.json ? JSON.stringify(reports, null, 2) : reports.map(formatGateReport).join("\n\n"));
        if (reports.some((report) => !report.finished)) process.exitCode = 1;
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    });
}
