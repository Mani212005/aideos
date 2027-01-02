/**
 * File Description: Type declarations for scripts/proof/scenario.mjs.
 * Inputs and outputs: Proof scenario source, PR body strings, and changed file lists -> typed validation results.
 * Used by: scripts/proof/pr.test.ts.
 */

export const MODEL_CHANGE_PREFIXES: readonly string[];
export const PROOF_SYSTEM_FILES: ReadonlySet<string>;

export function touchesModelCode(files: readonly string[]): boolean;
export function isProofSystemFile(file: string, ciDiffTouchesProof?: boolean): boolean;
export function assertProofChangesAlone(files: readonly string[], ciDiffTouchesProof?: boolean): void;
export function parseStandInHeader(source: string, file?: string): { standIn: string; isNone: boolean };
export function findStandInFindings(source: string): Array<{ kind: "model" | "audio" | "other"; label: string }>;
export function checkScenarioSource(
  source: string,
  options?: { file?: string; requireRealModel?: boolean; rootDir?: string; readFile?: (relPath: string) => string | null },
): { standIn: string; isNone: boolean; findings: Array<{ kind: "model" | "audio" | "other"; label: string }> };
export function checkHowItShowsLines(body: string, durationSec?: number): Array<{ text: string; seconds: number[] }>;
export function checkPrHonestyLines(
  body: string,
  durationSec?: number,
): { howItShows: Array<{ text: string; seconds: number[] }>; shown: string; standIn: string; notShown: string };
export function parseRecordingMeta(
  description: unknown,
): { source: "mac" | "recorder"; demo: string; standIn: string; speed?: string } | null;
