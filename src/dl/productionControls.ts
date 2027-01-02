/**
 * File Description: Optional per-film controls for direction, timing, components and delivery formats.
 * Inputs and outputs: Production settings -> validated, browser-safe production controls and direction helpers.
 * Used by: the film schema, production pipeline, delivery gates, look plans, renderers and review.
 */

import { z } from "zod";
import { filmBrand } from "./brand";

export const filmDirectionSchema = z.enum(["canvas", "cinema"]);
export type FilmDirection = z.infer<typeof filmDirectionSchema>;

export const productionFormatSchema = z.enum(["long", "reel"]);
export const productionFormatsSchema = z.array(productionFormatSchema).min(1).max(2)
  .refine((formats) => new Set(formats).size === formats.length, "each format may appear only once");

const component = z.enum(["on", "off"]);

/** Who the owner chose to speak, as narration.json can prove it: the cloned voice, any other computer voice, or the owner's own recording. */
const narratorSchema = z.enum(["cloned", "other", "owner"]);
export type Narrator = z.infer<typeof narratorSchema>;

/**
 * Frame cadences a Cinema film can have, set by a channel rule or asked by a run: the frame rate, and how many frames each drawn picture is
 * held (2 is animation on twos). A held picture always starts on a shot's first frame, so a cut never inherits one.
 */
export const CADENCE_SPECS = {
  "smooth-60": { fps: 60, holdFrames: 1 },
  "cinema-30": { fps: 30, holdFrames: 1 },
  "on-2s": { fps: 30, holdFrames: 2 },
  "on-3s": { fps: 30, holdFrames: 3 },
} as const;
export type Cadence = keyof typeof CADENCE_SPECS;
const CADENCES = Object.keys(CADENCE_SPECS) as [Cadence, ...Cadence[]];

/**
 * The narration pauses a Cinema film can have, set by a channel rule or asked by a run. `as-spoken` keeps the narration's
 * own silences, also when the manifest asks to re-time them. `tight` and `long` re-place the silence after each sentence
 * and each pause of 0.28 s or more with these rests in seconds, snapped to the manifest's beat grid. Speech is never
 * stretched, and every cue bound to a word moves with it.
 */
export const PAUSE_RESTS = {
  tight: { clauseSec: 0.1, sentenceSec: 0.22 },
  long: { clauseSec: 0.55, sentenceSec: 1.35 },
} as const;
const PAUSES = ["as-spoken", "tight", "long"] as const satisfies ReadonlyArray<"as-spoken" | keyof typeof PAUSE_RESTS>;
export type Pauses = (typeof PAUSES)[number];

/**
 * The settings a channel may fix for all its films (backend/channels/rules.ts). A film without one of them was made
 * before it existed and keeps the rule of that time; a new film always has them.
 */
export const ruleSettingsShape = {
  /** The spoken request and the end card. */
  cta: component.optional(),
  /** How much faster than spoken the narration plays; 1 is as spoken. */
  narrationRate: z.number().min(0.7).max(1.5).optional(),
  /** `quick`: a strong first 3 seconds, and a change with its own sound every few seconds. `free`: the film sets its own pace. */
  tempo: z.enum(["quick", "free"]).optional(),
  /** The owner's word on the ground: `plain` needs no reason, `textured` refuses a flat one. */
  background: z.enum(["plain", "textured"]).optional(),
  /** SVG colour palette rule: `single-accent` limits SVG artwork to greys plus one accent; `free` allows any colour. */
  palette: z.enum(["single-accent", "free"]).optional(),
  music: component.optional(),
  sfx: component.optional(),
  /** Cinema frame rate and picture hold (CADENCE_SPECS); without it a Cinema film keeps its manifest's fps and draws every frame. */
  cadence: z.enum(CADENCES).optional(),
  /** Cinema narration pauses (PAUSE_RESTS); without it the manifest's score.quantizePauses decides. */
  pauses: z.enum(PAUSES).optional(),
};

// True for a film that carries settings of its own. One without was started before 2026-12-25, and the rules of that time still hold it.
export function hasOwnSettings(controls: { tempo?: string } | undefined): boolean {
  return controls?.tempo !== undefined;
}

/**
 * True when a film is held to explainer pace rules (moving camera, 2.5 s max story hold, runsheet caps,
 * and minimum film length): explicit `tempo: "quick"` or a legacy film without settings of its own.
 * A film with `tempo: "free"` sets its own pace.
 */
export function requiresExplainerPace(controls: { tempo?: "quick" | "free" } | undefined): boolean {
  return controls?.tempo !== "free";
}

// True for a film that may stand on a flat ground: it has settings of its own, and they do not ask for texture.
export function flatGroundAllowed(controls: { tempo?: string; background?: unknown } | undefined): boolean {
  return hasOwnSettings(controls) && controls?.background !== "textured";
}

// True when a plain ground is wanted: the owner asked for it, or the design says why.
export function plainGroundWanted(film: { production?: { background?: unknown }; plainGround?: { reason: string } }): boolean {
  return film.production?.background === "plain" || Boolean(film.plainGround?.reason.trim());
}

