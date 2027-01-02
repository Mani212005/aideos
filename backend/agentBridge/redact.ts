/**
 * File Description: Shared secret, email, and base64 redaction helpers used by both the live work view and the lasting per-film JSONL run log so neither leaks credentials or huge inline blobs.
 * Inputs and outputs: raw strings or tool argument records -> redacted, length-bounded text or records.
 * Used by: backend/agentBridge/liveActivity.ts, backend/agentBridge/runLog.ts, backend/agentBridge/runLog.test.ts.
 */

const SECRET_KEY_RE = /(?:api[_-]?key|token|secret|password|authorization|cookie|credential)/i;
const SECRET_VALUE_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const DATA_URL_RE = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{64,}/gi;
const DEFAULT_MAX_ARRAY_ITEMS = 25;
const MAX_NESTING_DEPTH = 6;

/** Redacts secret-like tokens, emails, and base64 image payloads and bounds length. */
export function redactText(raw: string, maxChars = 1200): string {
  const cleaned = raw
    .replace(DATA_URL_RE, "[image data omitted]")
    .replace(SECRET_VALUE_RE, "[redacted]")
    .replace(EMAIL_RE, "[redacted-email]");
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 3)}...`;
}

function redactStringValue(value: string, maxValueChars: number): string {
  return value.length > maxValueChars
    ? `${redactText(value, Math.max(40, maxValueChars - 24))} (${value.length} chars)`
    : redactText(value, maxValueChars);
}

function redactObjectEntries(
  input: Record<string, unknown>,
  maxValueChars: number,
  maxArrayItems: number,
  depth: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    out[key] = SECRET_KEY_RE.test(key)
      ? "[redacted]"
      : redactValue(value, maxValueChars, maxArrayItems, depth + 1);
  }
  return out;
}

function redactValue(
  value: unknown,
  maxValueChars: number,
  maxArrayItems: number,
  depth: number,
): unknown {
  if (typeof value === "string") {
    return redactStringValue(value, maxValueChars);
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_NESTING_DEPTH) return `[${value.length} items omitted]`;
    const limit = Math.max(1, maxArrayItems);
    const kept = value
      .slice(0, limit)
      .map((item) => redactValue(item, maxValueChars, maxArrayItems, depth + 1));
    if (value.length > limit) {
      kept.push(`[... ${value.length - limit} more items]`);
    }
    return kept;
  }
  if (value && typeof value === "object") {
    if (depth >= MAX_NESTING_DEPTH) return "[object omitted]";
    return redactObjectEntries(value as Record<string, unknown>, maxValueChars, maxArrayItems, depth);
  }
  return value;
}

/** Recursively redacts sensitive keys, arrays, and huge inline strings from a tool argument object. */
export function redactRecord(
  input: Record<string, unknown> | undefined,
  maxValueChars = 400,
  maxArrayItems = DEFAULT_MAX_ARRAY_ITEMS,
): Record<string, unknown> | undefined {
  if (!input || Object.keys(input).length === 0) return undefined;
  return redactObjectEntries(input, maxValueChars, maxArrayItems, 0);
}

/** Formats redacted tool arguments as bounded JSON for display in the live work view. */
export function formatRedactedArgs(input: Record<string, unknown> | undefined, maxChars = 2000): string | undefined {
  const scrubbed = redactRecord(input, 500);
  if (!scrubbed) return undefined;
  try {
    return redactText(JSON.stringify(scrubbed, null, 2), maxChars);
  } catch {
    return undefined;
  }
}
