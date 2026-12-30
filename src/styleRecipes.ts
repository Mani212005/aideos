/**
 * File Description: The music choices a film can be approved with, and which engine field reads each choice per production direction. Fixed style presets and style dials were removed so films are never locked to a preset menu or palette. Browser-safe (no Node imports), so Studio views read the same list as the CLI.
 * Inputs and outputs: music choice ids and film directions -> music choice metadata and allowed choices per direction.
 * Used by: backend/filmApproval/approach.ts, backend/filmApproval/record.ts, backend/filmApproval/cli.ts, backend/filmApproval/routes.ts, backend/filmApproval/view.ts, backend/filmApproval/types.ts, backend/channels/schema.ts, backend/mcp/server.ts, backend/audioLibrary/audio.cards.ts.
 */

import type { FilmDirection } from "./dl/productionControls";

/** Maps removed style preset ids found in older channel.json / approval.json files to the direction they rendered through. */
export const LEGACY_RECIPE_DIRECTION: Readonly<Record<string, FilmDirection>> = {
  "swiss-poster": "cinema",
  "obsidian-blueprint": "cinema",
  "editorial-ivory": "cinema",
  "canvas-smooth-dark": "canvas",
};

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

// Lists the music choices the engine really honours for a film direction.
export function musicChoicesFor(direction: FilmDirection): MusicChoice[] {
  return MUSIC_CHOICES.filter((choice) => MUSIC_CHOICE_INFO[choice].reads[direction] !== undefined);
}
