/**
 * File Description: Pluggable Lens registry mapping Lens IDs to their self-contained LensAdapter implementations.
 * Inputs and outputs: Lens IDs or custom LensAdapters -> resolved LensAdapter instances and sorted LensDescriptor listings.
 * Used by: backend/cinema/lenses/index.ts, backend/cinema/runner.ts, and backend/cinema/lenses/lenses.test.ts.
 */

import { expressive2DLens } from "./expressive-2d/runner";
import { liveStageLens } from "./live-stage/runner";
import { miniatureSetLens } from "./miniature-set/runner";
import { paintersDeskLens } from "./painters-desk/runner";
import type { LensAdapter, LensDescriptor } from "./types";

const registry = new Map<string, LensAdapter<unknown>>([
  [liveStageLens.descriptor.id, liveStageLens as LensAdapter<unknown>],
  [expressive2DLens.descriptor.id, expressive2DLens as LensAdapter<unknown>],
  [miniatureSetLens.descriptor.id, miniatureSetLens as LensAdapter<unknown>],
  [paintersDeskLens.descriptor.id, paintersDeskLens as LensAdapter<unknown>],
]);

// Registers a custom or plugin LensAdapter dynamically by its descriptor ID.
export function registerLens<TSpec>(adapter: LensAdapter<TSpec>): void {
  if (!adapter?.descriptor?.id) {
    throw new Error("Cannot register a LensAdapter without a non-empty descriptor.id");
  }
  registry.set(adapter.descriptor.id, adapter as LensAdapter<unknown>);
}

// Returns true when a Lens with the given ID is currently registered.
export function isLensRegistered(id: string): boolean {
  return registry.has(id);
}

// Looks up a registered LensAdapter by ID, throwing a clear message listing valid Lenses when missing.
export function getLens<TSpec = unknown>(id: string): LensAdapter<TSpec> {
  const lens = registry.get(id);
  if (!lens) {
    throw new Error(`Unknown Lens "${id}". Registered lenses: ${[...registry.keys()].join(", ")}`);
  }
  return lens as LensAdapter<TSpec>;
}

// Returns descriptors for all registered Lenses ordered by lensNumber.
export function listLenses(): LensDescriptor[] {
  return [...registry.values()]
    .map((l) => l.descriptor)
    .sort((a, b) => a.lensNumber - b.lensNumber);
}
