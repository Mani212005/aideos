/**
 * File Description: Studio soundtrack edits through the shared authoring resolver and design rules.
 * Inputs and outputs: Film and swap or level edit -> checked, rebuilt film and synchronized design data.
 * Used by: backend/server/routes/design.ts, backend/server/studioFilms.ts and editor/src/components/SoundtrackPanel.tsx.
 */

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { buildTimeline } from "../../src/dl/camera";
import { DEFAULT_FPS } from "../../src/dl/defaults";
import { deliveryTimeline } from "../../src/dl/delivery";
import { DEFAULT_SFX_VOLUME, isRealSoundEffect } from "../../src/dl/audio/foleyLibrary";
import { filmDirection } from "../../src/dl/productionControls";
import { filmSchema, keepEffectRules, soundtrackMixDefault, type Film, type Soundtrack, type SoundtrackSfx } from "../../src/dl/schema";
import { readStoredFilm } from "../pipeline/filmStore";
import { resolvePackageDir } from "../videoPackageLoader";
import { fetchAudioItem, getDefaultLibraryPath, loadAudioLibrary, verifyAudioItem } from "../audioLibrary/library";
import type { AudioItem } from "../audioLibrary/schema";
import { sha256File } from "../sha256";
import { checkSoundtrack } from "../designCheck/soundtrack";
import type { DesignFinding } from "../designCheck/designCheck";
import { prepareSoundtrack } from "../soundtrack";
import { applyBeatTiming } from "../beatTiming/apply";
import { setBeatCuts, wantsBeatCuts, withoutBeatTiming } from "../beatTiming/record";
import { cuesOfFilm } from "../sceneKit";
import { readTimedWords } from "../timedWords";
import { resolveCue } from "./cues";
import { designSpecSchema, specSoundtrackSchema, type SpecSoundtrack } from "./spec";
import { detectVisualEvent, resolveSoundtrack } from "./soundtrack";

const soundtrackEditSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("swap"), section: z.number().int().min(0), item: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("beat"), on: z.boolean() }).strict(),
  z.object({ kind: z.literal("level"), channel: z.enum(["music", "sfx"]), volume: z.number().min(0).max(1) }).strict(),
  z.object({
    kind: z.literal("add_sfx"),
    item: z.string().min(1),
    timeSec: z.number().min(0),
    volume: z.number().min(0).max(1).optional(),
    event: z.string().min(1).optional(),
  }).strict(),
  z.object({ kind: z.literal("move_sfx"), index: z.number().int().min(0), timeSec: z.number().min(0) }).strict(),
  z.object({ kind: z.literal("set_sfx_volume"), index: z.number().int().min(0), volume: z.number().min(0).max(1) }).strict(),
  z.object({ kind: z.literal("remove_sfx"), index: z.number().int().min(0) }).strict(),
]);
export type SoundtrackEdit = z.infer<typeof soundtrackEditSchema>;
export const studioSoundtrackRequestSchema = z.object({
  film: filmSchema,
  edit: soundtrackEditSchema,
  format: z.enum(["long", "reel"]).optional(),
}).strict();

// Rejects a soundtrack that violates the rules for its delivery format.
function assertSoundtrackValid(film: Film, format: "long" | "reel", library = loadAudioLibrary()): void {
  const findings: DesignFinding[] = [];
  checkSoundtrack(film, findings, { library, formats: [format] });
  const errors = findings.filter((finding) => finding.severity === "error");
  if (errors.length) throw new Error(errors.map((finding) => `${finding.rule}: ${finding.message}`).join("\n"));
}

// Rejects edits to a derived reel, whose soundtrack is rebuilt from the long design cues.
function assertLongStudioFilm(film: Film): void {
  if (film.voiceover?.src === `videos/${film.id}/reel/voiceover.wav`) {
    throw new Error("The reel soundtrack follows the Long film's design. Edit the Long film soundtrack instead.");
  }
}

