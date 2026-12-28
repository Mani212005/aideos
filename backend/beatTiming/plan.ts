/**
 * File Description: Decides, with plain numbers only, how a film's picture meets the beat of its music. The voice never moves: a cut may move only inside the silence it already sits in, and only a little. First the music starts a fraction of a beat earlier or later, so that as many of those silences as possible hold a beat; then each cut (and each picture change that falls in a silence) moves to its beat.
 * Inputs and outputs: cut and event frames, spoken spans and the beat of each music section -> music shifts and picture moves; the moves -> a frame map that leaves everything outside those silences where it was.
 * Used by: backend/beatTiming/apply.ts.
 */

import type { BeatTiming } from "../../src/dl/schema";

/** Farthest a cut may move to reach a beat, in seconds. */
const MAX_MOVE_SEC = 0.25;
/** Farthest from a beat a cut may sit and still be on it: below this nobody notices that picture and sound differ (ITU-R BT.1359). */
export const ON_BEAT_SEC = 0.045;
/** Frames a cut keeps clear of the end of the last spoken word. */
const AFTER_WORD_FRAMES = 1;
/** Shortest shot a move may leave behind, in seconds (the film schema's own floor). */
const MIN_SHOT_SEC = 0.5;
/** A picture change this close behind another belongs to it and is not aimed at a beat of its own. */
const SAME_CHANGE_FRAMES = 8;
/** How much a picture change inside a shot, or the start of the end card, counts beside a cut when the music is placed. */
const CHANGE_WEIGHT = 0.25;
/** What a full-length move costs beside the one point a cut on the beat earns, so the smaller move wins between equals. */
const MOVE_COST = 0.3;
/** What sitting at the edge of "on the beat" costs, so the closer landing wins. */
const MISS_COST = 0.3;

/** A stretch of frames. */
export interface Span { from: number; to: number }

/** The music that plays over a stretch of the film. `beatFrame` is where one of its beats falls now (fractions allowed). */
export interface MusicSpan extends Span {
  beatFrame: number;
  framesPerBeat: number;
  /** The parts of it in which the beat can be heard. */
  heard: Span[];
  /** Frames the track may start later (positive: every beat comes earlier) or earlier (negative) without running out. */
  shift: { min: number; max: number };
}

export interface BeatPlanInput {
  fps: number;
  /** First frame of every shot after the first. */
  cuts: number[];
  /** Frame the story ends and the end card begins. It cannot move, but the music can be placed so a beat falls on it. */
  end: number;
  /** Frames where something in the picture starts or a camera move arrives. */
  changes: number[];
  /** Spoken words. */
  speech: Span[];
  music: MusicSpan[];
  /** Frames that must stay where they are (a move the design check refused). */
  keep?: ReadonlySet<number>;
}

/** Why a cut is not on a beat. */
export type OffBeatReason = NonNullable<BeatTiming["cuts"][number]["why"]>;

export interface PlannedMove { from: number; to: number }
export interface PlannedCut { frame: number; moved: number; reason?: OffBeatReason }
export interface BeatPlan {
  /** Frames each music span starts later in its track. */
  shifts: number[];
  cuts: PlannedCut[];
  /** Every move, in film order: cuts and picture changes. */
  moves: PlannedMove[];
}

/** Farthest a cut may move, in whole frames, never more than MAX_MOVE_SEC. */
export function maxMoveFrames(fps: number): number {
  return Math.floor(MAX_MOVE_SEC * fps);
}

// Returns the silence a frame sits in, or null when somebody is speaking across it. A cut on the first frame of a word belongs to the silence before it.
function silenceAround(frame: number, speech: Span[]): Span | null {
  let from = -Infinity, to = Infinity;
  for (const word of speech) {
    if (word.to <= frame + 1 && word.from < frame) from = Math.max(from, word.to);
    else if (word.from >= frame - 1) to = Math.min(to, word.from);
    else return null;
  }
  return { from, to };
}

