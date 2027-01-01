/**
 * File Description: Create and edit brand facts in channel.json.
 * Inputs and outputs: Owner edits and revisions to atomic profile updates.
 * Used by: local Studio brand routes.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { brandFacts } from "../../src/dl/brand";
import { contrastRatio } from "../../src/dl/endCardLayout";
import { writeJsonAtomic } from "../fsAtomic";
import { slugify } from "../scriptIntake";
import { channelProfileSchema, parseChannelProfile, CHANNEL_SLUG_RE } from "./schema";
import { getChannelsDir, readChannelProfile, resolveChannelDir, resolveChannelProfilePath } from "./store";

export class BrandConflict extends Error {}

const name = channelProfileSchema.shape.displayName;
const editable = brandFacts.omit({ logo: true }).strict();
const update = z.strictObject({
  slug: channelProfileSchema.shape.slug, revision: z.string().min(1),
  displayName: name.optional(), brand: editable.optional(), removeLogo: z.boolean().optional(), clearVoice: z.boolean().optional(),
  clearLook: z.boolean().optional(),
});

function checkedPath(slug: string) {
  const file = resolveChannelProfilePath(slug);
  for (const part of [resolveChannelDir(slug), file]) {
    if (fs.lstatSync(part, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Invalid channel path");
  }
  return file;
}

function current(slug: string) {
  checkedPath(slug);
  const record = readChannelProfile(slug);
  const revision = createHash("sha256").update(JSON.stringify(record.raw)).digest("hex");
  return { ...record, revision };
}

export function readBrand(slug: string) {
  const { profile, revision } = current(slug);
  const { displayName, brand = {}, publishing } = profile;
  const colours = brand.colours;
  const warning = colours?.ink && contrastRatio(colours.ink, colours.paper ?? colours.accent) < 4.5
    ? "Hard to read on this colour" : null;
  return { slug, displayName, revision, brand, youtubeHandle: publishing.youtubeHandle, warning };
}

export function listBrands() {
  const root = getChannelsDir();
  const brands = [];
  const broken = [];
  for (const slug of fs.existsSync(root) ? fs.readdirSync(root).sort() : []) {
    if (!CHANNEL_SLUG_RE.test(slug)) continue;
    try {
      if (fs.existsSync(checkedPath(slug))) brands.push(readBrand(slug));
    } catch {
      broken.push(slug);
    }
  }
  return { brands, broken };
}

export function createBrand(input: unknown) {
  const { displayName, brand } = z.strictObject({ displayName: name, brand: editable.default({}) }).parse(input);
  const candidate = slugify(displayName);
  const slug = candidate && candidate !== "none" ? candidate : randomUUID();
  const file = checkedPath(slug);
  if (fs.existsSync(file)) throw new BrandConflict("That name is taken.");
  const profile = parseChannelProfile({
    slug, displayName, brand, identityMode: "multi-style-lab",
    visual: { defaultLens: "live-stage", allowedLenses: ["live-stage"], darkroomPreset: "clean" },
    audio: {}, format: { defaultAspect: "16:9" },
  });
  fs.mkdirSync(resolveChannelDir(slug), { recursive: true });
  writeJsonAtomic(file, profile);
  return readBrand(slug);
}

export function editBrand(input: unknown, logo?: Buffer) {
  const { slug, revision, displayName, brand, removeLogo, clearVoice, clearLook } = update.parse(input);
  const record = current(slug);
  if (record.revision !== revision) throw new BrandConflict("This brand changed. Reload before saving.");
  const facts = { ...record.raw.brand as Record<string, unknown> };
  for (const [key, value] of Object.entries(brand ?? {})) {
    facts[key] = Array.isArray(value) || key === "handles" || typeof value !== "object" ? value : { ...facts[key] as object, ...value };
  }
  if (removeLogo) delete facts.logo;
  if (clearLook) delete facts.look;
  if (clearVoice) delete facts.voice;
  if (logo) {
    const file = createHash("sha256").update(logo).digest("hex") + ".png";
    const dir = path.join(resolveChannelDir(slug), "assets");
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Invalid assets path");
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, file);
    if (!fs.lstatSync(target, { throwIfNoEntry: false })) fs.writeFileSync(target, logo, { flag: "wx" });
    else if (!fs.lstatSync(target).isFile()) throw new Error("Invalid logo path");
    facts.logo = file;
  }
  const next = { ...record.raw, displayName: displayName ?? record.profile.displayName, brand: facts };
  parseChannelProfile(next);
  writeJsonAtomic(record.filePath, next);
  return readBrand(slug);
}

export function readLogo(slug: string) {
  const logo = readBrand(slug).brand.logo;
  return logo ? readSavedLogo(slug, logo) : null;
}

// A film names immutable artwork, even after a replacement or removal in Settings.
export function readSavedLogo(slug: string, logo: string) {
  const channel = resolveChannelDir(slug);
  if (!fs.lstatSync(channel).isDirectory()) throw new Error("Invalid channel path");
  const dir = path.join(channel, "assets");
  const file = path.join(dir, brandFacts.shape.logo.unwrap().parse(logo));
  if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(file).isFile()) throw new Error("Invalid logo path");
  const bytes = fs.readFileSync(file);
  if (createHash("sha256").update(bytes).digest("hex") + ".png" !== logo) throw new Error("The saved logo changed.");
  return bytes;
}
