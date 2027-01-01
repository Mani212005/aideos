/**
 * File Description: Moves a film onto a narration that was recorded again: the scenes last as long as their lines are spoken, they say the new words, and the film names the new voice file. The one place this is worked out and written, for a voice generated in the Studio and for the owner's own recording, and the one place that says why a film cannot take a voice.
 * Inputs and outputs: a film, the film without anybody's edits, the narration's lines, scene lengths and total length, and the voice settings -> the film timed to that narration, or the reason why it stays as it is.
 * Used by: backend/server/routes/voiceover.ts (api/generate-voiceover), backend/preview/voiceBoothRoutes.ts.
 */
import { HOUSE_PACE, minFilmSecAt, NARRATION_RATE } from "../src/dl/pacingProfile";
import { filmCaptionsOff } from "../src/dl/productionControls";
import { filmSchema, filmUnderFloorMessage, type Film } from "../src/dl/schema";
import { stripSpokenMarkup } from "../src/dl/spokenMarkup";
import { withoutBeatTiming } from "./beatTiming/record";
import { shotDurationsOnMillisecondGrid } from "./pcm";
import { packageDir, readStoredFilm, readUneditedFilm } from "./pipeline/filmStore";
import { snapshotShort } from "./reelCut/shortUndo";
import { readStoredReel, readUneditedReel, writeReelFilm } from "./reelCut/store";
import { writeFilm } from "./server/studioFilms";
import { keepVoiceVersion } from "./voiceVersions";

/** A narration's timing: what every segment says, where it starts, how long its scene lasts, and the length of the whole. */
export interface NarrationSpine {
  lines: readonly string[];
  startOffsets: number[];
  shotDurations: number[];
  totalSec: number;
}

/** A film that follows a narration, with its record of the film without edits when that has the new words too. */
export interface RetimedFilm {
  film: Film;
  uneditedFilm?: Film;
}

/** The film cannot take a new voice; the message is for the owner. Nothing of the film was changed. */
export class VoiceNotUsedError extends Error {
  readonly code = "voice_not_used";
}

const plain = (text: string | undefined): string => stripSpokenMarkup(text ?? "").replace(/\s+/g, " ").trim();

// The words of every scene in a film whose scenes are the segments of the narration. A line somebody changed in the film by hand stays, and so do pronunciation marks in words that are spoken as they were.
function spokenWords(film: Film, lines: readonly string[], unedited: Film | null): Array<string | undefined> {
  return film.shots.map(({ id, scriptText }, i) => {
    const made = unedited?.shots.find((shot) => shot.id === id);
    const byHand = made !== undefined && plain(made.scriptText) !== plain(scriptText);
    return byHand || plain(scriptText) === plain(lines[i]) ? scriptText : lines[i];
  });
}

/**
 * Times a film to a narration and gives its scenes the words that are spoken now. Where a scene was put or cut to by hand belongs to the old voice, so the scenes follow each other again. Cuts that were moved onto the music's beat are put back first: they were placed between the words of the old narration.
 * A film with other scenes than the narration has segments keeps their proportions and their words. `unedited` is the film as AIDeos made it, which tells a line changed by hand.
 */
export function retimeFilm(
  current: Film,
  spine: NarrationSpine,
  voiceover: Omit<NonNullable<Film["voiceover"]>, "durationSec" | "version">,
  unedited: Film | null = null,
  options: { captions?: Film["captions"] } = {},
): RetimedFilm {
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
  const words = film.shots.length === spine.lines.length ? spokenWords(film, spine.lines, unedited) : film.shots.map((shot) => shot.scriptText);
  const nextCaptions = options.captions !== undefined && !filmCaptionsOff(film) ? options.captions : undefined;
  const retimed: Film = {
    ...film,
    shots: film.shots.map(({ position: _position, startSec: _startSec, end: _end, ...shot }, i) => ({ ...shot, dur: durations[i], ...(words[i] === undefined ? {} : { scriptText: words[i] }) })),
    voiceover: { ...voiceover, version: Date.now().toString(), durationSec: totalSec },
    ...(nextCaptions !== undefined ? { captions: nextCaptions } : {}),
    audioClips: undefined,
  };
  // New words are AIDeos's own work: without them in the record, the next voice would take them for a change by hand.
  const spoken = new Map(film.shots.flatMap((shot, i) => (words[i] === shot.scriptText ? [] : [[shot.id, words[i]] as const])));
  const captionsChanged = nextCaptions !== undefined && nextCaptions !== unedited?.captions;
  if (!unedited || (spoken.size === 0 && !captionsChanged)) return { film: retimed };
  return {
    film: retimed,
    uneditedFilm: {
      ...unedited,
      ...(nextCaptions !== undefined ? { captions: nextCaptions } : {}),
      shots: unedited.shots.map((shot) => (spoken.has(shot.id) ? { ...shot, scriptText: spoken.get(shot.id) } : shot)),
    },
  };
}