// Reads the existing visual design without creating a replacement for an undesigned film.
function readStudioDesign(film: Film) {
  const file = path.join(resolvePackageDir(film.id), "design", "design.json");
  if (!fs.existsSync(file)) throw new Error("This film has no sound design yet. Add a soundtrack in Look before adjusting its mix.");
  return designSpecSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

// Uses the package's measured words when preserving phrase-bound authoring cues.
function studioCues(film: Film) {
  return cuesOfFilm(film, readTimedWords(path.join(resolvePackageDir(film.id), "voiceover_words.json")));
}

// Carries authored cues forward until a timeline gesture changes their resolved position.
function studioSoundtrackSpec(film: Film, previous?: SpecSoundtrack): SpecSoundtrack {
  if (!film.soundtrack) throw new Error("This film has no soundtrack yet.");
  const cues = studioCues(film);
  // Keeps an existing cue only when it still resolves to the edited frame.
  const cueAt = (cue: string | number | undefined, seconds: number): string | number => {
    const frame = Math.round(seconds * film.fps);
    if (cue !== undefined) {
      try { if (resolveCue(cue, cues) === frame) return cue; } catch { /* A removed shot becomes an absolute cue. */ }
    }
    return frame;
  };
  const usedPreviousSfx = new Set<number>();
  // Matches an authored effect cue by item and resolved frame so adding, removing or reordering effects keeps word-bound cues on untouched entries.
  const matchSfxCue = (item: string, seconds: number): string | number => {
    const frame = Math.round(seconds * film.fps);
    const previousList = previous?.sfx ?? [];
    for (let i = 0; i < previousList.length; i++) {
      if (usedPreviousSfx.has(i)) continue;
      const candidate = previousList[i];
      if (candidate.item !== item) continue;
      try {
        if (resolveCue(candidate.at, cues) === frame) {
          usedPreviousSfx.add(i);
          return candidate.at;
        }
      } catch {
        /* A removed shot becomes an absolute cue. */
      }
    }
    return frame;
  };
  return specSoundtrackSchema.parse({
    sections: film.soundtrack.sections.map((section, index) => ({
      role: section.role, item: section.item,
      start: cueAt(previous?.sections[index]?.start, section.from),
      end: cueAt(previous?.sections[index]?.end, section.to),
      // The engine's own ending of the last section is not a choice and stays out of the design.
      ...(section.startChosen || index < film.soundtrack!.sections.length - 1 ? { offsetSec: section.offsetSec } : {}), volume: section.volume ?? 1,
    })),
    sfx: film.soundtrack.sfx.map((effect) => ({
      item: effect.item, at: matchSfxCue(effect.item, effect.timeSec),
      gainDb: effect.gainDb, event: effect.event, volume: effect.volume ?? 1,
    })),
    ...(film.soundtrack.quiet ? { quiet: film.soundtrack.quiet.map((moment, index) => ({ at: cueAt(previous?.quiet?.[index]?.at, moment.timeSec), why: moment.why })) } : {}),
  });
}

// Whether this save leaves the music and effects AIDeos chose itself as they are. The design then stays without a soundtrack of its own, so the next build scores the film again for its new timing.
function isUntouchedDefault(film: Film): boolean {
  if (!film.soundtrack?.defaultScore) return false;
  const stored = readStoredFilm(film.id);
  const before = stored && withoutBeatTiming(stored.film).soundtrack, now = film.soundtrack;
  // Compares what the files hold.
  const sounds = (soundtrack: typeof now) => JSON.parse(JSON.stringify([soundtrack.sections, soundtrack.sfx, soundtrack.quiet ?? null]));
  return Boolean(before?.defaultScore) && isDeepStrictEqual(sounds(before!), sounds(now));
}

// Whether the design already gives the film exactly this music, so there is nothing to write into it.
function alreadyInDesign(film: Film, spec: SpecSoundtrack): boolean {
  const heard = ({ sections, sfx, quiet }: NonNullable<Film["soundtrack"]>) => JSON.stringify([
    sections.map((s) => [s.role, s.item, s.from, s.to, s.offsetSec, s.startChosen ?? false, s.volume ?? 1]), sfx.map((e) => [e.item, e.timeSec, e.gainDb, e.event, e.volume ?? 1]), quiet ?? null]);
  try {
    return heard(resolveSoundtrack(spec, studioCues(film), film)) === heard(film.soundtrack!);
  } catch {
    return false; // A cue names a shot that is gone.
  }
}

// Saves the soundtrack authoring data with the normal owner save and Undo. What the sound check thinks of the edit is shown
// in Check and holds back an export; it never keeps the owner's own edit from being saved.
export function persistStudioSoundtrack(film: Film): void {
  assertLongStudioFilm(film);
  // Scenes built from the script again have no design: its file must keep its cues, so that Undo brings the whole design back.
  if (!film.design && !film.scene) return;
  // The design keeps the film's own timing; the cuts meet the beat again after every build.
  film = withoutBeatTiming(film);
  if (!film.soundtrack?.library && !film.soundtrack?.sections.some((s) => s.sha256) && !film.soundtrack?.sfx.some((s) => s.sha256)) return;
  const file = path.join(resolvePackageDir(film.id), "design", "design.json");
  if (!fs.existsSync(file)) return;
  const spec = readStudioDesign(film);
  if (!spec.soundtrack && isUntouchedDefault(film)) return;
  if (spec.soundtrack && alreadyInDesign(film, spec.soundtrack)) return;
  const soundtrack = studioSoundtrackSpec(film, spec.soundtrack);
  if (JSON.stringify(soundtrack) === JSON.stringify(spec.soundtrack)) return;
  fs.writeFileSync(file, JSON.stringify({ ...spec, soundtrack }, null, 2) + "\n");
}

type SfxEdit =
  | Extract<SoundtrackEdit, { kind: "add_sfx" | "move_sfx" | "set_sfx_volume" | "remove_sfx" }>
  | { kind: "level"; channel: "sfx"; volume: number };

function isSfxEdit(edit: SoundtrackEdit): edit is SfxEdit {
  return (
    edit.kind === "add_sfx" ||
    edit.kind === "move_sfx" ||
    edit.kind === "set_sfx_volume" ||
    edit.kind === "remove_sfx" ||
    (edit.kind === "level" && edit.channel === "sfx")
  );
}

// Removes the auto-generated marker when the owner edits an effect so rebuilds preserve the owner's choice.
function withoutGeneratedFlag(effect: SoundtrackSfx): SoundtrackSfx {
  const { generated: _generated, ...rest } = effect;
  return rest;
}

// Maps a moment chosen on a beat-shifted timeline back onto the film's unshifted clock so re-applying beat timing lands on the same visible cut or moment.
function unshiftBeatTime(shiftedFilm: Film, plainFilm: Film, timeSec: number): number {
  const fps = shiftedFilm.fps ?? DEFAULT_FPS;
  if (!shiftedFilm.shots.length || shiftedFilm.shots.length !== plainFilm.shots.length) return timeSec;
  const shiftedTimeline = buildTimeline(shiftedFilm, shiftedFilm.voiceover?.durationSec);
  const plainTimeline = buildTimeline(plainFilm, plainFilm.voiceover?.durationSec);
  const snapTolerance = 1.5 / fps;
  for (let i = 0; i < shiftedTimeline.length; i++) {
    const shiftedStart = shiftedTimeline[i].from / fps;
    const plainStart = plainTimeline[i].from / fps;
    if (Math.abs(timeSec - shiftedStart) <= snapTolerance) return Number(plainStart.toFixed(3));
  }
  for (let i = 0; i < shiftedTimeline.length; i++) {
    const sFrom = shiftedTimeline[i].from / fps;
    const sTo = shiftedTimeline[i].to / fps;
    if (timeSec >= sFrom && timeSec <= sTo) {
      const pFrom = plainTimeline[i].from / fps;
      const pTo = plainTimeline[i].to / fps;
      const span = sTo - sFrom;
      if (span <= 0) return Number(pFrom.toFixed(3));
      const ratio = (timeSec - sFrom) / span;
      return Number((pFrom + ratio * (pTo - pFrom)).toFixed(3));
    }
  }
  return timeSec;
}

// Applies a sound-effect edit to any film (with or without a visual design spec yet), enforcing real foley only.
async function applyStudioSfxEdit(film: Film, edit: SfxEdit, format: "long" | "reel"): Promise<Film> {
  const library = loadAudioLibrary();
  const fps = film.fps ?? DEFAULT_FPS;
  const carriedLegacy = !film.soundtrack?.sfx?.length && Boolean(film.sfx?.length);
  const currentSfx: SoundtrackSfx[] = carriedLegacy
    ? (film.sfx ?? []).map((entry) => ({
        item: entry.src,
        src: entry.src,
        timeSec: entry.timeSec,
        gainDb: 0,
        volume: entry.volume ?? 1,
      }))
    : [...(film.soundtrack?.sfx ?? [])];
  let addedItem: AudioItem | undefined;
  const maxSec = film.shots.length > 0 ? deliveryTimeline(film, format).totalFrames / fps : undefined;

  const assertWithinFilm = (timeSec: number) => {
    if (maxSec !== undefined && timeSec > maxSec + 0.05) {
      throw new Error(`Sound effect time ${timeSec.toFixed(2)}s is past the end of the film (${maxSec.toFixed(2)}s).`);
    }
  };

  if (edit.kind === "add_sfx") {
    const item = library.items.find((candidate) => candidate.id === edit.item);
    if (!item || !isRealSoundEffect(item)) {
      throw new Error("Choose a real recorded sound effect with a clear no-credit licence from the library.");
    }
    assertWithinFilm(edit.timeSec);
    const timeSec = Number(Math.max(0, edit.timeSec).toFixed(3));
    const event = edit.event ?? detectVisualEvent(film, timeSec, fps);
    const volume = edit.volume ?? DEFAULT_SFX_VOLUME;
    currentSfx.push({
      item: item.id,
      sha256: item.sha256,
      timeSec,
      gainDb: 0,
      event,
      volume,
    });
    currentSfx.sort((a, b) => a.timeSec - b.timeSec);
    addedItem = item;
  } else if (edit.kind === "move_sfx") {
    const target = currentSfx[edit.index];
    if (!target) throw new Error("This sound effect no longer exists.");
    assertWithinFilm(edit.timeSec);
    const timeSec = Number(Math.max(0, edit.timeSec).toFixed(3));
    currentSfx[edit.index] = {
      ...withoutGeneratedFlag(target),
      timeSec,
      event: detectVisualEvent(film, timeSec, fps),
    };
    currentSfx.sort((a, b) => a.timeSec - b.timeSec);
  } else if (edit.kind === "set_sfx_volume") {
    const target = currentSfx[edit.index];
    if (!target) throw new Error("This sound effect no longer exists.");
    currentSfx[edit.index] = { ...withoutGeneratedFlag(target), volume: edit.volume };
  } else if (edit.kind === "remove_sfx") {
    if (edit.index < 0 || edit.index >= currentSfx.length) {
      throw new Error("This sound effect no longer exists.");
    }
    currentSfx.splice(edit.index, 1);
  } else {
    // Scales individual effect levels proportionally so the owner's relative balance is preserved.
    const currentPeak = currentSfx.reduce((max, entry) => Math.max(max, entry.volume ?? 1), 0);
    for (let i = 0; i < currentSfx.length; i++) {
      const currentVol = currentSfx[i].volume ?? 1;
      const nextVol = currentPeak > 0
        ? Number(Math.min(1, Math.max(0, (currentVol / currentPeak) * edit.volume)).toFixed(3))
        : edit.volume;
      currentSfx[i] = { ...withoutGeneratedFlag(currentSfx[i]), volume: nextVol };
    }
  }

  const baseSoundtrack: Soundtrack = film.soundtrack ?? {
    library: sha256File(getDefaultLibraryPath()),
    sections: [],
    speech: [],
    mix: soundtrackMixDefault,
    sfx: [],
    credits: [],
  };
  const nextSoundtrack: Soundtrack = {
    ...baseSoundtrack,
    library: baseSoundtrack.library ?? sha256File(getDefaultLibraryPath()),
    sfx: currentSfx,
  };
  const { sfx: _legacySfx, ...filmWithoutLegacySfx } = film;
  const candidateFilm: Film = carriedLegacy
    ? { ...filmWithoutLegacySfx, soundtrack: nextSoundtrack }
    : { ...film, soundtrack: nextSoundtrack };
  const rebuilt = keepEffectRules(candidateFilm, film);
  assertSoundtrackValid(rebuilt, format, library);

  if (addedItem) {
    await fetchAudioItem(addedItem);
    const result = verifyAudioItem(addedItem);
    if (result.status !== "valid") {
      throw new Error(result.message ?? "This sound effect is not available in the audio cache.");
    }
  }
  return prepareSoundtrack(rebuilt);
}

// Rebuilds only the sound design so a track swap never resets the owner's visual or timeline edits.
export async function rebuildStudioSoundtrack(film: Film, edit: SoundtrackEdit, format: "long" | "reel"): Promise<Film> {
  const isCinema = filmDirection(film) === "cinema";
  if (format !== "long" && !(isCinema && edit.kind === "beat")) {
    throw new Error("The reel soundtrack follows the Long film's design and is rebuilt from it.");
  }
  if (!(isCinema && edit.kind === "beat")) assertLongStudioFilm(film);
  // Every edit starts from the film's own timing, and the cuts meet the beat of whatever music it leaves.
  if (edit.kind === "beat") {
    let reason = "";
    const switched = setBeatCuts(withoutBeatTiming(film), edit.on);
    const timed = edit.on ? await applyBeatTiming(switched, format, (message) => { reason = message; }) : switched;
    if (edit.on && !timed.beatTiming) throw new Error(reason);
    return prepareSoundtrack(timed);
  }
  if (wantsBeatCuts(film)) {
    const plain = withoutBeatTiming(film);
    const mappedEdit: SoundtrackEdit =
      edit.kind === "add_sfx" || edit.kind === "move_sfx"
        ? { ...edit, timeSec: unshiftBeatTime(film, plain, edit.timeSec) }
        : edit;
    const edited = await rebuildStudioSoundtrack(setBeatCuts(plain, false), mappedEdit, format);
    return prepareSoundtrack(await applyBeatTiming(setBeatCuts(edited, true), format));
  }
  if (isSfxEdit(edit)) {
    return applyStudioSfxEdit(film, edit, format);
  }
  const spec = readStudioDesign(film);
  const authored = studioSoundtrackSpec(film, spec.soundtrack);
  const library = loadAudioLibrary();
  let swappedIn: AudioItem | undefined;
  if (edit.kind === "swap") {
    const section = authored.sections[edit.section];
    if (!section) throw new Error("This music section no longer exists. Select it again.");
    const item = library.items.find((candidate) => candidate.id === edit.item);
    if (!item || item.kind !== "music") {
      throw new Error("Choose a music track from the library.");
    }
    section.item = item.id;
    swappedIn = item;
    // A swap uses the new track's source, including its own ending on the last act.
    if (edit.section === authored.sections.length - 1) delete section.offsetSec;
  } else {
    authored.sections = authored.sections.map((section) => ({ ...section, volume: edit.volume }));
  }
  const cues = studioCues(film);
  const rebuilt: Film = { ...film, soundtrack: resolveSoundtrack(authored, cues, film, format) };
  assertSoundtrackValid(rebuilt, format, library);
  // Only fetch the chosen item; every other source is already part of the playing film.
  if (swappedIn) {
    await fetchAudioItem(swappedIn);
    const result = verifyAudioItem(swappedIn);
    if (result.status !== "valid") throw new Error(result.message ?? "This track is not available in the audio cache.");
  }
  return prepareSoundtrack(rebuilt);
}
