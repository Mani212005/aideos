/**
 * File Description: Browser-safe catalog of real recorded foley sound effects from the licensed audio library (no synthetic or robotic sounds, no credit-required licences).
 * Inputs and outputs: active audio library items -> filtered foley items, plain-word groups, lookup by id, and default quiet volume under voice.
 * Used by: src/dl/convertFilm.ts, backend/designSpec/soundtrackStudio.ts, backend/editPlanner/{validator,interpreter}.ts, backend/mcp/editTools.ts, editor/src/components/SoundtrackPanel.tsx.
 */

import { currentSoundtrackLibrary } from "./sectionMixer";

/** Default linear volume for newly placed sound effects so they sit quietly under narration (on top of the mixer's peak ceiling and speech ducking). */
export const DEFAULT_SFX_VOLUME = 0.75;

/** Plain-word groups shown in the Studio sound effects picker. */
export type FoleyGroup = "cuts" | "paper" | "hits";

export const FOLEY_GROUP_LABEL: Record<FoleyGroup, string> = {
  cuts: "Cuts",
  paper: "Paper",
  hits: "Hits and clicks",
};

interface FoleyEffectItem {
  id: string;
  title: string;
  durationSec: number;
  sha256: string;
  url: string | null;
  archivePath?: string;
  roles: readonly string[];
  moods: readonly string[];
  group: FoleyGroup;
}

interface RawLibraryItem {
  id: string;
  kind: string;
  title: string;
  durationSec: number;
  sha256: string;
  url: string | null;
  archivePath?: string;
  roles: readonly string[];
  moods: readonly string[];
  foley?: boolean;
  licence: { attribution: string | null };
}

/** Classifies a real foley recording into a plain-word picker group. */
function foleyGroupOf(item: Pick<RawLibraryItem, "id" | "roles">): FoleyGroup {
  if (item.id.startsWith("paper")) return "paper";
  if (item.roles.includes("transition") || item.id.includes("whoosh") || item.id === "page-turn") return "cuts";
  if (item.roles.includes("paper")) return "paper";
  return "hits";
}

/** True only for real recorded foley sound effects with a clear no-credit licence (never synthetic or robotic sounds). */
export function isRealSoundEffect(item: RawLibraryItem): boolean {
  return item.kind === "sfx" && item.foley === true && item.licence.attribution === null;
}

/** Returns all real recorded foley sound effects from the licensed library in a stable, grouped order. */
export function realSoundEffects(items: readonly RawLibraryItem[] = currentSoundtrackLibrary().items): FoleyEffectItem[] {
  const groupOrder: Record<FoleyGroup, number> = { cuts: 0, paper: 1, hits: 2 };
  return items
    .filter(isRealSoundEffect)
    .map((item): FoleyEffectItem => ({
      id: item.id,
      title: item.title,
      durationSec: item.durationSec,
      sha256: item.sha256,
      url: item.url,
      ...(item.archivePath ? { archivePath: item.archivePath } : {}),
      roles: item.roles,
      moods: item.moods,
      group: foleyGroupOf(item),
    }))
    .sort((a, b) => groupOrder[a.group] - groupOrder[b.group] || a.title.localeCompare(b.title));
}

/** Finds a real recorded foley sound effect by id, or undefined for synthetic, music, credit-required, or unknown ids. */
export function findRealSoundEffect(
  id: string,
  items: readonly RawLibraryItem[] = currentSoundtrackLibrary().items,
): FoleyEffectItem | undefined {
  return realSoundEffects(items).find((item) => item.id === id);
}

/** Plain-word display title for any sound effect id in the library (falls back to the id). */
export function soundEffectTitle(
  id: string,
  items: readonly RawLibraryItem[] = currentSoundtrackLibrary().items,
): string {
  return items.find((item) => item.id === id)?.title ?? id;
}
