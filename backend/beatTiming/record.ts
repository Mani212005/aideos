/**
 * File Description: The "cut on the beat" switch of a film, and the way back from cuts that were moved: every value the beat changed is recorded on the film with what it was. A moved cut is AIDeos's own work and never an edit of the owner.
 * Inputs and outputs: a film -> whether it asks for cuts on the beat, the film with the switch set, or the film as it was before its cuts moved.
 * Used by: backend/beatTiming/{apply,cli,reel}.ts, backend/pipeline/{filmStore,run}.ts, backend/filmRetime.ts, backend/defaultSoundtrack.ts, backend/designSpec/{build,soundtrackStudio}.ts, backend/reelCut/build.ts.
 */

import type { Film } from "../../src/dl/schema";
import { sha256Hex } from "../sha256";

/** Whether a film asks for its cuts on the beat. */
export function wantsBeatCuts(film: Film): boolean {
  return film.production?.cutOnBeat === "on";
}

/** Switches the option on a film, leaving no trace of it when it goes off. The cuts themselves move when the soundtrack is next prepared. */
export function setBeatCuts(film: Film, on: boolean): Film {
  if (wantsBeatCuts(film) === on) return film;
  const { cutOnBeat: _was, ...others } = film.production ?? {};
  const production = on ? { ...others, cutOnBeat: "on" as const } : others;
  const { production: _controls, ...rest } = film;
  return Object.keys(production).length ? { ...film, production } : rest;
}

/** An object read by the name of its fields. */
export type Bag = Record<string, unknown>;

/** Follows a recorded address to the object that holds the value; list entries are found by their own id, so an edit elsewhere in the list does not mislead it. */
export function holderOf(target: unknown, address: string[]): Bag | null {
  let at: unknown = target;
  for (const step of address.slice(0, -1)) {
    if (Array.isArray(at)) at = step.startsWith("#") ? at.find((entry: Bag) => [entry.id, entry.assetId, entry.clipId].includes(step.slice(1))) : at[Number(step)];
    else at = (at as Bag | null | undefined)?.[step];
    if (at === undefined || at === null) return null;
  }
  return typeof at === "object" ? at as Bag : null;
}

/** Returns the film as it was before its cuts moved. A value somebody edited since stays as edited. */
export function withoutBeatTiming(film: Film): Film {
  if (!film.beatTiming) return film;
  const { beatTiming: _record, ...rest } = structuredClone(film);
  // The Studio stores times to a thousandth of a second.
  const same = (value: unknown, now: number) => typeof value === "number" && Math.abs(value - now) < 0.0011;
  for (const { at, was, now } of film.beatTiming.changed) {
    const address = at.split("/"), holder = holderOf(rest, address), key = address[address.length - 1];
    if (!holder || !same(holder[key], now)) continue;
    if (was === null) delete holder[key];
    else holder[key] = was;
  }
  for (const slot of ["manifest", "reelManifest"] as const) {
    const embedded = rest.cinema?.[slot];
    if (embedded && typeof embedded === "object" && "beatTiming" in embedded) {
      delete (embedded as Bag).beatTiming;
    }
  }
  const captions = film.beatTiming.captions;
  if (captions && rest.captions !== undefined && sha256Hex(rest.captions) === captions.wrote) {
    if (captions.was === null) delete rest.captions;
    else rest.captions = captions.was;
  }
  return rest;
}

