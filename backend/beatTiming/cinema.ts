/**
 * File Description: Moves a Cinema manifest's shot cuts (shots[].startCue) and library music start (music.offsetSec) onto the measured beats of its library music inside speech silences, and takes those moves back exactly.
 * Inputs and outputs: a Cinema manifest (or Cinema Film package), prepared word timings and optional narration audio -> the beat-timed manifest or Film with reversible beatTiming record, and per-shot cut distances from the beat.
 * Used by: backend/beatTiming/apply.ts, backend/beatTiming/cli.ts, backend/pipeline/cinema.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { withCinemaManifest } from "../../src/dl/cinemaPresets";
import type { DeliveryFormat } from "../../src/dl/delivery";
import type { ProductionControls } from "../../src/dl/productionControls";
import type { BeatTiming, Film } from "../../src/dl/schema";
import { trackBeat, type TrackBeat } from "../audioLibrary/beats";
import { loadAudioLibrary, verifyAudioItem } from "../audioLibrary/library";
import type { AudioItem, AudioLibrary } from "../audioLibrary/schema";
import { newUnresolvedShotEndCues, resolveCinemaTimeline, type ResolvedCinemaTimeline } from "../cinema/cues";
import { loadCinemaManifest, loadTimedWords, prepareNarration } from "../cinema/runner";
import { parseCinemaManifest, type CinemaBeatTiming, type CinemaManifest } from "../cinema/schema";
import {
  CINEMA_MUSIC_TAIL_HEADROOM_SEC,
  cinemaFormatOf,
  resolveCinemaMusic,
  type CinemaMusicDecision,
} from "../cinema/soundDesign";
import { gateCinemaDraft } from "../exportGate";
import { writeJsonAtomic } from "../fsAtomic";
import type { TimedWord } from "../pcm";
import { savedProductionControls } from "../pipeline/runState";
import { cinemaInputs } from "../reelCut/store";
import { speechWindows } from "../soundtrack";
import { beatHeard, ON_BEAT_SEC, planBeats, type BeatPlanInput, type MusicSpan, type Span } from "./plan";
import { holderOf } from "./record";

/** Restores a Cinema manifest to its exact pre-beat state; any value edited since stays as edited. */
export function withoutCinemaBeatTiming(manifest: CinemaManifest): CinemaManifest {
  if (!manifest.beatTiming) return manifest;
  const { beatTiming: _record, ...rest } = structuredClone(manifest);
  const same = (value: unknown, now: number) => typeof value === "number" && Math.abs(value - now) < 0.0011;
  for (const { at, was, now } of manifest.beatTiming.changed) {
    const address = at.split("/");
    const holder = holderOf(rest, address);
    const key = address[address.length - 1];
    if (!holder || !same(holder[key], now)) continue;
    if (was === null) delete holder[key];
    else holder[key] = was;
  }
  return parseCinemaManifest(rest);
}

// Resolves a Cinema manifest's library music decision and measured steady beat (null when synth or beatless).
async function cinemaTrackBeat(
  manifest: CinemaManifest,
  timeline: ResolvedCinemaTimeline,
  library: AudioLibrary,
): Promise<{ decision: CinemaMusicDecision; beat: TrackBeat | null }> {
  const verified = new Map<string, boolean>();
  const isCached = (item: AudioItem): boolean => {
    let ok = verified.get(item.id);
    if (ok === undefined) {
      ok = verifyAudioItem(item).status === "valid";
      verified.set(item.id, ok);
    }
    return ok;
  };
  const decision = resolveCinemaMusic({
    manifest,
    durationSec: timeline.durationSec,
    meanShotSec: timeline.shots.length ? timeline.durationSec / timeline.shots.length : null,
    library: library.items,
    isCached,
  });
  if (decision.source !== "library") return { decision, beat: null };
  const beat = await trackBeat(decision.item);
  return { decision, beat };
}

// Builds the single MusicSpan covering a Cinema manifest's library music track.
function cinemaMusicSpan(
  manifest: CinemaManifest,
  timeline: ResolvedCinemaTimeline,
  decision: Extract<CinemaMusicDecision, { source: "library" }>,
  beat: TrackBeat,
): MusicSpan {
  const fps = manifest.fps;
  const offsetSec = decision.choice.offsetSec;
  const spareSec = decision.item.durationSec - offsetSec - timeline.durationSec - CINEMA_MUSIC_TAIL_HEADROOM_SEC;
  return {
    from: 0,
    to: timeline.frameCount,
    beatFrame: (beat.firstBeatSec - offsetSec) * fps,
    framesPerBeat: (60 / beat.bpm) * fps,
    heard: beat.heard.map(([from, to]) => ({ from: (from - offsetSec) * fps, to: (to - offsetSec) * fps })),
    shift: {
      min: Math.min(0, -Math.floor(offsetSec * fps)),
      max: Math.max(0, Math.floor(spareSec * fps)),
    },
  };
}

