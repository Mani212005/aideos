/**
 * File Description: Pure Transactional Interpreter for Video Edit Programs (Phases 2-3).
 * Interprets closed EditOp programs by dispatching to timeline, voiceover, and layer engines.
 * Implements atomic execution with full rollback on validation or runtime failure,
 * adhering to Axiom 1 (pure data) and the single-commit undo contract.
 * Phase 3 additions: add_lower_third op for broadcast-style lower-third overlays.
 * Inputs and outputs: EditProgram and LayeredFilm -> applied edit operations or atomic rollback.
 * Used by: backend/editPlanner/validator.ts, backend/mcp/editTools.ts, backend/editPlanner/browserSafety.test.ts.
 */

import { DEFAULT_FPS } from "../../src/dl/defaults";

import type { LayeredFilm, Clip, Layer } from "../../src/dl/layeredSchema";
import type { EditContext } from "../editContext/buildEditContext";
import { isVoiceClip, pauseNear, spokenWords, wordAt } from "../editContext/spokenWords";
import type { EditOp } from "./schema";
import {
  DEFAULT_CAPTION_PLACEMENT_BY_FORMAT,
  setCaptionPlacement,
} from "../../src/dl/captionPlacement";
import { parseVtt, timedWordsToVtt, type TimedCaptionWord } from "../../src/dl/captionsParser";
import { withAccent } from "../../src/projectTheme";
import { REEL_CAPTION_SAFE_ZONE } from "../../src/dl/fullScreenHeroLayout";
import { animationPayloadSchema } from "../../src/dl/layeredSchema";
import { DEFAULT_SFX_VOLUME, findRealSoundEffect } from "../../src/dl/audio/foleyLibrary";
import { soundtrackItemSrc } from "../../src/dl/audio/sectionMixer";
import { convertLayeredFilmToFilm, CONVERTED_LAYER_IDS, isDerivedSubtitleId, isSoundtrackClipId } from "../../src/dl/convertFilm";
import {
  clipDuration,
  moveLayerClip,
  resolveLayerCollisions,
  round3,
  splitLayerClipAtTime,
  TimelineEditError,
} from "../timeline/layer_engine";
import {
  setLayerProperty,
} from "../timeline/layer_manager";
import { closeAudioGapWithDependencies } from "../timeline/voiceover_engine";
import { layeredFilmProblems, newLayeredFilmProblems } from "../../src/dl/validateLayeredFilm";
import { traceBus } from "../agentBridge/traceBus";
import { errorMessage } from "../fsErrors";

/** Records a trace step for the live trace panel; a trace failure is reported but never fails or rolls back the edit. */
function recordTraceStep(step: Parameters<typeof traceBus.recordStep>[0]): void {
  try {
    traceBus.recordStep(step);
  } catch (err) {
    console.warn(`[AI edit] Could not record the trace step "${step.title}": ${errorMessage(err)}`);
  }
}

export interface EditProgramResult {
  film: LayeredFilm;
  applied: EditOp[];
  rejected: Array<{ op: EditOp; reason: string }>;
  warnings: string[];
}

/** Generates a short random ID suffix. */
function shortId(): string {
  return Math.random().toString(36).slice(2, 7);
}

function ensureLayerExists(
  film: LayeredFilm,
  layerId: string,
  defaultLabel: string,
  defaultNumber: number,
): LayeredFilm {
  if (film.layers.some((l) => l.id === layerId)) {
    return film;
  }
  const existingNumbers = new Set(film.layers.map((l) => l.number));
  let num = defaultNumber;
  while (existingNumbers.has(num) && num < 100) num++;
  while (existingNumbers.has(num) && num > 0) num--;

  const newLayer: Layer = {
    id: layerId,
    label: defaultLabel,
    number: num,
    locked: false,
    hidden: false,
    muted: false,
    height: 48,
  };
  return {
    ...film,
    layers: [...film.layers, newLayer],
  };
}

/**
 * Splits any clip crossing a timestamp into two parts at that timestamp.
 * Pass `skipScenes: true` when `closeAudioGapWithDependencies` will cut scenes in one pass.
 */
