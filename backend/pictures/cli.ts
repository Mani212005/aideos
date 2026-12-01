/**
 * File Description: The `aideos pictures` commands of the illustrated stage. `status` lists every picture a film's design declares with its fingerprint and whether its image is cached, pinned (approved) or still to make, and prints the exact prompt for each one still to make. `add` stores a PNG made elsewhere (on the captain's Mac through Codex image generation) under the fingerprint of its current prompt, byte for byte with its provenance data, writes its record, and with `--pin` pins its sha256 in design.json (the approval). It refuses a different image for a fingerprint that already has one unless `--replace` is given; then the previous PNG and record are kept under sha256-suffixed names. `exhibit` stores a supplied original PNG byte for byte with its source record (see docs/GOOD_VIDEO.md "Supplied pictures"). Nothing here generates an image or calls an image service.
 * Inputs and outputs: a film id, a picture id and a PNG file -> the cache entry and record, an optional pin, and a status table on stdout.
 * Used by: backend/cli.ts (registerPictureCommands), bin/aideos (`aideos pictures status|add|exhibit`).
 */

import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { resolvePackageDir } from "../videoPackageLoader";
import { designSpecSchema } from "../designSpec/spec";
import { archivedPictureFiles, pictureFingerprint, pictureFiles, readCachedPicture, requestFor, storedPictureSha256, storePicture, type DeclaredPictures } from "./cache";
import { exhibitFiles, exhibitRights, storeExhibit, type ExhibitSource } from "./exhibits";
import { packageDir } from "../pipeline/filmStore";
import { composePicturePrompt, promptProblems } from "./policy";

/** Reads a film's design.json, its `pictures` block and the id of its plate (`background.picture`), or throws naming what is missing. */
function readDeclaredPictures(film: string): { pkg: string; designFile: string; raw: Record<string, unknown>; pictures: DeclaredPictures; plateId?: string } {
  const pkg = resolvePackageDir(film);
  const designFile = path.join(pkg, "design", "design.json");
  if (!fs.existsSync(designFile)) throw new Error(`no design at videos/${film}/design/design.json`);
  const raw = JSON.parse(fs.readFileSync(designFile, "utf8")) as Record<string, unknown>;
  const parsed = designSpecSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`design.json is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  if (!("pictures" in parsed.data) || !parsed.data.pictures) throw new Error(`design.json of ${film} declares no pictures`);
  const background = parsed.data.background;
  const plateId = background && "picture" in background ? background.picture : undefined;
  return { pkg, designFile, raw, pictures: parsed.data.pictures, plateId };
}

/** One line per declared picture: id, fingerprint and state, plus the prompt of each one still to make. */
export function pictureStatusLines(film: string): string[] {
  const { pkg, pictures, plateId } = readDeclaredPictures(film);
  const lines: string[] = [];
  for (const problem of promptProblems(pictures.style)) lines.push(`style paragraph ${problem}`);
  for (const item of pictures.items) {
    const request = requestFor(pictures, item, plateId);
    const fingerprint = pictureFingerprint(request);
    const cached = readCachedPicture(pkg, request);
    const state = !cached ? "to make" : !item.sha256 ? "cached, not pinned" : item.sha256 === cached.record.sha256 ? "pinned" : "cached, pin differs";
    lines.push(`${item.id.padEnd(16)} ${fingerprint} ${item.aspect.padEnd(5)} ${state}`);
    for (const problem of promptProblems(item.prompt)) lines.push(`  prompt ${problem}`);
    if (!cached) lines.push(...composePicturePrompt(pictures.style, item.prompt, request.role ?? "object").split("\n").map((line) => `  | ${line}`));
  }
  return lines;
}

/** Stores a PNG made elsewhere as the picture `pictureId` of a film, and pins it when asked; returns what it did. */
export function addPicture(film: string, pictureId: string, file: string, options: { seconds: number; pin?: boolean; replace?: boolean }): string {
  const { pkg, designFile, raw, pictures, plateId } = readDeclaredPictures(film);
  const item = pictures.items.find((i) => i.id === pictureId);
  if (!item) throw new Error(`design.json declares no picture "${pictureId}" (pictures: ${pictures.items.map((i) => i.id).join(", ")})`);
  const request = requestFor(pictures, item, plateId);
  const previousSha = storedPictureSha256(pkg, pictureFingerprint(request));
  const record = storePicture(pkg, request, fs.readFileSync(file), { seconds: options.seconds }, { replace: options.replace });
  const out = [`stored ${pictureId} as videos/${film}/${pictureFiles(record.fingerprint).png} (${record.width} x ${record.height}, sha256 ${record.sha256})`];
  if (previousSha && previousSha !== record.sha256) {
    out.push(`kept the previous image (sha256 ${previousSha}) as videos/${film}/${archivedPictureFiles(record.fingerprint, previousSha).png}; copy it back over ${pictureFiles(record.fingerprint).png} (and its .json record) to restore it`);
  }
  if (options.pin) {
    const items = ((raw.pictures as { items: Array<Record<string, unknown>> }).items);
    const entry = items.find((i) => i.id === pictureId)!;
    entry.sha256 = record.sha256;
    fs.writeFileSync(designFile, `${JSON.stringify(raw, null, 2)}\n`);
    out.push(`pinned ${pictureId} in design.json`);
  } else {
    out.push(`look at it, then pin it in design.json: "sha256": "${record.sha256}" (or rerun with --pin)`);
  }
  return out.join("\n");
}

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
    .action((film: string, id: string, file: string, options: { source: string; owner: string; capturedOn: string; rights: ExhibitSource["rights"]; approval?: string }) => {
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
    .action((film: string) => {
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
    .action((film: string, picture: string, file: string, options: { seconds: string; pin?: boolean; replace?: boolean }) => {
      const seconds = Number(options.seconds);
      if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`--seconds must be a non-negative number, got ${options.seconds}`);
      console.log(addPicture(film, picture, file, { seconds, pin: options.pin, replace: options.replace }));
    });
}