/** Writes a film timed to the narration that was just put into its package, and keeps that narration with it, so an Undo knows both. Null when there is no film yet. */
export function giveVoice(
  filmId: string,
  spine: NarrationSpine,
  voiceover: Parameters<typeof retimeFilm>[2],
  options: { captions?: Film["captions"] } = {},
): { film: Film; rev: string } | null {
  const stored = readStoredFilm(filmId);
  if (!stored) return null;
  const { film, uneditedFilm } = retimeFilm(stored.film, spine, voiceover, readUneditedFilm(filmId), options);
  const written = writeFilm(filmId, film, { owner: false, baseRev: stored.rev, uneditedFilm });
  keepVoiceVersion(packageDir(filmId), written.film);
  return written;
}

/**
 * Times an existing Short (reel/film.json) to its new narration via the same retimeFilm path the wide film uses,
 * preserving scene, design, camera, soundtrack, look, non-voiceover audio clips and reel/cut.json, and keeping a
 * snapshot for Undo. Returns null when the film has no reel/film.json yet.
 */
export function giveShortVoice(
  filmId: string,
  spine: NarrationSpine,
  voiceover: Parameters<typeof retimeFilm>[2],
  options: { captions?: Film["captions"] } = {},
): Film | null {
  const stored = readStoredReel(filmId);
  if (!stored) return null;
  const pkgDir = packageDir(filmId);
  const { film: retimed, uneditedFilm } = retimeFilm(stored.film, spine, voiceover, readUneditedReel(filmId), options);
  const nonVoiceClips = stored.film.audioClips?.filter((clip) => clip.channel !== "voiceover");
  let next: Film = {
    ...retimed,
    ...(nonVoiceClips && nonVoiceClips.length > 0 ? { audioClips: nonVoiceClips } : {}),
    captions: filmCaptionsOff(stored.film) ? "off" : (options.captions ?? stored.film.captions),
  };
  const checked = filmSchema.safeParse(next);
  if (!checked.success && checked.error.issues.every((issue) => issue.message === filmUnderFloorMessage(HOUSE_PACE.minFilmSec))) {
    next = { ...next, production: { ...next.production, tempo: "free" } };
  }
  snapshotShort(pkgDir);
  return writeReelFilm(filmId, next, { baseRev: stored.rev, ...(uneditedFilm ? { unedited: uneditedFilm } : {}) });
}

/** Refuses a narration that a film cannot be timed to. Asked before the old voice is replaced, so film and voice stay together as they were. */
export function assertFilmTakes(film: Film, spine: NarrationSpine): void {
  const checked = filmSchema.safeParse(retimeFilm(film, spine, film.voiceover ?? { src: "voiceover.wav", volume: 1 }).film);
  if (checked.success) return;
  const shortest = minFilmSecAt(NARRATION_RATE);
  if (spine.totalSec < shortest) {
    throw new VoiceNotUsedError(`This voice is ${spine.totalSec.toFixed(1)} s long, and a film has to last at least ${shortest} s. Nothing was changed: the film and its voice are as they were. Add a sentence or two to the script and make the voice again; the lines spoken now are kept.`);
  }
  const [issue] = checked.error.issues;
  throw new VoiceNotUsedError(`The film cannot follow this voice: ${issue.path.join(".")}: ${issue.message}. Nothing was changed: the film and its voice are as they were.`);
}
