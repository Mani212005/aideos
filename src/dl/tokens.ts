/**
 * File Description: Video design language tokens defining color palettes, typography loaders, layout metrics, and theme contexts.
 * Inputs and outputs: theme presets and options -> loaded fonts, theme tokens, and layout helpers.
 * Used by: src/dl/Film.tsx, src/dl/Block.tsx, src/dl/CanvasGraph.tsx, and dl visual primitives.
 */

import { createContext, useContext } from "react";
import { loadFont as loadGeist } from "@remotion/google-fonts/Geist";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";
import { loadFont as loadSerif } from "@remotion/google-fonts/SourceSerif4";
import { loadFont as loadSpaceGrotesk } from "@remotion/google-fonts/SpaceGrotesk";
import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { useVideoConfig } from "remotion";
import { getFrameMargins } from "./fullScreenHeroLayout";
import type { BackgroundPreset, FontPreset } from "./schema";

/**
 * ---------------------------------------------------------------------------
 * DESIGN LANGUAGE - TOKENS
 * ---------------------------------------------------------------------------
 * Implements §01 Color and §02 Type of the Video Design Language.
 *
 * Loaded at module scope so Remotion blocks the render until the faces are
 * ready; without this, headless Chrome falls back to Helvetica mid-render and
 * every measurement in this file becomes a lie.
 */

/** Geist speaks. Everything a human reads as a sentence. */
export const { fontFamily: SANS, waitUntilDone: waitForSansFont } = loadGeist("normal", {
  weights: ["300", "400", "500", "600"],
  subsets: ["latin"],
});

/** Mono measures. Every number, axis label, dimension and timecode. */
export const { fontFamily: MONO } = loadMono("normal", {
  weights: ["400", "500", "700"],
  subsets: ["latin"],
});

/**
 * Italic serif holds the maths. This is the one register that says "explainer"
 * rather than "dev tooling", which is why it is never used for prose.
 */
export const { fontFamily: SERIF } = loadSerif("italic", {
  weights: ["400", "600"],
  subsets: ["latin"],
});

/** Space Grotesk for modernist / expressive technical typography. */
export const { fontFamily: SPACE_GROTESK } = loadSpaceGrotesk("normal", {
  weights: ["400", "600", "700"],
  subsets: ["latin"],
});

/** Inter for clean functional typography. */
export const { fontFamily: INTER } = loadInter("normal", {
  weights: ["400", "500", "600"],
  subsets: ["latin"],
});

/** Resolves font family by preset name. */
export const resolveFont = (preset?: FontPreset): string => {
  switch (preset) {
    case "mono": return MONO;
    case "serif": return SERIF;
    case "space-grotesk": return SPACE_GROTESK;
    case "inter": return INTER;
    case "geist":
    default:
      return SANS;
  }
};

/**
 * Paper Background Library & Color Tokens
 */
export interface BackgroundTheme {
  id: BackgroundPreset;
  name: string;
  canvas: string;
  surface: string;
  ink: string;
  muted: string;
  hairline: string;
  description: string;
  hasNoiseFilter: boolean;
  gridType: "subtle-dots" | "blueprint-grid" | "paper-fibers" | "none";
}

export const BACKGROUND_THEMES: Record<BackgroundPreset, BackgroundTheme> = {
  "paper-white": {
    id: "paper-white",
    name: "Archival White Paper",
    canvas: "#F8F6F0",
    surface: "#FFFFFF",
    ink: "#111827",
    muted: "#64748B",
    hairline: "rgba(17, 24, 39, 0.12)",
    description: "Tactile textured archival paper with organic fibers & natural lighting",
    hasNoiseFilter: true,
    gridType: "paper-fibers",
  },
  parchment: {
    id: "parchment",
    name: "Vintage Parchment",
    canvas: "#F4EFEA",
    surface: "#FAF7F2",
    ink: "#292524",
    muted: "#78716C",
    hairline: "rgba(41, 37, 36, 0.12)",
    description: "Warm academic manila cream paper with subtle aged grain",
    hasNoiseFilter: true,
    gridType: "paper-fibers",
  },
  blueprint: {
    id: "blueprint",
    name: "Technical Blueprint",
    canvas: "#0B2545",
    surface: "#13315C",
    ink: "#EEF4F8",
    muted: "#8DA9C4",
    hairline: "rgba(238, 244, 248, 0.16)",
    description: "Deep cyan engineering grid for architectural & system explainers",
    hasNoiseFilter: false,
    gridType: "blueprint-grid",
  },
  charcoal: {
    id: "charcoal",
    name: "Charcoal Slate Paper",
    canvas: "#121214",
    surface: "#1E1E22",
    ink: "#F4F4F5",
    muted: "#A1A1AA",
    hairline: "rgba(244, 244, 245, 0.14)",
    description: "Dark tactile slate paper with contrasting crisp silver ink",
    hasNoiseFilter: true,
    gridType: "paper-fibers",
  },
  "dot-grid": {
    id: "dot-grid",
    name: "Minimalist Dot Matrix",
    canvas: "#FAF9F6",
    surface: "#FFFFFF",
    ink: "#18181B",
    muted: "#71717A",
    hairline: "rgba(24, 24, 27, 0.10)",
    description: "Bullet journal precision dot matrix on crisp clean background",
    hasNoiseFilter: false,
    gridType: "subtle-dots",
  },
  "smooth-dark": {
    id: "smooth-dark",
    name: "Studio Deep Matte",
    canvas: "#0A0A0B",
    surface: "#141416",
    ink: "#F5F5F5",
    muted: "#8A8A8E",
    hairline: "rgba(245, 245, 245, 0.10)",
    description: "Ultra-clean high contrast modern dark studio canvas",
    hasNoiseFilter: false,
    gridType: "none",
  },
};

