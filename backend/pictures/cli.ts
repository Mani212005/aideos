/**
 * File Description: The `aideos pictures status` and `add` implementation of the illustrated stage (the commands are registered in commands.ts). `status` lists every picture a film's design declares with its fingerprint and whether its image is cached, pinned (approved) or still to make, and prints the exact prompt for each one still to make. `add` stores a PNG made elsewhere (on the owner's Mac through Codex image generation) under the fingerprint of its current prompt, byte for byte with its provenance data, writes its record, and with `--pin` pins its sha256 in design.json (the approval). It also records the model, seed, take number and the exact prompt the agent gave its tool when they are passed, `takes` lists every stored image of a picture as Try 1, Try 2 and so on, and `pin-take` makes a chosen take the pinned one. It refuses a different image for a fingerprint that already has one unless `--replace` is given; then the previous PNG and record are kept under sha256-suffixed names. `exhibit` stores a supplied original PNG byte for byte with its source record. Nothing here generates an image or calls an image service.
 * Inputs and outputs: a film id, a picture id and a PNG file -> the cache entry and record, an optional pin, and a status table on stdout.
 * Used by: backend/pictures/commands.ts (the `aideos pictures status|add|takes|pin-take` commands, which bin/aideos runs), backend/mcp/takeTools.ts (`aideos_add_picture`, `aideos_list_takes`, `aideos_pin_take`), backend/studioChat/{chat,store}.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { resolvePackageDir } from "../videoPackageLoader";
import { designSpecSchema } from "../designSpec/spec";
import { ALPHA_FLOOR } from "./bounds";
import { archivedPictureFiles, listPictureTakes, pictureFingerprint, pictureFiles, readCachedPicture, requestFor, selectPictureTake, storedPictureSha256, storePicture, type DeclaredPictures, type PictureTake } from "./cache";
import { composePicturePrompt, promptProblems } from "./policy";
import { decodePng } from "./png";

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
  for (const problem of promptProblems(pictures.style, pictures.items.flatMap((item) => item.words ?? []))) lines.push(`style paragraph ${problem}`);
  for (const item of pictures.items) {
    const request = requestFor(pictures, item, plateId);
    const fingerprint = pictureFingerprint(request);
    const cached = readCachedPicture(pkg, request);
    const state = !cached ? "to make" : !item.sha256 ? "cached, not pinned" : item.sha256 === cached.record.sha256 ? "pinned" : "cached, pin differs";
    lines.push(`${item.id.padEnd(16)} ${fingerprint} ${item.aspect.padEnd(5)} ${state}`);
    for (const problem of promptProblems(item.prompt, item.words)) lines.push(`  prompt ${problem}`);
    if (!cached) lines.push(...composePicturePrompt(pictures.style, item.prompt, request.role ?? "object", item.words).split("\n").map((line) => `  | ${line}`));
  }
  return lines;
}

/** What the agent that made a picture reports besides its bytes (all optional, recorded in the picture's record). */
export interface PictureHandover {
  seconds: number;
  pin?: boolean;
  replace?: boolean;
  model?: string;
  seed?: string;
  take?: number;
  /** The exact prompt the agent gave its tool when it differs from the composed prompt. */
  givenPrompt?: string;
  /** The tool the agent used; it must equal the label the design declares for this picture (the tool is fingerprinted). */
  tool?: string;
}

/** Writes a picture's pin (its approved sha256) into design.json. */
function pinInDesign(designFile: string, raw: Record<string, unknown>, pictureId: string, sha256: string): void {
  const items = ((raw.pictures as { items: Array<Record<string, unknown>> }).items);
  const entry = items.find((i) => i.id === pictureId)!;
  entry.sha256 = sha256;
  fs.writeFileSync(designFile, `${JSON.stringify(raw, null, 2)}\n`);
}

/** The declared picture `pictureId` and its request, or an error that lists the declared ids. */
function declaredPicture(film: string, pictureId: string) {
  const declared = readDeclaredPictures(film);
  const item = declared.pictures.items.find((i) => i.id === pictureId);
  if (!item) throw new Error(`design.json declares no picture "${pictureId}" (pictures: ${declared.pictures.items.map((i) => i.id).join(", ")})`);
  return { ...declared, item, request: requestFor(declared.pictures, item, declared.plateId) };
}

// Whether an image has a pixel that lets the stage show through.
function hasSeeThroughPixels(png: Buffer): boolean {
  const { rgba } = decodePng(png);
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] <= ALPHA_FLOOR) return true;
  return false;
}

/** What `addPicture` did. */
export interface AddPictureResult {
  /** What it did, one line per step. */
  message: string;
  /** The take number the image was stored as. */
  take: number;
  /** True when design.json now pins this image. */
  pinned: boolean;
  /** Why a requested pin failed after the image was stored (the image stays stored, unpinned), or null. */
  pinError: string | null;
}

