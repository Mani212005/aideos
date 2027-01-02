/**
 * File Description: Small CLI command (`aideos runs <film>`) that reads a film's private lasting JSONL run log and prints where the time of its runs went (thinking/waiting vs tools, silence gaps, retries, limits, tokens when reported, and slowest tools).
 * Inputs and outputs: film slug and optional --run / --json flags -> plain timing summary on stdout or JSON array.
 * Used by: backend/cli.ts, backend/agentBridge/runLog.test.ts.
 */

import type { Command } from "commander";

/** Registers `aideos runs <film>` on the main CLI program. */
export function registerRunLogCommand(program: Command): void {
  program
    .command("runs <film>")
    .description("Show where the time of a film's model runs went (reads the private per-film JSONL run log)")
    .option("--run <runId>", "show only one run id")
    .option("--json", "output structured JSON summary")
    .action(async (film: string, options: { run?: string; json?: boolean }) => {
      const [{ FILM_ID }, { formatRunLogSummary, readRunLog, runLogPath, summarizeRunLog }] = await Promise.all([
        import("../pipeline/filmStore"),
        import("./runLog"),
      ]);
      if (!FILM_ID.test(film)) {
        console.error(`"${film}" is not a valid film id (lowercase letters, digits and dashes).`);
        process.exitCode = 1;
        return;
      }
      const entries = readRunLog(film);
      const summaries = summarizeRunLog(entries, options.run);
      if (options.json) {
        console.log(JSON.stringify({ film, logFile: runLogPath(film), runs: summaries }, null, 2));
        return;
      }
      console.log(formatRunLogSummary(film, summaries));
    });
}