/** Theme Context and Hook for full reactive theme token styling */
export const ThemeContext = createContext<BackgroundTheme>(BACKGROUND_THEMES["paper-white"]);
export const useTheme = (): BackgroundTheme => useContext(ThemeContext);

/** Default palette (Archival White Paper) */
export const PALETTE = {
  canvas: BACKGROUND_THEMES["paper-white"].canvas,
  surface: BACKGROUND_THEMES["paper-white"].surface,
  ink: BACKGROUND_THEMES["paper-white"].ink,
  muted: BACKGROUND_THEMES["paper-white"].muted,
  hairline: BACKGROUND_THEMES["paper-white"].hairline,
  accent: "#635BFF",
} as const;

/** Deep slate archival ink at an arbitrary alpha. Hairlines, scrims, grid lines. */
export const ink = (alpha: number) => `rgba(17, 24, 39, ${alpha})`;

/** The six values a component needs, resolved against whichever theme is actually rendering. */
export interface ThemeTokens {
  canvas: string;
  surface: string;
  ink: string;
  muted: string;
  hairline: string;
  /** The active theme's ink at an arbitrary alpha. */
  inkAt: (alpha: number) => string;
  /** Hairline at a multiple of its base strength, in the active theme's ink. */
  rule: (strength?: number) => string;
  /** Muted, dimmed. Axis ticks and legend text that must sit under the labels. */
  faint: string;
  /** Surface, dimmed. A card inside a card - the only nesting depth allowed. */
  sunken: string;
}

/**
 * Splits a #rrggbb (or #rgb) colour into its red, green and blue values. Anything else is a bug in
 * the caller, such as a CSS variable name handed in as a colour, and fails loudly: a silent
 * parse of `var(--x)` yields NaN channels that paint black.
 */
