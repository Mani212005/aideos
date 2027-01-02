/**
 * File Description: Tells the edits people made to a film from the parts AIDeos made itself, and keeps those edits when AIDeos makes the film again from its script and design. Three versions decide it: the film as AIDeos would have it without any edit, the film on disk, and the newly made film. A part only one side changed is taken from that side. A part both changed differently is a clash: the film on disk keeps it and the clash is named.
 * Inputs and outputs: those three versions -> the new film with every edit in it, the names of the kept parts and the clashes; a clash list -> plain words.
 * Used by: backend/pipeline/filmStore.ts, backend/designSpec/build.ts, backend/designSpec/buildRecord.ts, backend/defaultSoundtrack.ts.
 */

import { isDeepStrictEqual } from "node:util";
import { buildTimeline } from "../src/dl/camera";
import { convertFilmToLayeredFilm, convertLayeredFilmToFilm, isSoundtrackClipId } from "../src/dl/convertFilm";
import { isLibrarySource } from "../src/dl/audio/sectionMixer";
import { isCaptionPlacementInBounds, splitCaptionDescendants } from "../src/dl/captionPlacement";
import { soundtrackMixSchema, type ArtworkBeforeCut, type CaptionPlacementByFormat, type Film, type SoundtrackMix } from "../src/dl/schema";
import { clockOf, hasOwnTimes, placeQuiet, sameValue, timeMap, uncutArtwork, withPlacedArtwork, type Clock, type TimeMap } from "../src/dl/scene/followCut";
import { splitOrigin } from "../src/dl/validateLayeredFilm";
import { withoutBeatTiming } from "./beatTiming/record";

/** One part that an edit and the newly made film changed in different ways. */
export interface EditClash {
  part: string;
  /** What the film on disk has, and what the new film would have put there; left out where showing it would not help. */
  film?: unknown;
  remade?: unknown;
  /** What to do about it, when that differs from the usual advice. */
  todo?: string;
  /** True when the new version can take the place of the edit, if its maker wants that. */
  replaceable?: true;
}

/** A newly made film with the edits in it. */
export interface KeptEdits {
  film: Film;
  /** Names of the parts that were edited and kept. */
  kept: string[];
  clashes: EditClash[];
}

type Bag = Record<string, unknown>;
type Shot = Film["shots"][number];

/** Fields that only a design writes: a film made from the script alone says nothing about them. */
const DESIGN_FIELDS = new Set(["scene", "accent", "direction", "plainGround"]);
const DESIGN_SHOT_FIELDS = new Set(["blocks", "stage"]);
/** Fields AIDeos works out itself every time; nobody edits them. */
const DERIVED_FIELDS = new Set(["id", "design", "endCardVoice"]);
/** What AIDeos writes beside the music itself: what it measures in the narration on every save, and the version of its audio library. Nobody edits it. */
export const DERIVED_SOUND_FIELDS = ["speech", "speechSource", "narrationPeakDb", "library"] as const;
/** How the effects of a film play, which AIDeos records in the mix when it scores or saves a film (keepEffectRules). Nobody edits it. */
export const DERIVED_MIX_FIELDS = ["effectCutsFrom", "effectStart", "effectLevel"] as const;
/** Fields that say when a scene plays. The Studio restates them on every scene, so scenes are compared by when they play. */
const TIMING_FIELDS = new Set(["dur", "start", "end", "position", "startSec"]);

const FIELD_WORDS: Record<string, string> = {
  title: "the title", accent: "the accent colour", scene: "the artwork and its motion", captions: "the captions", soundtrack: "the music and effects",
  music: "the music", voiceover: "the narration", audioClips: "the audio clips", videoClips: "the video clips", overlayClips: "the overlays",
  production: "the film's settings", chapters: "the chapters", canvas: "the diagram", theme: "the theme",
};
const SHOT_WORDS: Record<string, string> = { blocks: "what it shows", scriptText: "its line", stage: "its layout", look: "its look", move: "its camera move", ch: "its chapter" };
const TIMING_WORDS = "the timing of the scenes";

// Names a field of one scene, or of the film.
const fieldName = (key: string) => FIELD_WORDS[key] ?? `"${key}"`;
const shotName = (id: string, key: string) => `scene ${id} (${SHOT_WORDS[key] ?? key})`;