// Returns the frames a picture change may move to without touching a word or going too far.
function room(frame: number, speech: Span[], maxMove: number): Span | null {
  const silence = silenceAround(frame, speech);
  if (!silence) return null;
  return {
    from: Math.max(frame - maxMove, Math.min(frame, silence.from + AFTER_WORD_FRAMES)),
    to: Math.min(frame + maxMove, Math.max(frame, silence.to)),
  };
}

// Returns the best frame of a stretch that is on a beat, and what choosing it costs; null when no beat is near enough. What is on a beat already stays where it is.
function beatWithin(span: Span, near: number, music: Pick<MusicSpan, "beatFrame" | "framesPerBeat">, fps: number): { at: number; cost: number } | null {
  let best: { at: number; cost: number } | null = null;
  const tolerance = ON_BEAT_SEC * fps, from = Math.ceil(span.from), to = Math.floor(span.to);
  const first = Math.floor((from - music.beatFrame) / music.framesPerBeat), last = Math.ceil((to - music.beatFrame) / music.framesPerBeat);
  for (let n = first; n <= last; n++) {
    const beat = music.beatFrame + n * music.framesPerBeat;
    const at = Math.abs(near - beat) <= tolerance && near >= from && near <= to ? near : Math.min(to, Math.max(from, Math.round(beat))), miss = Math.abs(at - beat);
    if (miss > tolerance) continue;
    const cost = (MOVE_COST * Math.abs(at - near)) / (MAX_MOVE_SEC * fps) + (MISS_COST * miss) / tolerance;
    if (best === null || cost < best.cost) best = { at, cost };
  }
  return best;
}

/** Whether a viewer can hear the beat of the music at a frame. */
export function beatHeard(music: Pick<MusicSpan, "heard">, frame: number): boolean {
  return music.heard.some((span) => frame >= span.from && frame <= span.to);
}

/** Plans the music shifts and picture moves of a film. */
export function planBeats(input: BeatPlanInput): BeatPlan {
  const maxMove = maxMoveFrames(input.fps), minShot = Math.round(MIN_SHOT_SEC * input.fps);
  const isCut = new Set(input.cuts);
  // Only the first of a run of changes is aimed; the ones right behind it, and anything beside a cut, ride along.
  const leaders = [...new Set(input.changes)].sort((a, b) => a - b).filter((frame, i, all) =>
    frame > 0 && frame < input.end && (i === 0 || frame - all[i - 1] >= SAME_CHANGE_FRAMES) && !input.cuts.some((cut) => Math.abs(cut - frame) < SAME_CHANGE_FRAMES));
  const marks = [
    ...input.cuts.map((frame) => ({ frame, weight: 1, span: room(frame, input.speech, maxMove) })),
    { frame: input.end, weight: CHANGE_WEIGHT, span: { from: input.end, to: input.end } },
    ...leaders.map((frame) => ({ frame, weight: CHANGE_WEIGHT, span: room(frame, input.speech, maxMove) })),
  ];

  const shifts = input.music.map((music, index) => {
    const lastSpan = index === input.music.length - 1;
    const heard = marks.filter((mark) => mark.span && mark.frame >= music.from && (mark.frame < music.to || lastSpan) && beatHeard(music, mark.frame));
    // Says how well the beats fall when the track starts this much later, and how many cuts reach one.
    const judge = (shift: number) => {
      let score = -Math.abs(shift) * 1e-4, cuts = 0;
      for (const mark of heard) {
        const beat = beatWithin(mark.span!, mark.frame, { ...music, beatFrame: music.beatFrame - shift }, input.fps);
        if (beat === null) continue;
        score += mark.weight * (1 - beat.cost);
        if (isCut.has(mark.frame)) cuts++;
      }
      return { shift, score, cuts };
    };
    // The music only moves when that puts another cut on a beat.
    const still = judge(0);
    let best = still;
    const reach = Math.ceil(music.framesPerBeat);
    for (let shift = Math.max(-reach, music.shift.min); shift <= Math.min(reach, music.shift.max); shift++) {
      const moved = judge(shift);
      if (moved.cuts > still.cuts && (best === still || moved.score > best.score)) best = moved;
    }
    return best.shift;
  });

  const accepted: PlannedMove[] = [];
  // Aims one picture change at its beat, keeping the film's order and a readable length for every shot.
  const aim = (frame: number): { to: number; reason?: OffBeatReason } => {
    if (input.keep?.has(frame)) return { to: frame, reason: "check" };
    const index = input.music.findIndex((music, i) => frame >= music.from && (frame < music.to || i === input.music.length - 1));
    if (index < 0 || !beatHeard(input.music[index], frame)) return { to: frame, reason: "no-beat" };
    const music = { ...input.music[index], beatFrame: input.music[index].beatFrame - shifts[index] };
    const free = room(frame, input.speech, maxMove);
    if (!free) return { to: frame, reason: "voice" };
    const clear = isCut.has(frame) ? minShot : 1;
    for (const other of [...accepted, ...input.cuts.filter((cut) => cut !== frame && !accepted.some((move) => move.from === cut)).map((cut) => ({ from: cut, to: cut })), { from: 0, to: 0 }, { from: input.end, to: input.end }]) {
      const gap = isCut.has(other.from) || other.from === 0 || other.from === input.end ? clear : 1;
      if (other.from < frame) free.from = Math.max(free.from, Math.min(frame, other.to + gap));
      else if (other.from > frame) free.to = Math.min(free.to, Math.max(frame, other.to - gap));
    }
    const beat = beatWithin(free, frame, music, input.fps);
    if (beat !== null) return { to: beat.at };
    const near = beatWithin({ from: frame - maxMove, to: frame + maxMove }, frame, music, input.fps);
    return { to: frame, reason: near === null ? "too-far" : "voice" };
  };

  const cuts = input.cuts.map((frame): PlannedCut => {
    const { to, reason } = aim(frame);
    accepted.push({ from: frame, to });
    return { frame, moved: to, ...(reason ? { reason } : {}) };
  });
  for (const frame of leaders) {
    const { to } = aim(frame);
    if (to !== frame) accepted.push({ from: frame, to });
  }
  return { shifts, cuts, moves: accepted.filter((move) => move.from !== move.to).sort((a, b) => a.from - b.from) };
}