function splitAllClipsCrossingTime(film: LayeredFilm, atSec: number, options?: { skipScenes?: boolean }): LayeredFilm {
  let current = film;
  const eps = 0.005;
  // Repeat check until no clips cross the cut boundary
  let foundCrosser = true;
  while (foundCrosser) {
    foundCrosser = false;
    for (const clip of current.clips) {
      if (options?.skipScenes && clip.kind === "animation") continue;
      const dur = clipDuration(clip);
      const end = clip.position + dur;
      if (atSec > clip.position + eps && atSec < end - eps) {
        try {
          const splitResult = splitLayerClipAtTime(current, clip.id, atSec);
          current = splitResult.film;
          foundCrosser = true;
          break; // Break and restart scan with new clips list
        } catch (err) {
          // A piece under the minimum duration is skipped; any other refusal (a locked lane) ends the program.
          if (err instanceof TimelineEditError && err.code === "min-duration") continue;
          throw err;
        }
      }
    }
  }
  return current;
}

/**
 * Cuts a time span [cutStart, cutEnd] across all active base clips and shifts all downstream clips left.
 */
function cutAndRippleSpan(film: LayeredFilm, cutStart: number, cutEnd: number): LayeredFilm {
  const gap = round3(cutEnd - cutStart);
  if (gap <= 0.005) return film;

  // 1. Split non-scene clips crossing start and end boundaries (scenes are cut in one place by closeAudioGapWithDependencies).
  let working = splitAllClipsCrossingTime(film, cutStart, { skipScenes: true });
  working = splitAllClipsCrossingTime(working, cutEnd, { skipScenes: true });

  // 2. Remove non-scene clips that are entirely within the cut window [cutStart, cutEnd]
  const eps = 0.005;
  const filteredClips: Clip[] = [];
  const removedIds = new Set<string>();

  for (const clip of working.clips) {
    const dur = clipDuration(clip);
    const end = clip.position + dur;
    const isInsideCut = clip.kind !== "animation" && clip.position >= cutStart - eps && end <= cutEnd + eps;
    if (isInsideCut) {
      removedIds.add(clip.id);
    } else {
      filteredClips.push(clip);
    }
  }

  // Clear broken link references
  for (const clip of filteredClips) {
    if (clip.linkedClipId && removedIds.has(clip.linkedClipId)) {
      clip.linkedClipId = null;
    }
  }

  working = { ...working, clips: filteredClips };

  // 3. Close the gap across every lane (cutting scenes and shifting all downstream clips in one place)
  const closed = closeAudioGapWithDependencies(working, cutStart, gap);
  return closed.film;
}

/** How far a cut may move to reach a pause of the voice, and how far from the held picture the voice may pause (s). */
const CUT_REACH_SEC = 0.5, HOLD_REACH_SEC = 1.5;

// Moves a cut that would fall into a word to the nearest pause, and says so.
function outOfWords(film: LayeredFilm, context: EditContext | undefined, sec: number, warnings: string[]): number {
  const words = spokenWords(film, context?.recording ?? []), hit = wordAt(words, sec);
  if (!hit) return sec;
  const quiet = pauseNear(words, sec, CUT_REACH_SEC);
  warnings.push(`The cut at ${sec.toFixed(2)} s would have fallen into the word "${hit.word}", so it is in the pause at ${quiet.toFixed(2)} s.`);
  return quiet;
}

