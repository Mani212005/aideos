/**
 * File Description: Rejects unsupported or inconsistent v2 cast/performance contracts, unverified character specs, legacy actors and an opt-in lit look on a stage that cannot carry it (no Three stage, or dots-v1).
 * Inputs and outputs: Scene -> stage diagnostics naming cast, character field, action and cue.
 * Used by: validateScene, design compiler and ThreeStage (which refuses to allocate geometry for an invalid stage).
 */
import { castSchema, LEGACY_P0_RESOURCE_HASH, performanceSchema, type StageCast } from "./stageContract";
import { DOT_RESOURCE_HASH, STAGE_RESOURCE_HASH } from "./rigs/registry";
import { createPerformanceEvaluator } from "../performance/evaluate";
import { critiquePerformance } from "../performance/critique";
import { IONA_RIG } from "../performance/iona";
import { RECEIVE_EXPRESSIONS, RECEIVE_SECONDARY_CHANNELS } from "../performance/receive";
import { actionCompatibility, formatIssues, parseCharacter } from "../characters/validate";
import { characterRigId } from "../characters/hash";
import { rigFromCharacter } from "../characters/rig";
import { isLegacyIonaReference, resolveCharacterSpec } from "../characters/resolve";
import type { CharacterSpec } from "../characters/schema";
import { stageTreatmentSchema, treatmentSpanSchema } from "./materials/treatment";
import type { Scene } from "./types";

/** What receive-v1 needs from any character that performs it. */
export const RECEIVE_NEEDS = { action: "receive-v1", expressions: RECEIVE_EXPRESSIONS, channels: RECEIVE_SECONDARY_CHANNELS } as const;

// Rejects missing bundled SVG planes rather than rendering the legacy placeholder as stage evidence.
export function validateStageSvgResources(scene: Scene, sources: Record<string, string>): string[] {
  // A picture plane is checked against its own file (validateSceneNode), not the SVG sources.
  return scene.renderer === "three" ? [scene.background, ...scene.props].flatMap((a) => a.raster || (a.svgSource && sources[a.svgSource]?.trim()) ? [] : [`Three stage ${a.assetId}: missing SVG resource ${a.svgSource}.`]) : [];
}

// Verifies one resolved character spec: schema, semantics, content hash and receive compatibility.
export function validateCastCharacter(cast: Extract<StageCast, { kind: "character" }>): string[] {
  const character = resolveCharacterSpec(cast);
  if (!character) return [`cast ${cast.id}: unsupported legacy character reference.`];
  const where = `cast ${cast.id} character ${character.id}`;
  const parsed = parseCharacter(character, { requireHash: true });
  if (!parsed.spec) return formatIssues(parsed.errors, `${where}: `);
  const compatibility = actionCompatibility(parsed.spec, RECEIVE_NEEDS);
  return [...formatIssues(parsed.errors, `${where}: `), ...formatIssues(compatibility.errors, `${where}: `)];
}

