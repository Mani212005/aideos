/**
 * File Description: Completes a film's compulsory music and sound effects deterministically from chapter acts, visual events and the curated free audio library (effects only from recorded foley items), leaving whatever the owner authored untouched.
 * Inputs and outputs: Film and delivery format -> the film with owner audio preserved and any missing music or effects filled by a hash-locked default soundtrack.
 * Used by: design delivery, design-build CLI and reel builds.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildTimeline } from "../src/dl/camera";
import { lastSectionHeadroomFrames, lastSectionTrackFrames, soundtrackItemSrc } from "../src/dl/audio/sectionMixer";
import { deliveryTimeline, type DeliveryFormat } from "../src/dl/delivery";
import { isVoiceoverClip, keepEffectRules, soundtrackMixDefault, type Film, type Soundtrack, type SoundtrackSection, type SoundtrackSfx } from "../src/dl/schema";
import { getDefaultLibraryPath, loadAudioLibrary, verifyAudioItem } from "./audioLibrary/library";
import { automaticFoley, type AudioItem, type AudioLibrary } from "./audioLibrary/schema";
import { checkSoundtrack } from "./designCheck/soundtrack";
import { resolveAudioSourcePath } from "./audioRetime";
import { detectVisualEvent, effectFamily, getVisualEventFrames, resolveSoundtrack } from "./designSpec/soundtrack";
import type { SpecSoundtrack } from "./designSpec/spec";
import { cuesOfFilm } from "./sceneKit/timing";
import { readTimedWords } from "./timedWords";
import { generateWordsFromFilm } from "../src/dl/captionsParser";
import { filmEvents, visualMoments, type VisualEventKind } from "./exportGate/events";
import { GATE_RULES } from "./exportGate/rules";
import { applyBeatTiming } from "./beatTiming/apply";
import { wantsBeatCuts, withoutBeatTiming } from "./beatTiming/record";
import { withoutGenerated } from "./filmEdits";
import { pickMusic, rankMusic, type MusicAct, type MusicCandidate } from "./musicSelector";
import { sha256File } from "./sha256";

type Act = Pick<SoundtrackSection, "role" | "from" | "to">;

// Whether the owner supplied music: legacy music or audio, a music clip, or authored (not generated) soundtrack sections.
export function hasExplicitMusic(film: Film): boolean {
  return Boolean(film.music || film.audio || film.audioClips?.some((clip) => clip.channel === "music") ||
    (film.soundtrack && !film.soundtrack.defaultScore && film.soundtrack.sections.length > 0));
}

// Whether the owner supplied sound effects: legacy effects, an effects clip, or authored (not generated) soundtrack effects.
export function hasExplicitEffects(film: Film): boolean {
  return Boolean(film.sfx?.length || film.audioClips?.some((clip) => clip.channel === "sfx") ||
    film.soundtrack?.sfx.some((effect) => !effect.generated));
}

// Returns frame-aligned chapter starts from the same timeline that playback uses.
function soundtrackChapterCuts(film: Film): number[] {
  const timeline = buildTimeline(film);
  return [0, ...timeline.filter((entry, index) => index > 0 && entry.shot.ch && entry.shot.ch !== timeline[index - 1].shot.ch)
    .map((entry) => entry.from / film.fps)];
}

// Filters by role, rights, dynamics and the exact source span including frame-rounded crossfades.
function candidates(act: Act, index: number, count: number, film: Film, format: DeliveryFormat, library: AudioLibrary) {
  const fade = Math.round((format === "reel" ? 1.5 : 3) * film.fps);
  const from = Math.max(0, Math.round(act.from * film.fps) - (index > 0 ? Math.ceil(fade / 2) : 0));
  const to = Math.round(act.to * film.fps) + (index < count - 1 ? Math.ceil(fade / 2) : 0);
  const span = to - from;
  if (count > 1 && (act.to - act.from < fade / film.fps || span < fade * Number(index > 0) + fade * Number(index < count - 1))) return [];
  return library.items.filter((item) => item.kind === "music" && item.licence.attribution === null &&
    item.roles.includes(act.role) && (item.loudness.lra <= 10 || act.role === "payoff" || act.role === "outro") &&
    Math.floor(item.durationSec * film.fps) >= span + (index === count - 1 ? lastSectionHeadroomFrames(film.fps, soundtrackItemSrc(item)) : 0)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// Chooses chapter-sized acts, splitting a long explanation once when one track cannot cover it.
function actsFor(film: Film, format: DeliveryFormat, library: AudioLibrary, completeLibrary: AudioLibrary): Act[] {
  const cuts = soundtrackChapterCuts(film);
  const delivery = deliveryTimeline(film, format);
  const end = delivery.totalFrames / film.fps;
  const storyEnd = delivery.storyFrames / film.fps;
  const single: Act[] = [{ role: format === "reel" ? "reel" : "hook", from: 0, to: end }];
  if ((format === "reel" || (cuts.length === 1 && !delivery.card)) &&
      candidates(single[0], 0, 1, film, format, library).length) return single;
  const last = cuts[cuts.length - 1];
  const plans: Act[][] = [];
  if (cuts.length > 1) {
    const hook: Act = { role: "hook", from: 0, to: cuts[1] };
    const payoff: Act = { role: "payoff", from: last, to: end };
    if (cuts.length === 2) plans.push([hook, payoff]);
    else if (format !== "reel") {
      plans.push([hook, { role: "explain", from: hook.to, to: last }, payoff]);
      const splits = cuts.slice(2, -1).sort((a, b) => Math.abs(a - (hook.to + last) / 2) - Math.abs(b - (hook.to + last) / 2) || a - b);
      for (const split of splits) plans.push([hook, { role: "explain", from: hook.to, to: split }, { role: "explain", from: split, to: last }, payoff]);
    }
    if (format === "reel" && !candidates(single[0], 0, 1, film, format, completeLibrary).length) {
      const splits = cuts.slice(1).sort((a, b) => Math.abs(a - end / 2) - Math.abs(b - end / 2) || a - b);
      for (const split of splits) plans.push([{ role: "reel", from: 0, to: split }, { role: "reel", from: split, to: end }]);
    }
  }
  if (cuts.length === 1) {
    plans.push([
      { role: "hook", from: 0, to: storyEnd },
      { role: "payoff", from: storyEnd, to: end },
    ]);
  }
  // Short wide films whose chapters are shorter than the 3 s crossfade fall back to one continuous track (never looped).
  plans.push(single);
  const plan = plans.find((acts) => acts.every((act, i) => candidates(act, i, acts.length, film, format, library).length));
  if (!plan) throw new Error(`No default soundtrack fits ${film.id} (${format}): choose longer role-matched tracks or shorten chapters; no silent looping allowed.`);
  return plan;
}

// Returns the mean shot length of the story shots that start inside an act, or null when none do; this is the act's pace.
function meanShotSec(film: Film, act: Act): number | null {
  const shots = buildTimeline(film).filter((entry) => entry.from / film.fps >= act.from && entry.from / film.fps < act.to);
  return shots.length ? shots.reduce((sum, entry) => sum + entry.durationInFrames, 0) / shots.length / film.fps : null;
}

// Returns where in the track a section would play: the last section is back-timed to where the track's music ends, every other starts at 0, and both fades are included in its span.
function sourceWindow(item: AudioItem, act: Act, index: number, count: number, film: Film, fade: number): MusicCandidate["window"] {
  const startFrame = Math.max(0, Math.round(act.from * film.fps) - (index > 0 ? Math.ceil(fade / 2) : 0));
  const endFrame = Math.round(act.to * film.fps) + (index < count - 1 ? Math.ceil(fade / 2) : 0);
  const spanSec = (endFrame - startFrame) / film.fps;
  const startSec = index === count - 1 ? lastSectionTrackFrames(item, endFrame - startFrame, film.fps) / film.fps - spanSec : 0;
  return { startSec: Math.max(0, startSec), endSec: Math.max(0, startSec) + spanSec };
}

/** Longest library effect the default scorer places; keeps long beds such as typing out of the accents. */

