/**
 * File Description: Pure Cinema sound design planner: picks the film's library music (author choice or default scorer) and lays layered effect events on every visual event (cuts, camera moves, contacts and the hook).
 * Inputs and outputs: ResolvedCinemaTimeline plus the cache-verified audio library items -> CinemaMusicDecision and CinemaEffectEvent[] (no I/O).
 * Used by: backend/cinema/craft/libraryAudio.ts, backend/cinema/craft/audioSynth.ts, backend/pipeline/cinema.ts and backend/cinema/soundDesign.test.ts.
 */

import { createHash } from "node:crypto";
import type { AudioItem } from "../audioLibrary/schema";
import { pickMusic, rankMusic, type MusicCandidate } from "../musicSelector";
import type { ResolvedCinemaTimeline } from "./cues";
import type { CinemaManifest, CinemaMusic } from "./schema";

/** Longest library effect the planner lays (matches the canvas default scorer), in source seconds. */
export const CINEMA_EFFECT_MAX_SOURCE_SEC = 4;
/** Longest stretch of a library effect that plays; longer sweeps are trimmed with a short fade. */
export const CINEMA_EFFECT_PLAY_MAX_SEC = 1.4;
/** Furthest a peak-aligned effect may start before its visual event. */
export const CINEMA_EFFECT_MAX_PREROLL_SEC = 0.6;
/** Visual events closer than this merge into one layered effect event. */
export const CINEMA_EFFECT_MERGE_SEC = 0.08;
/** The hook window: the first visual event inside it carries the hook layers. */
export const CINEMA_HOOK_WINDOW_SEC = 3;
/** Headroom a library music track keeps past the film's end so a short MP3 decode still covers it. */
export const CINEMA_MUSIC_TAIL_HEADROOM_SEC = 0.75;

/**
 * Target short-term level of each effect event, in dB relative to the narration's speech RMS. Effects sit under the
 * voice but stay clearly audible (the 2026-12-24 audit measured effects 29 dB under the voice, which nobody hears).
 */
export const CINEMA_EFFECT_TARGET_DB: Readonly<Record<CinemaEffectKind, number>> = {
  cut: -8,
  push: -10,
  pull: -10,
  pan: -10,
  contact: -9,
  authored: -9,
  hook: -6,
};

/** Library roles each visual event looks for, most specific first. */
const LIBRARY_ROLES: Readonly<Record<Exclude<CinemaEffectKind, "authored">, readonly string[]>> = {
  cut: ["transition"],
  push: ["camera-push", "transition"],
  pull: ["camera-pull", "transition"],
  pan: ["camera-pan", "transition"],
  contact: ["card-enter", "element-enter"],
  hook: ["impact"],
};

/** When visual events merge, the event is named after the strongest one: a cut, then a camera move, then a contact. */
const KIND_PRIORITY: readonly CinemaEffectKind[] = ["cut", "push", "pull", "pan", "contact", "authored", "hook"];

/** Visual event kinds that carry an effect event. */
export type CinemaEffectKind = "cut" | "push" | "pull" | "pan" | "contact" | "authored" | "hook";

/** Synth effect voices the soundtrack renderer can lay as a layer. */
export type CinemaSynthLayerKind = "swish" | "sub" | "clack" | "bell" | "arpeggio" | "paperFeed" | "latchChime";

/** One sound layer inside an effect event; gainDb is relative to the event's other layers. */
export type CinemaEffectLayer =
  | { source: "library"; item: string; align: "peak" | "onset"; gainDb: number; pan: number }
  | { source: "synth"; kind: CinemaSynthLayerKind; gainDb: number; pan: number; durationSec?: number; direction?: 1 | -1; midi?: number }
  | { source: "authored"; cueId: string; gainDb: number };

/** One layered effect event tied to a visual event, normalized as a whole to its target level. */
export interface CinemaEffectEvent {
  id: string;
  kind: CinemaEffectKind;
  /** The visual event ids (edit, camera move, contact or authored cue) this effect serves. */
  visualIds: string[];
  timeSec: number;
  frame: number;
  /** Target short-term level relative to the narration speech RMS, in dB. */
  targetDb: number;
  hook: boolean;
  layers: CinemaEffectLayer[];
}

/** The film's resolved music: a library track with its identity, or the synth score and why. */
export type CinemaMusicDecision =
  | { source: "library"; choice: Extract<CinemaMusic, { source: "library" }>; item: AudioItem }
  | { source: "synth"; reason: string };

// Derives a stable 32-bit seed from JSON-serializable parts.
function seedOf(parts: unknown[]): number {
  return createHash("sha256").update(JSON.stringify(parts)).digest().readUInt32BE(0);
}

// Returns the delivery role a Cinema manifest plays: a portrait manifest is a reel, a landscape one is long.
export function cinemaFormatOf(manifest: CinemaManifest): "reel" | "long" {
  return manifest.height > manifest.width ? "reel" : "long";
}

// Returns true when a library item is free to use with no credit line.
function creditFree(item: AudioItem): boolean {
  return item.licence.attribution === null;
}