// Lets the scene at a moment stand longer. The scenes after it, the voice from its nearest pause on, and every sound and title from there start later by as much; music goes on.
function holdPicture(film: LayeredFilm, recording: EditContext["recording"], atSec: number, seconds: number): LayeredFilm {
  const endOf = (clip: Clip) => clip.position + clipDuration(clip), crosses = (clip: Clip, sec: number) => clip.position < sec - 0.005 && endOf(clip) > sec + 0.005;
  const scene = film.clips.find((clip) => clip.layerId === CONVERTED_LAYER_IDS.animation && atSec > clip.position - 0.005 && atSec <= endOf(clip) + 0.005);
  if (!scene) throw new Error(`There is no scene at ${atSec.toFixed(2)} s whose picture could stand longer.`);
  const words = spokenWords(film, recording ?? []);
  const quiet = words.length > 0 ? pauseNear(words, atSec, HOLD_REACH_SEC) : atSec, from = Math.min(quiet, endOf(scene));
  if (film.clips.some((clip) => clip.kind === "video" && crosses(clip, from))) throw new Error("A video runs there, and a video cannot stand still.");
  const cut = film.clips.filter((clip) => isVoiceClip(clip) && crosses(clip, quiet)).reduce((now, clip) => splitLayerClipAtTime(now, clip.id, quiet).film, film);
  return { ...cut, clips: cut.clips.map((clip) => {
    if (clip.id === scene.id || (clip.layerId === CONVERTED_LAYER_IDS.music && crosses(clip, from))) return { ...clip, end: round3(clip.end + seconds) };
    return clip.position >= (isVoiceClip(clip) ? quiet : from) - 0.005 ? { ...clip, position: round3(clip.position + seconds) } : clip;
  }) };
}

/** Heights of the named places of a title. The bottom is where a title without a spot goes. */
const TITLE_HEIGHT = { top: 0.15, center: 0.5, bottom: undefined } as const;

// Where a title goes: the spot that was named, far enough from the side edges to be read, or its named height in the middle.
function titleSpot({ x, y, position }: Extract<EditOp, { op: "add_text_overlay" }>): { x?: number; y?: number } {
  const height = y ?? (position && TITLE_HEIGHT[position]);
  if (x === undefined && height === undefined) return {};
  return { x: Math.min(0.7, Math.max(0.15, x ?? 0.5)), y: Math.min(0.9, Math.max(0.1, height ?? 0.5)) };
}

/** Adjusts the clip's source range and records playback speed for video/audio clips. */
function retimeClip(clip: Clip, factor: number): Clip {
  const end = round3(clip.start + (clip.end - clip.start) / factor);
  if (clip.kind === "video" || clip.kind === "audio") {
    return {
      ...clip,
      end,
      payload: { ...(clip.payload as Record<string, unknown>), speed: factor } as any,
    };
  }
  return { ...clip, end };
}

/**
 * Applies a single EditOp to a working copy of LayeredFilm.
 */
