/**
 * File Description: The film a design is planned and built from: the one before its first design, on the narration the film has now. Cuts the owner made in the Studio come back after a build, so a plan never names the pieces of a cut scene.
 * Inputs and outputs: the film on disk -> the film every design build starts from, and the film the briefs describe.
 * Used by: backend/designSpec/{build,brief}.ts, backend/lookPlan/{check,brief,render}.ts.
 */

import { isVoiceoverClip, type Film } from "../../src/dl/schema";
import { buildTimeline } from "../../src/dl/camera";
import { splitOrigin } from "../../src/dl/validateLayeredFilm";
import { readBaseFilm } from "../pipeline/filmStore";

// Moves the film a design starts from onto a narration that was recorded again in the Studio, so the design is timed to the voice the film has now.
function onCurrentNarration(base: Film, current: Film): Film {
  const recordedAgain = current.voiceover !== undefined && (current.voiceover.src !== base.voiceover?.src || current.voiceover.version !== base.voiceover?.version);
  const sameScenes = base.shots.length === current.shots.length && base.shots.every((shot, i) => shot.id === current.shots[i].id);
  const whole = !current.audioClips?.some(isVoiceoverClip);
  if (!recordedAgain || !sameScenes || !whole) return base;
  const playing = buildTimeline(current, current.voiceover?.durationSec);
  return {
    ...base,
    voiceover: current.voiceover,
    ...(current.captions !== undefined ? { captions: current.captions } : {}),
    shots: base.shots.map((shot, i) => ({ ...shot, dur: (playing[i].to - playing[i].from) / current.fps, scriptText: current.shots[i].scriptText })),
  };
}

/** The film a design build starts from: the one saved before the first design, else the film itself. */
export function startingFilm(filmId: string, current: Film): Film {
  return onCurrentNarration(readBaseFilm(filmId) ?? current, current);
}

/** The film as a designer plans it: the scenes a build starts from, each with what stands in it now. */
export function filmToPlan(filmId: string, current: Film): Film {
  const shots = startingFilm(filmId, current).shots.map((shot) => {
    const now = current.shots.find(({ id }) => splitOrigin(id) === splitOrigin(shot.id));
    return now ? { ...now, id: shot.id, dur: shot.dur, scriptText: shot.scriptText } : shot;
  });
  return { ...current, shots };
}
