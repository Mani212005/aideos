/**
 * File Description: The sound mix of the Render IR emitter: resolves a film's soundtrack in one delivered format exactly as Soundtrack.tsx plays it (the narration spine with its ramps, the end card's line, library music sections or the legacy bed, timeline audio clips, effects and, given a prober, the sound of footage pictures), each clip with its gain as a per-frame envelope, and names what cannot be mixed natively.
 * Inputs and outputs: a Film, its delivery timeline and an optional footage prober -> the audio assets, clips and source files of the IR, or the reasons the film's audio is not supported.
 * Used by: backend/renderIr/emit.ts (build), backend/renderIr/emitSupport.ts (nativeSupport), backend/review/music.ts, backend/sectionMixer.test.ts.
 */

import { isVoiceoverClip, normalizeFilmSoundtrack, type Film } from "../../src/dl/schema";
import { CONVERTED_LAYER_IDS, filmLaneState, layerIdForChannel } from "../../src/dl/convertFilm";
import { buildTimeline } from "../../src/dl/camera";
import { deliveryTimeline } from "../../src/dl/delivery";
import { getRetimedAudioRelPath } from "../../src/dl/audio/retime";
import { buildVoiceTimeline } from "../../src/dl/audio/voiceActivity";
import { compositionMusicVolume, dbGain, effectDuckGain, effectGain, isLibrarySource, LEGACY_EFFECT_SEC, mixSections, sectionEnvelope, soundtrackItem, soundtrackItemSrc, speechGain, usesSectionMixer } from "../../src/dl/audio/sectionMixer";
import { calculateDuckingVolume, voiceLevel } from "../../src/dl/audio/ducking";
import type { Asset, RenderIr } from "./schema";
import { linearKeyframes } from "./irValues";
import type { FootageProber } from "./emitFootage";
import { footageSounds } from "./emitClipLanes";

/** The narration file the Remotion soundtrack plays (the retimed copy when the film is sped up or slowed). */
export function voiceoverSource(film: Film): string {
  const src = film.voiceover?.src ?? "";
  const speed = film.voiceover?.speed ?? 1;
  return Math.abs(speed - 1) > 0.001 ? film.voiceover?.retimedSrc || getRetimedAudioRelPath(src, speed) : src;
}

