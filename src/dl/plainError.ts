/**
 * File Description: Single shared browser-safe error translator for chat, team cards, and the storyboard view: keeps sentences the Studio already wrote in plain words verbatim, gives empty paid balances their own guidance, turns raw model notes and validator/parse/timeout/system errors into calm three-part user guidance (what happened, what is safe, what to press), and always names the button that is actually shown.
 * Inputs and outputs: raw error string and context (chat, team, or storyboard; whether changes or alternatives exist; exact visible retry button label or null) -> PlainError fields and a compact one-line summary.
 * Used by: src/storyboard/storyboardSlots.ts, editor/src/components/chat/plainError.ts, editor/src/components/chat/PlainErrorBox.tsx, editor/src/components/team/TeamCard.tsx, editor/src/components/chat/FilmChat.tsx, backend/agentBridge/liveActivity.test.ts.
 */

export interface PlainErrorContext {
  kind: "team" | "chat" | "storyboard";
  hasChanges?: boolean;
  hasAlternatives?: boolean;
  /** Exact label of the retry button visibly shown with this error, or null when no retry button is present. */
  retryLabel?: string | null;
}

export interface PlainError {
  whatHappened: string;
  whatIsSafe: string;
  whatToPress: string;
  raw: string;
}

const RAW_TECHNICAL_RE =
  /\b(?:zod|zoderror|invalid_union|invalid_type|text-validator|clobbering|one-frame|parallel writes|wave \d|json[- ]?rpc|unexpected token|syntaxerror|typeerror|referenceerror|rangeerror|enoent|econnrefused|econnreset|etimedout|eacces|enospc|sigterm|sigkill|stderr|exit code|traceback|exception|stack trace|mcp|tool_use|tool_result|session_id|aideos_[a-z_]+|viewbox|provider\.[a-z0-9_-]+|validation error|input_schema|json_schema|schema (?:mismatch|violation|validation|error)|(?:invalid|malformed) json|failed to parse json|parse error)\b/i;

const RAW_PROVIDER_RE =
  /(?:^\s*(?:error|http\s+[45]\d\d)\b|\b(?:401|402|429|500|502|503|529)\b|\b(?:insufficient (?:balance|funds|credits?)|insufficient_quota|credit balance is too low|billing hard limit|payment required|too many requests|rate_limit|overloaded_error|invalid[_ ]api[_ ]key|authentication_error|unauthorized|model not found:)\b|stopped:\s*the agent ran past its time limit|stopped after \d+ min|studio was restarted)/i;

const MONEY_RE =
  /\b(?:insufficient (?:balance|funds|credits?)|costs money|no money left|credit balance|billing|payment required|402)\b/i;

const LIMIT_RE =
  /\b(?:usage limit|allowance|quota|rate[- ]?limit|free-limit|used up for now|429|too many requests)\b/i;

const SIGN_IN_RE =
  /\b(?:signed out|sign in|logged in|unauthorized|invalid[_ ]api[_ ]key|authentication|401)\b/i;

const DISK_RE = /\b(?:disk is full|no room|disk space|disk full|enospc)\b/i;

const TAKEN_BACK_LINE =
  "What was changed in the design after its last build that passed was taken back, because the film does not have it.";

// Splits off known plain Studio trailer lines ("Still at work: ...", TAKEN_BACK) so the core message can be checked cleanly.
function splitStudioTrailers(raw: string): { primary: string; stillWorking: string | null; takenBack: boolean } {
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let stillWorking: string | null = null;
  let takenBack = false;
  const kept: string[] = [];
  for (const line of lines) {
    const match = /^Still at work:\s*(.+?)\.?$/i.exec(line);
    if (match) {
      stillWorking = match[1].trim();
      continue;
    }
    if (line === TAKEN_BACK_LINE) {
      takenBack = true;
      continue;
    }
    kept.push(line);
  }
  return { primary: kept.join("\n"), stillWorking, takenBack };
}

