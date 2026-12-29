/**
 * File Description: The tested style recipes a film can be approved with, each one value on the 5 style dials
 * (medium and craft, color and tonal treatment, lighting and atmosphere, film and optical texture, camera and
 * composition), plus the music choices a film can be approved with. Every dial value names the engine field that reads
 * it; a dial the engine cannot vary yet carries the one fixed behaviour the renderer really draws, so no recipe names a
 * look the renderer ignores. Browser-safe (no Node imports), so a Studio view can read the same list as the CLI.
 * Inputs and outputs: recipe ids, music choice ids and film directions -> recipe definitions, dial bindings, allowed music.
 * Used by: backend/filmApproval/record.ts, backend/filmApproval/cli.ts,
 * backend/channels/schema.ts, backend/channels/store.ts, backend/channels/templates/index.ts, backend/channels/cli.ts,
 * backend/pipeline/run.ts, backend/mcp/server.ts.
 */

import { CINEMA_LOOK_PRESETS, type CinemaLookPreset } from "./dl/cinemaPresets";
import type { FilmDirection } from "./dl/productionControls";
import { projectThemeById, type ProjectThemeOption } from "./projectTheme";

/** The five style dials, in the order the owner reads them. */
export const STYLE_DIALS = ["medium", "color", "lighting", "texture", "camera"] as const;
export type StyleDial = (typeof STYLE_DIALS)[number];

/** Plain names of the five dials. */
export const STYLE_DIAL_LABELS: Readonly<Record<StyleDial, string>> = {
  medium: "Medium and craft",
  color: "Color and tonal treatment",
  lighting: "Lighting and atmosphere",
  texture: "Film and optical texture",
  camera: "Camera and composition",
};

/** One dial setting of a recipe: its value, a plain label, the engine field that reads it, and whether the engine can vary it yet. */
export interface StyleDialSetting {
  value: string;
  label: string;
  /** The engine field or module that reads this value. */
  reads: string;
  /** True when the engine draws one fixed behaviour for this dial today, so the value cannot differ between recipes yet. */
  fixed: boolean;
}

/** The ids of the tested recipes. */
export const STYLE_RECIPE_IDS = ["swiss-poster", "obsidian-blueprint", "editorial-ivory", "canvas-smooth-dark"] as const;
export type StyleRecipeId = (typeof STYLE_RECIPE_IDS)[number];

/** One tested style recipe. */
export interface StyleRecipe {
  id: StyleRecipeId;
  name: string;
  summary: string;
  /** The production direction this recipe renders through. */
  direction: FilmDirection;
  /** The channel lens this recipe needs in a channel's allowedLenses (the built-in code-first stage for all three). */
  channelLens: "live-stage";
  dials: Readonly<Record<StyleDial, StyleDialSetting>>;
  /** Cinema recipes: the Style Scout look preset whose palette and ground sequence the manifest must use. */
  cinemaPreset?: CinemaLookPreset["id"];
  /** Canvas recipes: the project theme the film is bound to (background preset and accent). */
  canvasTheme?: ProjectThemeOption["id"];
}

const CINEMA_MEDIUM: StyleDialSetting = {
  value: "live-stage",
  label: "Live stage 3D poster stage",
  reads: "direction cinema: backend/cinema/runner.ts renders the film's scene program on the 3D stage",
  fixed: false,
};
const CINEMA_LIGHTING: StyleDialSetting = {
  value: "studio-key",
  label: "Studio key light from the top left",
  reads: "the stage's one key light (backend/cinema/craft/softwareStage.ts and shaders/lens.metal); not adjustable yet",
  fixed: true,
};
const CINEMA_TEXTURE: StyleDialSetting = {
  value: "stage-grain",
  label: "Fine stage grain and cut flash",
  reads: "the stage's deterministic grain, each shot's flashOnCut, and optional darkroom finish in cinema/manifest.json (or channel darkroomPreset)",
  fixed: true,
};
const CINEMA_CAMERA: StyleDialSetting = {
  value: "scene-program",
  label: "Camera moves authored in the scene program",
  reads: "the scene program's renderFrame camera; the manifest's cameraIntent string is not read by any renderer",
  fixed: true,
};

// Builds the color dial of a cinema recipe from its Style Scout preset.
function cinemaColor(preset: CinemaLookPreset["id"]): StyleDialSetting {
  const found = CINEMA_LOOK_PRESETS.find((p) => p.id === preset);
  if (!found) throw new Error(`unknown Cinema look preset "${preset}"`);
  return {
    value: found.id,
    label: `${found.name}: ${found.tagline}`,
    reads: "cinema manifest palette and shots[].ground (src/dl/cinemaPresets.ts)",
    fixed: false,
  };
}

// Builds the color dial of a canvas recipe from its project theme.
function canvasColor(themeId: ProjectThemeOption["id"]): StyleDialSetting {
  const theme = projectThemeById(themeId);
  return {
    value: theme.id,
    label: `${theme.name} background with the ${theme.accent} accent`,
    reads: "film.theme (background preset and bound accent), enforced by the design check accent rule",
    fixed: false,
  };
}