/**
 * True when SVG artwork is held to greys plus one accent colour: an explicit `production.palette` setting wins;
 * otherwise a film with a bound theme (`theme.accentChosen`) or a legacy film without settings of its own keeps
 * single-accent enforcement, while a new film with settings of its own and no bound theme may use any colour.
 */
export function singleAccentPalette(film: {
  production?: { tempo?: string; palette?: "single-accent" | "free" };
  theme?: { accent?: string; accentChosen?: boolean };
}): boolean {
  if (film.production?.palette === "single-accent") return true;
  if (film.production?.palette === "free") return false;
  if (film.theme?.accentChosen === true) return true;
  return !hasOwnSettings(film.production);
}

export const productionControlsSchema = z.strictObject({
  brand: filmBrand.optional(),
  ...ruleSettingsShape,
  direction: filmDirectionSchema.optional(),
  timeSource: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("narration") }),
    z.strictObject({ kind: z.literal("shots"), seconds: z.array(z.number().min(0.5).max(90)).min(1) }),
  ]).optional(),
  voice: component.optional(),
  captions: component.optional(),
  narrator: narratorSchema.optional(),
  /** Narrator for the tall Short when it differs from the wide film's narrator. */
  shortNarrator: narratorSchema.optional(),
  /** Voice switch for the tall Short when it differs from the wide film (for example wide voiced, Short silent). */
  shortVoice: component.optional(),
  /** Moves cuts onto the beat of the library music, inside the silences between words (backend/beatTiming/). Absent means off. */
  cutOnBeat: component.optional(),
  background: z.union([
    z.enum(["plain", "textured", "multi-ground"]),
    z.strictObject({ plain: z.string().trim().min(1).max(200) }),
  ]).optional(),
  chapterRail: component.optional(),
  formats: productionFormatsSchema.optional(),
}).superRefine((controls, ctx) => {
  // A film without a voice needs no authored list of seconds: its shots are its clock.
  const kind = controls.timeSource?.kind;
  if ((kind === "shots" && controls.voice !== "off") || (kind === "narration" && controls.voice === "off")) {
    ctx.addIssue({ code: "custom", path: ["timeSource"], message: "shot timing and voice: off must be selected together" });
  }
  if (controls.voice === "off" && controls.captions === "on") {
    ctx.addIssue({ code: "custom", path: ["captions"], message: "narration captions require a voice track" });
  }
});

export type ProductionControls = z.infer<typeof productionControlsSchema>;

/** The narrator chosen for one shape ("long" or "reel"). */
export function narratorForShape(
  controls: Pick<ProductionControls, "narrator" | "shortNarrator"> | undefined,
  shape: "long" | "reel" = "long",
): Narrator | undefined {
  return shape === "reel" && controls?.shortNarrator ? controls.shortNarrator : controls?.narrator;
}

/** True when a shape was explicitly set to have no voice. */
export function voiceOffForShape(
  controls: Pick<ProductionControls, "voice" | "shortVoice"> | undefined,
  shape: "long" | "reel" = "long",
): boolean {
  if (shape === "reel" && controls?.shortVoice !== undefined) return controls.shortVoice === "off";
  return controls?.voice === "off";
}

/** Studio can show the picture once it has either a recording or an authored shot clock. */
export function filmHasTiming(film: { voiceover?: { src?: string }; production?: ProductionControls }): boolean {
  return Boolean(film.voiceover?.src) || film.production?.voice === "off";
}

type Voiced = { voiceover?: { src?: string }; captions?: string; production?: ProductionControls };

/** The film marked as one without a voice. It has no narration captions either. */
export function withoutVoice<T extends Voiced>(film: T): T {
  const { captions: _captions, ...controls } = film.production ?? {};
  return { ...film, captions: "off", production: { ...controls, voice: "off" } };
}

/**
 * A film marked by `withoutVoice` that has a narration again loses the mark. A film whose production controls author
 * the seconds of its shots keeps it: that one was made to be silent, and the export check refuses a voice in it.
 */
export function withVoiceAgain<T extends Voiced>(film: T): T {
  if (!film.voiceover?.src || film.production?.voice !== "off" || film.production.timeSource) return film;
  const { voice: _voice, ...production } = film.production;
  const { captions, ...rest } = film;
  return { ...rest, ...(captions === "off" ? {} : { captions }), production } as T;
}

// Returns whether this production explicitly disables narration captions.
export function productionCaptionsOff(controls: ProductionControls | undefined): boolean {
  return controls?.captions === "off" || controls?.voice === "off";
}

// Returns whether burned-in narration captions are disabled by any caption switch on the film.
export function filmCaptionsOff(
  film: { subtitles?: boolean; captions?: string; production?: ProductionControls } | null | undefined,
): boolean {
  return film?.subtitles === false || film?.captions === "off" || productionCaptionsOff(film?.production);
}

// Resolves a film's creative direction mode, defaulting to "canvas" for backward compatibility.
export function filmDirection(
  film: { direction?: FilmDirection; production?: ProductionControls } | null | undefined,
): FilmDirection {
  return film?.direction ?? film?.production?.direction ?? "canvas";
}
