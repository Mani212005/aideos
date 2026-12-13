/**
 * File Description: Reads a film package into the input of the prompt pack. The shots come from film.json (narration `scriptText`, `visualDirection`, duration, chapter); the style paragraph from design/design.json `pictures.style`; the blocking references from the newest `blocking/<name>-<hash>/manifest.json` (or the one asked for); the takes already handed over from `clips/<shot>/take-<N>.json` and `pin.json`. Every optional source is read defensively: a missing or unreadable file means "not there" and never fails the pack. Read-only: nothing is written and nothing leaves the machine.
 * Inputs and outputs: a film id and the agent's optional overrides (style, setting, characters, sound rule, audio, blocking name) -> a PromptPackInput, or an Error naming what is wrong.
 * Used by: backend/mcp/promptPackTools.ts, backend/promptPack/promptPack.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { readFilm, FILM_ID } from "../pipeline/filmStore";
import { resolvePackageDir } from "../videoPackageLoader";
import type { AudioBeat, PackBlocking, PackBlockingShot, PackCharacter, PackKeyframe, PackTake, PromptPackInput } from "./promptPack";

/** What the agent may pass in beside the film id. */
export interface PromptPackOverrides {
  style?: string;
  setting?: string;
  characters?: PackCharacter[];
  soundRule?: string;
  audio?: Record<string, AudioBeat[]>;
  /** The name of a blocking render folder (`blocking/<name>`); the newest one when absent. */
  blocking?: string;
}

/** Reads and parses a JSON file, or null when it is missing or not valid JSON. */
function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** A value as a plain object, or null. */
function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A value as a finite number, or undefined. */
function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A value as a non-empty string, or undefined. */
function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** A value as a three-number vector, or null. */
function asVec3(value: unknown): [number, number, number] | null {
  return Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === "number" && Number.isFinite(v)) ? (value as [number, number, number]) : null;
}

/** The style paragraph of design/design.json `pictures.style`, or undefined. */
function designStyle(packageDir: string): string | undefined {
  return asString(asObject(asObject(readJson(path.join(packageDir, "design", "design.json")))?.pictures)?.style);
}

/** The camera keyframes and field of view of each shot of a blocking render's scene.json. */
function sceneCameras(renderDir: string): Record<string, { fov?: number; keyframes: PackKeyframe[] }> {
  const out: Record<string, { fov?: number; keyframes: PackKeyframe[] }> = {};
  const shots = asObject(readJson(path.join(renderDir, "scene.json")))?.shots;
  if (!Array.isArray(shots)) return out;
  for (const raw of shots) {
    const shot = asObject(raw);
    const camera = asObject(shot?.camera);
    const id = asString(shot?.id);
    if (!id || !camera || !Array.isArray(camera.keyframes)) continue;
    const keyframes: PackKeyframe[] = [];
    for (const rawFrame of camera.keyframes) {
      const frame = asObject(rawFrame);
      const t = asNumber(frame?.t);
      const position = asVec3(frame?.position);
      const lookAt = asVec3(frame?.lookAt);
      if (t !== undefined && position && lookAt) keyframes.push({ t, position, lookAt });
    }
    out[id] = { fov: asNumber(camera.fov), keyframes };
  }
  return out;
}

