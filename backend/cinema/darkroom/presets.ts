/**
 * File Description: Pure FFmpeg filtergraph builder for the shared Darkroom finishing pass across all AIDeos v2 Lenses.
 * Inputs and outputs: DarkroomPresetId and optional intensity overrides -> portable FFmpeg -vf filtergraph string and preset metadata.
 * Used by: backend/cinema/darkroom/index.ts, all Lens runners, and backend/cinema/lenses/lenses.test.ts.
 */

/** Ordered list of supported Darkroom finishing preset ids. */
export const DARKROOM_PRESET_IDS = [
  "clean",
  "35mm-warm",
  "watercolor-paper",
  "noir-grain",
  "chalk-board",
] as const;

/** Named Darkroom finishing presets unifying mixed-lens shots in color, grain, and vignette/halation. */
export type DarkroomPresetId = (typeof DARKROOM_PRESET_IDS)[number];

/** Values accepted in cinema/manifest.json `darkroom`: any preset or explicit "none" to turn off a channel default. */
export const DARKROOM_MANIFEST_VALUES = ["none", ...DARKROOM_PRESET_IDS] as const;

/** Per-film Darkroom setting in a Cinema manifest or CLI flag. */
export type DarkroomManifestChoice = (typeof DARKROOM_MANIFEST_VALUES)[number];

/** Where a film's effective Darkroom finish came from. */
type DarkroomSource = "film" | "channel" | "none";

/** Effective Darkroom finish applied to preview and export, plus where it came from. */
export interface ResolvedDarkroomFinish {
  preset: DarkroomPresetId | null;
  source: DarkroomSource;
  channelDefault: DarkroomPresetId | null;
}

// Resolves the concrete Darkroom finish for a film: an explicit manifest choice (including "none") always wins over the channel default.
export function resolveDarkroomFinish(
  manifestChoice: DarkroomManifestChoice | undefined,
  channelDefault?: DarkroomPresetId,
): ResolvedDarkroomFinish {
  const inherited = channelDefault ?? null;
  if (manifestChoice === "none") {
    return { preset: null, source: "film", channelDefault: inherited };
  }
  if (manifestChoice !== undefined) {
    return { preset: manifestChoice, source: "film", channelDefault: inherited };
  }
  if (inherited !== null) {
    return { preset: inherited, source: "channel", channelDefault: inherited };
  }
  return { preset: null, source: "none", channelDefault: null };
}

/** Metadata describing one Darkroom finishing preset. */
export interface DarkroomPresetSpec {
  id: DarkroomPresetId;
  name: string;
  description: string;
  goodFor: string;
  notFor: string;
  grainStrength: number;
  vignetteAngle: number;
}

/** Optional fine-tuning overrides applied on top of a named Darkroom preset. */
export interface DarkroomFilterOptions {
  /** Multiplier for film/paper grain strength (0 disables grain, default 1.0). */
  grainScale?: number;
  /** Disable vignette when false (default true for stylized presets). */
  vignette?: boolean;
}

