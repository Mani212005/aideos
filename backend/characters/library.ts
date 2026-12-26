/**
 * File Description: Resolves character ids to verified aideos.character/1 specs from a film package or the committed library.
 * Inputs and outputs: character id (and optional package dir) or a spec file -> parsed, hash-verified spec and its file, or errors naming file and field.
 * Used by: design build (before compile), pipeline resume fingerprints, the character CLI, the look brief, the toolbox and character tests.
 */

import { callerWorkingDirectory } from "../paths";
import fs from "node:fs";
import path from "node:path";
import { resolveRepoAssetPath } from "../videoPackageLoader";
import { formatIssues, parseCharacter, type ParsedCharacter } from "../../src/dl/characters/validate";
import type { CharacterSpec } from "../../src/dl/characters/schema";
import type { CharacterRig } from "../../src/dl/performance/types";

/** Repo-relative directory of committed, shared characters. */
export const CHARACTER_LIBRARY = "characters";
/** File name a character id resolves to, in a package's characters/ or the library. */
export const characterFileName = (id: string): string => `${id}.character.json`;

/** A spec read from disk, verified, with where it came from. */
export interface LoadedCharacter extends ParsedCharacter {
  file: string;
}

// Lists the files a character id may resolve to, package first so a film can carry its own cast.
export function characterCandidates(id: string, packageDir?: string): string[] {
  return [...(packageDir ? [path.join(packageDir, "characters", characterFileName(id))] : []), resolveRepoAssetPath(path.join(CHARACTER_LIBRARY, characterFileName(id)))];
}

// Reads and verifies one spec file; a missing hash is an error, since an unstamped spec was never checked.
export function loadCharacterFile(file: string): LoadedCharacter {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return { file, errors: [{ path: "(file)", message: fs.existsSync(file) ? `not valid JSON: ${err instanceof Error ? err.message : String(err)}` : "missing or unreadable" }] };
  }
  return { file, ...parseCharacter(raw, { requireHash: true }) };
}

// Resolves a character id to its first existing spec and verifies it.
export function loadCharacter(id: string, packageDir?: string): LoadedCharacter {
  const candidates = characterCandidates(id, packageDir);
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  if (!file) return { file: candidates[candidates.length - 1], errors: [{ path: "(file)", message: `no character "${id}"; looked for ${candidates.map((c) => path.relative(callerWorkingDirectory(), c) || c).join(" and ")}` }] };
  const loaded = loadCharacterFile(file);
  if (loaded.spec && loaded.spec.id !== id) loaded.errors.push({ path: "id", message: `the spec in ${file} is "${loaded.spec.id}" but the design asks for character "${id}"; rename the file or fix the id` });
  return loaded;
}

// Resolves a character or throws one error listing every problem with its file and field.
export function requireCharacter(id: string, packageDir?: string): { spec: CharacterSpec; rig: CharacterRig; file: string } {
  const loaded = loadCharacter(id, packageDir);
  if (!loaded.spec || !loaded.rig || loaded.errors.length) throw new Error(formatIssues(loaded.errors, `character ${id} (${loaded.file}) `).join("\n"));
  return { spec: loaded.spec, rig: loaded.rig, file: loaded.file };
}

/** The rig the receive reference was authored on: the approved Iona spec in the library. */
export function receiveSourceRig(): CharacterRig {
  return requireCharacter("iona").rig;
}

/** A character an author can name in a performance, as the brief lists it. */
export interface AvailableCharacter {
  id: string;
  version: number;
  hash: string;
  name: string;
  description: string;
  /** "package" for videos/<slug>/characters, "library" for the committed characters/ folder. */
  source: "package" | "library";
}

// Lists every character a film can resolve (package first, so a package spec hides a library spec of the same id), skipping specs that fail their checks.
export function availableCharacters(pkgDir?: string): AvailableCharacter[] {
  const found = new Map<string, AvailableCharacter>();
  const claimed = new Set<string>();
  const dirs: Array<[string, AvailableCharacter["source"]]> = [...(pkgDir ? [[path.join(pkgDir, "characters"), "package"] as [string, AvailableCharacter["source"]]] : []), [resolveRepoAssetPath(CHARACTER_LIBRARY), "library"]];
  for (const [dir, source] of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".character.json")).sort()) {
      const id = file.slice(0, -".character.json".length);
      if (claimed.has(id)) continue;
      claimed.add(id);
      const loaded = loadCharacterFile(path.join(dir, file));
      const spec = loaded.spec;
      if (!spec?.hash || loaded.errors.length || spec.id !== id) continue;
      found.set(spec.id, { id: spec.id, version: spec.version, hash: spec.hash, name: spec.name, description: spec.description ?? "", source });
    }
  }
  return [...found.values()];
}
