/**
 * File Description: Versioned Zod schema (aideos.channel/1) and TypeScript types for multi-channel brand profiles.
 * Inputs and outputs: Raw channel.json objects -> validated ChannelProfile instances with strict cross-field invariants.
 * Used by: backend/channels/store.ts, backend/channels/templates/index.ts, backend/channels/cli.ts, backend/pipeline/run.ts, backend/review/review.ts, backend/filmApproval/record.ts.
 */

import { z } from "zod";
import { STYLE_RECIPE_IDS, findStyleRecipe } from "../../src/styleRecipes";
import { channelRulesSchema } from "./rules";

/** Version tag stamped on every channel.json profile. */
export const CHANNEL_SCHEMA_VERSION = "aideos.channel/1" as const;

/** Allowed channel slug format: lowercase letters, digits, and single dashes. */
export const CHANNEL_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Supported channel brand identity modes. */
export const CHANNEL_IDENTITY_MODES = ["multi-style-lab", "signature-world", "series"] as const;

/** Supported visual lenses selectable per channel. */
export const CHANNEL_LENSES = ["live-stage"] as const;

/** Removed lens names still accepted on read from older channel.json files and normalized to live-stage. */
const LEGACY_CHANNEL_LENSES = new Set(["expressive-2d", "miniature-set", "painters-desk", "darkroom"]);

/** Supported animation/film frame cadences. */
export const CHANNEL_CADENCES = ["smooth-60", "cinema-30", "on-2s", "on-3s"] as const;

/** Supported optical/textural darkroom finishing presets. */
export const CHANNEL_DARKROOM_PRESETS = [
  "clean",
  "35mm-warm",
  "watercolor-paper",
  "noir-grain",
  "chalk-board",
] as const;

/** Supported audio pacing styles for narration and silence handling. */
export const CHANNEL_PACING_MODES = [
  "kinetic-narration",
  "multi-voice-dialogue",
  "atmospheric-silence",
  "music-driven",
] as const;

/** Supported speech synthesis providers. */
export const CHANNEL_VOICE_PROVIDERS = ["vcd", "kokoro", "say", "tone"] as const;

/** Supported artwork and clip sourcing strategies. */
export const CHANNEL_ART_SOURCING_MODES = ["agent-handover", "agent-plus-api"] as const;

/** Supported default aspect ratios. */
export const CHANNEL_ASPECTS = ["9:16", "16:9"] as const;

/** Built-in channel template identifiers. */
export const CHANNEL_TEMPLATE_IDS = ["multi-style-lab", "watercolor-horror", "tech-explainer"] as const;

export type ChannelIdentityMode = (typeof CHANNEL_IDENTITY_MODES)[number];
export type ChannelLens = (typeof CHANNEL_LENSES)[number];
export type ChannelCadence = (typeof CHANNEL_CADENCES)[number];
export type ChannelDarkroomPreset = (typeof CHANNEL_DARKROOM_PRESETS)[number];
export type ChannelPacingMode = (typeof CHANNEL_PACING_MODES)[number];
export type ChannelVoiceProvider = (typeof CHANNEL_VOICE_PROVIDERS)[number];
export type ChannelArtSourcingMode = (typeof CHANNEL_ART_SOURCING_MODES)[number];
export type ChannelAspect = (typeof CHANNEL_ASPECTS)[number];
export type ChannelTemplateId = (typeof CHANNEL_TEMPLATE_IDS)[number];