// Validates the stage's cast, every performer's verified character and each receive's numerical obligations.
export function validateStage(scene: Scene): string[] {
  const errors: string[] = [];
  if (scene.renderer !== "three") {
    if (scene.cast?.length || scene.performances?.length || scene.treatment || scene.treatments?.length || scene.treatmentResourceHash) errors.push("Three cast, performances and treatment require renderer three.");
    if (scene.lit) errors.push("scene.lit: the lit look lights a Three stage; it requires renderer three.");
    return errors;
  }
  if (scene.treatment !== undefined && !stageTreatmentSchema.safeParse(scene.treatment).success) errors.push("scene.treatment: expected cel-v1 or dots-v1.");
  const usesDots = scene.treatment === "dots-v1" || scene.treatments?.some((span) => span.treatment === "dots-v1") || scene.cast?.some((c) => c.treatment === "dots-v1");
  if (usesDots && scene.treatmentResourceHash !== DOT_RESOURCE_HASH) errors.push("scene.treatmentResourceHash: incompatible dots resources; rebuild the design.");
  if (scene.lit && usesDots) errors.push("scene.lit: the lit look draws only cel-v1 stages; this stage uses dots-v1.");
  let previousEnd = 0;
  for (const [i, span] of (scene.treatments ?? []).entries()) {
    const parsed = treatmentSpanSchema.safeParse(span);
    if (!parsed.success) errors.push(...parsed.error.issues.map((issue) => `scene.treatments.${i}.${issue.path.join(".")}: ${issue.message}`));
    if (span.startFrame < previousEnd || span.endFrame <= span.startFrame || span.endFrame > scene.durationFrames) errors.push(`scene.treatments.${i}: spans must be ordered, nonoverlapping and inside the film.`);
    previousEnd = span.endFrame;
  }
  if (scene.sceneSize.w !== 1920 || scene.sceneSize.h !== 1920) errors.push("Three stage requires the shared 1920 square.");
  if (!scene.performances?.length) errors.push("Three stage requires at least one receive performance.");
  const ids = new Set([scene.background.assetId, ...scene.props.map((p) => p.assetId)]);
  const legacyCharacters = (scene.cast ?? []).filter((item) => item.kind === "character" && isLegacyIonaReference(item) && castSchema.safeParse(item).success);
  const legacyCharacterIds = new Set(legacyCharacters.map((item) => item.id));
  const legacyPropIds = new Set((scene.performances ?? []).flatMap((performance) => {
    const parsed = performanceSchema.safeParse(performance);
    return parsed.success && legacyCharacterIds.has(parsed.data.actor) ? [parsed.data.prop] : [];
  }));
  const verified = new Map<string, CharacterSpec>();
  for (const item of scene.cast ?? []) {
    const parsed = castSchema.safeParse(item);
    if (!parsed.success) { errors.push(`cast ${item.id}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"} ${i.message}`).join("; ")}`); continue; }
    if (ids.has(item.id)) errors.push(`Duplicate cast/asset id ${item.id}.`);
    ids.add(item.id);
    const legacyP0Entry = parsed.data.kind === "character" ? legacyCharacterIds.has(item.id) : legacyPropIds.has(item.id);
    if (item.resourceHash !== STAGE_RESOURCE_HASH && !(legacyP0Entry && item.resourceHash === LEGACY_P0_RESOURCE_HASH)) errors.push(`cast ${item.id}: missing or incompatible art/rig/material resource version.`);
    if (parsed.data.kind === "character") {
      const character = resolveCharacterSpec(parsed.data);
      if (!character) {
        errors.push(`cast ${item.id}: unsupported legacy character reference.`);
        continue;
      }
      const problems = validateCastCharacter(parsed.data);
      errors.push(...problems);
      if (!problems.length) verified.set(item.id, character);
    }
  }
  for (const prop of scene.props) if (!prop.plane) errors.push(`SVG ${prop.assetId}: three stage requires explicit background/foreground plane.`);
  const actors = new Set<string>(), props = new Set<string>();
  for (const p of scene.performances ?? []) {
    const parsed = performanceSchema.safeParse(p);
    if (!parsed.success) { errors.push(`performance ${p.id}: ${parsed.error.message}`); continue; }
    const actor = scene.cast?.find((c) => c.id === p.actor && c.kind === "character");
    if (!actor) errors.push(`performance ${p.id}: unknown character ${p.actor}.`);
    if (!scene.cast?.some((c) => c.id === p.prop && c.kind === "prop")) errors.push(`performance ${p.id}: unknown prop ${p.prop}.`);
    if (actors.has(p.actor)) errors.push(`performance ${p.id}: ${p.actor} already performs another receive; one writer per character.`);
    if (props.has(p.prop)) errors.push(`performance ${p.id}: prop ${p.prop} is already owned by another performance.`);
    actors.add(p.actor); props.add(p.prop);
    if (p.data.fps !== scene.fps) errors.push(`performance ${p.id}: action/film FPS mismatch.`);
    if (p.data.toFrame > scene.durationFrames || p.data.fromFrame < 0) errors.push(`performance ${p.id}: span exceeds narration.`);
    if (p.data.contact.frame !== p.decisive.frame) errors.push(`performance ${p.id}: contact differs from independent cue ${p.decisive.shotId}:"${p.decisive.phrase}".`);
    if (p.data.contact.frame - p.data.fromFrame < scene.fps) errors.push(`performance ${p.id}: preparation needs at least one second.`);
    if (Object.keys(p.data.secondary).sort().join(",") !== [...RECEIVE_SECONDARY_CHANNELS].sort().join(",")) errors.push(`performance ${p.id}: unsupported or missing secondary channel.`);
    const tracks = [p.data.root.position, p.data.root.rotation, ...Object.values(p.data.positions), ...Object.values(p.data.rotations), ...Object.values(p.data.secondary), ...p.data.constraints.flatMap((c) => [c.target, c.pole, ...(c.tipRotation ? [c.tipRotation] : [])])];
    if ([...tracks.flat(), ...p.data.expressions].some((k) => k.frame < p.data.fromFrame || k.frame > p.data.toFrame)) errors.push(`performance ${p.id}: timed channel escapes span.`);
    const character = verified.get(p.actor);
    if (!character) continue;
    const legacyActor = legacyCharacters.some((cast) => cast.id === p.actor);
    if (!p.retarget?.characterHash && !legacyActor) {
      errors.push(`performance ${p.id}: missing fitted character hash; rebuild the design.`);
      continue;
    }
    if (p.retarget?.characterHash && p.retarget.characterHash !== character.hash) {
      errors.push(`performance ${p.id}: fitted to character ${character.id} hash ${p.retarget.characterHash} but the embedded spec hashes to ${character.hash}; rebuild the design.`);
      continue;
    }
    if (p.data.rigId !== characterRigId(character)) { errors.push(`performance ${p.id}: the action was fitted to rig ${p.data.rigId} but ${p.actor} is ${characterRigId(character)}; rebuild the design.`); continue; }
    if (p.retarget) {
      const targetRigId = characterRigId(character);
      if (p.retarget.to !== p.data.rigId || p.retarget.to !== targetRigId) errors.push(`performance ${p.id}: retarget record says to ${p.retarget.to} but the action and actor are ${p.data.rigId} and ${targetRigId}; rebuild the design.`);
      if (p.retarget.from !== IONA_RIG.id) errors.push(`performance ${p.id}: retarget record says from ${p.retarget.from} but receive-v1 is authored on ${IONA_RIG.id}; rebuild the design.`);
      if (p.retarget.policy === "fail" && p.retarget.warnings.length) errors.push(`performance ${p.id}: retarget policy fail cannot carry warnings; rebuild the design.`);
    }
    try {
      const rig = rigFromCharacter(character);
      const evaluate = createPerformanceEvaluator(rig, p.data);
      const critique = critiquePerformance(rig, p.data, evaluate, p.decisive.frame);
      for (const check of critique.checks.filter((item) => !item.passed && !(item.id === "pole-clearance" && legacyCharacters.some((cast) => cast.id === p.actor)))) errors.push(`performance ${p.id}: ${check.id} ${check.measured} exceeds ${check.limit} ${check.unit}.`);
    } catch (err) { errors.push(`performance ${p.id}: ${err instanceof Error ? err.message : String(err)}`); }
  }
  for (const item of scene.cast ?? []) {
    if (item.kind === "character" && !actors.has(item.id)) errors.push(`cast ${item.id}: a character must perform; nothing would pose it.`);
    if (item.kind === "prop" && !props.has(item.id)) errors.push(`cast ${item.id}: a prop must belong to a performance; nothing would place it.`);
  }
  return errors;
}
