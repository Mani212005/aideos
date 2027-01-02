/**
 * File Description: Browser-safe library resolution, section envelopes, speech ducking of music and effects, and effect gains.
 * Inputs and outputs: Recorded soundtrack and delivery timeline -> deterministic source spans and linear gains.
 * Used by: backend/renderIr/emitAudio.ts, backend/soundtrack.ts and backend/designCheck/soundtrack.ts (the span and trim helpers).
 */

import committedLibrary from "./library.json";
import type { DeliveryTimeline } from "../delivery";
import type { Soundtrack, SoundtrackMix, SoundtrackSection, SoundtrackSfx } from "../schema";
import { HOLD_SEC, voiceContextAt, type VoiceContext, type VoiceTimeline } from "./voiceActivity";

type LibraryItem = (typeof committedLibrary.items)[number];

// The manifest items resolve against: the committed one unless a test installed a synthetic one (backend/audioLibrary/library.ts, AIDEOS_AUDIO_LIBRARY).
let library: typeof committedLibrary = committedLibrary;

// Swaps the manifest this mixer resolves items from; only the test-only AIDEOS_AUDIO_LIBRARY override calls it.
export function overrideSoundtrackLibrary(next: typeof committedLibrary): void {
  library = next;
}

/** Returns the active audio library manifest (committed, or overridden in tests via AIDEOS_AUDIO_LIBRARY). */
export function currentSoundtrackLibrary(): typeof committedLibrary {
  return library;
}

export type MixedSection = {
  src: string;
  from: number;
  durationInFrames: number;
  trimBefore: number;
  gain: number;
  duck: boolean;
  fadeInFrames: number;
  fadeOutFrames: number;
  fadeInStartFrame: number;
  fadeOutEndFrame: number;
};

// Seconds the final bed stops short of a lossy source's ending: an MP3 decodes a little shorter than its manifest duration, which would leave the delivery tail without music.
export const LAST_SECTION_TAIL_HEADROOM_SEC = 0.75;

/** Closing fade of the last section when its track's ending is measured: the music ends like an ending, not like a switch. */
const LAST_SECTION_CLOSING_FADE_SEC = 1;
// Containers whose decoded length can fall short of the manifest duration (encoder delay and padding); PCM sources are exact.
const LOSSY_SOURCE = /\.(mp3|ogg|m4a|aac)$/i;

