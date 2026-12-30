/**
 * File Description: Cue-bound timeline resolver turning word timings and aideos.cinema/1 manifests into exact half-open frame intervals, shot local time, camera moves, and contact/audio/caption schedules.
 * Inputs and outputs: CinemaManifest and TimedWord[] -> ResolvedCinemaTimeline and per-frame FrameContext (including the composed camera move state).
 * Used by: backend/cinema/runner.ts, backend/cinema/craft/audioSynth.ts, backend/cinema/evidence.ts, backend/cinema/cues.test.ts.
 */

import type { TimedWord } from "../pcm";
import { cameraStateAtFrame, resolveCameraMove, type CameraMoveState, type ResolvedCameraMove } from "./camera";
import {
  colorSpecToRgb,
  type CinemaAudioCue,
  type CinemaCaptionPhrase,
  type CinemaContactCue,
  type CinemaManifest,
  type CinemaShotManifest,
  type CueRef,
} from "./schema";

/** Resolved shot with strictly half-open frame interval [startFrame, endFrame). */
export interface ResolvedShot {
  index: number;
  id: string;
  manifest: CinemaShotManifest;
  startSec: number;
  endSec: number;
  durationSec: number;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  startSample: number;
  endSample: number;
}

/** Resolved physical contact event bound to exact sample and frame coordinates. */
export interface ResolvedContact {
  id: string;
  shotId: string;
  description: string;
  timeSec: number;
  frame: number;
  sample: number;
  sourceCue: CueRef;
}

/** Resolved audio cue event bound to exact sample and frame coordinates. */
interface ResolvedAudioCue {
  id: string;
  kind: CinemaAudioCue["kind"];
  /** The library role a foley cue plays. */
  role: string;
  timeSec: number;
  frame: number;
  sample: number;
  gain: number;
  pan: number;
  sourceCue: CueRef;
}

/** Resolved caption phrase with exact frame and time interval. */
export interface ResolvedCaption {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
  startFrame: number;
  endFrame: number;
  sourceStartCue: CueRef;
  sourceEndCue: CueRef;
}

/** Authored cut transition between two consecutive shots. */
export interface ResolvedEdit {
  index: number;
  frame: number;
  timeSec: number;
  fromShotId: string;
  toShotId: string;
  flashOnCut: boolean;
}

/** Fully resolved Cinema timeline on a single cumulative sample and frame clock. */
export interface ResolvedCinemaTimeline {
  manifest: CinemaManifest;
  fps: number;
  sampleRate: number;
  frameCount: number;
  durationSec: number;
  totalSamples: number;
  shots: ResolvedShot[];
  edits: ResolvedEdit[];
  /** Manifest-declared camera moves in shot order, frame-locked to the cumulative clock. */
  cameraMoves: ResolvedCameraMove[];
  contacts: ResolvedContact[];
  audioCues: ResolvedAudioCue[];
  captions: ResolvedCaption[];
}

/** Authoritative evaluation state for a single frame index. */
export interface FrameContext {
  frame: number;
  timeSec: number;
  fps: number;
  shot: ResolvedShot;
  shotLocalFrame: number;
  shotLocalSec: number;
  shotProgress: number;
  contactsById: Record<string, ResolvedContact>;
  activeCaption: ResolvedCaption | null;
  cutFlash: number;
  /** Camera move state the renderer applies on top of the scene's framing at this frame. */
  camera: CameraMoveState;
  /** Resolved RGB palette map from the manifest so Look Test presets re-theme every frame dynamically. */
  palette: Record<string, [number, number, number]>;
}

/** Normalized word record used for robust case- and punctuation-insensitive cue matching. */
interface NormalizedWord {
  norm: string;
  start: number;
  end: number;
}