// Whether a value is a plain object.
function isBag(value: unknown): value is Bag {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// What the comparison of one part found.
interface Found {
  kept: boolean;
  /** The parts whose new version was chosen over the edit. */
  replace: ReadonlySet<string>;
  partOf: (at: string) => string;
  clashes: Array<{ at: string; film: unknown; remade: unknown }>;
}

// What tells an entry of a list from the others: its id, or for a sound effect its sound. Music sections have none, because two versions of them put together would play over each other.
function nameOf(entry: unknown): unknown {
  return isBag(entry) ? entry.id ?? entry.clipId ?? entry.assetId ?? (entry.timeSec === undefined ? undefined : entry.item) : undefined;
}

// Finds what each entry of a list became in a changed list: the one that is still the same, else the next one with the same name.
function sameEntries(before: unknown[], after: unknown[]): Map<unknown, unknown> {
  const found = new Map<unknown, unknown>(), left = new Set(after);
  for (const same of [isDeepStrictEqual, (a: unknown, b: unknown) => nameOf(a) === nameOf(b)]) {
    for (const entry of before) {
      const match = found.has(entry) ? undefined : [...left].find((one) => same(entry, one));
      if (match === undefined) continue;
      found.set(entry, match);
      left.delete(match);
    }
  }
  return found;
}

// Brings two changed versions of a list of named entries together: what either side added or took out counts, and an entry both have is compared on its own.
function chooseEntries(unedited: unknown[], current: unknown[], remade: unknown[], into: Found, at: string): unknown[] {
  const inCurrent = sameEntries(unedited, current), inRemade = sameEntries(unedited, remade);
  const settled = new Map(unedited.map((entry) => [inRemade.get(entry) ?? entry, choose(entry, inCurrent.get(entry), inRemade.get(entry), into, `${at} ${String(nameOf(entry))}`)]));
  const old = new Set(inCurrent.values()), added = current.filter((entry) => !old.has(entry) && !remade.some((one) => !settled.has(one) && isDeepStrictEqual(one, entry)));
  if (added.length > 0) into.kept = true;
  const takenOut = unedited.filter((entry) => !inRemade.has(entry));
  return [...[...remade, ...takenOut].map((entry) => (settled.has(entry) ? settled.get(entry) : entry)).filter((entry) => entry !== undefined), ...added];
}

// Chooses between three versions of one value, going into objects and lists so that edits side by side both stay. Undefined means the value is absent.
function choose(unedited: unknown, current: unknown, remade: unknown, into: Found, at = ""): unknown {
  if (isDeepStrictEqual(current, remade) || isDeepStrictEqual(unedited, current)) return remade;
  if (isDeepStrictEqual(unedited, remade)) {
    into.kept = true;
    return current;
  }
  // Both sides added the same group of settings: each one in it is compared on its own.
  if (unedited === undefined && isBag(current) && isBag(remade)) return choose({}, current, remade, into, at);
  if (isBag(unedited) && isBag(current) && isBag(remade)) {
    const merged: Bag = {};
    for (const key of new Set([...Object.keys(remade), ...Object.keys(current)])) {
      const value = choose(unedited[key], current[key], remade[key], into, `${at} ${key}`);
      if (value !== undefined) merged[key] = value;
    }
    return merged;
  }
  if (Array.isArray(unedited) && Array.isArray(current) && Array.isArray(remade) && unedited.length === current.length && current.length === remade.length) {
    return remade.map((value: unknown, i) => choose(unedited[i], current[i], value, into, `${at} ${i + 1}`));
  }
  if (Array.isArray(unedited) && Array.isArray(current) && Array.isArray(remade) && [...unedited, ...current, ...remade].every((entry) => nameOf(entry) !== undefined)) return chooseEntries(unedited, current, remade, into, at);
  if (into.replace.has(into.partOf(at.trim()))) return remade;
  into.clashes.push({ at: at.trim(), film: current, remade });
  return current;
}

// Lists when every scene plays, in frames.
function playTimes(film: Film): Array<{ id: string; from: number; to: number }> {
  return buildTimeline(film, film.voiceover?.durationSec).map(({ shot, from, to }) => ({ id: shot.id, from, to }));
}

// Whether the scenes play when they did. A save from the timeline writes every scene's place down in rounded seconds, which can put a cut one frame off without anybody having moved it.
function playsAsBefore(before: Film, after: Film): boolean {
  const now = playTimes(after);
  return isDeepStrictEqual(playTimes(before), now) || isDeepStrictEqual(playTimes(convertLayeredFilmToFilm(convertFilmToLayeredFilm(before), before)), now);
}

// Whether a moment that was a cut is no longer one: a scene that was only split in two leaves every old cut in place.
function cutsMoved(before: Film, after: Film): boolean {
  if (playsAsBefore(before, after)) return false;
  const cuts = new Set(playTimes(after).flatMap(({ from, to }) => [from, to]));
  return playTimes(before).some(({ from, to }) => !cuts.has(from) || !cuts.has(to)) || Math.max(...playTimes(before).map(({ to }) => to)) !== Math.max(...cuts);
}

// Removes generated music and generated effects while preserving every piece of owner-authored soundtrack data.
export function withoutGenerated(film: Film): Film {
  const soundtrack = film.soundtrack;
  if (!soundtrack || (!soundtrack.defaultScore && !soundtrack.sfx.some((effect) => effect.generated))) return film;
  const sections = soundtrack.defaultScore ? [] : soundtrack.sections;
  const sfx = soundtrack.sfx.filter((effect) => !effect.generated);
  const { soundtrack: _generated, ...rest } = film;
  if (sections.length === 0 && sfx.length === 0) return rest;
  const { defaultScore: _marker, ...kept } = soundtrack;
  return { ...rest, soundtrack: { ...kept, sections, sfx } };
}

const CUT_OUT = "that moment was cut out of the film in the Studio";
const CUT_OUT_TODO = "Put it at a time the film still has, or leave it out, and build again.";

// Names what the new design adds or changes only inside time that was cut out: nobody would ever see or hear it.
function lostInCut(unedited: Film, remade: Film, placed: Film, map: TimeMap): EditClash[] {
  const lost: EditClash[] = [];
  // Notes one thing with the second it was meant for.
  const note = (what: string, sec: number) => lost.push({ part: `${what} at ${sec.toFixed(1)} s of the film before the cut: ${CUT_OUT}`, todo: CUT_OUT_TODO });
  const [was, next, now] = [unedited.scene, remade.scene, placed.scene];
  if (next && now) {
    const before = was && withPlacedArtwork(placed, { scene: was, clock: clockOf(unedited) }).scene;
    const assets = (scene: typeof next | undefined) => (scene ? [scene.background, ...scene.props] : []);
    for (const asset of assets(next)) {
      const old = assets(was).find((one) => one.assetId === asset.assetId), shown = assets(now).find((one) => one.assetId === asset.assetId);
      if (sameValue(old, asset)) continue;
      const clips = asset.animation?.clips ?? [], fades = (shown?.animation?.clips ?? []).filter((clip) => clip.property === "opacity");
      const never = !old && fades.length > 0 && fades.every((clip) => clip.from === 0 && clip.to === 0);
      if (!never && !sameValue(shown, assets(before).find((one) => one.assetId === asset.assetId))) continue;
      const changed = clips.find((clip) => !old?.animation?.clips.some((one) => sameValue(one, clip)));
      note(`the drawing "${asset.assetId}"`, (changed?.startFrame ?? 0) / next.fps);
    }
    if (next.camera && !sameValue(was?.camera, next.camera) && sameValue(before?.camera, now.camera)) {
      const changed = next.camera.keyframes.find((pose) => !was?.camera?.keyframes.some((one) => sameValue(one, pose)));
      note("the camera move", (changed?.frame ?? 0) / next.fps);
    }
    for (const span of next.treatments ?? []) {
      if (!was?.treatments?.some((one) => sameValue(one, span)) && map.to(span.endFrame / next.fps, "end") <= map.to(span.startFrame / next.fps, "start")) note("the drawing style", span.startFrame / next.fps);
    }
  }
  for (const effect of remade.soundtrack?.sfx ?? []) {
    if (!map.plays(effect.timeSec) && !unedited.soundtrack?.sfx.some((one) => one.item === effect.item && one.timeSec === effect.timeSec)) note(`the sound effect "${effect.item}"`, effect.timeSec);
  }
  return lost;
}

// Whether the music and effects of a cut film are those of the film before, only cut with it.
function onlyCutSound(unedited: Film, current: Film, map: TimeMap): boolean {
  const sounds = (film: Film) => convertFilmToLayeredFilm(film).clips.flatMap((clip) => (clip.kind === "audio" && isSoundtrackClipId(clip.id) ? [{ ...clip, root: splitOrigin(clip.id) }] : []));
  const [before, now] = [sounds(unedited), sounds(current)];
  const near = (a: number, b: number) => Math.abs(a - b) < 0.05;
  return now.every((piece) => {
    const from = before.find((one) => one.root === piece.root);
    return from !== undefined && from.payload.src === piece.payload.src && from.volume === piece.volume && near(map.to(from.position + piece.start - from.start, "start"), piece.position);
  }) && before.every((one) => now.some((piece) => piece.root === one.root) || !map.plays(one.position));
}

// Moves the music, the effects and the quiet moments of a design to the times of the cut film. Music plays on across a cut.
function placeSound(sound: NonNullable<Film["soundtrack"]>, map: TimeMap): NonNullable<Film["soundtrack"]> {
  const at = (sec: number, side: "start" | "end") => Number(map.to(sec, side).toFixed(3));
  return {
    ...sound,
    sections: sound.sections.map((one) => ({ ...one, from: at(one.from, "start"), to: at(one.to, "end") })).filter((one) => one.to > one.from),
    sfx: sound.sfx.filter((one) => map.plays(one.timeSec)).map((one) => ({ ...one, timeSec: at(one.timeSec, "start") })),
    ...(sound.quiet ? { quiet: placeQuiet(sound.quiet, map) } : {}),
  };
}

type Scene = NonNullable<Film["scene"]>;

// Gives what still stands at its old time in a film that was cut before the artwork followed a cut its new time. What somebody placed by hand stays there.
function withOldTimesMoved(current: Scene, old: Scene, moved: Scene): Scene {
  type Asset = Scene["props"][number];
  // Settles one drawing, motion by motion.
  const asset = (now: Asset): Asset => {
    const [was, next] = [old, moved].map((scene) => [scene.background, ...scene.props].find((one) => one.assetId === now.assetId));
    if (!was || !next) return now;
    if (sameValue(now, was)) return next;
    const clips = now.animation?.clips.flatMap((clip) => {
      if (!was.animation?.clips.some((one) => sameValue(one, clip))) return [clip];
      return next.animation?.clips.filter((one) => one.clipId === clip.clipId) ?? [];
    });
    return { ...now, ...(now.animation && clips ? { animation: { ...now.animation, clips } } : {}), ...(sameValue(now.tracks, was.tracks) && next.tracks ? { tracks: next.tracks } : {}) };
  };
  return {
    ...current,
    durationFrames: moved.durationFrames, audioDurationMs: moved.audioDurationMs,
    ...(sameValue(current.camera, old.camera) && moved.camera ? { camera: moved.camera } : {}),
    ...(sameValue(current.treatments, old.treatments) && moved.treatments ? { treatments: moved.treatments } : {}),
    ...(sameValue(current.stageObjects, old.stageObjects) && moved.stageObjects ? { stageObjects: moved.stageObjects } : {}),
    background: asset(current.background), props: current.props.map(asset),
  };
}

/** Which parts of a film are given as they were before its cuts. With a `clock` every version is, and the merged film is placed from it. */
interface Uncut {
  scene: boolean;
  captions: boolean;
  clock?: Clock;
}

/** Returns a film with its artwork and captions as they were before the cuts, and which of the two are. What somebody changed since a cut stands as it is. */
export function withUncutArtwork(film: Film): { film: Film; uncut: Uncut } {
  const kept = uncutArtwork(film), { artworkBeforeCut: _kept, ...rest } = film;
  const captions = kept?.captions === undefined ? {} : { captions: kept.captions };
  return { film: { ...rest, ...(kept?.scene ? { scene: kept.scene } : {}), ...captions }, uncut: { scene: kept !== null, captions: kept?.captions !== undefined } };
}

/**
 * Puts the edits of the film on disk into a newly made film. `followCut` lets the new artwork, camera and sound follow the cuts of the film on disk, and `uncut` says which parts of that film are given as they were before them. `undesigned` says the new film was made from the script alone:
 * an edit to something a design writes is then kept without a verdict, because the design that follows is what it must be compared with.
 * `replace` names parts, as a clash names them, whose new version somebody chose over the edit.
 */
export function keepEdits(uneditedFilm: Film, currentFilm: Film, remadeFilm: Film, { undesigned = false, followCut = false, uncut = { scene: false, captions: false }, replace = new Set() }: { undesigned?: boolean; followCut?: boolean; uncut?: Uncut; replace?: ReadonlySet<string> } = {}): KeptEdits {
  // Compares what the files hold: an absent key and an undefined one are the same.
  const [unedited, current, remade] = [uneditedFilm, currentFilm, remadeFilm].map((film) => JSON.parse(JSON.stringify(film)) as Film);
  for (const film of [unedited, current]) {
    if (!film.soundtrack || !remade.soundtrack) continue;
    for (const key of DERIVED_SOUND_FIELDS) Object.assign(film.soundtrack, { [key]: remade.soundtrack[key] });
    // A film.json is read as it is: one without a mix plays the usual one (soundtrackSchema), which is no edit.
    const mix: SoundtrackMix = film.soundtrack.mix ??= soundtrackMixSchema.parse({});
    for (const key of DERIVED_MIX_FIELDS) {
      delete mix[key];
      if (remade.soundtrack.mix?.[key]) Object.assign(mix, { [key]: remade.soundtrack.mix[key] });
    }
  }
  // A finished film without a setting for its transition sounds has them follow the music, and goes on sounding like that: only a film that gets its first effects takes today's setting.
  if (current.soundtrack?.sfx?.some(isLibrarySource) && current.soundtrack.mix?.transitionDuckDb === undefined) {
    for (const film of [unedited, remade]) delete film.soundtrack?.mix?.transitionDuckDb;
  }
  const kept: string[] = [], clashes: EditClash[] = [];
  // Settles one named part and notes what happened to it.
  const settle = (part: string, before: unknown, now: unknown, next: unknown, designs: boolean): unknown => {
    if (undesigned && designs) {
      if (isDeepStrictEqual(before, now)) return next;
      if (!isDeepStrictEqual(now, next)) kept.push(part);
      return now;
    }
    const into: Found = { kept: false, clashes: [], replace, partOf: (at) => (at && !designs ? `${part}: ${at}` : part) };
    const value = choose(before, now, next, into);
    if (into.clashes.length > 0) clashes.push(...into.clashes.map(({ at, ...clash }) => ({ part: into.partOf(at), ...clash, replaceable: true as const })));
    else if (into.kept) kept.push(part);
    return value;
  };

  const times = { before: playTimes(unedited), now: playTimes(current), next: playTimes(remade) };
  const retimed = !playsAsBefore(unedited, current), remadeTimes = !isDeepStrictEqual(times.before, times.next), apart = !isDeepStrictEqual(times.now, times.next);
  if (retimed && apart) {
    if (remadeTimes) clashes.push({ part: `${TIMING_WORDS}: they were cut or moved in the film, and the new film times them differently`, todo: "To use the new script, undo the cut in the Studio, run it again, and then make the cut once more." });
    else {
      kept.push(TIMING_WORDS);
      if (!followCut && !undesigned && cutsMoved(unedited, current) && !isDeepStrictEqual(unedited.scene, remade.scene)) {
        clashes.push({ part: `${TIMING_WORDS}: they were cut or moved in the film, and the new artwork is timed to the film before that`, todo: "To get the new artwork, undo the cut in the Studio, build again, and then make the cut once more." });
      }
    }
  }

  // The design is made for the uncut film. Its artwork is compared there and then placed in the cut one, so the owner's cut and the new design never meet as two edits.
  const map = followCut && !remadeTimes ? timeMap(clockOf(unedited), clockOf(current)) : null;
  // A film cut before the artwork followed a cut still has the artwork of the uncut one.
  const asUncut = uncut.scene || sameValue(current.scene, unedited.scene);
  const ownCaptions = (map || uncut.clock) && (uncut.captions || current.captions === unedited.captions) && hasOwnTimes(current.captions);
  const inPlace = (scene: Scene) => withPlacedArtwork(current, { scene, clock: clockOf(unedited) }).scene!;
  if (map && !asUncut && unedited.scene && remade.scene && current.scene) {
    // Somebody placed artwork by hand since the cut: that stands, and the rest is compared at the times of the cut film.
    const moved = inPlace(unedited.scene);
    current.scene = withOldTimesMoved(current.scene, unedited.scene, moved);
    [unedited.scene, remade.scene] = [moved, inPlace(remade.scene)];
  }
  const designedSound = map && !undesigned && unedited.soundtrack && remade.soundtrack && (["sections", "sfx", "quiet"] as const).some((key) => !sameValue(unedited.soundtrack![key], remade.soundtrack![key]));
  if (map && designedSound) {
    const [before, next] = [unedited, remade].map((one) => placeSound(one.soundtrack!, map));
    if (onlyCutSound(unedited, current, map)) {
      const clips = current.audioClips?.filter((clip) => !isSoundtrackClipId(clip.id));
      if (clips?.length) current.audioClips = clips;
      else delete current.audioClips;
      if (current.soundtrack) Object.assign(current.soundtrack, { sections: before.sections, sfx: before.sfx }, before.quiet ? { quiet: before.quiet } : {});
    }
    [unedited.soundtrack, remade.soundtrack] = [before, next];
  }

  // Keeps a film's caption placement map whole, replacing a format from remade only when the film's own entry for it was unlocked and out of bounds.
  const keepPlacement = (
    now: CaptionPlacementByFormat | undefined,
    next: CaptionPlacementByFormat | undefined,
  ): CaptionPlacementByFormat | undefined => {
    if (!now) return next;
    const result: CaptionPlacementByFormat = {};
    for (const format of ["long", "reel"] as const) {
      const entry = now[format];
      if (!entry) continue;
      if (!entry.locked && !isCaptionPlacementInBounds(entry, format)) {
        if (next?.[format]) result[format] = next[format];
      } else {
        result[format] = entry;
      }
    }
    return result.long || result.reel ? result : undefined;
  };

  const film: Bag = {};
  const fields = [unedited, current, remade] as unknown as Bag[];
  for (const key of new Set([...Object.keys(remade), ...Object.keys(current)])) {
    if (key === "shots" || key === "artworkBeforeCut") continue;
    // A caption card always belongs to whoever placed it (carryCaptionPlacement has the rules).
    const value = DERIVED_FIELDS.has(key) ? fields[2][key]
      : key === "captionPlacement" ? keepPlacement(fields[1][key] as CaptionPlacementByFormat | undefined, fields[2][key] as CaptionPlacementByFormat | undefined)
      : settle(fieldName(key), fields[0][key], fields[1][key], fields[2][key], DESIGN_FIELDS.has(key));
    if (value !== undefined) film[key] = value;
  }

  // The uncut artwork belongs to the artwork it was kept for.
  const kin = [current, remade].find((one) => one.artworkBeforeCut && sameValue(one.scene, film.scene));
  if (kin) film.artworkBeforeCut = kin.artworkBeforeCut;

  // The scenes and their times come from the side that changed them.
  const frame = remadeTimes && !retimed ? remade.shots : current.shots;
  const byId = (shots: Shot[], id: string) => shots.find((shot) => shot.id === id);
  // Finds the scene a scene of the film was split from.
  const originOf = (id: string) => byId(unedited.shots, id) ? id : unedited.shots.find((shot) => splitCaptionDescendants([{ id }], shot.id).length > 0)?.id ?? id;
  film.shots = frame.map((shot) => {
    const origin = originOf(shot.id);
    const before = byId(unedited.shots, origin), now = byId(current.shots, shot.id), next = byId(remade.shots, origin);
    if (!before || !now || !next) return shot;
    const merged: Bag = {};
    const sides = [before, now, next] as unknown as Bag[];
    for (const key of new Set([...Object.keys(shot), ...Object.keys(next), ...Object.keys(now)])) {
      const value = key === "id" || TIMING_FIELDS.has(key) ? (shot as unknown as Bag)[key]
        : key === "captionPlacement" ? keepPlacement(sides[1][key] as CaptionPlacementByFormat | undefined, sides[2][key] as CaptionPlacementByFormat | undefined)
        : settle(shotName(shot.id, key), sides[0][key], sides[1][key], sides[2][key], DESIGN_SHOT_FIELDS.has(key));
      if (value !== undefined) merged[key] = value;
    }
    return merged;
  });

  // What was changed in a scene that the other side no longer has cannot be put anywhere.
  const plain = (shot: Shot) => Object.fromEntries(Object.entries(shot).filter(([key]) => !TIMING_FIELDS.has(key)));
  for (const before of unedited.shots) {
    const now = current.shots.filter((shot) => originOf(shot.id) === before.id), next = byId(remade.shots, before.id);
    if (frame === remade.shots && !next) {
      const edited = now.find((shot) => !isDeepStrictEqual(plain(shot), plain(before)));
      if (edited) clashes.push({ part: `scene ${before.id}: it was edited, and the new script no longer has it`, film: edited.scriptText });
    } else if (frame === current.shots && now.length === 0 && next && !undesigned && !isDeepStrictEqual(plain(next), plain(before))) {
      clashes.push({ part: `scene ${before.id}: it was removed from the film, and the new film changes it` });
    }
  }
  let made = film as unknown as Film;
  if ((map || uncut.clock) && (asUncut || ownCaptions)) made = withPlacedArtwork(made, { ...(asUncut && made.scene ? { scene: made.scene } : {}), ...(ownCaptions && made.captions !== undefined ? { captions: made.captions } : {}), ...(remadeFilm.soundtrack?.quiet ? { quiet: remadeFilm.soundtrack.quiet } : {}), clock: uncut.clock ?? clockOf(unedited) });
  if (map && !undesigned && !uncut.clock) clashes.push(...lostInCut(uneditedFilm, remadeFilm, made, map));
  return { film: made, kept: [...new Set(kept)], clashes };
}

/**
 * Takes one piece of work out of a film that others edited since: `left` is the film as the work left it, `without` the film without it.
 * When they cut the film, the artwork from before the work goes to the same words in the cut film.
 */
export function withoutWork(left: Film, now: Film, without: Film): KeptEdits {
  const films = [left, now, without];
  const artwork = films.map((film): ArtworkBeforeCut => uncutArtwork(film) ?? { ...(film.scene ? { scene: film.scene } : {}), ...(hasOwnTimes(film.captions) ? { captions: film.captions } : {}), clock: clockOf(film) });
  const [{ clock }] = artwork;
  const moved = (a: Clock, b: Clock) => timeMap(a, b) !== null || timeMap(b, a) !== null;
  // Artwork that was made for different times has no common form to compare; nor is there anything to place when nobody cut the film.
  if (!moved(clockOf(left), clockOf(now)) || moved(clockOf(left), clockOf(without)) || artwork.some((one) => moved(clock, one.clock))) return keepEdits(left, now, without);
  const [was, is, back] = films.map((film, i): Film => {
    const { artworkBeforeCut: _kept, ...rest } = film, { scene, captions, quiet } = artwork[i];
    return { ...rest, ...(scene ? { scene } : {}), ...(captions === undefined ? {} : { captions }), ...(rest.soundtrack && quiet ? { soundtrack: { ...rest.soundtrack, quiet } } : {}) };
  });
  return keepEdits(was, is, back, { followCut: true, uncut: { scene: true, captions: artwork[1].captions !== undefined, clock } });
}

/**
 * Returns the film without edits that belongs beside a film made from the script alone. Where something a design writes was
 * edited, it keeps the value of the last design, so the design that follows is compared with that one.
 */
export function uneditedAfterScript(unedited: Film, current: Film, compiled: Film): Film {
  const next = structuredClone(compiled) as unknown as Bag & { shots: Bag[] };
  const [before, now] = [unedited, current] as unknown as Array<Bag & { shots: Bag[] }>;
  // Carries one value of the last design over when the film on disk differs from it.
  const carry = (key: string, to: Bag, from: Bag, edited: Bag) => {
    if (isDeepStrictEqual(from[key], edited[key])) return;
    if (from[key] === undefined) delete to[key];
    else to[key] = structuredClone(from[key]);
  };
  for (const key of DESIGN_FIELDS) carry(key, next, before, now);
  for (const shot of next.shots) {
    const from = before.shots.find((one) => one.id === shot.id), edited = now.shots.find((one) => one.id === shot.id);
    if (from && edited) for (const key of DESIGN_SHOT_FIELDS) carry(key, shot, from, edited);
  }
  return next as unknown as Film;
}

/**
 * Works out the film without edits for a film that was made before AIDeos kept that record, from the film its design started
 * from. What a design wrote cannot be told from an edit there: with `sameInputs` the new film is the same design built again,
 * which settles it; without that, the value on disk counts as the design's.
 */
export function guessUnedited(current: Film, base: Film | null, remade: Film, sameInputs: boolean): Film {
  if (!base) return current;
  if (!current.design) return base;
  const designed = sameInputs ? remade : current, cut = cutsMoved(base, current);
  const film = { ...base, design: current.design } as unknown as Bag;
  for (const key of DESIGN_FIELDS) film[key] = (designed as unknown as Bag)[key];
  // Artwork built again can differ because AIDeos itself changed since; it is only the better witness when a cut in the Studio moved the artwork too.
  if (!cut) film.scene = current.scene;
  // A design chooses the music and effects and where they play, but never how loud the mix is: that is always somebody's choice. After a cut in the Studio they play at other times, which no design wrote.
  if (current.soundtrack && remade.soundtrack && (sameInputs || !cut)) film.soundtrack = { ...designed.soundtrack, mix: remade.soundtrack.mix };
  film.shots = base.shots.map((shot) => {
    const from = designed.shots.find((one) => one.id === shot.id) ?? splitCaptionDescendants(designed.shots, shot.id)[0];
    return from ? { ...shot, blocks: from.blocks, stage: from.stage } : shot;
  });
  return film as unknown as Film;
}

/** Names everything a design writes that is different in a newly made film, for a film whose edits to those things cannot be told from its old design. */
export function replacedByDesign(current: Film, remade: Film): string[] {
  // Compares what the files hold.
  const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const [before, after] = [current, remade] as unknown as Bag[];
  const { camera: oldCamera, ...oldStage } = current.scene ?? {} as Partial<NonNullable<Film["scene"]>>;
  const { camera: newCamera, ...newStage } = remade.scene ?? {} as Partial<NonNullable<Film["scene"]>>;
  return [
    ...(differs(oldStage, newStage) ? [fieldName("scene")] : []),
    ...(differs(oldCamera, newCamera) ? ["the camera moves"] : []),
    ...(["sections", "sfx", "quiet"] as const).filter((key) => differs(current.soundtrack?.[key], remade.soundtrack?.[key])).map((key) => ({ sections: "the music", sfx: "the sound effects", quiet: "the quiet moments" })[key]),
    ...[...DESIGN_FIELDS].filter((key) => key !== "scene" && differs(before[key], after[key])).map(fieldName),
    ...current.shots.flatMap((shot) => {
      const next = remade.shots.find((one) => one.id === shot.id);
      return next ? (["blocks", "stage"] as const).filter((key) => differs(shot[key], next[key])).map((key) => shotName(shot.id, key)) : [];
    }),
  ];
}

/** The parts of a design file that say what a scene shows. */
export interface WrittenDesign { accent?: string; shots?: Record<string, { blocks?: unknown; stage?: unknown }>; camera?: unknown }

/** Returns the film with the scene contents its design file asks for, so an old film can be held against it without building it. */
export function asDesigned(current: Film, base: Film, design: WrittenDesign): Film {
  const { camera, ...stage } = current.scene ?? {} as Partial<NonNullable<Film["scene"]>>;
  return {
    ...current,
    accent: current.theme?.accentChosen ? current.accent : design.accent ?? base.accent,
    ...(current.scene ? { scene: design.camera && camera ? current.scene : stage } : {}),
    shots: current.shots.map((shot) => {
      const from = base.shots.find((one) => one.id === shot.id), wrote = design.shots?.[shot.id];
      return from ? { ...shot, blocks: wrote?.blocks ?? from.blocks, stage: wrote?.stage ?? from.stage } : shot;
    }),
  } as Film;
}

/** The film without edits after AIDeos changed something in the film itself: what it changed goes into the record, an edit does not. */
export function uneditedAfterOwnWork(unedited: Film, before: Film, written: Film): Film {
  return keepEdits(withoutBeatTiming(before), unedited, withoutBeatTiming(written)).film;
}

/** What a Short takes over from an edited long film. Times, spoken lines, captions, music and artwork are the Short's own. */
const SHARED_FIELDS = ["title", "accent", "theme"] as const;

/** Puts what was edited in the long film into the Short made from the same script and design. */
export function withLongEdits(unedited: Film, long: Film, short: Film): Film {
  const next = structuredClone(short);
  // Copies one value of the long film when it was edited there.
  const carry = (key: string, from: object, edited: object, to: object) => {
    const [before, now] = [from, edited].map((holder) => (holder as Bag)[key]);
    if (JSON.stringify(before) === JSON.stringify(now)) return;
    if (now === undefined) delete (to as Bag)[key];
    else (to as Bag)[key] = structuredClone(now);
  };
  for (const key of SHARED_FIELDS) carry(key, unedited, long, next);
  for (const shot of next.shots) {
    const before = unedited.shots.find((one) => one.id === shot.id), now = long.shots.find((one) => one.id === shot.id);
    if (!before || !now) continue;
    for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
      if (key !== "scriptText" && key !== "captionPlacement" && !TIMING_FIELDS.has(key)) carry(key, before, now, shot);
    }
  }
  return next;
}

