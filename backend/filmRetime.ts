/**
 * File Description: Moves a film onto a narration that was recorded again: the scenes last as long as their lines are spoken and the film names the new voice file. The one place this is worked out, for a voice generated in the Studio and for the owner's own recording.
 * Inputs and outputs: a film, the narration's scene lengths and total length, and the voice settings -> the film timed to that narration.
 * Used by: editor/vite.config.ts (api/generate-voiceover), backend/preview/voiceBoothRoutes.ts.
 */
import type { Film } from "../src/dl/schema";
import { withoutBeatTiming } from "./beatTiming/record";
import { shotDurationsOnMillisecondGrid } from "./pcm";

/** A narration's timing: where every segment starts, how long its scene lasts, and the length of the whole. */
export interface NarrationSpine {
  startOffsets: number[];
  shotDurations: number[];
  totalSec: number;
}

/** Times a film to a narration. Cuts that were moved onto the music's beat are put back first: they were placed between the words of the old narration. A film with other scenes than the narration has segments keeps their proportions. */
export function retimeFilm(current: Film, spine: NarrationSpine, voiceover: Omit<NonNullable<Film["voiceover"]>, "durationSec" | "version">): Film {
  const film = withoutBeatTiming(current);
  const totalSec = Number(spine.totalSec.toFixed(3));
  let durations: number[];
  if (film.shots.length === spine.shotDurations.length) durations = shotDurationsOnMillisecondGrid(spine.startOffsets, spine.shotDurations);
  else {
    const before = film.shots.reduce((sum, shot) => sum + (shot.dur || 0), 0);
    let clock = 0;
    const starts = film.shots.map((shot) => {
      const start = clock;
      clock += (shot.dur || 0) * (before > 0 ? totalSec / before : 1);
      return start;
    });
    durations = shotDurationsOnMillisecondGrid(starts, starts.map((start, i) => (starts[i + 1] ?? totalSec) - start));
  }
  return {
    ...film,
    shots: film.shots.map((shot, i) => ({ ...shot, dur: durations[i] })),
    voiceover: { ...voiceover, version: Date.now().toString(), durationSec: totalSec },
    audioClips: undefined,
  };
}
