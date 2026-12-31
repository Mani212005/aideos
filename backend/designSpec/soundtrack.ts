/**
 * File Description: Resolves authored design spec soundtrack cues into format-specific film.soundtrack manifests.
 * Inputs and outputs: SpecSoundtrack, visual cues, Film and format -> resolved Soundtrack data.
 * Used by: backend/designSpec/compile.ts, backend/designSpec/build.ts, backend/reelCut/build.ts.
 */

import { getDefaultLibraryPath, loadAudioLibrary } from "../audioLibrary/library";
import { buildTimeline } from "../../src/dl/camera";
import { deliveryTimeline } from "../../src/dl/delivery";
import { FPS, type Cues } from "../sceneKit";
import { resolveCue } from "./cues";
import type { SpecSoundtrack } from "./spec";
import { keepEffectRules, soundtrackMixDefault, type Film, type Soundtrack, type SoundtrackSection, type SoundtrackSfx } from "../../src/dl/schema";
import { sha256File } from "../sha256";

export interface VisualEvent {
  frame: number;
  type: string;
}

// Collects all key visual event frames from a film to anchor sound effects.
export function getVisualEventFrames(film: Film): VisualEvent[] {
  const fps = film.fps ?? FPS;
  const events: VisualEvent[] = [];

  // The frames the film is really drawn at: a gap or a moved scene counts, so adding up the lengths is not enough.
  const timeline = buildTimeline(film, film.voiceover?.durationSec);
  timeline.forEach(({ shot, from, to }, index) => {
    events.push({ frame: from, type: "shot-boundary" });
    events.push({ frame: to, type: "shot-boundary" });

    const isChapterCut = index === 0 || shot.move === "cut" || (index > 0 && shot.ch !== film.shots[index - 1].ch);
    if (isChapterCut) {
      events.push({ frame: from, type: "chapter-cut" });
    }

    if (shot.blocks) {
      for (const block of shot.blocks) {
        if (block.c === "StatCounter") {
          events.push({ frame: from, type: "counter-start" });
          events.push({ frame: from + Math.round(0.9 * fps), type: "counter-end" });
        } else if (block.c === "TextReveal" || block.c === "Card" || block.c === "Body") {
          events.push({ frame: from, type: "text-card" });
        }
      }
    }
  });

  const storyFrames = Math.max(0, ...timeline.map((shot) => shot.to));
  if (film.production?.cta !== "off") events.push({ frame: storyFrames, type: "end-card" });

  if (film.scene) {
    for (const kf of film.scene.camera?.keyframes ?? []) events.push({ frame: kf.frame, type: "camera-pose" });
    for (const prop of film.scene.props) {
      for (const clip of prop.animation?.clips ?? []) events.push({ frame: clip.startFrame, type: "scene-clip" });
    }
  }
  for (const clip of film.videoClips ?? []) events.push({ frame: Math.round(clip.position * fps), type: "video-clip" });

  return events;
}

// Determines the closest on-screen event type for a sound effect at a given time.
export function detectVisualEvent(film: Film, timeSec: number, fps: number): string {
  const frame = Math.round(timeSec * fps);
  const events = getVisualEventFrames(film);
  const matching = events.filter((e) => Math.abs(e.frame - frame) <= 2);
  if (matching.length === 0) return "visual-event";

  const priorityOrder = ["end-card", "chapter-cut", "counter-end", "counter-start", "camera-pose", "contact", "video-clip", "scene-clip", "text-card", "shot-boundary"];
  for (const prio of priorityOrder) {
    if (matching.some((m) => m.type === prio)) return prio;
  }
  return matching[0].type;
}

// Returns the family name of a sound effect from its item id.
export function effectFamily(itemId: string): string {
  if (itemId.startsWith("whoosh") || itemId.startsWith("swoosh") || itemId.startsWith("sweep") || itemId === "arrow-whoosh") return "transition";
  // Recorded foley groups by the object heard, so the foley-only default stays within the design check's four families.
  if (itemId.startsWith("paper") || itemId.startsWith("page")) return "paper";
  if (itemId.endsWith("-lock")) return "latch";
  if (itemId.endsWith("-click") || itemId === "stapler") return "click";
  if (itemId.startsWith("zoom")) return "zoom";
  if (itemId.startsWith("tick") || itemId.startsWith("counter")) return "counter";
  if (itemId.startsWith("pop") || itemId.startsWith("card")) return "card";
  if (itemId.startsWith("ui") || itemId === "click" || itemId === "confirm") return "ui";
  if (itemId.startsWith("hit") || itemId.startsWith("reveal") || itemId.startsWith("riser")) return "impact";
  if (itemId.startsWith("glitch") || itemId === "error") return "error";
  if (itemId.startsWith("typing")) return "typing";
  return itemId.split("-")[0];
}