/** A file extension including its dot, or an empty string. */
function extOf(p: string): string {
  const m = /\.[A-Za-z0-9]+$/.exec(p.split(/[?#]/)[0]);
  return m ? m[0].toLowerCase() : "";
}

/** The film's audio resolved for the IR: assets, clips with every gain as a per-frame envelope, and the source files. */
export interface ResolvedAudio {
  assets: Asset[];
  clips: RenderIr["audio"];
  sources: Array<{ path: string; source: string }>;
}

/**
 * Whether the library section mixer plays this film's music. It does not for a film whose one section is its own
 * track file: that plays as the legacy bed, also when its effects come from the library.
 */
function mixesLibraryMusic(soundtrack: ReturnType<typeof normalizeFilmSoundtrack>): boolean {
  return usesSectionMixer(soundtrack) && !(soundtrack.sections.length === 1 && !isLibrarySource(soundtrack.sections[0]));
}

/**
 * Why the film's audio cannot be mixed natively: music sections that name a file beside other sections of a library
 * section mix (`mixSections` resolves every section as a library item).
 * Imported footage sound (an audio clip linked to a video clip, P2.7b) is a timeline clip like any other.
 */
export function audioReasons(film: Film): string[] {
  const reasons: string[] = [];
  const soundtrack = normalizeFilmSoundtrack(film);
  if (mixesLibraryMusic(soundtrack)) {
    const loose = soundtrack.sections.filter((section) => !isLibrarySource(section));
    if (loose.length) reasons.push(`music sections that name a file (${loose.map((section) => section.item).join(", ")}) inside a library soundtrack cannot be mixed`);
  }
  return reasons;
}

/** The IR id of a timeline audio clip: its channel names the review bus it belongs to (see backend/review/music.ts). */
function audioClipIrId(channel: string, index: number): string {
  return `${channel === "voiceover" ? "voice" : channel}-clip-${index}`;
}

/**
 * Resolves the soundtrack exactly as Soundtrack.tsx plays it in the delivered format, with the props the delivered
 * compositions pass (src/dl/runtime.ts: the film's voiceover, its legacy music source and `compositionMusicVolume`).
 * The narration spine with its head and tail ramps (`voiceLevel`), unless voiceover clips replace it; the end card's
 * spoken line; each library music section with its gain, equal-power envelope and speech ducking (`mixSections`,
 * `sectionEnvelope`, `speechGain`), or else the legacy bed (`film.music`, `film.audio` or the first path-only section)
 * from frame 0 under `calculateDuckingVolume`; each timeline audio clip (`film.audioClips`) in its Sequence, trimmed and
 * retimed as Remotion plays it, music ducked under the legacy speech and every other channel on the narration ramps;
 * each library effect at its capped gain (`effectGain`), a transition effect ducked under the measured speech
 * (`effectDuckGain`); and each legacy effect at its own volume. Every clip has gain 1 and carries its level in the
 * envelope, so it reads the same whether a mixer multiplies the envelope by the gain or takes it as the gain. The
 * envelope joins the per-frame values linearly; Remotion's Audio tag rounds each to a step of 1/97 and holds it for a
 * whole decoder packet from the packet's start, so its ramps (head, tail and duck) land up to a packet away
 * (legacy_audio_native.journey.ts measures both). Given a footage prober, the sound of footage pictures is added too
 * (`footageSounds`: each unmuted imported video clip's own sound track and each footage hero's); without one it is left out
 * (the review's narration and music buses never hold it).
 */
export function resolveAudio(film: Film, delivery: ReturnType<typeof deliveryTimeline>, probeFootage?: FootageProber): ResolvedAudio {
  const fps = film.fps;
  const story = delivery.storyFrames;
  const total = delivery.totalFrames;
  const card = delivery.card;
  const out: ResolvedAudio = { assets: [], clips: [], sources: [] };
  const add = (id: string, src: string, clip: Omit<RenderIr["audio"][number], "id" | "asset" | "gain">) => {
    const path = `audio/${id}${extOf(src)}`;
    out.assets.push({ kind: "audio", id, path });
    out.sources.push({ path, source: src });
    out.clips.push({ id, asset: id, gain: 1, ...clip });
  };
  const envelope = (gainAt: (filmFrame: number) => number, from: number, to: number) => linearKeyframes((f) => Math.min(4, Math.max(0, gainAt(f))), from, to);
  const level = film.voiceover?.volume ?? 1;
  const soundtrack = normalizeFilmSoundtrack(film);
  const sectionMix = mixesLibraryMusic(soundtrack);
  const effectMix = Boolean(film.soundtrack?.sfx.some(isLibrarySource));
  const primarySection = soundtrack.sections[0];
  const musicSrc = (film.music?.src ?? film.audio?.src ?? "").trim() || primarySection?.src || primarySection?.item || "";
  const musicVolume = compositionMusicVolume(film);
  const timelineClips = film.audioClips ?? [];
  const voiceClips = timelineClips.filter(isVoiceoverClip);
  // A primary music clip that repeats the legacy bed plays once (as the bed).
  const duplicateBedId = timelineClips.find((clip) =>
    (clip.id === "clip-music-main" || clip.id === "clip-music-section-0") && clip.channel === "music" &&
    clip.src === musicSrc && clip.position === 0 && (clip.start ?? 0) === 0)?.id;

  const lanes = filmLaneState(film);
  const voiceoverMuted = lanes.isMuted(CONVERTED_LAYER_IDS.voiceover);
  const musicMuted = lanes.isMuted(CONVERTED_LAYER_IDS.music);
  const sfxMuted = lanes.isMuted(CONVERTED_LAYER_IDS.sfx);

  if (film.voiceover?.src && !voiceClips.length && !voiceoverMuted) {
    add("voiceover", voiceoverSource(film), { startFrame: 0, durationFrames: story, sourceStartMs: 0, gainEnvelope: envelope((f) => voiceLevel(f, level, story), 0, story) });
  }
  if (card && film.endCardVoice?.src && card.lineFrom !== null && card.lineFrom < card.to && !voiceoverMuted) {
    add("end-card-voice", film.endCardVoice.src, { startFrame: card.lineFrom, durationFrames: card.to - card.lineFrom, sourceStartMs: 0, gainEnvelope: envelope(() => level, card.lineFrom, card.lineFrom) });
  }

  // The voice the library music and effects duck under: the measured speech, plus the end card's line.
  const measuredVoice = buildVoiceTimeline([
    ...soundtrack.speech.map((i) => ({ startSec: i.startSec, endSec: Math.min(i.endSec, story / fps) })),
    ...(card && film.endCardVoice && card.lineFrom !== null
      ? [{ startSec: card.lineFrom / fps, endSec: Math.min(card.to / fps, card.lineFrom / fps + film.endCardVoice.durationSec) }]
      : []),
  ]);
  // The voice the legacy bed and music clips duck under: the measured speech, else the voiceover clips, else the narrated shots; plus the end card's line.
  const legacySpeech = soundtrack.speech.length ? [...soundtrack.speech]
    : voiceClips.length ? voiceClips.map((clip) => ({ startSec: clip.position, endSec: clip.position + (clip.end - (clip.start ?? 0)) / (clip.speed ?? 1) }))
    : buildTimeline(film).filter((t) => Boolean(t.shot.scriptText)).map((t) => ({ startSec: t.from / fps, endSec: t.to / fps }));
  if (card && film.endCardVoice && card.lineFrom !== null) {
    legacySpeech.push({ startSec: card.lineFrom / fps, endSec: card.lineFrom / fps + film.endCardVoice.durationSec });
  }
  const legacyVoice = buildVoiceTimeline(legacySpeech);
  const legacyMusicGain = (f: number, musicLevel: number, duck: boolean) =>
    calculateDuckingVolume({ frame: f, fps, totalFrames: total, musicVolume: musicLevel, duckUnderVoiceover: duck, voice: legacyVoice });

  if (!musicMuted) {
    if (sectionMix) {
      mixSections(soundtrack, delivery).forEach((section, i) => {
        const gain = (f: number) => section.gain * sectionEnvelope(section, f - section.from) *
          (section.duck ? speechGain(f / fps, measuredVoice, soundtrack.mix, story / fps) : dbGain(soundtrack.mix.musicOnlyGainDb));
        add(`music-${i}`, section.src, {
          startFrame: section.from, durationFrames: section.durationInFrames, sourceStartMs: (section.trimBefore / fps) * 1000,
          gainEnvelope: envelope(gain, section.from, section.from + section.durationInFrames),
        });
      });
    } else if (musicSrc) {
      // An unsequenced Audio tag: it plays from frame 0 to the end of the delivered video (or of its source).
      const duck = primarySection?.duckUnderVoiceover ?? film.music?.duckUnderVoiceover ?? true;
      const trimBefore = Math.round((primarySection?.offsetSec ?? film.audio?.trimBefore ?? 0) * fps);
      add("music-bed", musicSrc, { startFrame: 0, durationFrames: total, sourceStartMs: (trimBefore / fps) * 1000, gainEnvelope: envelope((f) => legacyMusicGain(f, musicVolume, duck), 0, total) });
    }
  }

  timelineClips.forEach((clip, i) => {
    const channel = clip.channel ?? "voiceover";
    if (lanes.isMuted(clip.layerId ?? layerIdForChannel(channel))) return;
    if (clip.id === duplicateBedId || (sectionMix && channel === "music") || (effectMix && channel === "sfx")) return;
    const speed = clip.speed ?? 1;
    const start = clip.start ?? 0;
    const startFrame = Math.round(clip.position * fps);
    const music = channel === "music";
    // A music clip that reaches the end of the story plays on under the end card to the end of the delivered video.
    const sequenceFrames = music && card && clip.position + (clip.end - start) >= story / fps - 0.05
      ? Math.round(total) - startFrame
      : Math.max(1, Math.round(clip.end * fps) - Math.round(start * fps));
    const frames = Math.min(sequenceFrames, total - startFrame);
    if (frames <= 0) return;
    const clipLevel = (clip.volume ?? 1) * (music ? musicVolume : level);
    const src = Math.abs(speed - 1) > 0.001 ? clip.retimedSrc || getRetimedAudioRelPath(clip.src, speed) : clip.src;
    const gain = music ? (f: number) => legacyMusicGain(f, clipLevel, true) : (f: number) => voiceLevel(f, clipLevel, story);
    add(audioClipIrId(channel, i), src, {
      startFrame, durationFrames: frames, sourceStartMs: (Math.round(start * fps) / fps) * 1000,
      gainEnvelope: envelope(gain, startFrame, startFrame + frames),
    });
  });

  const narrationPeakDb = (soundtrack.narrationPeakDb ?? -1) + 20 * Math.log10(level || 1e-10);
  if (!sfxMuted) {
    soundtrack.sfx.forEach((sfx, i) => {
      const startFrame = Math.round(sfx.timeSec * fps);
      if (startFrame >= total) return;
      if (!isLibrarySource(sfx)) {
        // A legacy effect plays its own file at its own volume for its stated length (1 s when it states none).
        const frames = Math.min(Math.max(1, Math.ceil((sfx.durationSec ?? LEGACY_EFFECT_SEC) * fps)), total - startFrame);
        const volume = sfx.volume ?? 1;
        add(`sfx-${i}`, sfx.src || sfx.item, { startFrame, durationFrames: frames, sourceStartMs: 0, gainEnvelope: envelope(() => volume, startFrame, startFrame + frames) });
        return;
      }
      const item = soundtrackItem(sfx.item, sfx.sha256);
      // A library recording plays from where it becomes audible, so it is heard on its change; a film's own file, and every effect of a film finished before that rule, plays from its start.
      const onsetSec = sfx.src || soundtrack.mix.effectStart === "file" ? 0 : item.onsetSec ?? 0;
      const frames = Math.min(Math.max(1, Math.ceil((item.durationSec - onsetSec) * fps)), total - startFrame);
      const g = effectGain(sfx, soundtrack.mix, narrationPeakDb);
      const gain = (f: number) => g * effectDuckGain(sfx, f / fps, measuredVoice, soundtrack.mix);
      add(`sfx-${i}`, sfx.src || soundtrackItemSrc(item), { startFrame, durationFrames: frames, sourceStartMs: onsetSec * 1000, gainEnvelope: envelope(gain, startFrame, startFrame + frames) });
    });
  }

  if (probeFootage) {
    for (const sound of footageSounds(film, buildTimeline(film), { fps, storyFrames: story, totalFrames: total }, probeFootage)) {
      add(sound.id, sound.src, { startFrame: sound.startFrame, durationFrames: sound.durationFrames, sourceStartMs: sound.sourceStartMs, gainEnvelope: envelope(() => sound.gain, sound.startFrame, sound.startFrame) });
    }
  }
  return out;
}
