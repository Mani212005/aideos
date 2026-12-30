/**
 * File Description: The `aideos delete`, `aideos restore` and `aideos deleted` commands. Deleting requires the owner's interactive terminal and typed confirmation so an agent or script cannot delete a film without the owner's yes. Personal films move atomically into videos/.deleted/; built-in examples are remembered in videos/.hidden-examples.json while examples/ stays untouched.
 * Inputs and outputs: film slug and terminal confirmation -> calls deleteFilm / restoreFilmBySlug / listDeletedFilms and prints where the film moved and how to restore it.
 * Used by: backend/cli.ts (registerFilmTrashCommands), bin/aideos.
 */

import fs from "node:fs";
import { createInterface } from "node:readline/promises";
import type { Command } from "commander";
import {
  deleteFilm,
  formatTrashLocation,
  listDeletedFilms,
  listHiddenExamples,
  restoreFilmBySlug,
} from "./filmTrash";
import { packageDir, readFilm } from "./filmStore";
import { isExamplePackage, readHiddenExamples } from "../videoPackageLoader";
import { SAFE_ID as FILM_ID } from "../studioRequest";

/** Registers `delete`, `restore` and `deleted` on the backend CLI. */
export function registerFilmTrashCommands(program: Command): void {
  program
    .command("delete")
    .description("Owner only: move a film to videos/.deleted (or hide a built-in example) from your own interactive terminal")
    .argument("<film>", "package slug under videos/ or built-in example slug")
    .action(async (slug: string) => {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new Error(
          "Deleting a film requires an interactive terminal. The owner runs this command themselves; an agent must ask first with aideos_propose_film_deletion.",
        );
      }
      if (!FILM_ID.test(slug)) {
        throw new Error(`"${slug}" is not a valid film id (lowercase letters, digits and dashes only).`);
      }
      const title = (() => {
        try {
          return readFilm(slug)?.title || slug;
        } catch {
          return slug;
        }
      })();
      const isExampleOnly = isExamplePackage(slug) && !readHiddenExamples().has(slug) && !fs.existsSync(packageDir(slug));
      console.log(`Film: ${title} (${slug})`);
      console.log(
        isExampleOnly
          ? "Action: hide this built-in example from your list (files in examples/ stay untouched)."
          : `Action: move the whole folder to ${formatTrashLocation()} (nothing is erased).`,
      );
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = (await terminal.question(`\nType "delete ${slug}" to confirm: `)).trim();
        if (answer !== `delete ${slug}`) throw new Error("Nothing was deleted.");
      } finally {
        terminal.close();
      }
      const receipt = deleteFilm(slug);
      if (receipt.trashPath) {
        console.log(`\nDeleted "${receipt.title}". Moved to ${receipt.trashPath}`);
      } else {
        console.log(`\nRemoved built-in example "${receipt.title}" from your list (files stay in examples/).`);
      }
      console.log(`To bring it back: aideos restore ${receipt.id}${receipt.trashName ? ` --entry ${receipt.trashName}` : ""}`);
    });

  program
    .command("restore")
    .description("Restore a deleted film from videos/.deleted (or unhide a built-in example)")
    .argument("<film>", "package slug to restore")
    .option("--entry <trashName>", "exact folder name inside videos/.deleted when multiple copies exist")
    .action((slug: string, opts: { entry?: string }) => {
      const restored = restoreFilmBySlug(slug, opts.entry);
      console.log(`Restored "${restored.title}" (${restored.id}).`);
    });

  program
    .command("deleted")
    .description("List deleted films kept in videos/.deleted and hidden built-in examples")
    .option("--json", "print machine-readable JSON")
    .action((opts: { json?: boolean }) => {
      const trashed = listDeletedFilms();
      const hiddenExamples = listHiddenExamples();
      if (opts.json) {
        console.log(JSON.stringify({ trashLocation: formatTrashLocation(), trashed, hiddenExamples }, null, 2));
        return;
      }
      console.log(`Deleted films folder: ${formatTrashLocation()}`);
      if (trashed.length === 0 && hiddenExamples.length === 0) {
        console.log("No deleted films or hidden examples.");
        return;
      }
      for (const entry of trashed) {
        console.log(`  ${entry.slug}  "${entry.title}"  deleted ${entry.deletedAt}  (${entry.trashName})`);
      }
      for (const slug of hiddenExamples) {
        console.log(`  ${slug}  (hidden built-in example)`);
      }
    });
}