// Resolves the film's music: the manifest's own choice when present, else the default scorer's cached library pick, else the synth score.
export function resolveCinemaMusic(params: {
  manifest: CinemaManifest;
  durationSec: number;
  meanShotSec: number | null;
  library: readonly AudioItem[];
  isCached: (item: AudioItem) => boolean;
}): CinemaMusicDecision {
  const { manifest, durationSec, library, isCached } = params;
  const declared = manifest.music;
  if (declared?.source === "synth") return { source: "synth", reason: "manifest chose the synth score" };
  if (declared?.source === "library") {
    const item = library.find((candidate) => candidate.id === declared.track);
    if (!item) throw new Error(`Cinema music track "${declared.track}" is not in the audio library manifest.`);
    if (item.kind !== "music") throw new Error(`Cinema music track "${declared.track}" is a ${item.kind} item, not music.`);
    const needed = declared.offsetSec + durationSec;
    if (item.durationSec < needed) {
      throw new Error(
        `Cinema music track "${declared.track}" lasts ${item.durationSec.toFixed(2)}s but the film needs ${needed.toFixed(2)}s from offset ${declared.offsetSec}s; library music is never looped.`,
      );
    }
    if (!isCached(item)) {
      throw new Error(`Cinema music track "${declared.track}" is not verified in the audio cache. Run "aideos audio fetch ${declared.track}".`);
    }
    return { source: "library", choice: declared, item };
  }

  const role = cinemaFormatOf(manifest) === "reel" ? "reel" : "explain";
  const pool: MusicCandidate[] = library
    .filter((item) => item.kind === "music" && creditFree(item) && item.roles.includes(role))
    .filter((item) => item.durationSec >= durationSec + CINEMA_MUSIC_TAIL_HEADROOM_SEC)
    .filter((item) => isCached(item))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((item) => ({ item, window: { startSec: 0, endSec: durationSec } }));
  if (pool.length === 0) {
    return {
      source: "synth",
      reason: `no cached, credit-free "${role}" library track covers ${durationSec.toFixed(2)}s; run "aideos audio fetch" to use library music`,
    };
  }
  const ranked = rankMusic({ role, meanShotSec: params.meanShotSec }, pool);
  const item = pickMusic(ranked, seedOf([manifest.id, role])).item;
  return { source: "library", choice: { source: "library", track: item.id, offsetSec: 0, gainDb: 0, chosenBy: "default-scorer" }, item };
}

// Picks one library effect for a visual event by role, deterministically per film and event.
function pickEffect(roles: readonly string[], effects: readonly AudioItem[], seed: number): AudioItem | null {
  for (const role of roles) {
    const pool = effects.filter((item) => item.roles.includes(role));
    if (pool.length > 0) return pool[seed % pool.length];
  }
  return null;
}

/** A visual event before effect layers are attached. */
interface VisualEvent {
  id: string;
  kind: Exclude<CinemaEffectKind, "authored" | "hook">;
  timeSec: number;
  frame: number;
  pan: number;
  direction: 1 | -1;
  flash: boolean;
  durationSec: number;
}

// Lists the film's visual events: every cut, every camera move start and every contact.
function visualEvents(timeline: ResolvedCinemaTimeline): VisualEvent[] {
  const events: VisualEvent[] = [];
  for (const edit of timeline.edits) {
    events.push({
      id: `edit-${edit.index + 1}`,
      kind: "cut",
      timeSec: edit.timeSec,
      frame: edit.frame,
      pan: edit.index % 2 === 0 ? 0.2 : -0.2,
      direction: edit.index % 2 === 0 ? 1 : -1,
      flash: edit.flashOnCut,
      durationSec: edit.index % 2 === 0 ? 0.27 : 0.36,
    });
  }
  for (const move of timeline.cameraMoves) {
    const pan = move.move !== "pan" ? 0 : move.direction === "left" ? -0.35 : move.direction === "right" ? 0.35 : 0;
    events.push({
      id: move.id,
      kind: move.move,
      timeSec: move.startSec,
      frame: move.startFrame,
      pan,
      direction: move.move === "pull" || move.direction === "left" || move.direction === "down" ? -1 : 1,
      flash: false,
      durationSec: Math.min(0.5, move.endSec - move.startSec),
    });
  }
  for (const contact of timeline.contacts) {
    events.push({ id: contact.id, kind: "contact", timeSec: contact.timeSec, frame: contact.frame, pan: 0, direction: 1, flash: false, durationSec: 0.3 });
  }
  return events.sort((a, b) => a.timeSec - b.timeSec || a.id.localeCompare(b.id));
}