function applySingleOp(
  film: LayeredFilm,
  op: EditOp,
  context?: EditContext,
): { film: LayeredFilm; warnings: string[] } {
  const warnings: string[] = [];
  let working = film;

  switch (op.op) {
    case "add_text_overlay": {
      const dur = round3(op.endSec - op.startSec);
      if (dur <= 0) throw new Error(`Invalid text overlay duration: start=${op.startSec}, end=${op.endSec}`);
      const layerId = op.laneHint || CONVERTED_LAYER_IDS.text;
      working = ensureLayerExists(working, layerId, "Text Overlays", 30);

      const clipId = `clip-text-${Date.now().toString(36)}-${shortId()}`;
      const newClip: Clip = {
        id: clipId,
        layerId,
        position: round3(op.startSec),
        start: 0,
        end: dur,
        kind: "text",
        payload: {
          text: op.text,
          size: op.size || "headline",
          accentWord: op.accentWord,
          ...titleSpot(op),
        },
        opacity: 1,
        volume: 1,
      };

      working = {
        ...working,
        clips: [...working.clips, newClip],
      };
      break;
    }

    case "add_lower_third": {
      const dur = round3(op.endSec - op.startSec);
      if (dur <= 0) throw new Error(`Invalid lower-third duration: start=${op.startSec}, end=${op.endSec}`);
      const layerId = op.laneHint || "layer-lower-thirds";
      working = ensureLayerExists(working, layerId, "Lower Thirds", 31);

      const clipId = `clip-lt-${Date.now().toString(36)}-${shortId()}`;
      const newClip: Clip = {
        id: clipId,
        layerId,
        position: round3(op.startSec),
        start: 0,
        end: dur,
        kind: "text",
        payload: {
          text: op.title,
          subtitle: op.subtitle,
          size: "kicker",
          position: "bottom",
          lowerThird: true,
          accentWord: op.accentWord,
        },
        opacity: 1,
        volume: 1,
      };

      working = {
        ...working,
        clips: [...working.clips, newClip],
      };
      break;
    }

    case "add_caption_track": {
      const layerId = CONVERTED_LAYER_IDS.subtitles;
      working = ensureLayerExists(working, layerId, "Subtitles", 20);

      if (context && context.transcript && context.transcript.length > 0) {
        const hasRange = op.fromSec !== undefined || op.toSec !== undefined;
        const fromSec = op.fromSec ?? 0;
        const toSec = op.toSec ?? Infinity;
        const inRange = (startSec: number) => startSec >= fromSec - 0.005 && startSec <= toSec + 0.005;
        const relevantWords = context.transcript.filter((w) => inRange(w.start));

        // Remove existing subtitle clips (including any stray standalone subtitle overlays) overlapping the target range.
        const nonConflictingClips = working.clips.filter(
          (c) => c.kind !== "subtitle" || (c.position + clipDuration(c) <= fromSec - 0.005 || c.position >= toSec + 0.005),
        );
        const usedIds = new Set(nonConflictingClips.map((c) => c.id));
        let nextIdIndex = 0;

        const newSubtitleClips: Clip[] = [];
        let prevEnd = fromSec;
        for (let i = 0; i < relevantWords.length; i++) {
          const w = relevantWords[i];
          const nextWord = relevantWords[i + 1];
          const pos = round3(Math.max(w.start, prevEnd));
          let cueDur = Math.max(0.01, round3(w.end - w.start));
          if (nextWord && nextWord.start > pos) {
            const available = round3(nextWord.start - pos);
            if (cueDur > available) {
              cueDur = available;
            }
          }
          cueDur = Math.max(0.01, round3(cueDur));
          prevEnd = round3(pos + cueDur);
          const text = w.punctuated_word || w.word;
          const token = text.toLowerCase().replace(/[^a-z0-9]/g, "") || "w";
          let clipId = `clip-sub-${nextIdIndex}-${token}`;
          while (usedIds.has(clipId)) {
            nextIdIndex += 1;
            clipId = `clip-sub-${nextIdIndex}-${token}`;
          }
          usedIds.add(clipId);
          nextIdIndex += 1;

          // Derived subtitle clip id (`clip-sub-<index>-...`) stays on the main caption track
          // rather than writing duplicate standalone subtitle overlays into film.overlayClips.
          newSubtitleClips.push({
            id: clipId,
            layerId,
            position: pos,
            start: 0,
            end: cueDur,
            kind: "subtitle",
            payload: {
              text,
              startFrame: Math.round(pos * (working.fps || DEFAULT_FPS)),
              endFrame: Math.round((pos + cueDur) * (working.fps || DEFAULT_FPS)),
            },
            opacity: 1,
            volume: 1,
          });
        }

        // Write exact word-timed WebVTT onto film.captions so preview and export follow voiceover_words.json.
        let captionWords: TimedCaptionWord[] = relevantWords;
        if (hasRange) {
          const outside: TimedCaptionWord[] = working.captions?.includes("-->")
            ? parseVtt(working.captions).flatMap((cue): TimedCaptionWord[] => {
                const tokens = cue.text.split(/\s+/).filter(Boolean);
                if (tokens.length === 0) return [];
                const dur = Math.max(0.001, cue.endSec - cue.startSec);
                const per = dur / tokens.length;
                return tokens
                  .map((token, idx) => ({
                    word: token,
                    punctuated_word: token,
                    start: cue.startSec + idx * per,
                    end: idx === tokens.length - 1 ? cue.endSec : cue.startSec + (idx + 1) * per,
                  }))
                  .filter((word) => !inRange(word.start));
              })
            : context.transcript.filter((w) => !inRange(w.start));
          captionWords = [...outside, ...relevantWords].sort((a, b) => a.start - b.start);
        }
        const exactVtt = timedWordsToVtt(captionWords);

        working = {
          ...working,
          ...(exactVtt ? { captions: exactVtt } : {}),
          clips: [...nonConflictingClips, ...newSubtitleClips],
        };
      } else {
        warnings.push("add_caption_track: no transcript available in context to generate subtitles");
      }
      break;
    }

    case "remove_fillers": {
      let candidateSpans = context?.fillers || [];

      // Filter by confidence threshold if specified
      if (op.confidenceMin !== undefined) {
        candidateSpans = candidateSpans.filter((s) => {
          const words = context?.transcript.slice(s.startIndex, s.endIndex + 1) || [];
          return words.every((w) => (w.confidence ?? 1) <= (op.confidenceMin ?? 1));
        });
      }

      // Filter by scope
      if (op.scope && typeof op.scope === "object" && !Array.isArray(op.scope)) {
        const { fromSec, toSec } = op.scope;
        candidateSpans = candidateSpans.filter(
          (s) => s.start >= fromSec - 0.01 && s.end <= toSec + 0.01,
        );
      } else if (Array.isArray(op.scope)) {
        const allowed = new Set(op.scope.map((w) => w.toLowerCase()));
        candidateSpans = candidateSpans.filter((s) => allowed.has(s.text.toLowerCase()));
      }

      if (candidateSpans.length === 0) {
        warnings.push("remove_fillers: no matching filler spans found to remove");
        break;
      }

      // Process spans from right to left (descending order of start time)
      const sortedSpans = [...candidateSpans].sort((a, b) => b.start - a.start);
      for (const span of sortedSpans) {
        working = cutAndRippleSpan(working, span.start, span.end);
      }
      break;
    }

    case "remove_dead_air": {
      const minSilence = op.minSilenceSec ?? 0.6;
      const targetGap = op.targetGapSec ?? 0.1;
      let candidateSilences = context?.silences || [];

      // Filter by range if specified
      if (op.range) {
        const { fromSec, toSec } = op.range;
        candidateSilences = candidateSilences.filter(
          (s) => s.start >= fromSec - 0.01 && s.end <= toSec + 0.01,
        );
      }

      // Filter by minSilence duration
      candidateSilences = candidateSilences.filter((s) => s.end - s.start >= minSilence);

      if (candidateSilences.length === 0) {
        warnings.push("remove_dead_air: no qualifying silence windows found");
        break;
      }

      // Process windows from right to left
      const sortedWindows = [...candidateSilences].sort((a, b) => b.start - a.start);
      for (const win of sortedWindows) {
        const winDur = win.end - win.start;
        if (winDur > targetGap) {
          const cutStart = round3(win.start + targetGap);
          const cutEnd = round3(win.end);
          if (cutEnd > cutStart + 0.005) {
            working = cutAndRippleSpan(working, cutStart, cutEnd);
          }
        }
      }
      break;
    }

    case "trim_range": {
      const [from, to] = [op.fromSec, op.toSec].map((sec) => outOfWords(working, context, sec, warnings));
      if (to <= from) throw new Error(`There is nothing between the words from ${op.fromSec} s to ${op.toSec} s that could be cut.`);
      working = cutAndRippleSpan(working, from, to);
      break;
    }

    case "split_at": {
      const target = working.clips.find((clip) => clip.id === op.clipId);
      const at = !target || isVoiceClip(target) ? outOfWords(working, context, op.atSec, warnings) : op.atSec;
      working = op.clipId ? splitLayerClipAtTime(working, op.clipId, at).film : splitAllClipsCrossingTime(working, at);
      break;
    }

    case "hold_picture": {
      working = holdPicture(working, context?.recording, op.atSec, op.seconds);
      break;
    }

    case "move_clip": {
      working = moveLayerClip(working, op.clipId, op.toSec, op.laneHint).film;
      break;
    }

    case "add_sfx": {
      const foley = findRealSoundEffect(op.item);
      if (!foley) {
        throw new Error(
          `Sound effect "${op.item}" is not a real recorded foley effect with a clear no-credit licence. Choose one from aideos_edit_context.soundEffects.`,
        );
      }
      const layerId = CONVERTED_LAYER_IDS.sfx;
      working = ensureLayerExists(working, layerId, "Sound Effects", 4);
      const layer = working.layers.find((l) => l.id === layerId);
      if (layer?.locked) throw new Error(`Cannot add sound effect: layer "${layer.label}" is locked`);
      let maxIndex = -1;
      for (const clip of working.clips) {
        const match = /^clip-soundtrack-sfx-(\d+)$/.exec(clip.id);
        if (match) maxIndex = Math.max(maxIndex, Number(match[1]));
      }
      const clipId = `clip-soundtrack-sfx-${maxIndex + 1}`;
      const volume = Math.max(0, Math.min(1, op.volume ?? DEFAULT_SFX_VOLUME));
      const newClip: Clip = {
        id: clipId,
        layerId,
        position: round3(Math.max(0, op.atSec)),
        start: 0,
        end: 1,
        kind: "audio",
        payload: {
          src: soundtrackItemSrc(foley),
          channel: "sfx",
          itemId: foley.id,
          event: op.event ?? "hit",
          gainDb: 0,
        },
        opacity: 1,
        volume,
      };
      working = {
        ...working,
        clips: [...working.clips, newClip],
      };
      break;
    }

    case "remove_sfx": {
      if (!op.clipId.startsWith("clip-soundtrack-sfx-")) {
        throw new Error(`Only soundtrack sound effect clips (clip-soundtrack-sfx-*) can be removed with remove_sfx`);
      }
      const target = working.clips.find((c) => c.id === op.clipId);
      if (!target) throw new Error(`Sound effect clip "${op.clipId}" not found for remove_sfx`);
      const layer = working.layers.find((l) => l.id === target.layerId);
      if (layer?.locked) throw new Error(`Cannot remove clip "${op.clipId}": layer "${layer.label}" is locked`);
      working = {
        ...working,
        clips: working.clips
          .filter((c) => c.id !== op.clipId)
          .map((c) => (c.linkedClipId === op.clipId ? { ...c, linkedClipId: null } : c)),
      };
      break;
    }

    case "remove_clip": {
      if (isDerivedSubtitleId(op.clipId)) {
        throw new Error(`Cannot remove derived subtitle clip "${op.clipId}": use hide_lane to hide subtitles or add_caption_track to resync them`);
      }
      if (op.clipId.startsWith("clip-soundtrack-sfx-")) {
        throw new Error(`Use remove_sfx to remove sound effect clip "${op.clipId}"`);
      }
      if (op.clipId === "clip-voiceover-spine" || op.clipId === "clip-music-main" || /^clip-sfx-\d+$/.test(op.clipId) || isSoundtrackClipId(op.clipId)) {
        throw new Error(`Cannot remove summary audio clip "${op.clipId}": use mute_lane or set_volume, or edit the soundtrack in design/design.json`);
      }
      const target = working.clips.find((c) => c.id === op.clipId);
      if (!target) throw new Error(`Clip "${op.clipId}" not found for remove_clip`);
      const layer = working.layers.find((l) => l.id === target.layerId);
      if (layer?.locked) throw new Error(`Cannot remove clip "${op.clipId}": layer "${layer.label}" is locked`);
      if (target.kind === "animation" && working.clips.filter((c) => c.kind === "animation").length <= 1) {
        throw new Error(`Cannot remove clip "${op.clipId}": a film must keep at least one scene`);
      }
      working = {
        ...working,
        clips: working.clips
          .filter((c) => c.id !== op.clipId)
          .map((c) => (c.linkedClipId === op.clipId ? { ...c, linkedClipId: null } : c)),
      };
      break;
    }

    case "set_clip_speed": {
      if (op.clipId === "base") {
        const baseLayerIds: Set<string> = new Set<string>([
          CONVERTED_LAYER_IDS.video,
          CONVERTED_LAYER_IDS.footage,
          CONVERTED_LAYER_IDS.voiceover,
        ]);
        const updatedClips: Clip[] = working.clips.map((c) => {
          if (baseLayerIds.has(c.layerId)) {
            return { ...retimeClip(c, op.factor), position: round3(c.position / op.factor) };
          }
          return c;
        });
        const baseAnchors = updatedClips
          .map((c, i) => (baseLayerIds.has(c.layerId) ? i : -1))
          .filter((i) => i !== -1);
        working = { ...working, clips: resolveLayerCollisions(updatedClips, baseAnchors) };
      } else {
        const clipIdx = working.clips.findIndex((c) => c.id === op.clipId);
        if (clipIdx === -1) throw new Error(`Clip "${op.clipId}" not found for set_clip_speed`);
        const target = working.clips[clipIdx];
        const updatedClips: Clip[] = [...working.clips];
        updatedClips[clipIdx] = retimeClip(target, op.factor);
        const anchors: number[] = [clipIdx];
        if (target.linkedClipId) {
          const partnerIdx = working.clips.findIndex((c) => c.id === target.linkedClipId);
          if (partnerIdx !== -1) {
            updatedClips[partnerIdx] = retimeClip(working.clips[partnerIdx], op.factor);
            anchors.push(partnerIdx);
          }
        }
        working = { ...working, clips: resolveLayerCollisions(updatedClips, anchors) };
      }
      break;
    }

    case "set_volume": {
      const vol = Math.max(0, Math.min(1, op.volume));
      if (op.clipId) {
        const clipIdx = working.clips.findIndex((c) => c.id === op.clipId);
        if (clipIdx === -1) throw new Error(`Clip "${op.clipId}" not found for set_volume`);
        const updatedClips = [...working.clips];
        updatedClips[clipIdx] = { ...working.clips[clipIdx], volume: vol };
        working = { ...working, clips: updatedClips };
      } else if (op.laneId) {
        const updatedClips = working.clips.map((c) =>
          c.layerId === op.laneId ? { ...c, volume: vol } : c,
        );
        working = { ...working, clips: updatedClips };
      } else {
        throw new Error("set_volume requires either clipId or laneId");
      }
      break;
    }

    case "mute_lane": {
      working = setLayerProperty(working, op.laneId, { muted: op.muted ?? true }).film;
      break;
    }

    case "hide_lane": {
      working = setLayerProperty(working, op.laneId, { hidden: op.hidden ?? true }).film;
      break;
    }

    case "set_caption_placement": {
      const source = convertLayeredFilmToFilm(film);
      const formatDefault = DEFAULT_CAPTION_PLACEMENT_BY_FORMAT[op.format];
      const presetX = op.format === "reel" ? REEL_CAPTION_SAFE_ZONE.centerX : 0.5;
      const placement = "preset" in op.placement
        ? op.placement.preset === "bottom"
          ? { ...formatDefault, locked: false }
          : { x: presetX, y: op.placement.preset === "top" ? 0.12 : 0.45, locked: false }
        : { x: op.placement.x, y: op.placement.y, ...(op.placement.w === undefined ? {} : { w: op.placement.w }), locked: false };
      const next = setCaptionPlacement(source, { format: op.format, scope: op.scope, placement, owner: false });
      working = { ...film, captionPlacement: next.captionPlacement, clips: film.clips.map((clip) => {
        if (clip.kind !== "animation") return clip;
        const payload = animationPayloadSchema.parse(clip.payload);
        return { ...clip, payload: { ...payload, captionPlacement: next.shots.find((shot) => shot.id === payload.shotId)?.captionPlacement } };
      }) };
      break;
    }

    case "set_caption_size": {
      working = { ...working, captionSize: op.size };
      break;
    }

    case "set_title": {
      working = { ...working, title: op.title };
      break;
    }

    case "set_accent": {
      working = withAccent(working, op.hex);
      break;
    }

    case "set_theme": {
      working = {
        ...working,
        theme: {
          ...(working.theme || {}),
          ...(op.partialTheme as any),
        },
      };
      break;
    }

    case "reorder_segments": {
      const segmentClips = op.order
        .map((id) => working.clips.find((c) => c.id === id))
        .filter((c): c is Clip => c !== undefined);

      if (segmentClips.length !== op.order.length) {
        throw new Error("One or more clip IDs in reorder_segments order list were not found");
      }

      // Anchor start time at the earliest clip's position
      let cursor = Math.min(...segmentClips.map((c) => c.position));
      const newClips = [...working.clips];
      const handled = new Set<string>();

      for (const clip of segmentClips) {
        if (handled.has(clip.id)) continue;
        const idx = newClips.findIndex((c) => c.id === clip.id);
        const dur = clipDuration(clip);
        newClips[idx] = {
          ...newClips[idx],
          position: round3(cursor),
        };
        handled.add(clip.id);

        if (clip.linkedClipId) {
          const linkedIdx = newClips.findIndex((c) => c.id === clip.linkedClipId);
          if (linkedIdx !== -1) {
            newClips[linkedIdx] = {
              ...newClips[linkedIdx],
              position: round3(cursor),
            };
            handled.add(clip.linkedClipId);
          }
        }

        cursor += dur;
      }

      working = { ...working, clips: newClips };
      break;
    }

    default: {
      throw new Error(`Unknown operation: ${(op as any).op}`);
    }
  }

  return { film: working, warnings };
}

