/**
 * File Description: The `aideos approval` commands: list the three tested style recipes with their sample stills,
 * propose a film's channel, style and music, show the record, confirm it in the owner's own terminal, and re-render the
 * sample stills. Approval needs an interactive terminal and the typed phrase "approve <film>"; no flag, script or MCP
 * tool can supply that consent.
 * Inputs and outputs: film and channel arguments plus terminal confirmation -> printed choices, approval receipt, sample PNGs.
 * Used by: backend/cli.ts (registerFilmApprovalCommands).
 */

import { userInfo } from "node:os";
import { createInterface } from "node:readline/promises";
import { Command, Option } from "commander";
import {
  MUSIC_CHOICES, MUSIC_CHOICE_INFO, STYLE_DIALS, STYLE_DIAL_LABELS, STYLE_RECIPES, findStyleRecipe, musicChoicesFor, type MusicChoice,
} from "../../src/styleRecipes";
import { channelAllowedRecipes, channelDefaultRecipe, loadChannelProfile } from "../channels/store";
import { approvalPath, proposeFilmApproval, readFilmApproval, stampOwnerApproval, type FilmApproval } from "./record";
import { renderStyleRecipeSamples, styleRecipeSamplePath } from "./samples";

// Prints the saved choices and the owner receipt, or the next action unless the owner is already at the approve prompt.
function printRecord(record: FilmApproval, atApprovePrompt = false): void {
  const recipe = findStyleRecipe(record.recipe);
  console.log(`Film: ${record.film}`);
  console.log(`Channel: ${record.channel}`);
  console.log(`Style: ${recipe?.name ?? record.recipe} (${record.recipe})`);
  for (const dial of STYLE_DIALS) console.log(`  ${STYLE_DIAL_LABELS[dial]}: ${recipe?.dials[dial].label ?? record.dials[dial]}`);
  if (recipe) console.log(`  Sample: ${styleRecipeSamplePath(recipe)}`);
  console.log(`Music: ${MUSIC_CHOICE_INFO[record.music].label} (${record.music})`);
  if (record.approval) console.log(`Approved by ${record.approval.by} at ${record.approval.at}`);
  else if (!atApprovePrompt) console.log(`Waiting for the owner. The owner confirms in their own terminal with: aideos approval approve ${record.film}`);
  console.log(`Record: ${approvalPath(record.film)}`);
}

// Registers the approval commands on the backend CLI.
export function registerFilmApprovalCommands(program: Command): void {
  const approval = program.command("approval").description("Choose and confirm a film's channel, style and music before it is authored");

  approval.command("recipes")
    .description("List the tested style recipes, their five dials and the sample still of each")
    .option("--channel <slug>", "show only the recipes this channel allows, and its default")
    .action(({ channel }: { channel?: string }) => {
      const profile = channel ? loadChannelProfile(channel) : undefined;
      const recipes = profile ? channelAllowedRecipes(profile) : STYLE_RECIPES;
      const defaultRecipe = profile ? channelDefaultRecipe(profile)?.id : undefined;
      if (!recipes.length) console.log(`Channel "${channel}" allows none of the tested style recipes.`);
      for (const recipe of recipes) {
        console.log(`\n${recipe.name} (${recipe.id})${recipe.id === defaultRecipe ? " [channel default]" : ""}`);
        console.log(`  ${recipe.summary}`);
        console.log(`  Direction: ${recipe.direction}`);
        for (const dial of STYLE_DIALS) {
          const setting = recipe.dials[dial];
          console.log(`  ${STYLE_DIAL_LABELS[dial]}: ${setting.label}${setting.fixed ? " (the engine's one setting today)" : ""}`);
        }
        console.log(`  Music: ${musicChoicesFor(recipe).join(" or ")}`);
        console.log(`  Sample: ${styleRecipeSamplePath(recipe)}`);
      }
    });

  approval.command("propose")
    .description("Save the film's channel, style and music for the owner to approve (replaces an earlier choice)")
    .argument("<film>", "package slug under videos/")
    .requiredOption("--channel <slug>", "local channel profile")
    .option("--recipe <id>", "tested style recipe (defaults to the channel's default)")
    .addOption(new Option("--music <choice>", "music choice").choices([...MUSIC_CHOICES]).default("engine-score"))
    .action((slug: string, opts: { channel: string; recipe?: string; music: MusicChoice }) => {
      printRecord(proposeFilmApproval(slug, opts.channel, opts.recipe, opts.music));
    });

  approval.command("show")
    .description("Show a film's recorded choices and approval")
    .argument("<film>", "package slug under videos/")
    .action((slug: string) => {
      const record = readFilmApproval(slug);
      if (!record) throw new Error(`No proposal for "${slug}". Run: aideos approval propose ${slug} --channel <channel>`);
      printRecord(record);
    });

  approval.command("approve")
    .description("Owner only: confirm the shown choices in your own interactive terminal")
    .argument("<film>", "package slug under videos/")
    .action(async (slug: string) => {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new Error("Owner approval requires an interactive terminal. The owner runs this command themselves; an agent or script cannot approve.");
      }
      const record = readFilmApproval(slug);
      if (!record) throw new Error(`No proposal for "${slug}". Run: aideos approval propose ${slug} --channel <channel>`);
      printRecord(record, true);
      if (record.approval) return;
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = (await terminal.question(`\nType "approve ${slug}" to confirm these choices: `)).trim();
        if (answer !== `approve ${slug}`) throw new Error("Approval was not recorded.");
        console.log("");
        printRecord(stampOwnerApproval(slug, record.revision, userInfo().username));
      } finally {
        terminal.close();
      }
    });

  approval.command("samples")
    .description("Re-render the sample still of every tested recipe (Style Scout frames and native canvas stills)")
    .option("--out <dir>", "write the strips here instead of docs/style-recipes")
    .action(async ({ out }: { out?: string }) => {
      for (const file of await renderStyleRecipeSamples(out)) console.log(file);
    });
}