/** Library roles the default scorer lays on each kind of visual moment, most preferred first; a film's seed picks among the items of the first role that fits, except the end card, which takes the first by id. */
const EFFECT_ROLES: Record<VisualEventKind | "impact" | "counter", string[]> = {
  "end-card": ["endcard", "card-enter"],
  impact: ["impact", "card-enter"],
  scene: ["transition", "card-enter"],
  counter: ["counter-finish", "card-enter"],
  camera: ["camera-push", "card-enter"],
  object: ["element-enter", "card-enter"],
  card: ["card-enter"],
};

/** Which kind names a moment that several events form, most telling first. */
const MOMENT_KINDS = ["end-card", "scene", "card", "object", "camera"] as const satisfies readonly VisualEventKind[];

/** The mixer ducks a transition sound under speech, so it is chosen only where nobody speaks for this long; elsewhere a card sound is heard. */
const TRANSITION_CLEAR_SEC = 0.5;

/** Most effect families the design check allows in one film. */
const MAX_EFFECT_FAMILIES = 4;

// Names the frame an effect may sit on for a visual moment: the nearest declared visual event inside the span in which its effect counts.
function effectFrame(timeSec: number, eventFrames: number[], fps: number): number | null {
  const { leadSec, lagSec } = GATE_RULES.sound;
  const near = eventFrames.filter((frame) => frame > 0 && frame / fps >= timeSec - leadSec && frame / fps <= timeSec + lagSec);
  return near.length ? near.reduce((best, frame) => (Math.abs(frame / fps - timeSec) < Math.abs(best / fps - timeSec) ? frame : best)) : null;
}