/** The tested recipes, and the only ones a film can be approved with. */
export const STYLE_RECIPES: readonly StyleRecipe[] = [
  {
    id: "swiss-poster",
    name: "Swiss Poster Stage",
    summary: "Bold multi-ground poster blocking on the 3D stage: signal orange, cobalt and warm cream.",
    direction: "cinema",
    channelLens: "live-stage",
    cinemaPreset: "swiss-industrial",
    dials: { medium: CINEMA_MEDIUM, color: cinemaColor("swiss-industrial"), lighting: CINEMA_LIGHTING, texture: CINEMA_TEXTURE, camera: CINEMA_CAMERA },
  },
  {
    id: "obsidian-blueprint",
    name: "Obsidian Blueprint",
    summary: "Technical night studio on the 3D stage: deep graphite, cyan schematic and luminous ice.",
    direction: "cinema",
    channelLens: "live-stage",
    cinemaPreset: "obsidian-blueprint",
    dials: { medium: CINEMA_MEDIUM, color: cinemaColor("obsidian-blueprint"), lighting: CINEMA_LIGHTING, texture: CINEMA_TEXTURE, camera: CINEMA_CAMERA },
  },
  {
    id: "editorial-ivory",
    name: "Editorial Ivory",
    summary: "Quiet print-magazine daylight studio on the 3D stage: archival parchment, vermilion stamp and charcoal.",
    direction: "cinema",
    channelLens: "live-stage",
    cinemaPreset: "editorial-ivory",
    dials: { medium: CINEMA_MEDIUM, color: cinemaColor("editorial-ivory"), lighting: CINEMA_LIGHTING, texture: CINEMA_TEXTURE, camera: CINEMA_CAMERA },
  },
  {
    id: "canvas-smooth-dark",
    name: "Canvas Scene, Smooth Dark",
    summary: "One continuous vector scene with SVG parts on the smooth dark ground and a single orange accent.",
    direction: "canvas",
    channelLens: "live-stage",
    canvasTheme: "smooth-dark",
    dials: {
      medium: {
        value: "vector-scene",
        label: "One vector scene stage with SVG parts",
        reads: "direction canvas: the scene compiler and the native renderer",
        fixed: false,
      },
      color: canvasColor("smooth-dark"),
      lighting: {
        value: "flat",
        label: "Flat vector light",
        reads: "the vector scene draws no light model; not adjustable yet",
        fixed: true,
      },
      texture: {
        value: "clean",
        label: "Clean vector edges, no grain",
        reads: "the native renderer applies no grain or film filter; not adjustable yet",
        fixed: true,
      },
      camera: {
        value: "look-plan-camera",
        label: "Camera poses planned in look.json",
        reads: "look.json film.camera poses, compiled into the design's camera keyframes",
        fixed: false,
      },
    },
  },
];

/** The music choices a film can be approved with. */
export const MUSIC_CHOICES = ["engine-score", "custom-track", "off"] as const;
export type MusicChoice = (typeof MUSIC_CHOICES)[number];

/** What each music choice means, and which engine field reads it per direction. */
export const MUSIC_CHOICE_INFO: Readonly<Record<MusicChoice, { label: string; reads: Partial<Record<FilmDirection, string>> }>> = {
  "engine-score": {
    label: "Engine score",
    reads: {
      canvas: "the default soundtrack: library tracks picked per act (backend/defaultSoundtrack.ts)",
      cinema: "the default scorer's cached library track recorded in the manifest's music block, else the synthesized score (backend/cinema/soundDesign.ts)",
    },
  },
  "custom-track": {
    label: "Custom track",
    reads: { canvas: "ProductionRequest.music: the approved background-music file in public/, ducked under the voiceover" },
  },
  off: {
    label: "No music",
    reads: { canvas: "production controls music: off" },
  },
};

// Looks up a tested recipe by id, returning undefined for any other name.
export function findStyleRecipe(id: string): StyleRecipe | undefined {
  return STYLE_RECIPES.find((recipe) => recipe.id === id);
}

// Lists the music choices the engine really honours for a film direction.
export function musicChoicesFor(direction: FilmDirection): MusicChoice[] {
  return MUSIC_CHOICES.filter((choice) => MUSIC_CHOICE_INFO[choice].reads[direction] !== undefined);
}

// Returns the Style Scout preset a cinema recipe locks the manifest to, or undefined for a canvas recipe.
export function recipeCinemaPreset(recipe: StyleRecipe): CinemaLookPreset | undefined {
  return recipe.cinemaPreset ? CINEMA_LOOK_PRESETS.find((preset) => preset.id === recipe.cinemaPreset) : undefined;
}

// Returns the project theme a canvas recipe binds the film to, or undefined for a cinema recipe.
export function recipeCanvasTheme(recipe: StyleRecipe): ProjectThemeOption | undefined {
  return recipe.canvasTheme ? projectThemeById(recipe.canvasTheme) : undefined;
}

// Lists the dial values of a recipe in dial order, for storing in an approval record.
export function recipeDialValues(recipe: StyleRecipe): Record<StyleDial, string> {
  return Object.fromEntries(STYLE_DIALS.map((dial) => [dial, recipe.dials[dial].value])) as Record<StyleDial, string>;
}
