/**
 * File Description: Type declarations for scripts/check_pr_title.mjs so TypeScript tests can import validatePrTitle cleanly.
 * Inputs and outputs: PR title string -> typed validation result.
 * Used by: scripts/check_pr_title.test.ts.
 */

export declare const ALLOWED_PR_TYPES: readonly string[];

export type PrTitleResult =
  | { ok: true; type: string; scope: string | null; breaking: boolean; subject: string }
  | { ok: false; reason: string };

export declare function validatePrTitle(rawTitle: unknown): PrTitleResult;
