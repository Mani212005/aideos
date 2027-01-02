/**
 * File Description: Type declarations for scripts/proof/scenario.mjs.
 * Inputs and outputs: Proof scenario source and PR body strings -> typed validation results.
 * Used by: scripts/proof/pr.test.ts.
 */

export const MODEL_CHANGE_PREFIXES: readonly string[];

export function touchesModelCode(files: readonly string[]): boolean;
export function parseStandInHeader(source: string, file?: string): { standIn: string; isNone: boolean };
export function findStandInFindings(source: string): Array<{ kind: "model" | "other"; label: string }>;
export function checkScenarioSource(
  source: string,
  options?: { file?: string; requireRealModel?: boolean },
): { standIn: string; isNone: boolean; findings: Array<{ kind: "model" | "other"; label: string }> };
export function checkPrHonestyLines(body: string): { shown: string; standIn: string; notShown: string };
export function parseRecordingMeta(description: unknown): { demo: string; standIn: string } | null;
