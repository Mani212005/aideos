/**
 * File Description: Checks film soundtrack sections and effects for what cannot be played or may not be used: unknown or uncleared items, sections longer than their track, overlaps.
 * Inputs and outputs: Film, DesignFinding array, and DesignCheckContext -> validated findings or failure reports.
 * Used by: backend/designCheck/designCheck.ts.
 */

import { loadAudioLibrary } from "../audioLibrary/library";
import { deliveryTimeline } from "../../src/dl/delivery";
import { lastSectionHeadroomFrames, lastSectionTrimFrames, soundtrackItemSrc } from "../../src/dl/audio/sectionMixer";
import { FPS } from "../sceneKit";
import type { Film } from "../../src/dl/schema";
import type { DesignCheckContext, DesignFinding } from "./types";

// Enforces standard-layer soundtrack rules for audio library usage, licences and track lengths. Which sound goes where is the author's choice.
export function checkSoundtrack(film: Film, findings: DesignFinding[], context: DesignCheckContext = {}): void {
  if (!film.soundtrack || (film.soundtrack.sections.length === 0 && film.soundtrack.sfx.length === 0)) {
    return;
  }

  const fps = film.fps ?? FPS;
  const format = context.formats !== undefined ? undefined :
    film.soundtrack.defaultScore?.format ?? (film.id.includes("reel") ? "reel" : "long");
  const isReel = context.formats !== undefined ? context.formats.includes("reel") : format === "reel";
  const library = context.library ?? loadAudioLibrary();

  const expectedCrossfade = isReel ? 1.5 : 3;
  const orderedSections = [...film.soundtrack.sections].sort((a, b) => a.from - b.from);
  const delivery = deliveryTimeline(film, isReel ? "reel" : "long");
  const boundaryTolerance = 0.001;
  // Music may start late, stop or leave a gap on purpose. Two tracks at once are a mistake.
  for (let i = 0; i < orderedSections.length - 1; i++) {
    if (orderedSections[i].to - orderedSections[i + 1].from > boundaryTolerance) {
      findings.push({ rule: "soundtrack", severity: "error", where: "soundtrack.sections", message: `soundtrack sections ${orderedSections[i].item} and ${orderedSections[i + 1].item} overlap; end one where the next starts.` });
    }
  }

  for (const section of film.soundtrack.sections) {
    const item = library.items.find((candidate) => candidate.id === section.item);

    // Rule: Item exists in library
    if (!item) {
      findings.push({
        rule: "soundtrack",
        severity: "error",
        where: `soundtrack.sections.${section.item}`,
        message: `track "${section.item}" does not exist in the audio library.`,
      });
      continue;
    }

    if (item.kind !== "music") {
      findings.push({ rule: "soundtrack", severity: "error", where: `soundtrack.sections.${section.item}`, message: `item "${section.item}" is a sound effect, not a music track.` });
      continue;
    }

    // Rule: Licence allows monetized use without credit
    if (item.licence.attribution !== null) {
      findings.push({
        rule: "soundtrack",
        severity: "error",
        where: `soundtrack.sections.${section.item}`,
        message: `track "${section.item}" requires credit attribution, which is not permitted under Decision D2 (no credit-required music).`,
      });
    }

    // Rule: The full frame-rounded source span needed by the mixer must be available.
    const duration = section.to - section.from;
    const orderedIndex = orderedSections.indexOf(section);
    const last = orderedIndex === orderedSections.length - 1;
    const fadeFrames = Math.round(expectedCrossfade * fps);
    const fadeIn = orderedIndex > 0 && Math.abs(orderedSections[orderedIndex - 1].to - section.from) < 1 / fps ? fadeFrames : 0;
    const fadeOut = !last && Math.abs(section.to - orderedSections[orderedIndex + 1].from) < 1 / fps ? fadeFrames : 0;
    const fromFrame = Math.max(0, Math.round(section.from * fps) - Math.ceil(fadeIn / 2));
    const toFrame = last && section.to >= delivery.storyFrames / fps - 1 / fps ? delivery.totalFrames :
      Math.min(delivery.totalFrames, Math.round(section.to * fps) + Math.ceil(fadeOut / 2));
    const spanFrames = toFrame - fromFrame;
    const trackFrames = Math.floor(item.durationSec * fps);
    const src = section.src || soundtrackItemSrc(item);
    const headroomFrames = last ? lastSectionHeadroomFrames(fps, src) : 0;
    const trimBefore = Math.max(0, (last ? lastSectionTrimFrames(trackFrames, spanFrames, fps, src) : Math.round(section.offsetSec * fps)) + (section.beatShiftFrames ?? 0));
    // The mixer back-times the final section from the source ending and ignores its stored offset.
    const offsetSec = last ? 0 : section.offsetSec;
    const totalRun = Math.max((spanFrames + trimBefore) / fps, duration + offsetSec);
    if (spanFrames + trimBefore + headroomFrames > trackFrames || totalRun > item.durationSec + 0.001) {
      findings.push({
        rule: "soundtrack",
        severity: "error",
        where: `soundtrack.sections.${section.item}`,
        message: `section "${section.item}" runs ${duration.toFixed(1)}s (offset ${offsetSec.toFixed(1)}s, total ${totalRun.toFixed(1)}s), exceeding track length ${item.durationSec.toFixed(1)}s; no silent looping allowed.`,
      });
    }
    if (fadeIn + fadeOut > spanFrames) {
      findings.push({ rule: "soundtrack", severity: "error", where: `soundtrack.sections.${section.item}`, message: `section "${section.item}" is too short for its crossfades; choose a longer story act.` });
    }

    // Rule: Crossfade lengths per format
    if (film.soundtrack.sections.length > 1) {
      if (Math.abs(section.crossfadeSec - expectedCrossfade) > 0.05) {
        findings.push({
          rule: "soundtrack",
          severity: "error",
          where: `soundtrack.sections.${section.item}`,
          message: `section "${section.item}" crossfade length is ${section.crossfadeSec}s; expected ${expectedCrossfade}s on ${isReel ? "reel" : "long"} format.`,
        });
      }
      if (duration < section.crossfadeSec) {
        findings.push({
          rule: "soundtrack",
          severity: "error",
          where: `soundtrack.sections.${section.item}`,
          message: `section "${section.item}" duration ${duration.toFixed(1)}s is shorter than crossfade length ${section.crossfadeSec}s.`,
        });
      }
    }
  }

  // Sound effects checks
  for (const effect of film.soundtrack.sfx) {
    const item = library.items.find((candidate) => candidate.id === effect.item);

    // Rule: Sfx item exists in library
    if (!item) {
      findings.push({
        rule: "soundtrack",
        severity: "error",
        where: `soundtrack.sfx.${effect.item}`,
        message: `sound effect "${effect.item}" does not exist in the audio library.`,
      });
      continue;
    }

    if (item.kind !== "sfx") {
      findings.push({ rule: "soundtrack", severity: "error", where: `soundtrack.sfx.${effect.item}`, message: `item "${effect.item}" is a music track, not a sound effect.` });
      continue;
    }

    // Rule: Sfx licence allows monetized use without credit
    if (item.licence.attribution !== null) {
      findings.push({
        rule: "soundtrack",
        severity: "error",
        where: `soundtrack.sfx.${effect.item}`,
        message: `sound effect "${effect.item}" requires credit attribution, which is not permitted under Decision D2.`,
      });
    }
  }
}