/**
 * Applies an entire edit program to a LayeredFilm atomically with rollback.
 * If any op fails or if the resulting film fails validation, rolls back to the initial state.
 */
export function applyEditProgram(
  film: LayeredFilm,
  ops: EditOp[],
  context?: EditContext,
): EditProgramResult {
  const originalFilm = film;
  const beforeProblems = layeredFilmProblems(originalFilm);
  let workingFilm: LayeredFilm = JSON.parse(JSON.stringify(film));
  const applied: EditOp[] = [];
  const rejected: Array<{ op: EditOp; reason: string }> = [];
  const warnings: string[] = [];

  for (const op of ops) {
    try {
      const result = applySingleOp(workingFilm, op, context);
      workingFilm = result.film;
      applied.push(op);
      warnings.push(...result.warnings);
    } catch (err: unknown) {
      const errorMsg = errorMessage(err);
      rejected.push({ op, reason: errorMsg });

      recordTraceStep({
        phase: "ai_edit",
        source: "ai_edit",
        title: "AI Edit: Transaction Rolled Back",
        description: `Transaction rolled back due to error in "${op.op}": ${errorMsg}`,
        status: "failed",
        error: errorMsg,
      });

      // Rollback transaction immediately on single op failure
      return {
        film: originalFilm,
        applied: [],
        rejected: [
          ...rejected,
          ...applied.map((a) => ({
            op: a,
            reason: `Transaction rolled back due to error in "${op.op}": ${errorMsg}`,
          })),
        ],
        warnings,
      };
    }
  }

  // Post-apply validation gate: refuse only problems introduced by this edit, never pre-existing ones.
  const newProblems = newLayeredFilmProblems(beforeProblems, layeredFilmProblems(workingFilm));
  if (newProblems.length > 0) {
    const valErrorMsg = newProblems[0].message;
    recordTraceStep({
      phase: "ai_edit",
      source: "ai_edit",
      title: "AI Edit: Post-Apply Validation Failed",
      description: `Transaction rolled back due to post-apply validation failure: ${valErrorMsg}`,
      status: "failed",
      error: valErrorMsg,
    });

    return {
      film: originalFilm,
      applied: [],
      rejected: [
        ...rejected,
        ...applied.map((a) => ({
          op: a,
          reason: `Transaction rolled back due to post-apply validation failure: ${valErrorMsg}`,
        })),
      ],
      warnings,
    };
  }

  recordTraceStep({
    phase: "ai_edit",
    source: "ai_edit",
    title: "AI Edit: Program Applied",
    description: `Successfully applied ${applied.length} edit operations`,
    status: "done",
    details: applied.map((a) => `${a.op}`),
  });

  return {
    film: workingFilm,
    applied,
    rejected,
    warnings: Array.from(new Set(warnings)),
  };
}
