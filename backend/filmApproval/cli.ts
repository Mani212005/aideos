/**
 * File Description: The `aideos approval` commands: list the three tested style recipes, propose a film's channel,
 * style and music (the legacy channel default when the channel allows no tested recipe; a custom track names its file
 * in public/), show the record, and confirm it in the owner's own terminal. Approval needs an interactive terminal and
 * the typed phrase "approve <film>"; no flag, script or MCP tool can supply that consent. The Studio has a button for the same.
 * Inputs and outputs: film and channel arguments plus terminal confirmation -> printed choices and approval receipt.
 * Used by: backend/cli.ts (registerFilmApprovalCommands).
 */

import { userInfo } from "node:os";
import { createInterface } from "node:readline/promises";
import { Command, Option } from "commander";
import {
  MUSIC_CHOICES, MUSIC_CHOICE_INFO, STYLE_DIALS, STYLE_DIAL_LABELS, STYLE_RECIPES, findStyleRecipe, musicChoicesFor, type MusicChoice,
} from "../../src/styleRecipes";
import { LEGACY_CHANNEL_DEFAULT } from "./constants";
import type { FilmApproval } from "./record";

// Prints the saved choices and the owner receipt, or the next action unless the owner is already at the approve prompt.
function printRecord(record: FilmApproval, recordPath: string, atApprovePrompt = false): void {
  const recipe = record.recipe ? findStyleRecipe(record.recipe) : undefined;
  console.log(`Film: ${record.film}`);
  console.log(`Channel: ${record.channel}`);
  if (record.recipe === null) {
    console.log(`Style: ${LEGACY_CHANNEL_DEFAULT} (channel "${record.channel}" allows none of the tested style recipes, so the film uses the channel's own lens and defaults)`);
  } else {
    console.log(`Style: ${recipe?.name ?? record.recipe} (${record.recipe})`);
    for (const dial of STYLE_DIALS) console.log(`  ${STYLE_DIAL_LABELS[dial]}: ${recipe?.dials[dial].label ?? record.dials?.[dial]}`);
  }
  console.log(`Music: ${MUSIC_CHOICE_INFO[record.music].label} (${record.music}${record.musicFile ? `: public/${record.musicFile}` : ""})`);
  if (record.approval) console.log(`Approved by ${record.approval.by} at ${record.approval.at}`);
  else if (!atApprovePrompt) console.log(`Waiting for the owner. The owner approves it beside the chat in the Studio, or in their own terminal with: aideos approval approve ${record.film}`);
  console.log(`Record: ${recordPath}`);
}

// Registers the approval commands on the backend CLI.
export function registerFilmApprovalCommands(program: Command): void {
  const approval = program.command("approval").description("Choose and confirm a film's channel, style and music before it is authored");

  approval.command("recipes")
    .description("List the tested style recipes and their five dials")
    .option("--channel <slug>", "show only the recipes this channel allows, and its default")
    .action(async ({ channel }: { channel?: string }) => {
      const store = channel ? await import("../channels/store") : undefined;
      const profile = channel && store ? store.loadChannelProfile(channel) : undefined;
      const recipes = profile && store ? store.channelAllowedRecipes(profile) : STYLE_RECIPES;
      const defaultRecipe = profile && store ? store.channelDefaultRecipe(profile)?.id : undefined;
      if (!recipes.length) {
        console.log(`Channel "${channel}" allows none of the tested style recipes. A film on it is proposed with the ${LEGACY_CHANNEL_DEFAULT} (the channel's own lens and defaults).`);
      }
      for (const recipe of recipes) {
        console.log(`\n${recipe.name} (${recipe.id})${recipe.id === defaultRecipe ? " [channel default]" : ""}`);
        console.log(`  ${recipe.summary}`);
        console.log(`  Direction: ${recipe.direction}`);
        for (const dial of STYLE_DIALS) {
          const setting = recipe.dials[dial];
          console.log(`  ${STYLE_DIAL_LABELS[dial]}: ${setting.label}${setting.fixed ? " (the engine's one setting today)" : ""}`);
        }
        console.log(`  Music: ${musicChoicesFor(recipe.direction).join(" or ")}`);
      }
    });

  approval.command("propose")
    .description("Save the film's channel, style and music for the owner to approve (replaces an earlier choice)")
    .argument("<film>", "package slug under videos/")
    .requiredOption("--channel <slug>", "local channel profile")
    .option("--recipe <id>", `tested style recipe (defaults to the channel's default; the ${LEGACY_CHANNEL_DEFAULT} when it allows none)`)
    .addOption(new Option("--music <choice>", "music choice").choices([...MUSIC_CHOICES]).default("engine-score"))
    .option("--music-file <file>", "the background-music file in public/ of --music custom-track")
    .action(async (slug: string, opts: { channel: string; recipe?: string; music: MusicChoice; musicFile?: string }) => {
      const { approvalPath, proposeFilmApproval } = await import("./record");
      const record = proposeFilmApproval(slug, opts.channel, opts.recipe, opts.music, {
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
