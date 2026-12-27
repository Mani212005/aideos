/**
 * File Description: Local private channel profile store rooted at ~/.aideos/channels/ (with AIDEOS_CHANNELS_DIR override) plus pipeline/review default resolvers, the lens a channel really uses (never a stub), and the tested style recipes a channel allows and proposes by default.
 * Inputs and outputs: Channel slugs and template options -> stored channel.json files, ChannelProfile listings, and resolved pipeline/review defaults.
 * Used by: backend/channels/cli.ts, backend/pipeline/run.ts, backend/pipeline/director.ts, backend/review/review.ts, scripts/render_active.ts, backend/filmApproval/record.ts, backend/server/routes/projects.ts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FilmDirection } from "../../src/dl/productionControls";
import { writeJsonAtomic } from "../fsAtomic";
import { environment } from "../env";
import type { ProductionFormat } from "../pipeline/types";
import type { TtsBackendName } from "../tts";
import { STYLE_RECIPES, findStyleRecipe, type StyleRecipe } from "../../src/styleRecipes";
import {
  CHANNEL_FALLBACK_LENS,
  CHANNEL_TEMPLATE_IDS,
  CHANNEL_STUB_LENSES,
  assertValidChannelSlug,
  parseChannelProfile,
  type ChannelLens,
  type ChannelProfile,
  type ChannelTemplateId,
} from "./schema";
import { channelRules, rulesText, type ChannelRules } from "./rules";
import { createProfileFromTemplate, type ChannelInitOverrides } from "./templates/index";

/** Pipeline, render, and review defaults derived from a ChannelProfile. */
export interface ResolvedChannelDefaults {
  profile: ChannelProfile;
  channelDir: string;
  visualBiblePath: string;
  ttsBackend: TtsBackendName;
  voice: string;
  formats: ProductionFormat[];
  direction?: FilmDirection;
  allowSilencePauses: boolean;
  silenceToleranceSec: number;
  /** The lens the channel really uses: its saved default, or live-stage when the saved default is a stub. */
  lens: ChannelLens;
  /** The tested recipe a film on this channel is proposed with by default, or null when the channel allows none (the legacy channel default). */
  defaultRecipe: StyleRecipe | null;
  /** Plain-language notices about the profile (for example a saved stub default lens that was replaced). */
  notices: string[];
}

/** Result returned when initializing a channel folder on disk. */
export interface ChannelInitResult {
  profile: ChannelProfile;
  channelDir: string;
  profilePath: string;
  visualBibleDir: string;
}

// Resolves the global private channels directory (~/.aideos/channels or AIDEOS_CHANNELS_DIR).
export function getChannelsDir(): string {
  const override = environment.AIDEOS_CHANNELS_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), ".aideos", "channels");
}

// Resolves the directory of one named channel profile after validating its slug.
export function resolveChannelDir(slug: string): string {
  const valid = assertValidChannelSlug(slug);
  return path.join(getChannelsDir(), valid);
}

// Resolves the channel.json path for one named channel profile.
export function resolveChannelProfilePath(slug: string): string {
  return path.join(resolveChannelDir(slug), "channel.json");
}

// Reads one channel file as written and as checked, enforcing slug match.
function readChannelProfile(slug: string) {
  const valid = assertValidChannelSlug(slug);
  const filePath = resolveChannelProfilePath(valid);
  if (!fs.existsSync(filePath)) {
    throw new Error(
      `Channel "${valid}" not found at ${filePath}. Run "aideos channel list" or "aideos channel init ${valid} --template <template>".`,
    );
  }
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
  const profile = parseChannelProfile(raw);
  if (profile.slug !== valid) {
    throw new Error(`Channel profile slug "${profile.slug}" does not match directory "${valid}" (${filePath}).`);
  }
  return { filePath, raw, profile };
}

// Loads one channel profile, with only the fields the schema knows.
export function loadChannelProfile(slug: string): ChannelProfile {
  return readChannelProfile(slug).profile;
}

// Lists all valid channel profiles stored in the local channels directory, sorted by slug.
export function listChannelProfiles(): ChannelProfile[] {
  const root = getChannelsDir();
  if (!fs.existsSync(root)) return [];
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const profiles: ChannelProfile[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const filePath = path.join(root, entry.name, "channel.json");
    if (!fs.existsSync(filePath)) continue;
    profiles.push(loadChannelProfile(entry.name));
  }
  profiles.sort((a, b) => a.slug.localeCompare(b.slug));
  return profiles;
}

