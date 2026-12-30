/**
 * File Description: Renderer-independent look contract ledger and design judgment transitions.
 * Inputs and outputs: planned items and measured evidence -> legal item states and acceptance decisions.
 * Used by: designSpec/build.ts, designSpec/designer.ts and pipeline/run.ts.
 */


import type { Film } from "../../src/dl/schema";
import { assertAiAllowed } from "../noAiGuard";
import type { DesignSpec } from "../designSpec/spec";
import type { LookPlan } from "./schema";
import type { Cues } from "../sceneKit/timing";
import type { VisualChoices } from "../pipeline/visualChoices";
import { resolveCue } from "../designSpec/cues";
import { CAMERA_CUE_LANDING_TOLERANCE_SECONDS } from "../../src/dl/scene/cameraTrack";

export type PlanItemState = "planned" | "bound" | "realized" | "dropped";
export type PlanItemKind = "cast" | "change" | "camera" | "device" | "motion";

export interface PlanItem {
  id: string;
  kind: PlanItemKind;
  subject: string;
  state: PlanItemState;
  reason: string;
  binding?: string;
}

export type PlanItemEvent =
  | { type: "bind"; binding: string; reason: string }
  | { type: "realize"; reason: string }
  | { type: "drop"; reason: string };

// Creates the initial row for one independently enforceable look intention.
export function plannedItem(id: string, kind: PlanItemKind, subject: string): PlanItem {
  return { id, kind, subject, state: "planned", reason: "awaiting design evidence" };
}

// Applies only legal ledger transitions, keeping terminal rows immutable until the next build.
export function transitionPlanItem(item: PlanItem, event: PlanItemEvent): PlanItem {
  const legal = event.type === "bind" ? item.state === "planned"
    : event.type === "realize" ? item.state === "bound"
      : item.state === "planned" || item.state === "bound";
  if (!legal) throw new Error(`look contract ${item.id}: cannot ${event.type} from ${item.state}`);
  if (!event.reason.trim()) throw new Error(`look contract ${item.id}: a transition needs a reason`);
  if (event.type === "bind" && !event.binding.trim()) throw new Error(`look contract ${item.id}: binding is empty`);
  return { ...item, state: event.type === "bind" ? "bound" : event.type === "realize" ? "realized" : "dropped",
    reason: event.reason, ...(event.type === "bind" ? { binding: event.binding } : {}) };
}

// Reports every unresolved or dropped intention, so an empty error list proves full realization.
export function contractErrors(ledger: readonly PlanItem[]): string[] {
  return ledger.filter((item) => item.state !== "realized").map((item) =>
    `${item.id}: ${item.reason}`);
}

export interface CameraEvidence { frame: number; focus?: string }

// Binds only keyframes inside the shared cue tolerance, preferring the closest eligible pose.
export function matchCameraPose(target: CameraEvidence, poses: readonly CameraEvidence[], toleranceFrames: number): CameraEvidence | undefined {
  return poses.filter((pose) => Math.abs(pose.frame - target.frame) <= toleranceFrames)
    .reduce<CameraEvidence | undefined>((nearest, pose) => !nearest ||
      Math.abs(pose.frame - target.frame) < Math.abs(nearest.frame - target.frame) ? pose : nearest, undefined);
}

/** What the design check needs of each planned camera pose: its frame, its focus and the focus of the authored pose that lands within the shared cue tolerance of it. Frames past the last frame count as the last frame when matching, as the contract does. */
export function cameraTargetsFor(
  planned: ReadonlyArray<{ at: Parameters<typeof resolveCue>[0]; focus?: string }>,
  authored: readonly CameraEvidence[],
  cues: Cues,
  fps: number,
): Array<{ frame: number; focus: string | undefined; authoredFocus: string | undefined }> {
  const last = cues.durationFrames - 1;
  const clamped = authored.map((pose) => ({ ...pose, frame: Math.min(pose.frame, last) }));
  return planned.map((pose) => {
    const frame = resolveCue(pose.at, cues);
    return { frame, focus: pose.focus, authoredFocus: matchCameraPose({ frame: Math.min(frame, last), focus: pose.focus }, clamped, CAMERA_CUE_LANDING_TOLERANCE_SECONDS * fps)?.focus };
  });
}