// Builds the layers an automatic visual event gets: a library effect plus a synth body, so no transition plays a single thin sound.
function autoLayers(event: VisualEvent, timeline: ResolvedCinemaTimeline, effects: readonly AudioItem[]): CinemaEffectLayer[] {
  const layers: CinemaEffectLayer[] = [];
  const seed = seedOf([timeline.manifest.id, event.id]);
  const library = pickEffect(LIBRARY_ROLES[event.kind], effects, seed);
  if (library) {
    const align = event.kind === "cut" || event.kind === "pan" ? "peak" : "onset";
    layers.push({ source: "library", item: library.id, align, gainDb: 0, pan: event.pan });
  }
  if (event.kind === "cut") {
    if (timeline.manifest.score.autoCutSwish || !library) {
      layers.push({ source: "synth", kind: "swish", gainDb: library ? -4 : 0, pan: 0, durationSec: event.durationSec, direction: event.direction });
    }
    if (event.flash) {
      const impact = pickEffect(LIBRARY_ROLES.hook, effects, seed);
      layers.push(impact ? { source: "library", item: impact.id, align: "onset", gainDb: -6, pan: 0 } : { source: "synth", kind: "sub", gainDb: -6, pan: 0 });
    }
  } else if (event.kind === "contact") {
    if (!library) layers.push({ source: "synth", kind: "clack", gainDb: 0, pan: 0 });
  } else {
    layers.push({ source: "synth", kind: "swish", gainDb: library ? -6 : 0, pan: event.pan, durationSec: event.durationSec, direction: event.direction });
  }
  return layers;
}

// Plans every layered effect event: automatic layers on cuts, camera moves and contacts, authored cues as layers on the event they land on, and the hook on the first event.
export function planCinemaEffects(timeline: ResolvedCinemaTimeline, libraryEffects: readonly AudioItem[]): CinemaEffectEvent[] {
  const effects = libraryEffects
    .filter((item) => item.kind === "sfx" && creditFree(item) && item.durationSec <= CINEMA_EFFECT_MAX_SOURCE_SEC)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const auto = timeline.manifest.effects.auto;
  const events: CinemaEffectEvent[] = [];

  if (auto) {
    for (const visual of visualEvents(timeline)) {
      const layers = autoLayers(visual, timeline, effects);
      const last = events[events.length - 1];
      if (last && visual.timeSec - last.timeSec <= CINEMA_EFFECT_MERGE_SEC) {
        last.visualIds.push(visual.id);
        // A merged event never stacks the same library clip twice.
        const used = new Set(last.layers.flatMap((layer) => (layer.source === "library" ? [layer.item] : [])));
        last.layers.push(...layers.filter((layer) => layer.source !== "library" || !used.has(layer.item)));
        last.targetDb = Math.max(last.targetDb, CINEMA_EFFECT_TARGET_DB[visual.kind]);
        if (KIND_PRIORITY.indexOf(visual.kind) < KIND_PRIORITY.indexOf(last.kind)) last.kind = visual.kind;
        continue;
      }
      events.push({
        id: `fx-${visual.id}`,
        kind: visual.kind,
        visualIds: [visual.id],
        timeSec: visual.timeSec,
        frame: visual.frame,
        targetDb: CINEMA_EFFECT_TARGET_DB[visual.kind],
        hook: false,
        layers,
      });
    }
  }

  // Authored cues ride on the event they land on, keeping their gain as a relative layer weight.
  for (const cue of timeline.audioCues) {
    if (cue.gain <= 0) continue;
    const gainDb = 20 * Math.log10(cue.gain);
    const host = events.find((event) => Math.abs(event.timeSec - cue.timeSec) <= CINEMA_EFFECT_MERGE_SEC);
    if (host) {
      host.layers.push({ source: "authored", cueId: cue.id, gainDb });
      host.visualIds.push(cue.id);
      continue;
    }
    events.push({
      id: `fx-${cue.id}`,
      kind: "authored",
      visualIds: [cue.id],
      timeSec: cue.timeSec,
      frame: cue.frame,
      targetDb: CINEMA_EFFECT_TARGET_DB.authored + gainDb,
      hook: false,
      layers: [{ source: "authored", cueId: cue.id, gainDb: 0 }],
    });
  }
  events.sort((a, b) => a.timeSec - b.timeSec || a.id.localeCompare(b.id));

  if (auto) {
    const seed = seedOf([timeline.manifest.id, "hook"]);
    const impact = pickEffect(LIBRARY_ROLES.hook, effects, seed);
    const hookLayers: CinemaEffectLayer[] = [
      ...(impact ? [{ source: "library" as const, item: impact.id, align: "onset" as const, gainDb: 0, pan: 0 }] : []),
      { source: "synth", kind: "sub", gainDb: impact ? -6 : 0, pan: 0 },
    ];
    const first = events.find((event) => event.timeSec <= CINEMA_HOOK_WINDOW_SEC);
    if (first) {
      first.hook = true;
      first.layers.push(...hookLayers);
      first.targetDb = Math.max(first.targetDb, CINEMA_EFFECT_TARGET_DB.hook);
    } else {
      events.unshift({ id: "fx-hook", kind: "hook", visualIds: ["hook"], timeSec: 0, frame: 0, targetDb: CINEMA_EFFECT_TARGET_DB.hook, hook: true, layers: hookLayers });
    }
  }
  return events;
}

// Returns the library item ids an effect plan needs decoded.
export function libraryItemsInPlan(events: readonly CinemaEffectEvent[]): string[] {
  const ids = new Set<string>();
  for (const event of events) {
    for (const layer of event.layers) if (layer.source === "library") ids.add(layer.item);
  }
  return [...ids].sort();
}