// Changes only the rules of a saved channel. The rest of the file stays as written, also settings aideos does not know.
export function updateChannelRules(slug: string, change: (rules: ChannelRules) => ChannelRules): void {
  const { filePath, raw, profile } = readChannelProfile(slug);
  const { rules } = parseChannelProfile({ ...profile, rules: change(channelRules(profile)) });
  writeJsonAtomic(filePath, { ...raw, rules });
}

// Creates a new local channel profile and its visual-bible directory outside Git.
export function initChannelProfile(
  slug: string,
  templateId: ChannelTemplateId,
  options: ChannelInitOverrides & { force?: boolean } = {},
): ChannelInitResult {
  const { force, ...overrides } = options;
  const profile = createProfileFromTemplate(slug, templateId, overrides);
  const channelDir = resolveChannelDir(profile.slug);
  const profilePath = path.join(channelDir, "channel.json");
  const visualBibleDir = path.join(channelDir, profile.visual.visualBibleDir ?? "visual-bible");

  if (fs.existsSync(profilePath) && !force) {
    throw new Error(`Channel "${profile.slug}" already exists at ${profilePath}. Pass --force to overwrite.`);
  }

  fs.mkdirSync(visualBibleDir, { recursive: true });
  fs.writeFileSync(profilePath, `${JSON.stringify(profile, null, 2)}\n`, "utf8");

  const bibleReadme = path.join(visualBibleDir, "README.md");
  if (!fs.existsSync(bibleReadme)) {
    fs.writeFileSync(
      bibleReadme,
      [
        `# ${profile.displayName} - Visual Bible`,
        "",
        `Store private reference plates, palettes, recurring props, and style notes for channel "${profile.slug}" here.`,
        "This folder lives outside Git under ~/.aideos/channels/ so personal brand assets never leak into source control.",
        "",
      ].join("\n"),
      "utf8",
    );
  }

  return { profile, channelDir, profilePath, visualBibleDir };
}

// Returns the lens a channel really uses: a saved stub default (an older multi-style-lab profile) falls back to live-stage.
export function effectiveChannelLens(profile: ChannelProfile): { lens: ChannelLens; notice?: string } {
  const saved = profile.visual.defaultLens;
  if (!CHANNEL_STUB_LENSES.includes(saved)) return { lens: saved };
  return {
    lens: CHANNEL_FALLBACK_LENS,
    notice:
      `channel "${profile.slug}" names "${saved}" as its default lens, a stub that always throws; using "${CHANNEL_FALLBACK_LENS}" instead. ` +
      `Fix the profile with: aideos channel init ${profile.slug} --template <template> --lens ${CHANNEL_FALLBACK_LENS} --force`,
  };
}

// Lists the tested recipes a channel allows: those whose lens is in the channel's allowed lenses.
export function channelAllowedRecipes(profile: ChannelProfile): StyleRecipe[] {
  return STYLE_RECIPES.filter((recipe) => profile.visual.allowedLenses.includes(recipe.channelLens));
}

// Returns the direction a lens renders through: the live stage is canvas, every other visual world is shot-directed Cinema.
function lensDirection(lens: ChannelLens): FilmDirection {
  return lens === "live-stage" ? "canvas" : "cinema";
}

// Returns the channel's default recipe: its saved default when allowed, else the first allowed recipe in the direction
// of the channel's effective lens, else the first allowed recipe, else null (the channel allows none).
export function channelDefaultRecipe(profile: ChannelProfile): StyleRecipe | null {
  const allowed = channelAllowedRecipes(profile);
  const saved = profile.visual.defaultRecipe ? findStyleRecipe(profile.visual.defaultRecipe) : undefined;
  if (saved && allowed.includes(saved)) return saved;
  const direction = lensDirection(effectiveChannelLens(profile).lens);
  return allowed.find((recipe) => recipe.direction === direction) ?? allowed[0] ?? null;
}

// Resolves a channel slug into concrete defaults for production, rendering, and review silence gates.
export function resolveChannelDefaults(slug: string): ResolvedChannelDefaults {
  const profile = loadChannelProfile(slug);
  const channelDir = resolveChannelDir(profile.slug);
  const visualBiblePath = path.join(channelDir, profile.visual.visualBibleDir ?? "visual-bible");
  const defaultFormat: ProductionFormat = profile.format.defaultAspect === "9:16" ? "reel" : "long";
  const { lens, notice } = effectiveChannelLens(profile);
  const savedRecipe = profile.visual.defaultRecipe ? findStyleRecipe(profile.visual.defaultRecipe) : undefined;

  // A saved default recipe names its own direction; otherwise non-live-stage visual worlds opt into shot-directed
  // Cinema direction by default unless the caller overrides.
  const direction: FilmDirection | undefined = savedRecipe
    ? savedRecipe.direction === "cinema" ? "cinema" : undefined
    : lensDirection(lens) === "cinema" ? "cinema" : undefined;

  return {
    profile,
    channelDir,
    visualBiblePath,
    ttsBackend: profile.audio.voiceProvider,
    voice: profile.audio.voiceId,
    formats: [defaultFormat],
    direction,
    allowSilencePauses: profile.audio.allowSilencePauses,
    silenceToleranceSec: profile.qualityRubric.minSilenceToleranceSec,
    lens,
    defaultRecipe: channelDefaultRecipe(profile),
    notices: notice ? [notice] : [],
  };
}