// Places a library effect on every visual moment (the export gate's floor), within the design check's spacing and family limits. The first moment of the opening gets an impact.
export function defaultEffects(film: Film, format: DeliveryFormat, library: AudioLibrary): SoundtrackSfx[] {
  const fps = film.fps;
  const declared = getVisualEventFrames(film);
  const frames = [...new Set(declared.map((event) => event.frame))];
  const counters = new Set(declared.filter((event) => event.type === "counter-end").map((event) => event.frame));
  const cuts = new Set(declared.filter((event) => event.type === "chapter-cut").map((event) => event.frame));
  const words = generateWordsFromFilm(film);
  // Whether somebody speaks while a sound that starts on this frame is at its loudest.
  const spokenOver = (frame: number) => words.some((word) => word.startFrame < frame + TRANSITION_CLEAR_SEC * fps && word.endFrame > frame);
  const cues: { frame: number; kind: keyof typeof EFFECT_ROLES }[] = [];
  const events = [...filmEvents(film, format), ...[...counters].map((frame) => ({ timeSec: frame / fps, kind: "card" as const }))].sort((a, b) => a.timeSec - b.timeSec);
  for (const moment of visualMoments(events)) {
    const frame = effectFrame(moment.timeSec, frames, fps);
    if (frame === null) continue;
    const named = MOMENT_KINDS.find((candidate) => moment.kinds.includes(candidate))!;
    const opening = cues.length === 0 && frame / fps < GATE_RULES.opening.windowSec;
    const kind = named === "end-card" ? named : opening ? "impact" : counters.has(frame) ? "counter"
      : cuts.has(frame) || named === "scene" ? (spokenOver(frame) ? "card" : "scene") : named;
    const last = cues[cues.length - 1];
    if (last && (frame - last.frame) / fps < GATE_RULES.momentSec) {
      // The end card always gets its own sound, so an effect that crowds it gives way.
      if (kind !== "end-card") continue;
      cues.pop();
    }
    cues.push({ frame, kind });
  }
  const usable = automaticFoley(library.items);
  // The end card's own family is spoken for from the start, because the last effect may not be the one that breaks the limit.
  const endCard = EFFECT_ROLES["end-card"].flatMap((role) => usable.filter((item) => item.roles.includes(role)))[0];
  const families = new Set(endCard && cues.some((cue) => cue.kind === "end-card") ? [effectFamily(endCard.id)] : []);
  return cues.flatMap(({ frame, kind }, index): SoundtrackSfx[] => {
    const fits = (item: AudioItem) => families.has(effectFamily(item.id)) || families.size < MAX_EFFECT_FAMILIES;
    const pool = EFFECT_ROLES[kind].map((role) => usable.filter((item) => item.roles.includes(role) && fits(item))).find((items) => items.length > 0) ?? [];
    if (pool.length === 0) return [];
    const seed = createHash("sha256").update(JSON.stringify([film.id, format, kind, index])).digest().readUInt32BE(0);
    const item = kind === "end-card" ? pool[0] : pool[seed % pool.length];
    families.add(effectFamily(item.id));
    const timeSec = Number((frame / fps).toFixed(3));
    return [{ item: item.id, sha256: item.sha256, timeSec, gainDb: 0, event: detectVisualEvent(film, timeSec, fps), volume: 1, generated: true }];
  });
}