// Spoken word spans in frames, stretched over touching speech audio so cuts never clip breaths or tails.
function cinemaSpokenSpans(words: readonly TimedWord[], fps: number, narrationWavPath?: string): Span[] {
  const base = words.map((word) => ({
    from: Math.floor(word.start * fps + 0.5),
    to: Math.ceil(word.end * fps - 0.05),
  }));
  const sound = narrationWavPath && fs.existsSync(narrationWavPath) ? speechWindows(narrationWavPath) : [];
  if (sound.length === 0) return base;
  return base.map((word) => {
    const touching = sound.filter((one) => one.startSec * fps <= word.to && one.endSec * fps >= word.from);
    return touching.length === 0
      ? word
      : {
          from: Math.min(word.from, Math.max(word.from - 3, Math.floor(touching[0].startSec * fps))),
          to: Math.max(word.to, Math.min(word.to + 6, Math.ceil(touching[touching.length - 1].endSec * fps))),
        };
  });
}

// Returns the keys of failing export-gate checks on a Cinema draft timeline.
function cinemaGateErrors(
  timeline: ResolvedCinemaTimeline,
  words: readonly TimedWord[],
  format: DeliveryFormat,
  controls?: ProductionControls,
): Set<string> {
  return new Set(
    gateCinemaDraft(timeline, words, format, controls)
      .checks.filter((check) => check.status === "fail")
      .map((check) => check.key),
  );
}

// Writes the planned beat shift and shot startCue moves into a copy of a Cinema manifest; null if invalid.
function moveCinemaCuts(
  plain: CinemaManifest,
  decision: Extract<CinemaMusicDecision, { source: "library" }>,
  plan: ReturnType<typeof planBeats>,
  words: readonly TimedWord[],
): { manifest: CinemaManifest; timeline: ResolvedCinemaTimeline; changed: CinemaBeatTiming["changed"] } | null {
  const next = structuredClone(plain);
  const changed: CinemaBeatTiming["changed"] = [];
  const fps = plain.fps;

  next.music = { ...decision.choice };
  const shift = plan.shifts[0] ?? 0;
  if (shift !== 0) {
    const was = decision.choice.offsetSec;
    const now = Number(Math.max(0, was + shift / fps).toFixed(4));
    if (now !== was) {
      next.music.offsetSec = now;
      changed.push({ at: "music/offsetSec", was, now });
    }
  }

  for (let i = 1; i < next.shots.length; i++) {
    const targetFrame = plan.cuts[i - 1].moved;
    let currentTimeline: ResolvedCinemaTimeline;
    try {
      currentTimeline = resolveCinemaTimeline(next, words);
    } catch {
      return null;
    }
    const currentFrame = currentTimeline.shots[i].startFrame;
    if (targetFrame === currentFrame) continue;
    const deltaSec = (targetFrame - currentFrame) / fps;
    const shot = next.shots[i];
    if (shot.startCue.kind === "time") {
      const was = shot.startCue.sec;
      const now = Number(Math.max(0, was + deltaSec).toFixed(4));
      if (now !== was) {
        shot.startCue = { ...shot.startCue, sec: now };
        changed.push({ at: `shots/#${shot.id}/startCue/sec`, was, now });
      }
    } else {
      const was = shot.startCue.offsetSec;
      const now = Number((was + deltaSec).toFixed(4));
      if (now !== was) {
        shot.startCue = { ...shot.startCue, offsetSec: now };
        changed.push({ at: `shots/#${shot.id}/startCue/offsetSec`, was, now });
      }
    }
  }

  try {
    const validated = parseCinemaManifest(next);
    const timeline = resolveCinemaTimeline(validated, words);
    for (let i = 1; i < timeline.shots.length; i++) {
      if (timeline.shots[i].startFrame !== plan.cuts[i - 1].moved) return null;
    }
    return { manifest: validated, timeline, changed };
  } catch {
    return null;
  }
}

