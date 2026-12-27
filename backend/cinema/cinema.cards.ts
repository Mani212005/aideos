/**
 * File Description: Tool cards of the Cinema manifest (backend/cinema/schema.ts): its camera, cuts, lens optics, captions,
 * music and pause grid, the frame cadence and narration pauses a run or a channel rule can fix, and of the Style Scout
 * looks and Darkroom finishes, whose cards are built from their own registries.
 * Inputs and outputs: none (data) -> tool cards.
 * Used by: backend/toolbox/catalog.ts.
 */

import { CINEMA_LOOK_PRESETS } from "../../src/dl/cinemaPresets";
import { CADENCE_SPECS, PAUSE_RESTS } from "../../src/dl/productionControls";
import { STYLE_RECIPES } from "../../src/styleRecipes";
import type { ToolCard } from "../../src/toolbox/card";
import { DARKROOM_PRESETS } from "./darkroom/presets";
import { cinemaAudioCueSchema, cinemaCameraMoveSchema } from "./schema";

/** One card per Style Scout look: a palette and the grounds its shots stand on. */
export const CINEMA_PRESET_CARDS: readonly ToolCard[] = CINEMA_LOOK_PRESETS.map((preset) => ({
  id: `ground/${preset.id}`, name: preset.name, does: `${preset.tagline}, changing from shot to shot.`,
  goodFor: preset.goodFor, notFor: preset.notFor,
  use: `approve its style, then copy its palette into cinema/manifest.json; ground order: ${preset.groundSequence.join(", ")}`,
  direction: "cinema", partOf: "ground/cinema-palettes",
  ...(STYLE_RECIPES.some((recipe) => recipe.cinemaPreset === preset.id) ? { reach: "film" }
    : { reach: "by-hand", limits: "The approval step does not offer it yet; pick it in the Studio's look test." }),
}));

/** One card per Darkroom finish. */
export const DARKROOM_CARDS: readonly ToolCard[] = Object.values(DARKROOM_PRESETS).map((preset) => ({
  id: `light/${preset.id}`, name: `${preset.name} finish`, does: preset.description,
  goodFor: preset.goodFor, notFor: preset.notFor,
  use: "applyDarkroomPass in backend/cinema/darkroom; no film render calls it yet", reach: "none", partOf: "light/darkroom",
}));