// The level somebody set on the music that played at the same point of the story in the score this one replaces.
function keptLevel(earlier: SoundtrackSection[], act: Act, end: number): number {
  const earlierEnd = Math.max(0, ...earlier.map((section) => section.to));
  const at = (act.from + act.to) / 2 / end * earlierEnd;
  return (earlier.find((section) => at < section.to) ?? earlier[earlier.length - 1])?.volume ?? 1;
}

// Preserves owner audio and fills whichever of music and sound effects the film lacks with stable library choices.
export function scoreDefaultSoundtrack(film: Film, format: DeliveryFormat, library: AudioLibrary = loadAudioLibrary()): Film {
  const base = withoutGenerated(film);
  const needsMusic = base.production?.music !== "off" && !hasExplicitMusic(base);
  const needsEffects = base.production?.sfx !== "off" && !hasExplicitEffects(base);
  if (!needsMusic && !needsEffects) return base;
  const cachedLibrary: AudioLibrary = { ...library, items: library.items.filter((item) => verifyAudioItem(item).status === "valid") };
  const fade = Math.round((format === "reel" ? 1.5 : 3) * film.fps);
  let sections = base.soundtrack?.sections ?? [];
  // A score is made again whenever the film changes; how loud somebody made the last one is theirs and stays.
  const earlier = film.soundtrack?.defaultScore ? film.soundtrack : undefined;
  if (needsMusic) {
    const acts = actsFor(base, format, cachedLibrary, library);
    const used = new Set<string>();
    sections = acts.map((act, index): SoundtrackSection => {
      const pool = candidates(act, index, acts.length, base, format, cachedLibrary)
        .map((item): MusicCandidate => ({ item, window: sourceWindow(item, act, index, acts.length, base, fade) }));
      const musicAct: MusicAct = { role: act.role, meanShotSec: meanShotSec(base, act) };
      const seed = createHash("sha256").update(JSON.stringify([film.id, format, act.role, index])).digest().readUInt32BE(0);
      const item = pickMusic(rankMusic(musicAct, pool, used), seed).item;
      used.add(item.id);
      const spanFrames = Math.round((act.to - act.from) * film.fps) + (index > 0 ? Math.ceil(fade / 2) : 0);
      const offsetSec = index === acts.length - 1 ? (Math.floor(item.durationSec * film.fps) - spanFrames) / film.fps : 0;
      return { ...act, item: item.id, sha256: item.sha256, offsetSec, crossfadeSec: format === "reel" ? 1.5 : 3, volume: keptLevel(earlier?.sections ?? [], act, acts[acts.length - 1].to), duckUnderVoiceover: true };
    });
  }
  const kept = base.soundtrack;
  const sfx = needsEffects ? defaultEffects(base, format, cachedLibrary) : kept?.sfx ?? [];
  return keepEffectRules({ ...base, soundtrack: {
    library: sha256File(getDefaultLibraryPath()), ...(needsMusic ? { defaultScore: { format } } : {}), sections,
    speech: kept?.speech ?? [], speechSource: kept?.speechSource, narrationPeakDb: kept?.narrationPeakDb,
    mix: kept?.mix ?? earlier?.mix ?? soundtrackMixDefault, sfx, credits: kept?.credits ?? [],
  } }, film);
}