/** Registry of all supported Darkroom finishing presets. */
export const DARKROOM_PRESETS: Readonly<Record<DarkroomPresetId, DarkroomPresetSpec>> = {
  clean: {
    id: "clean",
    name: "Clean Broadcast",
    description: "Subtle micro-contrast and crisp broadcast polish without heavy grain or color tint.",
    goodFor: "screens, products, anything that must stay crisp",
    notFor: "stories that want age or mood",
    grainStrength: 0,
    vignetteAngle: 0,
  },
  "35mm-warm": {
    id: "35mm-warm",
    name: "35mm Warm",
    description: "Warm Kodak-inspired highlight rolloff, organic film grain, and gentle optical vignette.",
    goodFor: "memory, travel, human stories, nostalgia",
    notFor: "clean product or interface films",
    grainStrength: 7,
    vignetteAngle: 0.38,
  },
  "watercolor-paper": {
    id: "watercolor-paper",
    name: "Watercolor Paper",
    description: "Warm lifted cream paper tone, painterly saturation, fine paper-tooth grain, and soft edge falloff.",
    goodFor: "painted worlds, children's stories, folk tales",
    notFor: "screenshots and small text",
    grainStrength: 5,
    vignetteAngle: 0.28,
  },
  "noir-grain": {
    id: "noir-grain",
    name: "Noir Grain",
    description: "High-contrast desaturated silver-halide look with crisp 35mm grain and dramatic vignette.",
    goodFor: "crime, horror, tension, old photographs",
    notFor: "cheerful or colourful films",
    grainStrength: 10,
    vignetteAngle: 0.52,
  },
  "chalk-board": {
    id: "chalk-board",
    name: "Chalk Board",
    description: "Deep matte slate shadows, bright chalk contrast pop, fine dust grain, and gentle vignette.",
    goodFor: "lessons drawn in chalk, school scenes",
    notFor: "photographs and faces",
    grainStrength: 6,
    vignetteAngle: 0.34,
  },
};

// Lists all built-in Darkroom preset identifiers.
export function listDarkroomPresets(): DarkroomPresetSpec[] {
  return Object.values(DARKROOM_PRESETS);
}

// Validates and returns a DarkroomPresetSpec by ID, throwing a clear error on unknown presets.
export function getDarkroomPreset(preset: string): DarkroomPresetSpec {
  const spec = DARKROOM_PRESETS[preset as DarkroomPresetId];
  if (!spec) {
    throw new Error(`Unknown Darkroom preset "${preset}". Supported presets: ${Object.keys(DARKROOM_PRESETS).join(", ")}`);
  }
  return spec;
}

// Builds a portable FFmpeg -vf filtergraph string implementing unified grade, grain, and vignette cohesion.
export function buildDarkroomFiltergraph(preset: DarkroomPresetId, opts: DarkroomFilterOptions = {}): string {
  const spec = getDarkroomPreset(preset);
  const grainScale = opts.grainScale ?? 1.0;
  const grain = Math.max(0, Math.round(spec.grainStrength * grainScale));
  const useVignette = opts.vignette !== false && spec.vignetteAngle > 0;

  const chain: string[] = [];

  if (preset === "clean") {
    chain.push("eq=contrast=1.02:saturation=1.02");
    chain.push("unsharp=3:3:0.35:3:3:0.0");
  } else if (preset === "35mm-warm") {
    chain.push("colorbalance=rs=0.03:gs=0.01:bs=-0.03:rh=0.05:gh=0.02:bh=-0.04");
    chain.push("eq=contrast=1.06:brightness=0.01:saturation=1.08");
    chain.push("unsharp=5:5:-0.2:5:5:0.0");
  } else if (preset === "watercolor-paper") {
    chain.push("colorbalance=rs=0.02:gs=0.01:bs=-0.02:rm=0.02:gm=0.01:bm=-0.01:rh=0.04:gh=0.02:bh=-0.02");
    chain.push("eq=contrast=1.03:brightness=0.015:saturation=1.12");
  } else if (preset === "noir-grain") {
    chain.push("eq=contrast=1.22:brightness=-0.03:saturation=0.22");
    chain.push("colorbalance=rs=-0.02:gs=0.0:bs=0.04:rh=0.02:gh=0.02:bh=0.01");
  } else if (preset === "chalk-board") {
    chain.push("eq=contrast=1.14:brightness=-0.01:saturation=1.06");
    chain.push("colorbalance=rs=-0.01:gs=0.02:bs=0.01");
  }

  if (grain > 0) {
    chain.push(`noise=alls=${grain}:allf=t+u`);
  }
  if (useVignette) {
    chain.push(`vignette=angle=${spec.vignetteAngle.toFixed(2)}`);
  }
  chain.push("format=yuv420p");

  return chain.join(",");
}