/** Complete Zod schema for a channel.json profile stored under ~/.aideos/channels/<slug>/. */
export const channelProfileSchema = z
  .object({
    schema: z.literal(CHANNEL_SCHEMA_VERSION).default(CHANNEL_SCHEMA_VERSION),
    slug: z
      .string()
      .regex(CHANNEL_SLUG_RE, "channel slug must use lowercase letters, digits, and single dashes"),
    displayName: z.string().trim().min(1).max(80),
    identityMode: z.enum(CHANNEL_IDENTITY_MODES),
    description: z.string().trim().max(400).default(""),
    /** What every film on this channel must follow. Every other creative field below is a suggestion. */
    rules: channelRulesSchema.optional(),
    visual: z.object({
      defaultLens: z.enum(CHANNEL_LENSES),
      allowedLenses: z.array(z.enum(CHANNEL_LENSES)).min(1),
      cadence: z.enum(CHANNEL_CADENCES),
      darkroomPreset: z.enum(CHANNEL_DARKROOM_PRESETS),
      visualBibleDir: z.string().trim().min(1).optional(),
      /** The tested style recipe (src/styleRecipes.ts) a film on this channel is proposed with when none is named. */
      defaultRecipe: z.enum(STYLE_RECIPE_IDS).optional(),
    }),
    audio: z.object({
      voiceProvider: z.enum(CHANNEL_VOICE_PROVIDERS).default("vcd"),
      voiceId: z.string().trim().min(1).default("my-voice"),
      pacingMode: z.enum(CHANNEL_PACING_MODES),
      allowSilencePauses: z.boolean().default(false),
      musicMood: z.string().trim().min(1).max(120),
    }),
    artSourcing: z.object({
      mode: z.enum(CHANNEL_ART_SOURCING_MODES).default("agent-handover"),
      optionalApiProvider: z.string().trim().min(1).max(80).optional(),
    }),
    format: z.object({
      defaultAspect: z.enum(CHANNEL_ASPECTS),
      targetDurationSec: z.number().min(5).max(3600),
    }),
    publishing: z
      .object({
        youtubeHandle: z.string().trim().min(1).max(80).optional(),
        youtubeChannelId: z.string().trim().min(1).max(80).optional(),
        accountLabel: z.string().trim().min(1).max(80).optional(),
      })
      .default({}),
    qualityRubric: z.object({
      minSilenceToleranceSec: z.number().min(0).max(30).default(0.8),
      requireVisualBible: z.boolean().default(false),
    }),
  })
  .superRefine((profile, ctx) => {
    if (!profile.visual.allowedLenses.includes(profile.visual.defaultLens)) {
      ctx.addIssue({
        code: "custom",
        path: ["visual", "allowedLenses"],
        message: `allowedLenses must include defaultLens "${profile.visual.defaultLens}"`,
      });
    }
    const recipe = profile.visual.defaultRecipe ? findStyleRecipe(profile.visual.defaultRecipe) : undefined;
    if (recipe && !profile.visual.allowedLenses.includes(recipe.channelLens)) {
      ctx.addIssue({
        code: "custom",
        path: ["visual", "defaultRecipe"],
        message: `defaultRecipe "${recipe.id}" needs the "${recipe.channelLens}" lens in allowedLenses`,
      });
    }
    if (profile.artSourcing.mode === "agent-plus-api" && !profile.artSourcing.optionalApiProvider) {
      ctx.addIssue({
        code: "custom",
        path: ["artSourcing", "optionalApiProvider"],
        message: 'optionalApiProvider is required when artSourcing.mode is "agent-plus-api"',
      });
    }
  });

export type ChannelProfile = z.infer<typeof channelProfileSchema>;

// Normalizes removed legacy lens names in older channel.json files to live-stage while leaving unknown values invalid.
function normalizeLegacyLenses(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  if (!obj.visual || typeof obj.visual !== "object" || Array.isArray(obj.visual)) return raw;
  const visual = obj.visual as Record<string, unknown>;
  let changed = false;
  const nextVisual: Record<string, unknown> = { ...visual };
  if (typeof visual.defaultLens === "string" && LEGACY_CHANNEL_LENSES.has(visual.defaultLens)) {
    nextVisual.defaultLens = "live-stage";
    changed = true;
  }
  if (Array.isArray(visual.allowedLenses) && visual.allowedLenses.some((l) => typeof l === "string" && LEGACY_CHANNEL_LENSES.has(l))) {
    const mapped = visual.allowedLenses.map((l) => (typeof l === "string" && LEGACY_CHANNEL_LENSES.has(l) ? "live-stage" : l));
    nextVisual.allowedLenses = [...new Set(mapped)];
    changed = true;
  }
  return changed ? { ...obj, visual: nextVisual } : raw;
}

// Parses and validates a raw channel profile object, throwing a readable field-level error when invalid.
export function parseChannelProfile(raw: unknown): ChannelProfile {
  const result = channelProfileSchema.safeParse(normalizeLegacyLenses(raw));
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
    throw new Error(`Invalid channel profile:\n${lines.join("\n")}`);
  }
  return result.data;
}

// Validates that a candidate channel slug is safe for directory paths and channel lookups.
export function assertValidChannelSlug(slug: string): string {
  const trimmed = slug.trim();
  if (!CHANNEL_SLUG_RE.test(trimmed)) {
    throw new Error(
      `Invalid channel slug "${slug}". Use lowercase letters, digits, and single dashes (for example "watercolor-horror").`,
    );
  }
  return trimmed;
}