function hexChannels(hex: string): [number, number, number] {
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(hex);
  if (!match) throw new Error(`Expected a #rrggbb colour, got ${JSON.stringify(hex)}`);
  const full = match[1].length === 3 ? match[1].replace(/./g, "$&$&") : match[1];
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Splits a #rrggbb string into its three channel values as a CSS list. */
const channels = (hex: string): string => hexChannels(hex).join(", ");

/**
 * The palette of the theme currently rendering.
 *
 * The module-level `PALETTE`, `ink` and `rule` constants are all derived from
 * the paper-white theme, so a component that reads them paints archival-paper ink no matter what
 * canvas it is sitting on. On the dark themes every film in this repository actually uses, that
 * put #111827 text on a #0A0A0B background and hairlines at an alpha of black on near-black -
 * headlines that were technically drawn and practically invisible. Reading through the theme
 * context instead makes each component correct on whichever canvas it lands.
 */
export const useTokens = (): ThemeTokens => tokensFor(useTheme());

/** The theme tokens of one background theme, outside React (the pure core of `useTokens`). */
export function tokensFor(theme: BackgroundTheme): ThemeTokens {
  const inkAt = (alpha: number) => `rgba(${channels(theme.ink)}, ${alpha})`;
  return {
    canvas: theme.canvas,
    surface: theme.surface,
    ink: theme.ink,
    muted: theme.muted,
    hairline: theme.hairline,
    inkAt,
    rule: (strength = 1) => inkAt(0.12 * strength),
    faint: inkAt(0.45),
    sunken: theme.canvas === theme.surface ? inkAt(0.06) : theme.surface,
  };
}

/**
 * Hairline at a multiple of its base strength. `1` is the token; `2` is the
 * emphasis used for chart axes, which need to out-read the grid behind them.
 */
export const rule = (strength = 1) => ink(0.12 * strength);

/** Accent at an alpha. Fills behind an active border are always this at ~0.10. Throws when `hex` is not a #rrggbb colour. */
export const accentAt = (hex: string, alpha: number) => `rgba(${channels(hex)}, ${alpha})`;

/**
 * There are exactly two deliverables and they are the same film. `reel` is a
 * narrower camera on the canvas, not a redesign of it (§06 rule 05).
 */
import type { Format } from "./fullScreenHeroLayout";
export type { Format } from "./fullScreenHeroLayout";

export type TypeToken = "display" | "headline" | "subhead" | "body" | "caption";

/**
 * The scale, expressed at reel size on a 1080-wide frame. Long-form multiplies
 * every size by 1.4 and renders on a 1920-wide frame, which is why the spec
 * writes the scale as pairs: 96/134, 64/90, 40/56, 24/34, 16/22.
 */
const SCALE: Record<
  TypeToken,
  { size: number; lineHeight: number; letterSpacing: string; weight: number }
> = {
  display: { size: 96, lineHeight: 1.02, letterSpacing: "-0.03em", weight: 500 },
  headline: { size: 64, lineHeight: 1.06, letterSpacing: "-0.025em", weight: 500 },
  subhead: { size: 40, lineHeight: 1.2, letterSpacing: "-0.015em", weight: 400 },
  body: { size: 24, lineHeight: 1.5, letterSpacing: "0", weight: 400 },
  caption: { size: 16, lineHeight: 1.5, letterSpacing: "0", weight: 400 },
};

/** Long-form is the same scale, 1.4× larger on a 1.78× wider frame. */
const FORMAT_TYPE_SCALE: Record<Format, number> = { reel: 1, long: 1.4 };

/** The frame each format's absolute pixel sizes were authored against. */
const REFERENCE_WIDTH: Record<Format, number> = { reel: 1080, long: 1920 };

export type DLLayout = {
  format: Format;
  width: number;
  height: number;
  /** Scales the authored pixel values to whatever frame we actually render. */
  k: number;
  /** Content never crosses this. Reels reserve the bottom for platform chrome. */
  margin: { top: number; right: number; bottom: number; left: number };
  /** The 8px grid, in render pixels. */
  grid: number;
  radius: { card: number; inner: number; chip: number };
  type: (token: TypeToken) => {
    fontFamily: string;
    fontSize: number;
    lineHeight: number;
    letterSpacing: string;
    fontWeight: number;
  };
  /** Uppercase mono label - the system's only decorative treatment. */
  label: (size?: number) => React.CSSProperties;
  /** A raw size in authored pixels, converted to render pixels. */
  px: (n: number) => number;
};

export const useLayout = (): DLLayout => {
  const theme = useTheme();
  let width = 1920;
  let height = 1080;
  try {
    const config = useVideoConfig();
    width = config.width;
    height = config.height;
  } catch {
    // Fallback when rendered outside Remotion composition context
  }
  return layoutFor(width, height, theme);
};

/** The layout of a frame of this size in one background theme, outside React (the pure core of `useLayout`). */
export function layoutFor(width: number, height: number, theme: BackgroundTheme): DLLayout {
  const format: Format = width < height ? "reel" : "long";
  const k = width / REFERENCE_WIDTH[format];
  const typeScale = FORMAT_TYPE_SCALE[format];
  const px = (n: number) => n * k;

  // Long-form is even on all four sides. A reel is not: the bottom fifth of a
  // Reels/Shorts frame is covered by the caption, the handle and the CTA, so
  // nothing that must be read is allowed to live there.
  const margin = getFrameMargins(format, width);

  return {
    format,
    width,
    height,
    k,
    margin,
    grid: px(8),
    radius: { card: px(12), inner: px(8), chip: px(6) },
    px,
    type: (token) => {
      const s = SCALE[token];
      return {
        fontFamily: SANS,
        fontSize: s.size * typeScale * k,
        lineHeight: s.lineHeight,
        letterSpacing: s.letterSpacing,
        fontWeight: s.weight,
      };
    },
    // Muted comes from the theme that is actually rendering, not from the module-level
    // paper-white PALETTE: the latter paints every label slate blue on the dark canvases
    // every film uses, which is both unreadable and outside the locked palette.
    label: (size = 16) => ({
      fontFamily: MONO,
      fontSize: size * typeScale * k * 0.75,
      letterSpacing: "0.14em",
      textTransform: "uppercase",
      color: theme.muted,
    }),
  };
}