// Resolves an authored design.json soundtrack for the reel format using the reel's own narration words.
export function resolveReelSpecSoundtrack(pkg: string, film: Film, specSoundtrack: SpecSoundtrack): Soundtrack {
  const isCut = film.voiceover?.src === `videos/${film.id}/reel/voiceover.wav`;
  const wordsFile = path.join(pkg, isCut ? "reel/voiceover_words.json" : "voiceover_words.json");
  const cues = cuesOfFilm(film, readTimedWords(wordsFile));
  return resolveSoundtrack(specSoundtrack, cues, film, "reel");
}

// Validates the default music and effects and gets them ready for persistence; a missing narration file or audio cache leaves the gap for the delivery gate to refuse.
export function fillDefaultSoundtrack(film: Film, format: DeliveryFormat, onWarning?: (message: string) => void): Film {
  const clips = film.audioClips?.filter(isVoiceoverClip) ?? [];
  const sources = clips.length ? clips.map((clip) => clip.src) : film.voiceover?.src ? [film.voiceover.src] : [];
  const warn = onWarning ?? console.warn;
  try {
    for (const src of sources) fs.accessSync(resolveAudioSourcePath(src), fs.constants.R_OK);
  } catch (error) {
    warn(`[soundtrack] Skipping default music and effects for "${film.id}" (${format}): narration audio cannot be read (${error instanceof Error ? error.message : String(error)}). Delivery will refuse this film until it has both.`);
    return withoutGenerated(film);
  }
  const library = loadAudioLibrary();
  const cachedCount = library.items.filter((item) => verifyAudioItem(item).status === "valid").length;
  let scored: Film;
  try {
    scored = scoreDefaultSoundtrack(film, format, library);
  } catch (error) {
    if (cachedCount === library.items.length) throw error;
    warn(`[soundtrack] Skipping default music and effects for "${film.id}" (${format}): suitable tracks are not verified in the audio cache; run "aideos audio fetch". Delivery will refuse this film until it has both.`);
    return withoutGenerated(film);
  }
  if (scored === film) return film;
  const findings: Parameters<typeof checkSoundtrack>[1] = [];
  checkSoundtrack(scored, findings, { formats: [format], library });
  if (findings.length) throw new Error(findings.map((finding) => finding.message).join("\n"));
  return scored;
}

/** The primary delivery format of a film: "reel" when the film is only a Short, else "long". */
export function primaryFormatFor(film: Film): DeliveryFormat {
  const formats = film.production?.formats;
  return formats && formats.length > 0 && !formats.includes("long") ? "reel" : "long";
}

// Fills the music and sound effects a film lacks and, when the film asks for it, puts its cuts on the beat of that music. Scoring always starts from the film's own timing, so preparing a film twice gives the same film.
export async function prepareDefaultSoundtrack(film: Film, format: DeliveryFormat, onWarning?: (message: string) => void): Promise<Film> {
  const scored = fillDefaultSoundtrack(withoutBeatTiming(film), format, onWarning);
  return wantsBeatCuts(scored) ? applyBeatTiming(scored, format, onWarning ?? console.warn) : scored;
}
