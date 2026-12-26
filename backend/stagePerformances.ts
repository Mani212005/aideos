/**
 * File Description: What the performers on a Three stage do, read from the film's own data: who holds which prop, and from which frame. It lies below the review, the sound and the export gate, so none of them needs another one to know it.
 * Inputs and outputs: a scene -> identity, contact frame and prop holder of every performance.
 * Used by: backend/review/source.ts, backend/designSpec/soundtrack.ts, backend/exportGate/events.ts.
 */

import { resolveStageCharacter } from "../src/dl/characters/resolve";
import { rigFromCharacter } from "../src/dl/characters/rig";
import { createPerformanceEvaluator } from "../src/dl/performance/evaluate";
import { characterIdentity } from "../src/dl/scene/stageFacts";
import type { Scene } from "../src/dl/scene/types";

/** One stage performance as it is measured from film data. */
export interface PerformanceFacts {
  id: string;
  action: string;
  actor: string;
  prop: string;
  /** The embedded character's identity, or null when the cast does not resolve to a verified spec. */
  character: ReturnType<typeof characterIdentity> | null;
  decisive: { shotId: string; phrase: string; edge: "start" | "end"; event: string; recordedFrame: number };
  /** First film frame the evaluated action holds the prop; null when it never does. */
  contactFrame: number | null;
  /** Evaluator attachment and holder at action start, actual contact and settled hold. */
  ownership: {
    atStart: { mode: "airborne" | "attached"; holder: string | null } | null;
    atContact: { mode: "airborne" | "attached"; holder: string | null } | null;
    afterState: { mode: "airborne" | "attached"; holder: string | null } | null;
  };
  startFrame: number;
  holdFromFrame: number;
  afterState: string;
  /** Cast ids projected inside the reviewed output at the contact frame. */
  presentAtContact: string[];
}

// Reads each stage performance's identity and the first frame its own evaluator holds the prop.
export function stagePerformances(scene: Scene): PerformanceFacts[] {
  return (scene.performances ?? []).map((p) => {
    const actor = scene.cast?.find((c) => c.id === p.actor);
    const resolved = actor?.kind === "character" ? resolveStageCharacter(actor) : undefined;
    let contactFrame: number | null = null;
    let ownership: PerformanceFacts["ownership"] = { atStart: null, atContact: null, afterState: null };
    if (resolved) {
      const evaluate = createPerformanceEvaluator(rigFromCharacter(resolved.spec), p.data);
      // Returns the evaluator's prop attachment state and holder at one action frame.
      const ownershipAt = (frame: number) => {
        const mode = evaluate(frame).contact.mode;
        return { mode, holder: mode === "attached" ? p.actor : null };
      };
      ownership = { atStart: ownershipAt(p.data.fromFrame), atContact: null, afterState: ownershipAt(p.data.holdFromFrame) };
      for (let f = Math.max(0, Math.floor(p.data.fromFrame)); f <= Math.min(scene.durationFrames - 1, Math.ceil(p.data.toFrame)); f++) {
        const state = evaluate(f);
        if (state.contact.mode === "attached") {
          contactFrame = f;
          ownership.atContact = { mode: state.contact.mode, holder: p.actor };
          break;
        }
      }
    }
    return {
      id: p.id, action: p.action, actor: p.actor, prop: p.prop, character: resolved ? characterIdentity(resolved.spec) : null,
      decisive: { shotId: p.decisive.shotId, phrase: p.decisive.phrase, edge: p.decisive.edge, event: p.decisive.event, recordedFrame: p.decisive.frame },
      contactFrame, ownership, startFrame: p.data.fromFrame, holdFromFrame: p.data.holdFromFrame, afterState: p.afterState, presentAtContact: [],
    };
  });
}

// Lists the frames at which a Three stage performer takes hold of its prop.
export function stageContactFrames(scene: Scene): number[] {
  return stagePerformances(scene).flatMap((performance) => performance.contactFrame === null ? [] : [performance.contactFrame]);
}