/** True when a design's last start is only the engine's own ending, which the Studio used to copy into design.json: the track's length less the section's, now or as the film had it before. */
function isEngineEnding(offsetSec: number, trackSec: number, lengths: number[], fadeSec: number, fps: number): boolean {
  return lengths.some((length) => [trackSec - length, trackSec - length - fadeSec / 2].some((ending) => Math.abs(offsetSec - Math.max(0, ending)) <= 2 / fps));
}

// Resolves authored cues in design.json into format-specific film.soundtrack data.
export function resolveSoundtrack(
  specSoundtrack: SpecSoundtrack,
  cues: Cues,
  film: Film,
  format: "long" | "reel" = "long",
): Soundtrack {
  const fps = film.fps ?? FPS;
  const delivery = deliveryTimeline(film, format);
  const storySec = delivery.storyFrames / fps;
  const totalSec = delivery.totalFrames / fps;
  const defaultCrossfadeSec = format === "reel" ? 1.5 : 3;

  const library = loadAudioLibrary();
  const libraryHash = sha256File(getDefaultLibraryPath());

  const sections: SoundtrackSection[] = specSoundtrack.sections.map((section, index) => {
    const item = library.items.find((candidate) => candidate.id === section.item);
    const from = Number((resolveCue(section.start, cues) / fps).toFixed(3));
    let to = Number((resolveCue(section.end, cues) / fps).toFixed(3));

    const isLastSection = index === specSoundtrack.sections.length - 1;
    const isEndCue = typeof section.end === "string" && section.end.trim() === "end";
    if (isLastSection || isEndCue || Math.abs(to - storySec) < 0.05) {
      to = Number(totalSec.toFixed(3));
    }

    let offsetSec = 0;
    if (section.offsetSec !== undefined) {
      offsetSec = section.offsetSec;
    } else if (isLastSection || section.role === "outro") {
      const sectionLength = to - from;
      const trackLength = item ? item.durationSec : 0;
      offsetSec = trackLength >= sectionLength ? Number((trackLength - sectionLength).toFixed(3)) : 0;
    }

    const before = film.soundtrack?.sections.at(-1);
    const lengths = [to - from, ...(before && before.item === section.item && !before.startChosen ? [before.to - before.from] : [])];
    const startChosen = isLastSection && section.offsetSec !== undefined && !isEngineEnding(section.offsetSec, item?.durationSec ?? 0, lengths, defaultCrossfadeSec, fps);

    return {
      role: section.role,
      item: section.item,
      sha256: item?.sha256,
      from,
      to,
      offsetSec,
      ...(startChosen ? { startChosen } : {}),
      crossfadeSec: defaultCrossfadeSec,
      volume: section.volume ?? 1,
      duckUnderVoiceover: true,
    };
  });

  const sfx: SoundtrackSfx[] = specSoundtrack.sfx.map((effect) => {
    const item = library.items.find((candidate) => candidate.id === effect.item);
    const timeSec = Number((resolveCue(effect.at, cues) / fps).toFixed(3));
    const event = effect.event ?? detectVisualEvent(film, timeSec, fps);
    const gainDb = effect.gainDb ?? 0;

    return {
      item: effect.item,
      sha256: item?.sha256,
      timeSec,
      gainDb,
      event,
      volume: effect.volume ?? 1,
    };
  });

  const credits: string[] = [];
  const seenItems = new Set<string>();
  for (const entry of [...specSoundtrack.sections.map((s) => s.item), ...specSoundtrack.sfx.map((e) => e.item)]) {
    if (seenItems.has(entry)) continue;
    seenItems.add(entry);
    const item = library.items.find((candidate) => candidate.id === entry);
    if (item?.licence.attribution) {
      credits.push(item.licence.attribution);
    }
  }

  const soundtrack: Soundtrack = {
    library: libraryHash,
    sections,
    speech: film.soundtrack?.speech ?? [],
    speechSource: film.soundtrack?.speechSource,
    narrationPeakDb: film.soundtrack?.narrationPeakDb,
    mix: film.soundtrack?.mix ?? soundtrackMixDefault,
    sfx,
    ...(specSoundtrack.quiet ? { quiet: specSoundtrack.quiet.map((moment) => ({ timeSec: Number((resolveCue(moment.at, cues) / fps).toFixed(3)), why: moment.why })) } : {}),
    credits,
  };
  return keepEffectRules({ ...film, soundtrack }, film).soundtrack!;
}