// Returns the source frames the final section must leave unused at the end of its track: zero for exact PCM, LAST_SECTION_TAIL_HEADROOM_SEC for lossy sources.
export function lastSectionHeadroomFrames(fps: number, src: string): number {
  return LOSSY_SOURCE.test(src.split(/[?#]/)[0]) ? Math.round(LAST_SECTION_TAIL_HEADROOM_SEC * fps) : 0;
}

// Returns the source frames the final section may play: up to where the music audibly ends (`profile.endSec`) plus the headroom, so a silent tail in the file never becomes a silent ending. A track too short for that, and a section that plays a file of its own (`src`), keep the whole file.
export function lastSectionTrackFrames(item: { durationSec: number; url: string | null; profile?: { endSec?: number } }, spanFrames: number, fps: number, src?: string): number {
  const fileFrames = Math.floor(item.durationSec * fps);
  if (src || item.profile?.endSec === undefined) return fileFrames;
  const headroom = lastSectionHeadroomFrames(fps, item.url ?? "");
  return Math.min(fileFrames, Math.max(Math.round(item.profile.endSec * fps), spanFrames) + headroom);
}

// Returns how many source frames the final section skips so a lossy track ends LAST_SECTION_TAIL_HEADROOM_SEC before the source does.
export function lastSectionTrimFrames(trackFrames: number, spanFrames: number, fps: number, src: string): number {
  return Math.max(0, trackFrames - spanFrames - lastSectionHeadroomFrames(fps, src));
}

/** Where the final section starts in its track and how much of the track it may play: at a chosen start, else timed back from the music's ending. */
function lastSectionSource(section: SoundtrackSection, item: Parameters<typeof lastSectionTrackFrames>[0], spanFrames: number, fps: number, src: string): { trackFrames: number; trimBefore: number } {
  const chosen = section.startChosen ? Math.max(0, Math.round(section.offsetSec * fps)) : undefined;
  const trackFrames = lastSectionTrackFrames(item, (chosen ?? 0) + spanFrames, fps, section.src);
  return { trackFrames, trimBefore: chosen ?? lastSectionTrimFrames(trackFrames, spanFrames, fps, src) };
}

// Converts a decibel gain to a linear amplitude multiplier without rounding quiet beds away.
export function dbGain(db: number): number {
  return 10 ** (db / 20);
}

// Recognizes path-only legacy sections so saving their normalized form preserves their original mix.
export function usesSectionMixer(soundtrack: Soundtrack | undefined): soundtrack is Soundtrack {
  return Boolean(soundtrack && (soundtrack.library ||
    soundtrack.sections.some(isLibrarySource) || soundtrack.sfx.some(isLibrarySource)));
}

// Distinguishes a library identity from the source paths preserved by legacy normalization.
export function isLibrarySource(source: { item: string; src?: string; sha256?: string }): boolean {
  return Boolean(source.sha256 || source.item !== source.src);
}

// Seconds a legacy effect file plays when it states no `durationSec`, so its sequence ends.
export const LEGACY_EFFECT_SEC = 1;

// The music level the delivered compositions pass to the soundtrack (src/dl/runtime.ts): 1 under an authored library section mix, else the legacy music volume.
export function compositionMusicVolume(film: { soundtrack?: { sections: Array<{ item: string; src?: string; sha256?: string }> }; music?: { volume?: number } }): number {
  return film.soundtrack?.sections.some(isLibrarySource) ? 1 : film.music?.volume ?? 1;
}

// Resolves a recorded library identity and refuses to substitute a changed item silently.
export function soundtrackItem(itemId: string, sha256?: string): LibraryItem {
  const item = library.items.find((candidate) => candidate.id === itemId);
  if (!item) throw new Error(`Unknown soundtrack library item: ${itemId}`);
  if (sha256 && sha256 !== item.sha256) throw new Error(`Soundtrack hash changed for ${itemId}`);
  return item;
}

// Names the same shared cache asset the library fetcher writes, without importing filesystem code.
export function soundtrackItemSrc(item: { id: string; url: string | null; archivePath?: string }): string {
  const source = "archivePath" in item ? item.archivePath : item.url;
  const extension = source?.split(/[?#]/)[0].match(/\.[^./]+$/)?.[0] ?? ".mp3";
  return `videos/.audio-library/${item.id}${extension}`;
}

// Bounds a ramp's progress to its endpoints.
function progress(value: number): number {
  return Math.max(0, Math.min(1, value));
}

// Seconds a duck starts before the next phrase, so the first syllable already lands on the ducked level.
const PRE_DUCK_SEC = 0.25;

// Ramps a gap between an open level and a ducked level: ducked inside a phrase, pre-ducking 0.25 s before the next phrase and releasing over the 0.6 s hold after the last.
function rampedDuckDb(context: VoiceContext, timeSec: number, openDb: number, duckDb: number): number {
  if (context.state !== "gap") return duckDb;
  const release = duckDb + (openDb - duckDb) * progress((timeSec - context.previousEndSec) / HOLD_SEC);
  const attack = duckDb + (openDb - duckDb) * progress((context.nextStartSec - timeSec) / PRE_DUCK_SEC);
  return Math.min(openDb, release, attack);
}

// Pre-ducks over 0.25 s and releases over 0.6 s, keeping speech and pauses inside a phrase flat.
export function speechGain(timeSec: number, voice: VoiceTimeline, mix: SoundtrackMix, storySec: number): number {
  const context = voiceContextAt(voice, timeSec);
  if (context.state !== "gap") return dbGain(mix.duckDb);
  const musicOnly = context.previousEndSec === -Infinity || context.nextStartSec === Infinity;
  const cardRise = progress((timeSec - storySec + 0.25) / 0.25);
  const openDb = musicOnly ? mix.musicOnlyGainDb :
    mix.pauseGainDb + (mix.musicOnlyGainDb - mix.pauseGainDb) * cardRise;
  return dbGain(rampedDuckDb(context, timeSec, openDb, mix.duckDb));
}

// Says whether a library effect ducks under speech: only transition effects do, while UI and structural cues keep their capped level.
export function ducksUnderSpeech(effect: SoundtrackSfx): boolean {
  return (soundtrackItem(effect.item, effect.sha256).roles as readonly string[]).includes("transition");
}

// Ducks a transition effect under speech by the score's transition duck (the music duck in older films) with the same ramps, so a transition that runs into a spoken line never masks it; outside speech, and for every other effect, the gain is 1.
export function effectDuckGain(effect: SoundtrackSfx, timeSec: number, voice: VoiceTimeline, mix: SoundtrackMix): number {
  if (!ducksUnderSpeech(effect)) return 1;
  return dbGain(rampedDuckDb(voiceContextAt(voice, timeSec), timeSec, 0, mix.transitionDuckDb ?? mix.duckDb));
}

/**
 * The frames a section's music covers in the delivery (sections sorted by start): a crossfade with each neighbour it
 * joins within a frame (1.5 s in the reel, 3 s in the long film), the span widened by half of each, and the last
 * section held to the end of the delivery when it reaches the end of the story.
 */
export function sectionSpan(ordered: readonly SoundtrackSection[], index: number, delivery: DeliveryTimeline): { from: number; to: number; fadeIn: number; fadeOut: number } {
  const { fps } = delivery;
  const crossfade = Math.round((delivery.format === "reel" ? 1.5 : 3) * fps);
  const section = ordered[index];
  const last = index === ordered.length - 1;
  const fadeIn = index > 0 && Math.abs(ordered[index - 1].to - section.from) < 1 / fps ? crossfade : 0;
  const fadeOut = !last && Math.abs(section.to - ordered[index + 1].from) < 1 / fps ? crossfade : 0;
  const from = Math.max(0, Math.round(section.from * fps) - Math.ceil(fadeIn / 2));
  const to = last && section.to >= delivery.storyFrames / fps - 1 / fps
    ? delivery.totalFrames
    : Math.min(delivery.totalFrames, Math.round(section.to * fps) + Math.ceil(fadeOut / 2));
  return { from, to, fadeIn, fadeOut };
}

// Compiles frame-aligned overlaps and source trims, back-timing the final track through the card unless its start was chosen.
export function mixSections(soundtrack: Soundtrack, delivery: DeliveryTimeline): MixedSection[] {
  const { fps } = delivery;
  const ordered = [...soundtrack.sections].sort((a, b) => a.from - b.from);
  return ordered.map((section, i) => {
    const item = soundtrackItem(section.item, section.sha256);
    if (item.kind !== "music") throw new Error(`${item.id} is not a music track`);
    const last = i === ordered.length - 1;
    const { from, to, fadeIn, fadeOut } = sectionSpan(ordered, i, delivery);
    const src = section.src || soundtrackItemSrc(item);
    const { trackFrames, trimBefore } = last ? lastSectionSource(section, item, to - from, fps, src)
      : { trackFrames: Math.floor(item.durationSec * fps), trimBefore: Math.max(0, Math.round(section.offsetSec * fps) + (section.beatShiftFrames ?? 0)) };
    const available = trackFrames - trimBefore;
    if (available <= 0 || (!last && available < to - from)) {
      throw new Error(`Soundtrack section ${item.id} exceeds its track; choose a longer track or an earlier offset`);
    }
    const durationInFrames = Math.min(to - from, available);
    if (durationInFrames <= 0) throw new Error(`Soundtrack section ${item.id} is outside the delivery`);
    if (fadeIn + fadeOut > durationInFrames) throw new Error(`Soundtrack section ${item.id} is too short for its crossfades`);
    return {
      src, from, durationInFrames, trimBefore,
      gain: dbGain(soundtrack.mix.targetLufs - item.loudness.integratedLufs) * (section.volume ?? 1),
      duck: section.duckUnderVoiceover ?? true,
      fadeInFrames: fadeIn || Math.min(Math.round(0.25 * fps), durationInFrames),
      fadeOutFrames: last && available < to - from
        ? Math.min(Math.round(1.5 * fps), durationInFrames)
        : fadeOut || (last && !section.startChosen && (section.src || item.profile?.endSec === undefined) ? 0 : Math.min(Math.round((last ? LAST_SECTION_CLOSING_FADE_SEC : 0.25) * fps), durationInFrames)),
      // A 45-frame reel fade straddles half frames; keep its mathematical center on the chapter.
      fadeInStartFrame: fadeIn ? Math.round(section.from * fps) - fadeIn / 2 - from : 0,
      fadeOutEndFrame: fadeOut ? Math.round(section.to * fps) + fadeOut / 2 - from : durationInFrames,
    };
  });
}

// Evaluates equal-power entrance and exit envelopes in the section's local timeline.
export function sectionEnvelope(section: MixedSection, frame: number): number {
  const entrance = section.fadeInFrames
    ? Math.sin(progress((frame - section.fadeInStartFrame) / section.fadeInFrames) * Math.PI / 2) : 1;
  const exit = section.fadeOutFrames
    ? Math.sin(progress((section.fadeOutEndFrame - frame) / section.fadeOutFrames) * Math.PI / 2) : 1;
  return entrance * exit;
}

// How far under mix.targetLufs a recorded foley effect sits at volume 1 (measured as loudest 50 ms RMS above 150 Hz):
// -23 dB at 100% and -25.5 dB at default 75%, clearly audible in a gap and noticed under speech without covering a word.
const EFFECT_RMS50_UNDER_TARGET_DB = 7;

// Normalizes an effect, holds its peak under the ceiling, then applies the author's gain: a cut counts from the level the effect really plays at, or, in a film finished before that rule, from the level asked for. A boost can never lift it over the ceiling.
export function effectGain(effect: SoundtrackSfx, mix: SoundtrackMix, narrationPeakDb: number): number {
  const item = soundtrackItem(effect.item, effect.sha256);
  if (item.kind !== "sfx") throw new Error(`${item.id} is not a sound effect`);
  const peakGap = item.roles.includes("ui") ? 14 : 8;
  const volume = effect.volume ?? 1;
  if (volume === 0) return 0;
  const authoredDb = effect.gainDb + 20 * Math.log10(volume);
  const maxRms50Db = (item.loudness as { maxRms50Db?: number }).maxRms50Db;
  const useRms50 = mix.effectLevel === "rms50" && maxRms50Db !== undefined && !item.roles.includes("ui");
  const normalizedDb = useRms50
    ? mix.targetLufs - EFFECT_RMS50_UNDER_TARGET_DB - maxRms50Db
    : mix.targetLufs - item.loudness.integratedLufs;
  // Crisp recorded foley carries 17-26 dB crest factors; hold its true peak under mix.maxTruePeakDb (-1 dBTP) so 50 ms loudness reaches the target without clipping even over compressed narration.
  const ceilingDb = useRms50
    ? (mix.maxTruePeakDb ?? -1) - item.loudness.truePeakDb
    : narrationPeakDb - peakGap - item.loudness.truePeakDb;
  if (mix.effectCutsFrom === "request") return dbGain(Math.min(normalizedDb + authoredDb, ceilingDb));
  return dbGain(Math.min(normalizedDb + Math.max(0, authoredDb), ceilingDb) + Math.min(0, authoredDb));
}