export type JudgeState = "passed" | "failed" | "skipped";

/** Minimal outcome returned by an external visual judge runner. */
interface DesignJudgeResult {
  filmId: string;
  passed: boolean | null;
  skipped?: string;
}

/** Injectable hook for an independent visual judge; absent runs record "skipped" (not judged). */
export type DesignJudgeRunner = (filmId: string) => Promise<DesignJudgeResult>;

// Turns the evidence of a visual judge into a ruling: skipped when it has no verdict, otherwise passed or failed.
export function judgeBuiltDesign(evidence: { passed: boolean | null; skipped?: string }): { judge: JudgeState; reason: string } {
  assertAiAllowed("judgeBuiltDesign");
  const judge: JudgeState = evidence.skipped || evidence.passed === null ? "skipped" : evidence.passed ? "passed" : "failed";
  return { judge, reason: evidence.skipped ?? (judge === "skipped" ? "visual judgment unavailable" : `design judge ${judge}`) };
}

// Keeps unavailable visual evidence distinct from passing evidence and blocks failed designs.
export function designAcceptance(judge: JudgeState): "accepted" | "needs_design" | "unjudged" {
  return judge === "passed" ? "accepted" : judge === "failed" ? "needs_design" : "unjudged";
}

export interface LookEvidence {
  idsByAsset: ReadonlyMap<string, readonly string[]>;
  cues: Cues;
  choices: VisualChoices["shots"];
  collapsed?: ReadonlyMap<string, number>;
}

