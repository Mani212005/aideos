/**
 * File Description: Studio soundtrack edits through the shared authoring resolver and design rules.
 * Inputs and outputs: Film and swap or level edit -> checked, rebuilt film and synchronized design data.
 * Used by: backend/server/routes/design.ts, backend/server/studioFilms.ts and editor/src/components/SoundtrackPanel.tsx.
 */

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { filmDirection } from "../../src/dl/productionControls";
import { filmSchema, type Film } from "../../src/dl/schema";
import { readStoredFilm } from "../pipeline/filmStore";
import { resolvePackageDir } from "../videoPackageLoader";
import { fetchAudioItem, loadAudioLibrary, verifyAudioItem } from "../audioLibrary/library";
import type { AudioItem } from "../audioLibrary/schema";
import { checkSoundtrack } from "../designCheck/soundtrack";
import type { DesignFinding } from "../designCheck/designCheck";
import { prepareSoundtrack } from "../soundtrack";
import { applyBeatTiming } from "../beatTiming/apply";
import { setBeatCuts, wantsBeatCuts, withoutBeatTiming } from "../beatTiming/record";
import { cuesOfFilm } from "../sceneKit";
import { readTimedWords } from "../timedWords";
import { resolveCue } from "./cues";
import { designSpecSchema, specSoundtrackSchema, type SpecSoundtrack } from "./spec";
import { resolveSoundtrack } from "./soundtrack";

const soundtrackEditSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("swap"), section: z.number().int().min(0), item: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("beat"), on: z.boolean() }).strict(),
  z.object({ kind: z.literal("level"), channel: z.enum(["music", "sfx"]), volume: z.number().min(0).max(1) }).strict(),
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
  return specSoundtrackSchema.parse({
    sections: film.soundtrack.sections.map((section, index) => ({
      role: section.role, item: section.item,
      start: cueAt(previous?.sections[index]?.start, section.from),
      end: cueAt(previous?.sections[index]?.end, section.to),
      // The engine's own ending of the last section is not a choice and stays out of the design.
      ...(section.startChosen || index < film.soundtrack!.sections.length - 1 ? { offsetSec: section.offsetSec } : {}), volume: section.volume ?? 1,
    })),
    sfx: film.soundtrack.sfx.map((effect, index) => ({
      item: effect.item, at: cueAt(previous?.sfx[index]?.at, effect.timeSec),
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
    const edited = await rebuildStudioSoundtrack(setBeatCuts(withoutBeatTiming(film), false), edit, format);
    return prepareSoundtrack(await applyBeatTiming(setBeatCuts(edited, true), format));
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
  } else if (edit.channel === "music") {
    authored.sections = authored.sections.map((section) => ({ ...section, volume: edit.volume }));
  } else {
    authored.sfx = authored.sfx.map((effect) => ({ ...effect, volume: edit.volume }));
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
