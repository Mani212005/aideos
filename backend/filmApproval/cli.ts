/**
 * File Description: The `aideos approval` commands: propose a film's channel, approach (drawn or 3D stage, with a plain-word reason), what the film is about, and music (a custom track names its file in public/), show the record, and confirm it in the owner's own terminal. Approval needs an interactive terminal and the typed phrase "approve <film>"; no flag, script or MCP tool can supply that consent. The Studio has a button for the same.
 * Inputs and outputs: film and channel arguments plus terminal confirmation -> printed choices and approval receipt.
 * Used by: backend/cli.ts (registerFilmApprovalCommands).
 */

import { userInfo } from "node:os";
import { createInterface } from "node:readline/promises";
import { Command, Option } from "commander";
import type { FilmDirection } from "../../src/dl/productionControls";
import { MUSIC_CHOICES, MUSIC_CHOICE_INFO, type MusicChoice } from "../../src/styleRecipes";
import { approvalApproachLabel, approvalDirection } from "./approach";
import type { FilmApproval } from "./record";

// Prints the saved choices and the owner receipt, or the next action unless the owner is already at the approve prompt.
function printRecord(record: FilmApproval, recordPath: string, atApprovePrompt = false): void {
  const direction = approvalDirection(record);
  console.log(`Film: ${record.film}`);
  if (record.about) console.log(`About: ${record.about}`);
  console.log(`Channel: ${record.channel}`);
  console.log(`Approach: ${approvalApproachLabel(direction)}${record.reason ? ` - ${record.reason}` : ""}`);
  console.log(`Music: ${MUSIC_CHOICE_INFO[record.music].label} (${record.music}${record.musicFile ? `: public/${record.musicFile}` : ""})`);
  if (record.approval) console.log(`Approved by ${record.approval.by} at ${record.approval.at}`);
  else if (!atApprovePrompt) console.log(`Waiting for the owner. The owner approves it beside the chat in the Studio, or in their own terminal with: aideos approval approve ${record.film}`);
  console.log(`Record: ${recordPath}`);
}

// Registers the approval commands on the backend CLI.
export function registerFilmApprovalCommands(program: Command): void {
  const approval = program.command("approval").description("Choose and confirm a film's channel, approach and music before it is authored");

  approval.command("propose")
    .description("Save the film's channel, approach and music for the owner to approve (replaces an earlier choice)")
    .argument("<film>", "package slug under videos/")
    .requiredOption("--channel <slug>", "local channel profile")
    .addOption(new Option("--direction <approach>", "proposed engine approach (canvas for drawn/mixed, cinema for 3D stage)").choices(["canvas", "cinema"]))
    .option("--reason <text>", "plain-word reason why drawn or 3D fits this film")
    .option("--about <text>", "short plain-word summary of what the film is about")
    .addOption(new Option("--music <choice>", "music choice").choices([...MUSIC_CHOICES]).default("engine-score"))
    .option("--music-file <file>", "the background-music file in public/ of --music custom-track")
    .action(async (slug: string, opts: { channel: string; direction?: FilmDirection; reason?: string; about?: string; music: MusicChoice; musicFile?: string }) => {
      const { approvalPath, proposeFilmApproval } = await import("./record");
      const record = proposeFilmApproval(slug, opts.channel, opts.music, {
        direction: opts.direction,
        reason: opts.reason,
        about: opts.about,
        musicFile: opts.musicFile,
        onReplacedInvalid: (problem) => console.log(`Replaced the old record, which could not be used: ${problem}`),
      });
      printRecord(record, approvalPath(record.film));
    });

  approval.command("show")
    .description("Show a film's recorded choices and approval")
    .argument("<film>", "package slug under videos/")
    .action(async (slug: string) => {
      const { approvalPath, readFilmApproval } = await import("./record");
      const record = readFilmApproval(slug);
      if (!record) throw new Error(`No proposal for "${slug}". Run: aideos approval propose ${slug} --channel <channel>`);
      printRecord(record, approvalPath(record.film));
    });

  approval.command("approve")
    .description("Owner only: confirm the shown choices in your own interactive terminal")
    .argument("<film>", "package slug under videos/")
    .action(async (slug: string) => {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new Error("Owner approval requires an interactive terminal. The owner runs this command themselves; an agent or script cannot approve.");
      }
      const { approvalPath, readFilmApproval, stampOwnerApproval } = await import("./record");
      const record = readFilmApproval(slug);
      if (!record) throw new Error(`No proposal for "${slug}". Run: aideos approval propose ${slug} --channel <channel>`);
      printRecord(record, approvalPath(record.film), true);
      if (record.approval) return;
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = (await terminal.question(`\nType "approve ${slug}" to confirm these choices: `)).trim();
        if (answer !== `approve ${slug}`) throw new Error("Approval was not recorded.");
        console.log("");
        const stamped = stampOwnerApproval(slug, record.revision, userInfo().username);
        printRecord(stamped, approvalPath(stamped.film));
      } finally {
        terminal.close();
      }
    });
}