// Binds each planned intention to authored evidence, preserving a row and a reason for every refusal.
export function bindLookContract(film: Film, spec: DesignSpec, plan: LookPlan, evidence: LookEvidence): { ledger: PlanItem[]; errors: string[] } {
  const ledger: PlanItem[] = [], errors: string[] = [];
  const { idsByAsset, cues } = evidence;
  // Records one intention even when resolving its evidence throws.
  const assess = (id: string, kind: PlanItemKind, subject: string, verify: () => string | undefined): void => {
    const row = plannedItem(id, kind, subject);
    let reason: string | undefined;
    try { reason = verify(); } catch (error) { reason = error instanceof Error ? error.message : String(error); }
    ledger.push(transitionPlanItem(row, reason ? { type: "drop", reason } : { type: "bind", binding: subject, reason: "authored evidence matches the plan" }));
    if (reason) errors.push(reason);
  };
  // Tests whether a changing clip actually targets the planned cast object.
  const carries = (id: string, clip: DesignSpec["clips"][number]): boolean =>
    clip.from !== clip.to && (id === clip.asset || !!idsByAsset.get(clip.asset)?.includes(id) && clip.targets.some((target) => target === id || target === "*"));
  const stage3dObjects = new Map((spec.stage3d?.objects ?? []).map((obj) => [obj.id, obj]));
  for (const item of plan.film.cast) {
    assess(`cast:${item.id}`, "cast", item.id, () => {
      if (!idsByAsset.has(item.id) && !stage3dObjects.has(item.id) && ![...idsByAsset.values()].some((ids) => ids.includes(item.id))) return `look cast "${item.id}" has no asset, 3D stage object or SVG element in design.json`;
      return undefined;
    });
    item.changes.forEach((change, index) => assess(`change:${item.id}:${index}`, "change", `${item.id} at ${change.at}`, () => {
      const hasClip = spec.clips.some((clip) => carries(item.id, clip) && resolveCue(clip.start, cues) < cues.to(change.at) && resolveCue(clip.end, cues) >= cues.from(change.at));
      const hasStage3dMotion = (stage3dObjects.get(item.id)?.motion ?? []).some((clip) => clip.from !== clip.to && resolveCue(clip.start, cues) < cues.to(change.at) && resolveCue(clip.end, cues) >= cues.from(change.at));
      return hasClip || hasStage3dMotion ? undefined : `look change ${item.id} at ${change.at}: planned state "${change.state ?? change.how}" has no changing clip`;
    }));
  }
  for (const shot of plan.shots) {
    if (evidence.collapsed?.has(shot.id)) continue;
    if (shot.treatment === "scene") {
      assess(`motion:${shot.id}`, "motion", shot.id, () => {
        let cue: number;
        try {
          cue = film.production?.timeSource?.kind === "shots" ? resolveCue(shot.cue, cues) : cues.word(shot.id, shot.cue);
        } catch {
          return `look scene shot "${shot.id}" cue "${shot.cue}" could not be resolved on the film timeline`;
        }
        const timely = spec.clips.some((clip) => {
          const frame = resolveCue(clip.start, cues);
          return shot.carries.some((id) => carries(id, clip)) && frame >= cues.from(shot.id) && frame < cues.to(shot.id) && Math.abs(frame - cue) / film.fps <= 0.4;
        }) || shot.carries.some((id) => (stage3dObjects.get(id)?.motion ?? []).some((clip) => {
          const frame = resolveCue(clip.start, cues);
          return clip.from !== clip.to && frame >= cues.from(shot.id) && frame < cues.to(shot.id) && Math.abs(frame - cue) / film.fps <= 0.4;
        }));
        return timely ? undefined : `look scene shot "${shot.id}" cue "${shot.cue}" needs a changing clip on a carried object starting within 0.4s of the cue`;
      });
    }
    if (shot.treatment === "device") assess(`device:${shot.id}:${shot.device}`, "device", shot.device ?? shot.id, () => {
      const override = spec.shots?.[shot.id];
      if (override?.stage === "inset" && override.blocks?.some((block) => block.c === shot.device)) return undefined;
      const choice = evidence.choices[shot.id];
      const reason = choice?.device?.state === "refused" && (choice.rawChoice ?? choice.visual) === shot.device ? `; ${choice.device.reason}` : "";
      return `look device shot "${shot.id}" needs a matching "${shot.device}" shots override with stage "inset"${reason}; edit the look plan to change this intention`;
    });
  }
  plan.film.camera.forEach((pose, index) => assess(`camera:${index}`, "camera", pose.at, () => {
    const authored = spec.camera?.map((candidate) => ({ frame: Math.min(resolveCue(candidate.at, cues), cues.durationFrames - 1), focus: candidate.focus })) ?? [];
    if (!authored.length) return "look camera poses require camera keyframes in design.json";
    const target = { frame: Math.min(resolveCue(pose.at, cues), cues.durationFrames - 1), focus: pose.focus };
    const match = matchCameraPose(target, authored, CAMERA_CUE_LANDING_TOLERANCE_SECONDS * film.fps);
    if (!match) return `look camera ${index} at ${pose.at}: no camera keyframe within ${CAMERA_CUE_LANDING_TOLERANCE_SECONDS}s of planned cue`;
    if (pose.focus && pose.focus !== match.focus) return `look camera ${index} at ${pose.at}: authored pose does not focus on "${pose.focus}"`;
    return undefined;
  }));
  return { ledger, errors };
}

// Advances bound intentions only after the compiled design passes its measured checks.
export function realizeLookContract(ledger: readonly PlanItem[], failures: ReadonlyMap<string, string> = new Map()): PlanItem[] {
  return ledger.map((item) => item.state !== "bound" ? item : transitionPlanItem(item,
    failures.has(item.id) ? { type: "drop", reason: failures.get(item.id)! } : { type: "realize", reason: "compiled design satisfies the planned intention" }));
}