// Shows a value in a message, cut to a readable length.
function shown(value: unknown): string {
  const text = value === undefined ? "nothing" : JSON.stringify(value);
  return text.length > 240 ? `${text.slice(0, 240)}...` : text;
}

/** Says in plain words what clashed, one line for each part. */
export function describeClashes(clashes: EditClash[]): string[] {
  return clashes.map(({ part, film, remade }) => (film === undefined && remade === undefined ? part : `${part}. The film has ${shown(film)}; the new one would have ${shown(remade)}`));
}

/** Says in one sentence what to do about the clashes. A cut comes first: what else clashes is often only its result. */
export function clashAdvice(clashes: EditClash[], usual: string): string {
  return clashes.find((clash) => clash.todo)?.todo ?? usual;
}

/** A film was edited, and the newly made film changes the same thing. Nothing was written: the edited film stays. */
export class EditClashError extends Error {
  readonly code = "edit_clash";
  readonly clashes: EditClash[];

  // Says what clashed, that the edit is safe, and what to do.
  constructor(slug: string, clashes: EditClash[], remedy: string) {
    super(`"${slug}" was edited since AIDeos last made it, and making it again would change the same thing:\n${describeClashes(clashes).map((line) => `  - ${line}`).join("\n")}\nNothing was written, so the edit is safe. ${clashAdvice(clashes, remedy)}`);
    this.name = "EditClashError";
    this.clashes = clashes;
  }
}