/** Distance from the nearest music beat for every shot cut of a Cinema manifest, in milliseconds (null where no beat plays). */
export async function cinemaBeatDistances(params: {
  manifest: CinemaManifest;
  words: readonly TimedWord[];
  library?: AudioLibrary;
}): Promise<Array<{ shot: string; frame: number; offMs: number | null }>> {
  const { manifest, words } = params;
  const library = params.library ?? loadAudioLibrary();
  const timeline = resolveCinemaTimeline(manifest, words);
  const { decision, beat } = await cinemaTrackBeat(manifest, timeline, library);
  if (decision.source !== "library" || !beat) {
    return timeline.shots.slice(1).map((shot) => ({ shot: shot.id, frame: shot.startFrame, offMs: null }));
  }
  const span = cinemaMusicSpan(manifest, timeline, decision, beat);
  return timeline.shots.slice(1).map((shot) => {
    const frame = shot.startFrame;
    if (!beatHeard(span, frame)) return { shot: shot.id, frame, offMs: null };
    const off = (((frame - span.beatFrame) % span.framesPerBeat) + span.framesPerBeat) % span.framesPerBeat;
    const signed = off > span.framesPerBeat / 2 ? off - span.framesPerBeat : off;
    return { shot: shot.id, frame, offMs: Math.round((signed / manifest.fps) * 1000) };
  });
}

/** Snaps a Cinema manifest's shot cuts and library music start to the track's measured beats inside speech silences. */
export async function applyCinemaBeatTiming(params: {
  manifest: CinemaManifest;
  words: readonly TimedWord[];
  narrationWavPath?: string;
  format?: DeliveryFormat;
  controls?: ProductionControls;
  library?: AudioLibrary;
  onNote?: (message: string) => void;
}): Promise<CinemaManifest> {
  const onNote = params.onNote ?? (() => {});
  const library = params.library ?? loadAudioLibrary();
  const plain = withoutCinemaBeatTiming(params.manifest);
  const timeline = resolveCinemaTimeline(plain, params.words);
  const format = params.format ?? cinemaFormatOf(plain);

  if (timeline.shots.length < 2) {
    onNote("Cut on the beat needs at least two shots; the cuts stay where they are.");
    return plain;
  }

  const { decision, beat } = await cinemaTrackBeat(plain, timeline, library);
  if (decision.source !== "library") {
    onNote(`Cut on the beat needs cached library music (${decision.reason}); the cuts stay where they are.`);
    return plain;
  }
  if (!beat) {
    onNote("This film's music has no steady beat to cut on; the cuts stay where they are. Choose another track to use it.");
    return plain;
  }

  const musicSpan = cinemaMusicSpan(plain, timeline, decision, beat);
  const cuts = timeline.shots.slice(1).map((shot) => shot.startFrame);
  if (!cuts.some((cut) => beatHeard(musicSpan, cut))) {
    onNote("The part of the music under this film's cuts plays no steady beat; the cuts stay where they are. Choose another track to use it.");
    return plain;
  }

  const input: BeatPlanInput = {
    fps: plain.fps,
    cuts,
    end: timeline.frameCount,
    changes: [],
    speech: cinemaSpokenSpans(params.words, plain.fps, params.narrationWavPath),
    music: [musicSpan],
  };

  // Never let a beat move introduce a new Cinema export-gate failure.
  const allowed = cinemaGateErrors(timeline, params.words, format, params.controls);
  const keep = new Set<number>();
  const attempt = (refused: ReadonlySet<number>) => {
    const plan = planBeats({ ...input, keep: refused });
    const moved = moveCinemaCuts(plain, decision, plan, params.words);
    return {
      plan,
      moved,
      sound: moved !== null && [...cinemaGateErrors(moved.timeline, params.words, format, params.controls)].every((err) => allowed.has(err)),
    };
  };

  let result = attempt(keep);
  if (!result.sound) {
    const moving = result.plan.moves.map((move) => move.from);
    const settle = (suspects: number[], refused: Set<number>): void => {
      if (suspects.length === 0 || attempt(new Set([...refused, ...keep])).sound) return;
      if (suspects.length === 1) { keep.add(suspects[0]); return; }
      const half = Math.ceil(suspects.length / 2);
      settle(suspects.slice(0, half), new Set([...refused, ...suspects.slice(half)]));
      settle(suspects.slice(half), refused);
    };
    settle(moving, new Set());
    result = attempt(keep);
    if (!result.sound) result = attempt(new Set([...moving, ...cuts]));
  }

  if (!result.moved || !result.sound) {
    onNote("Moving the cuts would break this film's timing rules, so they stay where they are.");
    return plain;
  }

  const distances = await cinemaBeatDistances({ manifest: result.moved.manifest, words: params.words, library });
  const limit = ON_BEAT_SEC * 1000;
  const beatTiming: CinemaBeatTiming = {
    cuts: distances.map(({ shot, offMs }, i) => {
      const { reason } = result.plan.cuts[i];
      const onBeat = offMs !== null && Math.abs(offMs) <= limit;
      return { shot, ...(onBeat ? {} : { why: reason ?? "no-beat" }) };
    }),
    changed: result.moved.changed,
  };
  const landed = beatTiming.cuts.filter((cut) => cut.why === undefined).length;
  onNote(`Cut on the beat: ${landed} of ${beatTiming.cuts.length} cuts are on a beat${landed < beatTiming.cuts.length ? "; the others stay with the voice" : ""}.`);
  return parseCinemaManifest({ ...result.moved.manifest, beatTiming });
}

