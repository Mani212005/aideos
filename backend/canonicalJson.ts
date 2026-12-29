/**
 * File Description: Serializes any JSON value with its object keys sorted, so equal content gives equal text.
 * Inputs and outputs: a JSON value -> its canonical text, without indentation.
 * Used by: backend/renderFilmHash.ts, backend/farm/taskSpec.ts, backend/farm/submit.ts, backend/blocking/hash.ts.
 */

/** Serializes any JSON value with object keys sorted, so equal content gives equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner) => {
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      return Object.fromEntries(
        Object.keys(inner)
          .sort()
          .map((key) => [key, (inner as Record<string, unknown>)[key]]),
      );
    }
    return inner;
  });
}