/** The blocking render to read: the one named, else the newest folder (most recent manifest, ties by name), or null when there is none. */
function readBlocking(packageDir: string, wanted: string | undefined): PackBlocking | null {
  const root = path.join(packageDir, "blocking");
  let names: string[];
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {
    return null;
  }
  if (wanted !== undefined) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(wanted) || !names.includes(wanted)) throw new Error(`there is no blocking render "${wanted}" in this film (found: ${names.join(", ") || "none"})`);
    names = [wanted];
  }
  const candidates = names
    .map((name) => ({ name, file: path.join(root, name, "manifest.json") }))
    .filter((c) => fs.existsSync(c.file))
    .map((c) => ({ ...c, mtime: fs.statSync(c.file).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
  const chosen = candidates[0];
  if (!chosen) {
    if (wanted !== undefined) throw new Error(`the blocking render "${wanted}" has no readable manifest.json`);
    return null;
  }
  const manifest = asObject(readJson(chosen.file));
  if (!manifest) {
    if (wanted !== undefined) throw new Error(`the blocking render "${wanted}" has no readable manifest.json`);
    return null;
  }
  const cameras = sceneCameras(path.join(root, chosen.name));
  const shots: Record<string, PackBlockingShot> = {};
  for (const raw of Array.isArray(manifest.shots) ? manifest.shots : []) {
    const shot = asObject(raw);
    const id = asString(shot?.id);
    const referenceFile = asString(asObject(shot?.reference)?.file);
    if (!id || !referenceFile) continue;
    const camera = cameras[id];
    shots[id] = { referenceFile, ...(camera?.fov !== undefined ? { fov: camera.fov } : {}), ...(camera && camera.keyframes.length ? { keyframes: camera.keyframes } : {}) };
  }
  const cast: PackBlocking["cast"] = [];
  for (const raw of Array.isArray(manifest.cast) ? manifest.cast : []) {
    const member = asObject(raw);
    const id = asString(member?.id);
    if (id) cast.push({ id, label: asString(member?.label), color: asString(member?.color) });
  }
  return { name: asString(manifest.name) ?? chosen.name, cast, shots };
}

/** The takes already handed over for each shot, with the pinned one marked. */
function readTakes(packageDir: string, shotIds: string[]): Record<string, PackTake[]> {
  const out: Record<string, PackTake[]> = {};
  for (const id of shotIds) {
    const dir = path.join(packageDir, "clips", id);
    let files: string[];
    try {
      files = fs.readdirSync(dir).filter((f) => /^take-\d+\.json$/.test(f));
    } catch {
      continue;
    }
    const pinned = asNumber(asObject(readJson(path.join(dir, "pin.json")))?.take);
    const takes: PackTake[] = [];
    for (const file of files) {
      const record = asObject(readJson(path.join(dir, file)));
      const take = asNumber(record?.take);
      if (take === undefined || !Number.isInteger(take) || take < 1) continue;
      takes.push({ take, tool: asString(record?.tool), model: asString(record?.model), seed: record?.seed === undefined ? undefined : String(record.seed), pinned: pinned === take });
    }
    if (takes.length) out[id] = takes;
  }
  return out;
}

/** Reads a film package into the pack's input. Throws when the film is missing or has no main shots. */
export function loadPromptPackInput(filmId: string, overrides: PromptPackOverrides = {}): PromptPackInput {
  if (!FILM_ID.test(filmId)) throw new Error(`"${filmId}" is not a film id`);
  const film = readFilm(filmId);
  if (!film) throw new Error(`there is no film "${filmId}"`);
  const packageDir = resolvePackageDir(filmId);
  const main = film.shots.filter((shot) => (shot.layer ?? shot.track ?? 0) === 0);
  if (main.length === 0) throw new Error(`film "${filmId}" has no main shots to write prompts for`);
  const blocking = readBlocking(packageDir, overrides.blocking);
  const takes = readTakes(packageDir, main.map((s) => s.id));
  return {
    film: filmId,
    title: film.title,
    shots: main.map((shot) => ({
      id: shot.id,
      durationSec: shot.dur,
      ...(shot.ch ? { chapter: shot.ch } : {}),
      ...(shot.scriptText?.trim() ? { narration: shot.scriptText } : {}),
      ...(shot.visualDirection?.trim() ? { visual: shot.visualDirection } : {}),
    })),
    style: overrides.style ?? designStyle(packageDir),
    setting: overrides.setting,
    characters: overrides.characters,
    soundRule: overrides.soundRule,
    audio: overrides.audio,
    ...(blocking ? { blocking } : {}),
    ...(Object.keys(takes).length ? { takes } : {}),
  };
}