// Builds a concise channel creative brief appended to director prompts when --channel is supplied.
export function buildChannelDirectorNote(profile: ChannelProfile): string {
  const pauseNote = profile.audio.allowSilencePauses
    ? `Intentional atmospheric silence pauses up to ${profile.qualityRubric.minSilenceToleranceSec}s are allowed.`
    : "Keep narration pacing tight with no long dead-air gaps.";
  return [
    `Channel profile: ${profile.displayName} (${profile.slug}, mode: ${profile.identityMode}).`,
    `Visual defaults: lens=${effectiveChannelLens(profile).lens}, cadence=${profile.visual.cadence}, darkroom=${profile.visual.darkroomPreset}.`,
    `Audio defaults: pacing=${profile.audio.pacingMode}, mood=${profile.audio.musicMood}. ${pauseNote}`,
    `Target format: ${profile.format.defaultAspect}, ~${profile.format.targetDurationSec}s. Art sourcing: ${profile.artSourcing.mode}.`,
  ].join("\n");
}

// Formats a human-readable detail view for `aideos channel show <slug>`.
export function formatChannelDetail(profile: ChannelProfile, profilePath: string): string {
  const pub = [
    profile.publishing.youtubeHandle ? `handle=${profile.publishing.youtubeHandle}` : null,
    profile.publishing.youtubeChannelId ? `channelId=${profile.publishing.youtubeChannelId}` : null,
    profile.publishing.accountLabel ? `account=${profile.publishing.accountLabel}` : null,
  ]
    .filter(Boolean)
    .join(", ");

  return [
    `${profile.displayName} (${profile.slug})`,
    `  path: ${profilePath}`,
    `  identity: ${profile.identityMode}${profile.description ? ` - ${profile.description}` : ""}`,
    `  visual: lens=${profile.visual.defaultLens} (allowed: ${profile.visual.allowedLenses.join(", ")}), cadence=${profile.visual.cadence}, darkroom=${profile.visual.darkroomPreset}`,
    ...(effectiveChannelLens(profile).notice ? [`  warning: ${effectiveChannelLens(profile).notice}`] : []),
    `  style recipes: default=${channelDefaultRecipe(profile)?.id ?? "legacy channel default"} (allowed: ${channelAllowedRecipes(profile).map((r) => r.id).join(", ") || "none of the tested recipes"})`,
    "  rules every film follows:",
    rulesText(channelRules(profile)).replace(/^(?=.)/gm, "    ") || "    none",
    `  audio: ${profile.audio.voiceProvider}:${profile.audio.voiceId}, pacing=${profile.audio.pacingMode}, allowSilencePauses=${profile.audio.allowSilencePauses}, mood=${profile.audio.musicMood}`,
    `  art sourcing: ${profile.artSourcing.mode}${profile.artSourcing.optionalApiProvider ? ` (${profile.artSourcing.optionalApiProvider})` : ""}`,
    `  format: ${profile.format.defaultAspect}, target=${profile.format.targetDurationSec}s`,
    `  publishing: ${pub || "unconfigured"}`,
    `  quality rubric: minSilenceToleranceSec=${profile.qualityRubric.minSilenceToleranceSec}s, requireVisualBible=${profile.qualityRubric.requireVisualBible}`,
  ].join("\n");
}

// Formats a concise table for `aideos channel list`.
export function formatChannelList(profiles: readonly ChannelProfile[], channelsDir: string): string {
  if (profiles.length === 0) {
    return `No channels found in ${channelsDir}.\nCreate one with: aideos channel init <slug> --template <${CHANNEL_TEMPLATE_IDS.join("|")}>`;
  }
  const lines = [`Channels in ${channelsDir}:`];
  for (const p of profiles) {
    const handle = p.publishing.youtubeHandle ? ` (${p.publishing.youtubeHandle})` : "";
    lines.push(
      `  - ${p.slug}${handle} | ${p.identityMode} | lens=${p.visual.defaultLens} | cadence=${p.visual.cadence} | pacing=${p.audio.pacingMode} | aspect=${p.format.defaultAspect}`,
    );
  }
  return lines.join("\n");
}