/** Loads a Cinema package's manifest, prepared words and optional narration WAV for beat timing. */
export function loadCinemaBeatContext(
  slug: string,
  format: DeliveryFormat,
  film?: Film,
): { manifestPath: string; manifest: CinemaManifest; words: TimedWord[]; narrationWavPath?: string } | null {
  const inputs = cinemaInputs(slug, format);
  const embedded = format === "reel" ? film?.cinema?.reelManifest ?? film?.cinema?.manifest : film?.cinema?.manifest;
  if (!embedded && !fs.existsSync(inputs.manifestPath)) return null;
  const manifest = embedded ? parseCinemaManifest(embedded) : loadCinemaManifest(inputs.manifestPath);
  const rawWords = fs.existsSync(inputs.wordsPath) ? loadTimedWords(inputs.wordsPath) : [];
  const narrationWavPath = fs.existsSync(inputs.narrationWavPath) ? inputs.narrationWavPath : undefined;
  const pauses = film?.production?.pauses ?? savedProductionControls(slug)?.pauses;
  const { words } = prepareNarration(manifest, rawWords, narrationWavPath, pauses);
  return { manifestPath: inputs.manifestPath, manifest, words, narrationWavPath };
}

/** Writes a Cinema manifest atomically to its package path, refusing newly introduced unresolved shot endCues. */
export function saveCinemaManifestAtomic(manifestPath: string, manifest: CinemaManifest): void {
  let previous: CinemaManifest | null = null;
  if (fs.existsSync(manifestPath)) {
    try {
      previous = parseCinemaManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")), { onNotice: () => {} });
    } catch {
      previous = null;
    }
  }
  const problems = newUnresolvedShotEndCues(manifest, previous);
  if (problems.length > 0) throw new Error(problems.join("; "));
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  writeJsonAtomic(manifestPath, manifest);
}

/** Applies Cinema cut-on-beat onto a Film object (updating its embedded Cinema manifest and film.beatTiming). */
export async function applyBeatTimingToCinemaFilm(
  plain: Film,
  format: DeliveryFormat,
  onNote: (message: string) => void = () => {},
): Promise<Film> {
  const ctx = loadCinemaBeatContext(plain.id, format, plain);
  if (!ctx) {
    onNote(`No Cinema manifest found for "${plain.id}" (${format}); the cuts stay where they are.`);
    return plain;
  }
  const timed = await applyCinemaBeatTiming({
    manifest: ctx.manifest,
    words: ctx.words,
    narrationWavPath: ctx.narrationWavPath,
    format,
    controls: plain.production,
    onNote,
  });
  if (!timed.beatTiming) return plain;
  const slot = format === "reel" ? "reelManifest" : "manifest";
  const record: BeatTiming = {
    cuts: timed.beatTiming.cuts,
    changed: timed.beatTiming.changed.map((entry) => ({ ...entry, at: `cinema/${slot}/${entry.at}` })),
  };
  return { ...plain, cinema: withCinemaManifest(plain, format, timed), beatTiming: record };
}

/** Computes per-shot beat distances for a Cinema Film object. */
export async function cinemaFilmBeatDistances(
  film: Film,
  format: DeliveryFormat,
): Promise<Array<{ shot: string; frame: number; offMs: number | null }>> {
  const ctx = loadCinemaBeatContext(film.id, format, film);
  if (!ctx) return [];
  return cinemaBeatDistances({ manifest: ctx.manifest, words: ctx.words });
}