export const CINEMA_CARDS: readonly ToolCard[] = [
  {
    id: "ground/cinema-palettes", name: "Ready Cinema palettes",
    does: "Tested colour sets where the ground changes from shot to shot.",
    goodFor: "a bold film that turns with its colours", notFor: "a subject with colours of its own",
    use: "approve the style that has it, then copy its palette into cinema/manifest.json", reach: "film", direction: "cinema",
  },
  {
    id: "light/darkroom", name: "Darkroom finishes",
    does: "Finishes the whole picture with grain, warmth, paper or chalk.",
    goodFor: "one mood over a whole film", notFor: "hiding a weak picture",
    use: "applyDarkroomPass in backend/cinema/darkroom; no film render calls it yet", reach: "none",
  },
  {
    id: "motion/cadence", name: "Frame cadence",
    does: "Sets the frame rate and holds each drawn picture for 2 or 3 frames, like animation on twos.",
    goodFor: "a hand-made, stepped feel across a whole channel", notFor: "fast camera moves that should glide",
    use: "--production {\"cadence\": \"on-2s\"} for one film, or a channel rule in motion for all its films (aideos channel rule <slug> motion \"...\" --set cadence=on-2s); cinema/manifest.json then needs that fps",
    options: Object.keys(CADENCE_SPECS), reach: "film", direction: "cinema",
    limits: "A channel rule wins over what a run asks. smooth-60 renders twice as many frames.",
  },
  {
    id: "silence/pauses", name: "Narration pauses",
    does: "Keeps the narration's own silences, or re-times them all tight or long between clauses.",
    goodFor: "a channel voice that always rushes on, or always lets a line land", notFor: "one chosen pause at one moment",
    use: "--production {\"pauses\": \"long\"} for one film, or a channel rule in silence for all its films (aideos channel rule <slug> silence \"Let each line land.\" --set pauses=long)",
    options: ["as-spoken", ...Object.keys(PAUSE_RESTS)], reach: "film", direction: "cinema",
    limits: "A channel rule wins over what a run asks. Speech is never stretched; only sentence ends and pauses of 0.28 s or more change, so the film gets longer or shorter.",
  },
  {
    id: "ground/own-palette", name: "Your own Cinema palette",
    does: "Named colours you invent, one ground per shot.",
    goodFor: "a colour story that belongs to this film alone", notFor: "leaving to chance: check contrast",
    use: "palette and shots[].ground in cinema/manifest.json", reach: "by-hand", direction: "cinema",
    limits: "An approved style fixes the palette today, so an own palette is refused.",
  },
  {
    id: "light/lens-optics", name: "Lens blur, glow and shine",
    does: "Blurs what is out of focus, adds glow and catches light on metal.",
    goodFor: "small worlds, one hero object, mood", notFor: "wide informative shots",
    use: "dof, focus and glow on stage.cam, and shine on a box, in cinema/scene.ts", reach: "film", direction: "cinema",
    limits: "scene.ts needs a shell. The dark edges of the frame are always on.",
  },
  {
    id: "camera/cinema-moves", name: "Push, pull and pan",
    does: "A camera move tied to the words it serves.",
    goodFor: "building tension, revealing, following", notFor: "moving in every shot out of habit",
    use: 'shots[].camera [{ "move", "startCue", "endCue", "ease" }] in cinema/manifest.json, with "amount" for push and pull, or "direction" and "distance" for pan',
    options: cinemaCameraMoveSchema.shape.move.options, reach: "film", direction: "cinema",
  },
  {
    id: "transitions/hard-cut", name: "Hard cut",
    does: "The next shot simply starts, on a word.",
    goodFor: "energy, surprise, jokes, contrast", notFor: "one gentle continuous journey",
    use: "a new entry in shots with its startCue in cinema/manifest.json", reach: "film", direction: "cinema",
  },
  {
    id: "transitions/flash-cut", name: "Flash cut",
    does: "A white flash on the cut.",
    goodFor: "impact, cameras, memory, shock", notFor: "calm films; more than a few per film",
    use: '"flashOnCut": true on a shot in cinema/manifest.json', reach: "film", direction: "cinema",
  },
  {
    id: "type/poster-titles", name: "Poster type",
    does: "Huge poster lettering that stands inside the 3D stage.",
    goodFor: "bold statements, product films", notFor: "quiet stories or long lines",
    use: "buildAtlasSpec in cinema/scene.ts", reach: "film", direction: "cinema",
    limits: "scene.ts needs a shell.",
  },
  {
    id: "captions/cinema", name: "Cinema captions",
    does: "Short phrases that rise into place under the shot.",
    goodFor: "every spoken Cinema film", notFor: "films meant to be read by picture alone",
    use: "captions in cinema/manifest.json", reach: "film", direction: "cinema", limits: "No word-by-word highlight.",
  },
  {
    id: "music/pulse-score", name: "Made-to-measure pulse",
    does: "An electronic score built in code at your tempo and chords.",
    goodFor: "cuts and pauses that lock to a beat", notFor: "acoustic, orchestral or tender moods",
    use: "score { bpm, seed, chords, dropBars, thinBars } in cinema/manifest.json", reach: "film", direction: "cinema",
    limits: "One electronic sound. Plays only when no library track is cached.",
  },
  {
    id: "effects/synth-cues", name: "Synth cues",
    does: "Clean electronic hits and shimmers made in code.",
    goodFor: "machines, interfaces, science fiction", notFor: "paper, nature, human stories",
    use: "audioCues with a kind in cinema/manifest.json",
    options: cinemaAudioCueSchema.shape.kind.options.filter((kind) => kind !== "foley"), reach: "film", direction: "cinema",
    limits: "The owner asked for recorded sounds only (2026-12-24). Use these only when the owner says so.",
  },
  {
    id: "silence/beat-grid", name: "Pauses on the beat",
    does: "Moves the gaps between sentences onto a beat you set.",
    goodFor: "rhythmic, product or list films", notFor: "horror, grief, natural talk",
    use: "score.quantizePauses and score.pauseGridSubdivision in cinema/manifest.json, with score.bpm set to the track's tempo", reach: "film", direction: "cinema",
    limits: "A channel rule on pauses (silence/pauses) wins over it.",
  },
];