// Normalizes a spoken token for deterministic word and phrase cue matching.
export function normalizeCueToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .replace(/['’]/g, "");
}

// Converts a narration word array into normalized tokens preserving exact timestamps.
function prepareWords(words: readonly TimedWord[]): NormalizedWord[] {
  return words
    .map((w) => ({
      norm: normalizeCueToken(w.word || w.punctuated_word || ""),
      start: w.start,
      end: w.end,
    }))
    .filter((w) => w.norm.length > 0);
}

// Finds the Nth (1-indexed) occurrence of a single word in normalized word timings.
function findWordTiming(words: readonly NormalizedWord[], word: string, occurrence: number): NormalizedWord {
  const target = normalizeCueToken(word);
  if (!target) {
    throw new Error(`Invalid empty word cue "${word}".`);
  }
  let seen = 0;
  for (const w of words) {
    if (w.norm === target) {
      seen += 1;
      if (seen === occurrence) return w;
    }
  }
  throw new Error(
    `Word cue "${word}" (occurrence ${occurrence}) not found in word timings (matched ${seen} time(s)).`,
  );
}

// Finds the Nth (1-indexed) contiguous occurrence of a multi-word phrase in word timings.
function findPhraseTiming(
  words: readonly NormalizedWord[],
  phrase: string,
  occurrence: number,
): { start: number; end: number } {
  const tokens = phrase
    .split(/\s+/)
    .map(normalizeCueToken)
    .filter(Boolean);
  if (tokens.length === 0) {
    throw new Error(`Invalid empty phrase cue "${phrase}".`);
  }
  let seen = 0;
  for (let i = 0; i <= words.length - tokens.length; i++) {
    let matched = true;
    for (let j = 0; j < tokens.length; j++) {
      if (words[i + j].norm !== tokens[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      seen += 1;
      if (seen === occurrence) {
        return { start: words[i].start, end: words[i + tokens.length - 1].end };
      }
    }
  }
  throw new Error(
    `Phrase cue "${phrase}" (occurrence ${occurrence}) not found in word timings (matched ${seen} time(s)).`,
  );
}

// Describes a cue reference in plain words for resolution errors.
function describeCue(cue: CueRef): string {
  switch (cue.kind) {
    case "time":
      return `time ${cue.sec}s`;
    case "beat":
      return `beat ${cue.beat}`;
    case "word":
      return `word "${cue.word}"`;
    case "phrase":
      return `phrase "${cue.phrase}"`;
    case "shotStart":
    case "shotEnd":
    case "afterShot":
      return `${cue.kind} "${cue.shotId}"`;
  }
}

// Resolves a single CueRef into seconds, consulting already-resolved shot boundaries when needed.
function resolveCueSeconds(
  cue: CueRef,
  words: readonly NormalizedWord[],
  bpm: number,
  shotStarts: Map<string, number>,
  shotEnds: Map<string, number>,
): number | null {
  switch (cue.kind) {
    case "time":
      return cue.sec;
    case "beat":
      return (cue.beat * 60) / bpm + cue.offsetSec;
    case "word": {
      const hit = findWordTiming(words, cue.word, cue.occurrence);
      const base = cue.anchor === "end" ? hit.end : hit.start;
      return Math.max(0, base + cue.offsetSec);
    }
    case "phrase": {
      const hit = findPhraseTiming(words, cue.phrase, cue.occurrence);
      const base = cue.anchor === "end" ? hit.end : hit.start;
      return Math.max(0, base + cue.offsetSec);
    }
    case "shotStart": {
      const start = shotStarts.get(cue.shotId);
      return start === undefined ? null : Math.max(0, start + cue.offsetSec);
    }
    case "shotEnd":
    case "afterShot": {
      const end = shotEnds.get(cue.shotId);
      return end === undefined ? null : Math.max(0, end + cue.offsetSec);
    }
  }
}

// Computes exact cumulative timeline duration from narration words and explicit shot boundaries.
function computeTimelineEndSec(
  manifest: CinemaManifest,
  words: readonly NormalizedWord[],
  explicitEndCandidates: readonly number[],
): number {
  const lastWordEnd = words.length > 0 ? Math.max(...words.map((w) => w.end)) : 0;
  const maxExplicit = explicitEndCandidates.length > 0 ? Math.max(...explicitEndCandidates) : 0;
  return Math.max(lastWordEnd + manifest.tailPadSec, maxExplicit);
}

/** Describes an unresolved explicit shot `endCue` (pointing to a missing shot or forming a cycle). */
export interface UnresolvedEndCue {
  shotId: string;
  cue: CueRef;
  key: string;
  message: string;
}

/**
 * Finds explicit shot `endCue` references that cannot resolve because they point to a missing or circular shot id.
 * Runs purely on manifest shot references without needing word timings so write paths can refuse newly broken end cues.
 */
export function unresolvedShotEndCues(manifest: CinemaManifest): UnresolvedEndCue[] {
  const shotStarts = new Set<string>();
  const shotEnds = new Set<string>();
  const resolved = (cue: CueRef): boolean => {
    switch (cue.kind) {
      case "time":
      case "beat":
      case "word":
      case "phrase":
        return true;
      case "shotStart":
        return shotStarts.has(cue.shotId);
      case "shotEnd":
      case "afterShot":
        return shotEnds.has(cue.shotId);
    }
  };
  const maxPasses = manifest.shots.length * 3 + 4;
  for (let pass = 0; pass < maxPasses; pass++) {
    let progressed = false;
    for (let i = 0; i < manifest.shots.length; i++) {
      const shot = manifest.shots[i];
      if (!shotStarts.has(shot.id) && resolved(shot.startCue)) {
        shotStarts.add(shot.id);
        progressed = true;
      }
      if (!shotEnds.has(shot.id) && shot.endCue && resolved(shot.endCue)) {
        shotEnds.add(shot.id);
        progressed = true;
      }
      if (!shotEnds.has(shot.id) && !shot.endCue && i + 1 < manifest.shots.length) {
        if (shotStarts.has(manifest.shots[i + 1].id)) {
          shotEnds.add(shot.id);
          progressed = true;
        }
      }
    }
    if (!progressed) break;
  }
  const problems: UnresolvedEndCue[] = [];
  for (const shot of manifest.shots) {
    if (shot.endCue && !shotEnds.has(shot.id)) {
      const cueText = describeCue(shot.endCue);
      problems.push({
        shotId: shot.id,
        cue: shot.endCue,
        key: `cinema-end-cue:${shot.id}:${cueText}`,
        message: `Could not resolve endCue (${cueText}) for shot "${shot.id}" (missing or circular shot reference).`,
      });
    }
  }
  return problems;
}

/** Returns refusal messages for unresolved shot `endCue`s introduced by `next` relative to `previous` (all when `previous` is null). */
export function newUnresolvedShotEndCues(next: CinemaManifest, previous: CinemaManifest | null): string[] {
  const problems = unresolvedShotEndCues(next);
  if (problems.length === 0) return [];
  if (!previous) return [...new Set(problems.map((p) => p.message))];
  const existing = new Map<string, number>();
  for (const p of unresolvedShotEndCues(previous)) existing.set(p.key, (existing.get(p.key) ?? 0) + 1);
  const introduced: string[] = [];
  for (const p of problems) {
    const left = existing.get(p.key) ?? 0;
    if (left > 0) existing.set(p.key, left - 1);
    else introduced.push(p.message);
  }
  return [...new Set(introduced)];
}

// Resolves a validated CinemaManifest and word timings into exact half-open frame intervals and cue maps.
export function resolveCinemaTimeline(
  manifest: CinemaManifest,
  wordsInput: readonly TimedWord[],
  options?: { onNotice?: (notice: string) => void; strictEndCues?: boolean },
): ResolvedCinemaTimeline {
  const fps = manifest.fps;
  const sampleRate = manifest.sampleRate;
  const bpm = manifest.score.bpm;
  const words = prepareWords(wordsInput);

  const shotStarts = new Map<string, number>();
  const shotEnds = new Map<string, number>();

  // Multi-pass resolution allows shots to reference earlier shots via afterShot/shotStart/shotEnd.
  const maxPasses = manifest.shots.length * 3 + 4;
  for (let pass = 0; pass < maxPasses; pass++) {
    let progressed = false;
    for (let i = 0; i < manifest.shots.length; i++) {
      const shot = manifest.shots[i];
      if (!shotStarts.has(shot.id)) {
        const startSec = resolveCueSeconds(shot.startCue, words, bpm, shotStarts, shotEnds);
        if (startSec !== null) {
          shotStarts.set(shot.id, startSec);
          progressed = true;
        }
      }
      if (!shotEnds.has(shot.id) && shot.endCue) {
        const endSec = resolveCueSeconds(shot.endCue, words, bpm, shotStarts, shotEnds);
        if (endSec !== null) {
          shotEnds.set(shot.id, endSec);
          progressed = true;
        }
      }
      // If a shot omits endCue and the following shot's start is known, tie them seamlessly.
      if (!shotEnds.has(shot.id) && !shot.endCue && i + 1 < manifest.shots.length) {
        const nextStart = shotStarts.get(manifest.shots[i + 1].id);
        if (nextStart !== null && nextStart !== undefined) {
          shotEnds.set(shot.id, nextStart);
          progressed = true;
        }
      }
    }
    if (!progressed) break;
  }

  for (const shot of manifest.shots) {
    if (!shotStarts.has(shot.id)) {
      throw new Error(`Could not resolve startCue (${describeCue(shot.startCue)}) for shot "${shot.id}" (missing or circular shot reference).`);
    }
    if (shot.endCue && !shotEnds.has(shot.id)) {
      const cueText = describeCue(shot.endCue);
      if (options?.strictEndCues) {
        throw new Error(`Could not resolve endCue (${cueText}) for shot "${shot.id}" (missing or circular shot reference).`);
      }
      const notice = `Shot "${shot.id}" has unresolved endCue (${cueText}); keeping the next shot's start as its end.`;
      if (options?.onNotice) options.onNotice(notice);
      else console.warn(notice);
    }
  }

  const lastShot = manifest.shots[manifest.shots.length - 1];
  const explicitEnds = [...shotEnds.values(), ...shotStarts.values()];
  const totalSecRaw = computeTimelineEndSec(manifest, words, explicitEnds);

  if (!shotEnds.has(lastShot.id)) {
    shotEnds.set(lastShot.id, totalSecRaw);
  }

  const finalSec = Math.max(totalSecRaw, shotEnds.get(lastShot.id)!);
  const frameCount = Math.max(1, Math.ceil(finalSec * fps));
  const durationSec = frameCount / fps;
  const totalSamples = Math.round(durationSec * sampleRate);

  // Convert cumulative shot starts to exact integer frames once, guaranteeing half-open tiling [start, end).
  const startFrames: number[] = manifest.shots.map((shot, i) => {
    if (i === 0) return 0;
    const rawStart = shotStarts.get(shot.id)!;
    return Math.round(rawStart * fps);
  });

  const shots: ResolvedShot[] = manifest.shots.map((shot, i) => {
    const startFrame = startFrames[i];
    const endFrame = i + 1 < manifest.shots.length ? startFrames[i + 1] : frameCount;
    if (endFrame <= startFrame) {
      throw new Error(
        `Shot "${shot.id}" has non-positive frame span [${startFrame}, ${endFrame}) (start=${shotStarts.get(shot.id)?.toFixed(3)}s, next=${
          i + 1 < manifest.shots.length ? shotStarts.get(manifest.shots[i + 1].id)?.toFixed(3) : durationSec.toFixed(3)
        }s).`,
      );
    }
    const startSec = startFrame / fps;
    const endSec = endFrame / fps;
    return {
      index: i,
      id: shot.id,
      manifest: shot,
      startSec,
      endSec,
      durationSec: endSec - startSec,
      startFrame,
      endFrame,
      frameCount: endFrame - startFrame,
      startSample: Math.round(startSec * sampleRate),
      endSample: Math.round(endSec * sampleRate),
    };
  });

  // Update shotStarts/shotEnds maps to the exact quantized frame clock so contacts/SFX stay frame-locked.
  const exactStarts = new Map<string, number>(shots.map((s) => [s.id, s.startSec]));
  const exactEnds = new Map<string, number>(shots.map((s) => [s.id, s.endSec]));

  const edits: ResolvedEdit[] = [];
  for (let i = 1; i < shots.length; i++) {
    edits.push({
      index: i - 1,
      frame: shots[i].startFrame,
      timeSec: shots[i].startSec,
      fromShotId: shots[i - 1].id,
      toShotId: shots[i].id,
      flashOnCut: shots[i].manifest.flashOnCut,
    });
  }

  const cameraMoves: ResolvedCameraMove[] = shots.flatMap((shot) =>
    shot.manifest.camera.map((move, index) => {
      const startSec = move.startCue ? resolveCueSeconds(move.startCue, words, bpm, exactStarts, exactEnds) : shot.startSec;
      const endSec = move.endCue ? resolveCueSeconds(move.endCue, words, bpm, exactStarts, exactEnds) : shot.endSec;
      if (startSec === null || endSec === null) {
        throw new Error(`Could not resolve camera move ${index + 1} of shot "${shot.id}".`);
      }
      return resolveCameraMove({
        move,
        shotId: shot.id,
        index,
        startSec,
        endSec,
        shotStartFrame: shot.startFrame,
        shotEndFrame: shot.endFrame,
        fps,
        refWidth: manifest.width,
      });
    }),
  );

  const contacts: ResolvedContact[] = manifest.contacts.map((c: CinemaContactCue) => {
    const timeSec = resolveCueSeconds(c.cue, words, bpm, exactStarts, exactEnds);
    if (timeSec === null) {
      throw new Error(`Could not resolve contact cue "${c.id}".`);
    }
    const frame = Math.min(frameCount - 1, Math.max(0, Math.round(timeSec * fps)));
    return {
      id: c.id,
      shotId: c.shotId,
      description: c.description,
      timeSec,
      frame,
      sample: Math.round(timeSec * sampleRate),
      sourceCue: c.cue,
    };
  });

  const audioCues: ResolvedAudioCue[] = manifest.audioCues.map((a: CinemaAudioCue) => {
    const timeSec = resolveCueSeconds(a.cue, words, bpm, exactStarts, exactEnds);
    if (timeSec === null) {
      throw new Error(`Could not resolve audio cue "${a.id}".`);
    }
    const frame = Math.min(frameCount - 1, Math.max(0, Math.round(timeSec * fps)));
    return {
      id: a.id,
      kind: a.kind,
      role: a.role,
      timeSec,
      frame,
      sample: Math.round(timeSec * sampleRate),
      gain: a.gain,
      pan: a.pan,
      sourceCue: a.cue,
    };
  });

  const rawCaptions = manifest.captions.map((cap: CinemaCaptionPhrase) => {
    const startSec = resolveCueSeconds(cap.startCue, words, bpm, exactStarts, exactEnds);
    const endSec = resolveCueSeconds(cap.endCue, words, bpm, exactStarts, exactEnds);
    if (startSec === null || endSec === null) {
      throw new Error(`Could not resolve caption cue "${cap.id}".`);
    }
    if (endSec < startSec) {
      throw new Error(`Caption "${cap.id}" ends (${endSec.toFixed(3)}s) before it starts (${startSec.toFixed(3)}s).`);
    }
    return { cap, startSec, rawEndSec: endSec };
  });

  rawCaptions.sort((a, b) => a.startSec - b.startSec);

  const captions: ResolvedCaption[] = rawCaptions.map((item, idx) => {
    const nextStart = idx + 1 < rawCaptions.length ? rawCaptions[idx + 1].startSec : durationSec;
    const extendedEnd = Math.min(nextStart, item.rawEndSec + item.cap.extendTailSec);
    const startFrame = Math.min(frameCount - 1, Math.max(0, Math.round(item.startSec * fps)));
    const endFrame = Math.min(frameCount, Math.max(startFrame + 1, Math.round(extendedEnd * fps)));
    return {
      id: item.cap.id,
      text: item.cap.text,
      startSec: startFrame / fps,
      endSec: endFrame / fps,
      startFrame,
      endFrame,
      sourceStartCue: item.cap.startCue,
      sourceEndCue: item.cap.endCue,
    };
  });

  return {
    manifest,
    fps,
    sampleRate,
    frameCount,
    durationSec,
    totalSamples,
    shots,
    edits,
    cameraMoves,
    contacts,
    audioCues,
    captions,
  };
}

// Finds the unique shot owning a frame index under strictly half-open [startFrame, endFrame) intervals.
export function shotAtFrame(timeline: ResolvedCinemaTimeline, frame: number): ResolvedShot {
  if (!Number.isInteger(frame) || frame < 0 || frame >= timeline.frameCount) {
    throw new RangeError(`Frame ${frame} is out of bounds for timeline [0, ${timeline.frameCount}).`);
  }
  for (const shot of timeline.shots) {
    if (frame >= shot.startFrame && frame < shot.endFrame) {
      return shot;
    }
  }
  throw new Error(`Timeline gap detected at frame ${frame}.`);
}

// Computes the deterministic evaluation context for any single frame, identical in sequential or random access.
export function resolveFrameContext(timeline: ResolvedCinemaTimeline, frame: number): FrameContext {
  const shot = shotAtFrame(timeline, frame);
  const timeSec = frame / timeline.fps;
  const shotLocalFrame = frame - shot.startFrame;
  const shotLocalSec = shotLocalFrame / timeline.fps;
  const shotProgress = shot.frameCount > 1 ? shotLocalFrame / (shot.frameCount - 1) : 0;

  const contactsById: Record<string, ResolvedContact> = {};
  for (const contact of timeline.contacts) {
    contactsById[contact.id] = contact;
  }

  let activeCaption: ResolvedCaption | null = null;
  for (const cap of timeline.captions) {
    if (frame >= cap.startFrame && frame < cap.endFrame) {
      activeCaption = cap;
      break;
    }
  }

  // Warm optical cut flash lasts ~57 ms on shots that declare flashOnCut.
  const cutFlash = shot.manifest.flashOnCut && shotLocalSec >= 0 && shotLocalSec < 0.057 ? 0.18 : 0;

  const palette: Record<string, [number, number, number]> = {};
  for (const [key, spec] of Object.entries(timeline.manifest.palette)) {
    palette[key] = colorSpecToRgb(spec);
  }

  return {
    frame,
    timeSec,
    fps: timeline.fps,
    shot,
    shotLocalFrame,
    shotLocalSec,
    shotProgress,
    contactsById,
    activeCaption,
    cutFlash,
    camera: cameraStateAtFrame(timeline.cameraMoves, shot.id, frame),
    palette,
  };
}

// Shifts the first occurrence of a spoken word in word timings by deltaSec for retiming tests.
export function shiftWordTimings(words: readonly TimedWord[], targetWord: string, deltaSec: number): TimedWord[] {
  const normTarget = normalizeCueToken(targetWord);
  const hitIndex = words.findIndex((w) => normalizeCueToken(w.word || w.punctuated_word || "") === normTarget);

  if (hitIndex < 0) {
    throw new Error(`shiftWordTimings: word "${targetWord}" not found.`);
  }

  return words.map((w, idx) => {
    if (idx !== hitIndex) return { ...w };
    return {
      ...w,
      start: Number(Math.max(0, w.start + deltaSec).toFixed(4)),
      end: Number(Math.max(0, w.end + deltaSec).toFixed(4)),
    };
  });
}