/**
 * Turns moves into a map for every frame at which something happens. Between a move and the words around it the picture's
 * time stretches or shrinks evenly; outside those silences nothing changes. Returns null when two moments would swap places.
 */
export function mapFrames(frames: number[], moves: PlannedMove[], input: Pick<BeatPlanInput, "speech" | "end" | "fps">): Map<number, number> | null {
  const reach = 2 * maxMoveFrames(input.fps);
  // The points that hold the map: each move, and the still edges of the silence around it.
  const pins = new Map<number, number>([[0, 0], [input.end, input.end]]);
  for (const { from, to } of moves) {
    const silence = silenceAround(from, input.speech);
    if (!silence) return null;
    // A cut that sat on the first frame of a word leaves that word, and everything timed to it, where it was.
    const before = Math.max(0, Math.min(from - 1, Math.max(silence.from, Math.min(from, to) - reach)));
    const after = Math.min(input.end, Math.max(from + 1, Math.min(silence.to, Math.max(from, to) + reach)));
    if (!moves.some((other) => other.from >= before && other.from < from)) pins.set(before, before);
    if (!moves.some((other) => other.from > from && other.from <= after)) pins.set(after, after);
  }
  for (const { from, to } of moves) pins.set(from, to);
  const points = [...pins].sort((a, b) => a[0] - b[0]);
  if (points.some((point, i) => i > 0 && point[1] < points[i - 1][1])) return null;
  const mapped = new Map<number, number>();
  for (const frame of new Set(frames)) {
    const next = points.findIndex(([from]) => from >= frame);
    if (next <= 0) mapped.set(frame, next === 0 && points[0][0] === frame ? points[0][1] : frame);
    else {
      const [[a, toA], [b, toB]] = [points[next - 1], points[next]];
      mapped.set(frame, Math.round(toA + ((frame - a) * (toB - toA)) / (b - a)));
    }
  }
  return mapped;
}
