/**
 * File Description: Registers the `aideos character check|sheet` commands; each command loads its implementation only when it runs.
 * Inputs and outputs: CLI arguments (spec files or library ids) -> check reports or sheet PNGs printed and written; exit 1 on any failed check.
 * Used by: backend/cli.ts.
 */

import { callerWorkingDirectory } from "../paths";
import path from "node:path";
import type { Command } from "commander";
import { stageTreatmentSchema, type StageTreatment } from "../../src/dl/scene/materials/treatment";
import type { CharacterReport } from "./cli";

// Parses "x,y,units" into a stage placement.
function placementOption(value: string): { position: [number, number]; unitsToStage: number } {
  const [x, y, units] = value.split(",").map(Number);
  if (![x, y, units].every(Number.isFinite) || units <= 0) throw new Error(`--placement needs x,y,units (for example 940,1210,85), got "${value}"`);
  return { position: [x, y], unitsToStage: units };
}

// Registers the character command group on the aideos CLI.
export function registerCharacterCommands(program: Command): void {
  const character = program.command("character").description("Check, stamp and draw aideos.character/1 specs (characters are data; see characters/README.md)");
  character
    .command("check")
    .description("Validate character specs, naming every bad field; --stamp writes the content hash")
    .argument("<specs...>", "spec files or library character ids")
    .option("--stamp", "write the current content hash into each spec that is otherwise valid")
    .option("--json", "print the reports as JSON")
    .action(async (specs: string[], options: { stamp?: boolean; json?: boolean }) => {
      const { checkCharacterFile, formatCharacterReport } = await import("./cli");
      const { resolveSpecArgument } = await import("./sheet");
      const reports = specs.map((arg) => {
        try { return checkCharacterFile(resolveSpecArgument(arg), options); } catch (err) { return { file: arg, ok: false, stamped: false, errors: [err instanceof Error ? err.message : String(err)], warnings: [], notes: [] } satisfies CharacterReport; }
      });
      console.log(options.json ? JSON.stringify(reports, null, 2) : reports.map(formatCharacterReport).join("\n\n"));
      if (reports.some((r) => !r.ok)) process.exitCode = 1;
    });
  character
    .command("sheet")
    .description("Render the model sheet, expression sheet and receive stills (wide, reel, phase strip) in headless Chrome")
    .argument("<spec>", "spec file or library character id")
    .option("--out <dir>", "output directory (default .frames/characters/<id>)")
    .option("--placement <x,y,units>", "stage placement for the receive stills", placementOption)
    .option("--treatment <id>", "cel-v1 (default) or dots-v1", (value: string) => stageTreatmentSchema.parse(value))
    .option("--clamp", "clamp the receive to the character's limits instead of refusing it")
    .action(async (spec: string, options: { out?: string; placement?: { position: [number, number]; unitsToStage: number }; clamp?: boolean; treatment?: StageTreatment }) => {
      const { renderCharacterSheet, resolveSpecArgument } = await import("./sheet");
      const result = await renderCharacterSheet(resolveSpecArgument(spec), { outDir: options.out, treatment: options.treatment, placement: options.placement, policy: options.clamp ? "clamp" : "fail" });
      console.log(`${result.hashStatus}`);
      if (!result.retarget.ok) console.log(`receive-v1 not drawn: ${result.retarget.error}`);
      for (const w of result.retarget.warnings) console.log(`warn  ${w}`);
      for (const file of result.files) console.log(`wrote ${path.relative(callerWorkingDirectory(), file)}`);
    });
}
