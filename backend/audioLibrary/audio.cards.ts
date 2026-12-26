/**
 * File Description: Tool cards of music, sound effects and quiet. Every library item gets its card from the roles, moods and
 * energy it already declares in audio/library.json, so a new sound is listed as soon as it is in the library.
 * Inputs and outputs: the audio library -> tool cards.
 * Used by: backend/toolbox/catalog.ts.
 */

import type { MusicChoice } from "../../src/styleRecipes";
import type { ToolCard } from "../../src/toolbox/card";
import { specSoundtrackSectionSchema } from "../designSpec/spec";
import type { AudioItem, AudioLibrary } from "./schema";

const ENERGY = ["", "very calm", "calm", "steady", "driving", "intense"] as const;

/** The parts of a story design.json can give a track to; a track with none of them is a reel track. */
const DESIGN_ROLES = specSoundtrackSectionSchema.shape.role.unwrap().options;

/** What a piece of music at each end of the energy scale would fight with. */
const MUSIC_CLASHES = (energy: number) => (energy >= 4 ? "quiet, sad or frightening moments" : energy <= 2 ? "fast montage and celebration" : "the quietest and the loudest moments");

// Builds the card of one library track or effect from its own fields.
function itemCard(item: AudioItem): ToolCard {
  const music = item.kind === "music";
  const moods = item.moods.join(", ").toLowerCase();
  return {
    id: `${music ? "music" : "effects"}/${item.id}`, name: item.title,
    does: music ? `${ENERGY[item.energy]}: ${moods} (${Math.round(item.durationSec)} s).` : `${moods}.`,
    goodFor: item.roles.join(", "),
    notFor: music ? MUSIC_CLASHES(item.energy) : item.foley ? "clean digital worlds" : "worlds of paper, wood and hands",
    use: music
      ? `${DESIGN_ROLES.some((role) => item.roles.includes(role)) ? `soundtrack.sections[].item "${item.id}" in design.json with one of its roles` : "the automatic score of a reel"}, or music { "source": "library", "track": "${item.id}" } in cinema/manifest.json`
      : `soundtrack.sfx[].item "${item.id}" in design.json${item.foley ? `, or an audioCues entry of kind "foley" with one of its roles in cinema/manifest.json` : ""}`,
    reach: "film", ...(music || item.foley ? {} : { direction: "canvas" as const }),
    partOf: music ? "music/library" : item.foley ? "effects/recorded" : "effects/designed",
  };
}

// Lists the cards of every item in the library.
export function audioItemCards(library: AudioLibrary): ToolCard[] {
  return library.items.map(itemCard);
}

/** One card per music choice of the approval step. */
const MUSIC_CHOICE_CARDS = {
  "engine-score": {
    id: "music/auto-score", name: "Automatic score",
    does: "Picks library tracks for the parts of the story by a fixed table.",
    goodFor: "a quick draft", notFor: "a film with a mood of its own: every film gets the same logic",
    use: "leave soundtrack out of design.json, or music out of cinema/manifest.json", reach: "film",
  },
  "custom-track": {
    id: "music/own-track", name: "The owner's own track",
    does: "A music file the owner supplies.",
    goodFor: "a channel theme, a licensed or composed piece", notFor: "a track the owner blocked",
    use: 'music "custom-track" and musicFile in aideos_propose_film_approval; in a shell, aideos approval propose ... --music custom-track --music-file <file in public/>', reach: "film", direction: "canvas",
  },
  off: {
    id: "music/none", name: "No music",
    does: "Only voice and sounds.",
    goodFor: "fear, honesty, documentary, a strong voice", notFor: "hiding a weak edit",
    use: 'music "off" in aideos_propose_film_approval; in a shell, aideos approval propose ... --music off', reach: "film", direction: "canvas",
  },
} satisfies Record<MusicChoice, ToolCard>;

export const SOUND_CARDS: readonly ToolCard[] = [
  ...Object.values(MUSIC_CHOICE_CARDS),
  {
    id: "music/library", name: "Library track",
    does: "One or more finished tracks, free to publish, one for each part of the story.",
    goodFor: "choosing the feeling yourself, part by part", notFor: "a famous or exact song",
    use: "soundtrack.sections in design.json (item, role, start, end), or music in cinema/manifest.json", reach: "film",
    limits: "You cannot hear them from here: choose by mood and energy, and let the owner listen. Run aideos audio fetch first. Sections must cover the whole film and change at chapter cuts, at most 2 in a reel; Cinema takes one track, longer than the film.",
  },
  {
    id: "effects/recorded", name: "Recorded sounds",
    does: "Real paper, locks, switches and air, for things that touch and move.",
    goodFor: "making drawn objects feel real", notFor: "digital worlds",
    use: 'laid on cuts, moves and contacts by themselves; place your own with soundtrack.sfx in design.json, or audioCues of kind "foley" with a role in cinema/manifest.json', reach: "film",
    limits: "Placing any sound yourself turns the automatic ones off. Each must land on a visible change, half a second from the next.",
  },
  {
    id: "effects/designed", name: "Interface and drama sounds",
    does: "Clicks, typing, risers, deep hits, sparkles and glitches.",
    goodFor: "software, reveals, tension, failure, magic", notFor: "handmade worlds",
    use: "soundtrack.sfx [{ item, at, gainDb }] in design.json", reach: "film", direction: "canvas",
    limits: "Never chosen for you. At most four families of sound in a film. Placing any sound yourself turns the automatic ones off. Each must land on a visible change, half a second from the next.",
  },
  {
    id: "silence/quiet-moment", name: "A change without a sound",
    does: "Leaves chosen moments silent, with the reason written down.",
    goodFor: "calm films, a held breath before a hit", notFor: "the opening, a cut or the closing card",
    use: "soundtrack.quiet [{ at, why }] in design.json", reach: "film", direction: "canvas", limits: "Up to two thirds of the film's moments.",
  },
];
