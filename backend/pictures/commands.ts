/**
 * File Description: Registers the `aideos pictures status|add|takes|pin-take|exhibit` commands of the illustrated stage; each command loads its implementation only when it runs. Nothing here generates an image or calls an image service.
 * Inputs and outputs: CLI arguments (a film id, a picture or exhibit id, a PNG file) -> the cache or exhibit entry written, and a status table or summary on stdout.
 * Used by: backend/cli.ts, bin/aideos (`aideos pictures status|add|takes|pin-take|exhibit`).
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { exhibitRights } from "./exhibitRights";
import type { ExhibitSource } from "./exhibits";

/** Registers `pictures-status`, `pictures-add` and `pictures-exhibit` on the backend CLI. */
export function registerPictureCommands(program: Command): void {
  program
    .command("pictures-exhibit")
    .description("Store an original local PNG with its source record, and print the sha256 pin for design.json exhibits")
    .argument("<film>", "the id of an existing film package")
    .argument("<exhibit>", "the id to use in design.json exhibits")
    .argument("<file>", "absolute path of the original PNG")
    .requiredOption("--source <url>", "HTTP(S) source URL")
    .requiredOption("--owner <name>", "publisher or original creator")
    .requiredOption("--captured-on <date>", "date of capture (YYYY-MM-DD)")
    .requiredOption("--rights <class>", exhibitRights.join(", "))
    .option("--approval <reference>", "owner approval for this particular amber exhibit")
    .action(async (film: string, id: string, file: string, options: { source: string; owner: string; capturedOn: string; rights: ExhibitSource["rights"]; approval?: string }) => {
      const { packageDir } = await import("../pipeline/filmStore");
      const { exhibitFiles, storeExhibit } = await import("./exhibits");
      const pkg = packageDir(film);
      if (!fs.existsSync(path.join(pkg, "film.json"))) throw new Error(`Film "${film}" has no package to hold the exhibit.`);
      if (!path.isAbsolute(file)) throw new Error("Use the absolute path of the original PNG.");
      const record = storeExhibit(pkg, id, fs.readFileSync(file), {
        url: options.source, owner: options.owner, capturedOn: options.capturedOn, rights: options.rights, approval: options.approval,
      });
      console.log(`Stored videos/${film}/${exhibitFiles(id).png} (${record.width} x ${record.height}, sha256 ${record.sha256})`);
    });

  program
    .command("pictures-status")
    .description("List a film's declared pictures: fingerprint, and whether each is cached, pinned or still to make (with its prompt)")
    .argument("<film>", "film id under videos/")
    .action(async (film: string) => {
      const { pictureStatusLines } = await import("./cli");
      console.log(pictureStatusLines(film).join("\n"));
    });
  program
    .command("pictures-add")
    .description("Store a PNG made elsewhere as one of a film's declared pictures, byte for byte, with its record")
    .argument("<film>", "film id under videos/")
    .argument("<picture>", "the picture id in design.json pictures.items")
    .argument("<file>", "the PNG file, exactly as the generator returned it")
    .requiredOption("--seconds <s>", "how long the generation took, in seconds")
    .option("--pin", "also pin its sha256 in design.json (approve it)")
    .option("--replace", "store a different image over an existing one for the same prompt (the previous PNG and record are kept under sha256-suffixed names)")
    .option("--model <name>", "the model the image tool used, recorded with the picture")
    .option("--seed <seed>", "the seed the image tool used, recorded with the picture")
    .option("--take <n>", "which try this is (default: one more than the highest stored)")
    .option("--given-prompt <text>", "the exact prompt given to the image tool, when it differs from the composed prompt")
    .option("--tool <label>", "the tool that made it; must equal the label design.json declares for this picture")
    .action(async (film: string, picture: string, file: string, options: { seconds: string; pin?: boolean; replace?: boolean; model?: string; seed?: string; take?: string; givenPrompt?: string; tool?: string }) => {
      const seconds = Number(options.seconds);
      if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`--seconds must be a non-negative number, got ${options.seconds}`);
      const take = options.take === undefined ? undefined : Number(options.take);
      if (take !== undefined && (!Number.isInteger(take) || take < 1)) throw new Error(`--take must be a whole number from 1, got ${options.take}`);
      const { addPicture } = await import("./cli");
      const result = addPicture(film, picture, file, { seconds, pin: options.pin, replace: options.replace, model: options.model, seed: options.seed, take, givenPrompt: options.givenPrompt, tool: options.tool });
      console.log(result.message);
      if (result.pinError !== null) process.exitCode = 1;
    });

  program
    .command("pictures-takes")
    .description("List every stored take of one picture (Try 1, Try 2, ...) with which is pinned")
    .argument("<film>", "film id under videos/")
    .argument("<picture>", "the picture id in design.json pictures.items")
    .action(async (film: string, picture: string) => {
      const { pictureTakeLines } = await import("./cli");
      console.log(pictureTakeLines(film, picture).join("\n"));
    });

  program
    .command("pictures-pin-take")
    .description("Make one stored take of a picture the approved one: it becomes the current image and its sha256 is pinned in design.json")
    .argument("<film>", "film id under videos/")
    .argument("<picture>", "the picture id in design.json pictures.items")
    .argument("<take>", "the take number from `aideos pictures takes`")
    .action(async (film: string, picture: string, take: string) => {
      const number = Number(take);
      if (!Number.isInteger(number) || number < 1) throw new Error(`take must be a whole number from 1, got ${take}`);
      const { pinPictureTake } = await import("./cli");
      console.log(pinPictureTake(film, picture, number));
    });
}
