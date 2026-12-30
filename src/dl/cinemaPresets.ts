/**
 * File Description: Reusable 3-Way Look Test (5-second Style Scout) visual direction presets for Cinema films.
 * Inputs and outputs: Preset definitions -> palette RGB maps, per-shot ground rhythm, and hex preview swatches; a film and an edited manifest -> the film's next cinema record.
 * Used by: backend/preview/cinemaPreview.ts, editor/src/components/cinema/CinemaLookScout.tsx and CinemaShotInspector.tsx.
 */

import type { Film } from "./schema";

/** Normalized RGB color triplet in [0, 1]. */
export type CinemaRgb = [number, number, number];

/** Visual direction preset for the 3-Way Cinema Look Test Style Scout. */
export interface CinemaLookPreset {
  id: "swiss-industrial" | "obsidian-blueprint" | "editorial-ivory";
  name: string;
  tagline: string;
  description: string;
  goodFor: string;
  notFor: string;
  palette: Record<string, CinemaRgb>;
  /** Ordered ground keys cycled across shots when locking this look. */
  groundSequence: string[];
  /** Palette key used as the primary Studio accent when locking this look. */
  accentKey: string;
}

/** Three distinct visual directions compared side-by-side in the Cinema Style Scout. */
export const CINEMA_LOOK_PRESETS: readonly CinemaLookPreset[] = [
  {
    id: "swiss-industrial",
    name: "Swiss Industrial 3D",
    tagline: "Signal orange, cobalt blue, and warm cream",
    description: "Bold multi-ground poster blocking with tactile anodized aluminum hardware and warm ivory receipts.",
    goodFor: "products, hardware, architecture, confident design stories",
    notFor: "horror, soft or nostalgic stories",
    palette: {
      cream: [0.99, 0.939, 0.813],
      orange: [1.0, 0.286, 0.048],
      cobalt: [0.082, 0.228, 0.991],
      ink: [0.052, 0.055, 0.068],
      slate: [0.38, 0.389, 0.398],
      gold: [1.0, 0.703, 0.16],
      silver: [0.65, 0.71, 0.78],
    },
    groundSequence: ["cobalt", "cream", "ink", "orange", "cobalt"],
    accentKey: "orange",
  },
  {
    id: "obsidian-blueprint",
    name: "Obsidian Blueprint",
    tagline: "Deep graphite, cyan schematic, and luminous ice",
    description: "Technical darkroom studio lighting with precision blueprint blue grounds and cool metallic speculars.",
    goodFor: "deep technical stories, security, space, night",
    notFor: "warm, human or children's stories",
    palette: {
      cream: [0.91, 0.95, 0.99],
      orange: [0.05, 0.72, 0.95],
      cobalt: [0.07, 0.19, 0.42],
      ink: [0.04, 0.06, 0.1],
      slate: [0.24, 0.31, 0.42],
      gold: [0.42, 0.86, 0.98],
      silver: [0.56, 0.67, 0.79],
    },
    groundSequence: ["ink", "cobalt", "ink", "slate", "cobalt"],
    accentKey: "orange",
  },
  {
    id: "editorial-ivory",
    name: "Editorial Ivory",
    tagline: "Archival parchment, vermilion stamp, and charcoal",
    description: "Quiet print-magazine daylight studio with warm paper grounds, charcoal ink, and disciplined vermilion highlights.",
    goodFor: "essays, history, culture, money told calmly, magazine-like films",
    notFor: "neon, action or terminal looks",
    palette: {
      cream: [0.975, 0.955, 0.905],
      orange: [0.85, 0.22, 0.14],
      cobalt: [0.16, 0.26, 0.38],
      ink: [0.1, 0.1, 0.11],
      slate: [0.44, 0.43, 0.41],
      gold: [0.84, 0.66, 0.28],
      silver: [0.76, 0.74, 0.7],
    },
    groundSequence: ["cream", "silver", "ink", "cream", "cobalt"],
    accentKey: "orange",
  },
];

/** A copy of a manifest with the preset's palette and its ground sequence cycled across the shots, the input untouched. */
export function applyLookPreset<M extends { shots: ReadonlyArray<{ ground?: string }> }>(manifest: M, preset: CinemaLookPreset): M {
  return {
    ...manifest,
    palette: { ...preset.palette },
    shots: manifest.shots.map((shot, idx) => ({
      ...shot,
      ground: preset.groundSequence[idx % preset.groundSequence.length] ?? shot.ground,
    })),
  };
}

// Converts a normalized [r, g, b] triplet in [0, 1] into a CSS rgb(...) string for data-driven palette previews.
export function rgbTupleToCss(rgb: readonly [number, number, number]): string {
  return `rgb(${Math.round(rgb[0] * 255)} ${Math.round(rgb[1] * 255)} ${Math.round(rgb[2] * 255)})`;
}

// Converts a normalized [r, g, b] triplet in [0, 1] into a lowercase hex string for film theme accent sync.
export function rgbTupleToHex(rgb: readonly [number, number, number]): string {
  const part = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
  return `#${part(rgb[0])}${part(rgb[1])}${part(rgb[2])}`;
}

/** The film's next cinema record with this manifest written to the format's slot (reelManifest for the reel). */
export function withCinemaManifest(film: Film, format: "long" | "reel", manifest: Record<string, unknown>): NonNullable<Film["cinema"]> {
  const prevCinema = film.cinema ?? {};
  return format === "reel" ? { ...prevCinema, reelManifest: manifest } : { ...prevCinema, manifest };
}
