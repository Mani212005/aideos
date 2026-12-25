/**
 * File Description: The `aideos toolbox` command: every creative tool a film can use, short or in full.
 * Inputs and outputs: an optional area, tool id or search words -> printed tool list, or the cards as JSON.
 * Used by: backend/cli.ts (registerToolboxCommand).
 */

import type { Command } from "commander";

// Registers `aideos toolbox` on the backend CLI.
export function registerToolboxCommand(program: Command): void {
  program.command("toolbox")
    .description("Show every creative tool a film can use: looks, light, sound, voices and more")
    .argument("[what...]", "an area (music), a tool (light/dots) or any words (horror); leave out for the short list")
    .option("--json", "print the cards as JSON")
    .action(async (what: string[], options: { json?: boolean }) => {
      const { answerToolboxQuestion, findTools } = await import("./catalog");
      console.log(options.json ? JSON.stringify(findTools(what.join(" ")), null, 2) : answerToolboxQuestion(what.join(" ")));
    });
}