// True when the message is already a plain sentence written by the Studio itself (never raw model/system/provider text).
function isAlreadyPlainSentence(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes("\n") || trimmed.length > 240) return false;
  if (/[{}[\]`]|https?:\/\//i.test(trimmed)) return false;
  if (RAW_TECHNICAL_RE.test(trimmed)) return false;
  if (RAW_PROVIDER_RE.test(trimmed)) return false;
  if (/[.!?]$/.test(trimmed)) return true;
  if (/^(?:update\s+.+\s+or newer|.+is older than\s+\d)/i.test(trimmed)) return true;
  return false;
}

// Resolves the exact visible retry button label, or null when no retry button is shown.
function resolvedRetryLabel(context: PlainErrorContext): string | null {
  if (context.retryLabel !== undefined) return context.retryLabel;
  if (context.kind === "chat") return "Send again";
  if (context.kind === "storyboard") return "Try again";
  return "Go on";
}

// Builds plain "what to press" guidance that always names a button actually shown on screen.
function buildPressGuidance(
  category: "money" | "sign_in" | "disk" | "limit" | "closed" | "not_installed" | "default",
  context: PlainErrorContext,
): string {
  const retryButton = resolvedRetryLabel(context);

  if (category === "money") {
    return context.hasAlternatives
      ? "Pick a free model or another maker below, or add credit to that account."
      : "Switch to a free model or another maker, or add credit to that account.";
  }
  if (category === "sign_in") {
    return retryButton
      ? `Sign in on the Subscriptions screen, then press ${retryButton}.`
      : "Sign in on the Subscriptions screen, then try again.";
  }
  if (category === "disk") {
    return retryButton
      ? `Free up space on this Mac, then press ${retryButton}.`
      : "Free up space on this Mac, then try again.";
  }
  if (category === "limit") {
    if (context.hasAlternatives) {
      return "Pick another model below, or wait for your allowance to reset.";
    }
    return retryButton
      ? `Wait for your allowance to reset or switch models, then press ${retryButton}.`
      : "Wait for your allowance to reset or switch models, then try again.";
  }
  if (category === "not_installed") {
    return context.hasAlternatives
      ? "Pick another model below, or check the Subscriptions screen."
      : "Check your connection on the Subscriptions screen, then try again.";
  }
  if (category === "closed") {
    return retryButton
      ? `Press ${retryButton} to pick up where it left off.`
      : "Send a new message below to pick up where it left off.";
  }
  if (!retryButton) {
    return context.hasAlternatives
      ? "Pick another model below to try again."
      : "Send a new message below if you still want to do this.";
  }
  if (context.hasAlternatives) {
    return `Pick another model below, or press ${retryButton} to try again.`;
  }
  return context.kind === "chat"
    ? `Press ${retryButton} to try once more.`
    : `Press ${retryButton} to continue from where it stopped.`;
}

function pressCategoryFor(text: string): "money" | "sign_in" | "disk" | "limit" | "closed" | "default" {
  if (MONEY_RE.test(text)) return "money";
  if (SIGN_IN_RE.test(text)) return "sign_in";
  if (DISK_RE.test(text)) return "disk";
  if (LIMIT_RE.test(text)) return "limit";
  if (/studio was closed|studio was restarted|studio closed/i.test(text)) return "closed";
  return "default";
}

/** Translates raw model notes or system errors into plain words: what happened, what is safe, and what to press. Plain Studio sentences stay verbatim. */
export function explainError(rawInput: string | undefined, context: PlainErrorContext): PlainError {
  const raw = (rawInput ?? "").trim();
  const { primary, stillWorking, takenBack } = splitStudioTrailers(raw);
  const target = primary || raw;
  const lower = target.toLowerCase();

  const stillClause = stillWorking
    ? ` ${stillWorking} is still finishing and whatever it saves stays in the film.`
    : "";
  const takenBackClause = takenBack
    ? " Unbuilt design edits from this attempt were taken back so the film stays consistent."
    : "";
  const defaultSafe =
    context.kind === "team" || context.kind === "storyboard"
      ? `Everything already saved in your film and storyboard is safe.${takenBackClause}${stillClause}`
      : context.hasChanges
        ? `Earlier changes in your film are safe.${takenBackClause}`
        : `Your film was not changed.${takenBackClause}`;

  // 1. Text that the Studio already wrote in plain words stays verbatim - never rewritten into another meaning.
  if (isAlreadyPlainSentence(target)) {
    return {
      whatHappened: target,
      whatIsSafe: defaultSafe,
      whatToPress: buildPressGuidance(pressCategoryFor(target), context),
      raw,
    };
  }

  // 2. Empty paid balance / money errors are their own case: waiting never helps; offer a free model or another maker first.
  if (MONEY_RE.test(target)) {
    return {
      whatHappened: "This model costs money and its account balance is empty.",
      whatIsSafe: defaultSafe,
      whatToPress: buildPressGuidance("money", context),
      raw,
    };
  }

  if (/ran past its time limit|went silent|timed out|timeout|etimedout|stopped responding|stopped after \d+ min/i.test(target)) {
    return {
      whatHappened: "The model stopped because it ran out of time or went silent.",
      whatIsSafe: defaultSafe,
      whatToPress: buildPressGuidance("default", context),
      raw,
    };
  }

  if (LIMIT_RE.test(target)) {
    return {
      whatHappened: "This model reached its usage limit.",
      whatIsSafe: defaultSafe,
      whatToPress: buildPressGuidance("limit", context),
      raw,
    };
  }

  if (SIGN_IN_RE.test(target)) {
    return {
      whatHappened: "This model is signed out.",
      whatIsSafe: defaultSafe,
      whatToPress: buildPressGuidance("sign_in", context),
      raw,
    };
  }

  if (DISK_RE.test(target)) {
    return {
      whatHappened: "This Mac ran out of free disk space.",
      whatIsSafe: defaultSafe,
      whatToPress: buildPressGuidance("disk", context),
      raw,
    };
  }

  if (/studio was closed|studio was restarted|studio closed/i.test(target)) {
    return {
      whatHappened: "The Studio closed before this finished.",
      whatIsSafe: defaultSafe,
      whatToPress: buildPressGuidance("closed", context),
      raw,
    };
  }

  if (/not installed|not on this mac|enoent.*spawn|spawn.*enoent|could not start/i.test(lower)) {
    return {
      whatHappened: "This maker could not be started on this Mac.",
      whatIsSafe: defaultSafe,
      whatToPress: buildPressGuidance("not_installed", context),
      raw,
    };
  }

  if (/ended without an answer|stopped without an answer|exited before/i.test(target)) {
    return {
      whatHappened: "The model stopped before giving a finished answer.",
      whatIsSafe: defaultSafe,
      whatToPress: buildPressGuidance("default", context),
      raw,
    };
  }

  if (
    /invalid film|\bzod(?:error)?\b|\binvalid_(?:union|type)\b|text-validator|clobbering|aideos_[a-z_]+|viewbox|validation error|(?:input|json)_schema|schema (?:mismatch|violation|validation|error)|(?:invalid|malformed) json|failed to parse json|unexpected token.*json|json[- ]?rpc/i.test(
      target,
    )
  ) {
    return {
      whatHappened: "The model hit a check failure while updating the film and stopped.",
      whatIsSafe: defaultSafe,
      whatToPress: buildPressGuidance("default", context),
      raw,
    };
  }

  return {
    whatHappened: "The model ran into a problem and could not finish this step.",
    whatIsSafe: defaultSafe,
    whatToPress: buildPressGuidance("default", context),
    raw,
  };
}

/** One-line plain failure summary for compact job rows and storyboard headers (never leaks raw model notes or validator/schema errors). */
export function plainErrorSummary(rawInput: string | undefined): string {
  return explainError(rawInput, { kind: "team" }).whatHappened;
}
