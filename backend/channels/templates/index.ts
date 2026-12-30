/**
 * File Description: Repo-safe built-in channel profile templates (multi-style-lab, watercolor-horror, tech-explainer) with zero personal accounts or credentials. A template's default lens is always one that renders, and its default recipe is one of the tested style recipes.
 * Inputs and outputs: Channel slug, template ID, and optional user overrides -> validated ChannelProfile ready to save locally.
 * Used by: backend/channels/store.ts, backend/channels/cli.ts, backend/channels/channels.test.ts.
 */

import { findStyleRecipe } from "../../../src/styleRecipes";
import {
  CHANNEL_LENSES,
  CHANNEL_SCHEMA_VERSION,
  CHANNEL_TEMPLATE_IDS,
  assertValidChannelSlug,
  parseChannelProfile,
  type ChannelProfile,
  type ChannelTemplateId,
} from "../schema";

/** Optional overrides supplied during `aideos channel init`. */
export interface ChannelInitOverrides {
  displayName?: string;
  description?: string;
  defaultLens?: ChannelProfile["visual"]["defaultLens"];
  defaultRecipe?: ChannelProfile["visual"]["defaultRecipe"];
  cadence?: ChannelProfile["visual"]["cadence"];
  darkroomPreset?: ChannelProfile["visual"]["darkroomPreset"];
  voiceProvider?: ChannelProfile["audio"]["voiceProvider"];
  voiceId?: string;
  allowSilencePauses?: boolean;
  defaultAspect?: ChannelProfile["format"]["defaultAspect"];
  youtubeHandle?: string;
  minSilenceToleranceSec?: number;
}

type TemplateBody = Omit<ChannelProfile, "schema" | "slug" | "displayName" | "publishing">;

/** Built-in repo-safe templates containing zero personal handles, IDs, or API secrets. */
const CHANNEL_TEMPLATES: Record<ChannelTemplateId, TemplateBody> = {
  "multi-style-lab": {
    identityMode: "multi-style-lab",
    description: "Experimental lab channel where each film picks its own visual world, lens, and craft style.",
    visual: {
      defaultLens: "live-stage",
      allowedLenses: [...CHANNEL_LENSES],
      cadence: "cinema-30",
      darkroomPreset: "35mm-warm",
      visualBibleDir: "visual-bible",
      defaultRecipe: "swiss-poster",
    },
    audio: {
      voiceProvider: "vcd",
      voiceId: "my-voice",
      allowSilencePauses: false,
    },
    format: {
      defaultAspect: "9:16",
    },
    qualityRubric: {
      minSilenceToleranceSec: 0.8,
    },
  },
  "watercolor-horror": {
    identityMode: "signature-world",
    description: "Painterly watercolor horror and mystery stories with held-frame cadence and deliberate atmospheric silences.",
    visual: {
      defaultLens: "live-stage",
      allowedLenses: [...CHANNEL_LENSES],
      cadence: "on-2s",
      darkroomPreset: "watercolor-paper",
      visualBibleDir: "visual-bible",
      defaultRecipe: "obsidian-blueprint",
    },
    audio: {
      voiceProvider: "vcd",
      voiceId: "my-voice",
      allowSilencePauses: true,
    },
    format: {
      defaultAspect: "9:16",
    },
    qualityRubric: {
      minSilenceToleranceSec: 4.5,
    },
  },
  "tech-explainer": {
    identityMode: "series",
    description: "Structured engineering explainers built on clean diagrams, crisp typography, and steady narration pacing.",
    visual: {
      defaultLens: "live-stage",
      allowedLenses: [...CHANNEL_LENSES],
      cadence: "cinema-30",
      darkroomPreset: "clean",
      visualBibleDir: "visual-bible",
      defaultRecipe: "canvas-smooth-dark",
    },
    audio: {
      voiceProvider: "vcd",
      voiceId: "my-voice",
      allowSilencePauses: false,
    },
    format: {
      defaultAspect: "16:9",
    },
    qualityRubric: {
      minSilenceToleranceSec: 0.8,
    },
  },
};

// Converts a kebab-case channel slug into a readable default display name.
function defaultDisplayName(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

// Validates that a template string is one of the built-in channel template identifiers.
export function assertValidTemplateId(raw: string): ChannelTemplateId {
  if ((CHANNEL_TEMPLATE_IDS as readonly string[]).includes(raw)) {
    return raw as ChannelTemplateId;
  }
  throw new Error(
    `Unknown channel template "${raw}". Choose one of: ${CHANNEL_TEMPLATE_IDS.join(", ")}.`,
  );
}

// Instantiates a validated ChannelProfile from a built-in template plus optional local overrides.
export function createProfileFromTemplate(
  slug: string,
  templateId: ChannelTemplateId,
  overrides: ChannelInitOverrides = {},
): ChannelProfile {
  const validSlug = assertValidChannelSlug(slug);
  const base = CHANNEL_TEMPLATES[templateId];
  const defaultLens = overrides.defaultLens ?? base.visual.defaultLens;
  if (!(CHANNEL_LENSES as readonly string[]).includes(defaultLens)) {
    throw new Error(
      `Unsupported lens "${defaultLens}". Choose one of: ${CHANNEL_LENSES.join(", ")}.`,
    );
  }
  const allowedLenses = base.visual.allowedLenses.includes(defaultLens)
    ? [...base.visual.allowedLenses]
    : [defaultLens, ...base.visual.allowedLenses];
  const requestedRecipe = overrides.defaultRecipe ?? base.visual.defaultRecipe;
  const recipe = requestedRecipe ? findStyleRecipe(requestedRecipe) : undefined;
  if (overrides.defaultRecipe && recipe && !allowedLenses.includes(recipe.channelLens)) {
    throw new Error(`Recipe "${recipe.id}" needs the "${recipe.channelLens}" lens, which this channel does not allow.`);
  }
  const defaultRecipe = recipe && allowedLenses.includes(recipe.channelLens) ? recipe.id : undefined;

  return parseChannelProfile({
    schema: CHANNEL_SCHEMA_VERSION,
    slug: validSlug,
    displayName: overrides.displayName?.trim() || defaultDisplayName(validSlug),
    identityMode: base.identityMode,
    description: overrides.description ?? base.description,
    visual: {
      defaultLens,
      allowedLenses,
      cadence: overrides.cadence ?? base.visual.cadence,
      darkroomPreset: overrides.darkroomPreset ?? base.visual.darkroomPreset,
      visualBibleDir: base.visual.visualBibleDir,
      ...(defaultRecipe ? { defaultRecipe } : {}),
    },
    audio: {
      voiceProvider: overrides.voiceProvider ?? base.audio.voiceProvider,
      voiceId: overrides.voiceId ?? base.audio.voiceId,
      allowSilencePauses: overrides.allowSilencePauses ?? base.audio.allowSilencePauses,
    },
    format: {
      defaultAspect: overrides.defaultAspect ?? base.format.defaultAspect,
    },
    publishing: {
      ...(overrides.youtubeHandle ? { youtubeHandle: overrides.youtubeHandle } : {}),
    },
    qualityRubric: {
      minSilenceToleranceSec: overrides.minSilenceToleranceSec ?? base.qualityRubric.minSilenceToleranceSec,
    },
  });
}
