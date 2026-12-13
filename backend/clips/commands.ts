/**
 * File Description: Registers the `aideos clips add|list|pin` commands of the generated-clip take list; each command loads its implementation only when it runs. Nothing here generates a video or calls a video service: the connected agent makes the clip with its own native tool and hands the file over.
 * Inputs and outputs: CLI arguments (a film id, a shot id, a video file, its prompt, tool, model, seed and take) -> the take stored and optionally wired into the film, or the take list on stdout. A refusal prints its reason and exits 1; so does a pin refused after the take was stored (the take stays stored and the output says so).
 * Used by: backend/cli.ts, bin/aideos (`aideos clips add|list|pin`).
 */

import path from "node:path";
import type { Command } from "commander";
import { callerDirectory } from "../assets/cli";

/** Runs one command body and turns a refusal (take list or asset store) into a printed reason and exit code 1; anything else is rethrown. */
async function refusing(body: () => Promise<void>): Promise<void> {
  const [{ ClipRefusal }, { AssetRefusal }] = await Promise.all([import("./clips"), import("../assets/limits")]);
  try {
    await body();
  } catch (error) {
    if (!(error instanceof ClipRefusal) && !(error instanceof AssetRefusal)) throw error;
    console.error(`refused: ${error.message}`);
    process.exitCode = 1;
  }
}

/** Registers `clips-add`, `clips-list` and `clips-pin` on the backend CLI. */
export function registerClipCommands(program: Command): void {
  program
    .command("clips-add")
    .description("Store a video clip the connected agent made with its own tool as one take of a shot, with its prompt, tool, model and seed; the file is kept byte for byte")
    .argument("<film>", "film id under videos/")
    .argument("<shot>", "the shot id in film.json")
    .argument("<file>", "the video file, exactly as the agent's tool returned it (mp4, mov, m4v, webm or mkv)")
    .requiredOption("--prompt <text>", "the exact prompt given to the video tool")
    .requiredOption("--tool <label>", "the tool that made it, e.g. codex-video")
    .option("--model <name>", "the model the tool used")
    .option("--seed <seed>", "the seed the tool used")
    .option("--take <n>", "which try this is (default: one more than the highest take of the shot)")
    .option("--sha256 <hex>", "the sha256 the file is expected to have; a different file is refused")
    .option("--pin", "also make this take the one the film plays")
    .action(async (film: string, shot: string, file: string, options: { prompt: string; tool: string; model?: string; seed?: string; take?: string; sha256?: string; pin?: boolean }) => {
      await refusing(async () => {
        const [{ addClip, describeTakes, listClipTakes, rightsReminder }, { writablePackageDir }] = await Promise.all([import("./clips"), import("../assets/package")]);
        const pkg = writablePackageDir(film);
        const take = options.take === undefined ? undefined : Number(options.take);
        const result = await addClip(pkg, film, {
          shot, file: path.resolve(callerDirectory(), file), prompt: options.prompt, tool: options.tool, model: options.model, seed: options.seed,
          take, sha256: options.sha256, pin: options.pin, addedBy: "cli",
        });
        console.log(`${result.created ? "stored" : "already there"}  shot ${shot} take ${result.take.take}  asset ${result.take.assetId}  rights ${result.rights}  sha256 ${result.take.sha256}`);
        if (result.pinError !== null) {
          console.error(`pin refused: take ${result.take.take} was stored (unpinned), but the pin was refused: ${result.pinError}`);
          process.exitCode = 1;
        }
        console.log(result.pinned ? `pinned take ${result.take.take}: the film plays it in shot ${shot}` : `not pinned: run \`aideos clips pin ${film} ${shot} ${result.take.take}\` to make the film play it`);
        const reminder = rightsReminder(pkg, film, result.take.assetId);
        if (reminder) console.log(reminder);
        for (const line of describeTakes(listClipTakes(pkg, shot)[0])) console.log(`  ${line}`);
      });
    });

  program
    .command("clips-list")
    .description("List the takes of each shot (Try 1, Try 2, Final) with the pinned one marked")
    .argument("<film>", "film id under videos/")
    .argument("[shot]", "only this shot")
    .option("--json", "print the lists as JSON")
    .action(async (film: string, shot: string | undefined, options: { json?: boolean }) => {
      await refusing(async () => {
        const [{ describeTakes, listClipTakes }, { writablePackageDir }] = await Promise.all([import("./clips"), import("../assets/package")]);
        const lists = listClipTakes(writablePackageDir(film), shot);
        if (options.json) console.log(JSON.stringify(lists, null, 2));
        else if (lists.length === 0) console.log(`no clip takes in ${film}`);
        else for (const list of lists) for (const line of describeTakes(list)) console.log(line);
      });
    });

  program
    .command("clips-pin")
    .description("Make one take the one the film plays in its shot: its master is wired through the footage rule")
    .argument("<film>", "film id under videos/")
    .argument("<shot>", "the shot id in film.json")
    .argument("<take>", "the take number from `aideos clips list`")
    .action(async (film: string, shot: string, take: string) => {
      await refusing(async () => {
        const [{ ClipRefusal, pinClipTake, rightsReminder }, { writablePackageDir }] = await Promise.all([import("./clips"), import("../assets/package")]);
        const number = Number(take);
        if (!Number.isInteger(number)) throw new ClipRefusal("bad-input", `take must be a whole number, got ${take}`);
        const pkg = writablePackageDir(film);
        const pin = await pinClipTake(pkg, film, shot, number);
        console.log(`pinned take ${pin.take} of shot ${shot} (asset ${pin.assetId}, sha256 ${pin.sha256}); the film plays it`);
        const reminder = rightsReminder(pkg, film, pin.assetId);
        if (reminder) console.log(reminder);
      });
    });
}