/** Stores a PNG made elsewhere as the picture `pictureId` of a film, and pins it when asked; a failed pin leaves the image stored and is reported in `pinError`. */
export function addPicture(film: string, pictureId: string, file: string, options: PictureHandover): AddPictureResult {
  const { pkg, designFile, raw, request } = declaredPicture(film, pictureId);
  if (request.tool === "aideos-metal") throw new Error("Use aideos_trace_picture or aideos pictures trace to draw Metal pictures.");
  if (options.tool !== undefined && options.tool.trim() !== request.tool) {
    throw new Error(`the design declares the tool "${request.tool}" for picture "${pictureId}", not "${options.tool.trim()}"; the tool is part of the picture's fingerprint, so name the real tool in design.json (pictures.tool, or the picture's own "tool") and add the picture again`);
  }
  const previousSha = storedPictureSha256(pkg, pictureFingerprint(request)), png = fs.readFileSync(file);
  if (request.cutout !== "none" && !hasSeeThroughPixels(png)) {
    throw new Error(`the design declares picture "${pictureId}" as cut out ("${request.cutout}"), but this image has no see-through pixel and would stand in the film as a bare box. Give an image with real transparency, or set its cutout to "none" in design.json and let it fill the whole frame or sit in a drawn frame`);
  }
  const record = storePicture(pkg, request, png, {
    seconds: options.seconds, model: options.model, seed: options.seed, take: options.take, givenPrompt: options.givenPrompt,
  }, { replace: options.replace });
  const out = [`stored ${pictureId} as take ${record.take} at videos/${film}/${pictureFiles(record.fingerprint).png} (${record.width} x ${record.height}, sha256 ${record.sha256})`];
  if (previousSha && previousSha !== record.sha256) {
    out.push(`kept the previous image (sha256 ${previousSha}) as videos/${film}/${archivedPictureFiles(record.fingerprint, previousSha).png}; copy it back over ${pictureFiles(record.fingerprint).png} (and its .json record) to restore it, or run \`aideos pictures pin-take ${film} ${pictureId} <take>\``);
  }
  let pinError: string | null = null;
  if (options.pin) {
    try {
      pinInDesign(designFile, raw, pictureId, record.sha256);
      out.push(`pinned ${pictureId} in design.json`);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      pinError = error.message;
      out.push(`pin refused: take ${record.take} was stored (not pinned), but pinning it in design.json failed: ${pinError}; fix the cause, then run \`aideos pictures pin-take ${film} ${pictureId} ${record.take}\``);
    }
  } else {
    out.push(`look at it, then pin it in design.json: "sha256": "${record.sha256}" (or rerun with --pin)`);
  }
  return { message: out.join("\n"), take: record.take, pinned: options.pin === true && pinError === null, pinError };
}

/** The take list of one declared picture, oldest first, with whether each take is the current image and the pinned one. */
export function pictureTakes(film: string, pictureId: string): Array<PictureTake & { pinned: boolean }> {
  const { pkg, item, request } = declaredPicture(film, pictureId);
  return listPictureTakes(pkg, request).map((take) => ({ ...take, pinned: item.sha256 === take.record.sha256 }));
}

/** One line per take of a picture: its number, whether it is the pinned one, the model and seed it came from, its date and its sha256. */
export function pictureTakeLines(film: string, pictureId: string): string[] {
  const takes = pictureTakes(film, pictureId);
  if (takes.length === 0) return [`${pictureId} has no stored image yet`];
  return takes.map((t) => `take ${t.take}  ${t.pinned ? "pinned " : t.current ? "current" : "kept   "}  ${t.record.tool}${t.record.model ? ` ${t.record.model}` : ""}${t.record.seed ? ` seed ${t.record.seed}` : ""}  ${t.record.createdAt}  sha256 ${t.record.sha256}`);
}

/** Makes take `take` of a picture the approved one: it becomes the current image and its sha256 is pinned in design.json; returns what it did. */
export function pinPictureTake(film: string, pictureId: string, take: number): string {
  const { pkg, designFile, raw, request } = declaredPicture(film, pictureId);
  const chosen = selectPictureTake(pkg, request, take);
  pinInDesign(designFile, raw, pictureId, chosen.record.sha256);
  return `pinned take ${chosen.take} of ${pictureId} (sha256 ${chosen.record.sha256}) in design.json`;
}

/** Makes the take each declared picture is pinned to the current one again, after a design went back to earlier pins. Every other take stays stored. */
export function showPinnedTakes(film: string): void {
  let declared: ReturnType<typeof readDeclaredPictures>;
  try {
    declared = readDeclaredPictures(film);
  } catch {
    // A design without pictures, or one today's reader refuses, pins nothing.
    return;
  }
  for (const item of declared.pictures.items) {
    const request = requestFor(declared.pictures, item, declared.plateId);
    const pinned = item.sha256 && listPictureTakes(declared.pkg, request).find((take) => take.record.sha256 === item.sha256);
    if (!pinned || pinned.current) continue;
    selectPictureTake(declared.pkg, request, pinned.take);
  }
}
