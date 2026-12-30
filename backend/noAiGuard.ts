/**
 * File Description: Runtime guard that refuses any AI model, agent dispatch, look/design/reel authoring or visual judge call when AIDEOS_FORBID_AI=1 (used by the release tool).
 * Inputs and outputs: caller description and process environment -> throws immediately when AIDEOS_FORBID_AI=1.
 * Used by: scripts/release.ts, backend/aideosConfig.ts, backend/agentBridge/dispatcher.ts, backend/agentRun/runner.ts, backend/designSpec/designer.ts, backend/reelCut/writer.ts, backend/lookPlan/contract.ts.
 */

import { environment } from "./env";

/** Environment flag that forbids any AI or agent call in this process and its children. */
export const AI_FORBIDDEN_ENV = "AIDEOS_FORBID_AI";

/** Throws immediately when AIDEOS_FORBID_AI=1 so release runs can never start an AI call, agent or judge. */
export function assertAiAllowed(what: string, env: NodeJS.ProcessEnv = environment): void {
  if (env[AI_FORBIDDEN_ENV] === "1") {
    throw new Error(`AI call refused (${AI_FORBIDDEN_ENV}=1): ${what}`);
  }
}
