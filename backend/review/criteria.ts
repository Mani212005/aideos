/**
 * File Description: Turns measured facts into the rubric's criterion verdicts for `aideos review`.
 * Pure: takes the render facts (pixels and OCR), film facts, narration and audio measurements and
 * returns one CriterionResult per measurable criterion with its numbers, thresholds, evidence times
 * and the concrete fix. Thresholds come from thresholds.ts only. A criterion whose inputs are
 * missing is "skipped", never a pass: a video is not good because nothing could be measured.
 * Inputs and outputs: render facts and film facts -> CriterionResult array with thresholds and verdicts.
 * Used by: backend/review/review.ts.
 */

import { storyRanges } from "../stageTimeline";
import { HOUSE_PACE } from "../../src/dl/pacingProfile";
import type { Loudness, Silence } from "./media";
import type { RenderFacts } from "./renderFacts";
import type { FilmFacts } from "./source";
import { matchesScheduledCaption } from "./ocr";
import { evaluateCaptionHudCollision, type CaptionHudZone } from "./captionRegion";
import {
  captionMatch,
  chanceNearWordStarts,
  cutsThroughWords,
  detectInSentenceSilences,
  detectInSentenceWordGaps,
  isSentenceEndingWord,
  normalizeWord,
  pauses,
  phraseFrame,
  sentenceSpansFromWords,
  shareNearWordStarts,
  spokenNumbers,
  wordsPerMinute,
  type InSentenceGap,
  type Narration,
} from "./speech";
import type { MusicUnderVoice } from "./music";
import type { NarrationCheckStatus } from "../narrationCheckStatus";
import { THRESHOLDS as T, type PacingProfileName, type StageProfileName } from "./thresholds";
import { DELIVERY_CONFIG } from "../../src/dl/delivery";
import { productionCaptionsOff, type FilmDirection, type ProductionControls } from "../../src/dl/productionControls";
import type { CriterionKey, CriterionResult, Evidence, VideoFacts } from "./types";

/** Everything the criteria are computed from. */
export interface ReviewInputs {
  format?: "long" | "reel";
  /** Creative direction mode ("canvas" default, or opt-in "cinema"). */
  direction?: FilmDirection;
  /** Verification status of a cinema-evidence.json sidecar when discovered or explicitly passed. */
  cinemaEvidenceStatus?: "verified" | "stale" | "invalid" | "absent";
  /** Explanation when a cinema-evidence sidecar was rejected. */
  cinemaEvidenceReason?: string;
  video: VideoFacts;
  render: RenderFacts;
  film: FilmFacts | null;
  narration: Narration | null;
  /** Whether the package compared its narration with the script when it was made; absent for a video that is not a package. */
  narrationCheck?: NarrationCheckStatus;
  loudness: Loudness | null;
  silences: Silence[];
  musicUnderVoice?: MusicUnderVoice;
  production?: ProductionControls;
  productionVerified?: boolean;
  /** Opt-in narration pace window; honoured on reel reviews only, the default window applies otherwise. */
  pacingProfile?: PacingProfileName;
  /** Persistent-stage window: `default` (explainers) or the opt-in `kinetic-launch`; absent means `default`. */
  stageProfile?: StageProfileName;
  /** Optional local channel profile slug applied to this review. */
  channel?: string;
  /** When true (for atmospheric/horror channel pacing), intentional pauses up to silenceToleranceSec do not fail silence gates. */
  allowSilencePauses?: boolean;
  /** Maximum intentional silence duration in seconds when allowSilencePauses is enabled. */
  silenceToleranceSec?: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Maps a value onto 0..4 so that `bad` scores 0 and `good` scores 4 (works in either direction).
function score(value: number, bad: number, good: number): number {
  return Math.round(clamp(((value - bad) / (good - bad)) * 4, 0, 4) * 10) / 10;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

// Builds a skipped criterion with the reason it could not be measured.
function skipped(id: number, key: CriterionKey, name: string, gate: boolean, why: string): CriterionResult {
  return { id, key, name, gate, status: "skipped", score: null, summary: `not measured: ${why}`, metrics: {}, threshold: {}, evidence: [] };
}

// Picks up to `n` times spread across a sorted list, so evidence covers the whole film.
function spread(times: number[], n: number): number[] {
  if (times.length <= n) return times;
  return Array.from({ length: n }, (_, i) => times[Math.floor((i * (times.length - 1)) / (n - 1))]);
}

// Criterion 1: persistent stage (canvas default) or intra-shot continuity and transition integrity (cinema direction).
function persistentStage(i: ReviewInputs): CriterionResult {
  const { render, film, video } = i;
  const direction = i.direction ?? "canvas";
  const stageSec = render.stage?.storyOnly ? render.stage.measuredSec : video.durationSec;

  if (direction === "cinema") {
    const blankRuns = render.blankRuns ?? [];
    const intra = render.intraShotPersistence ?? null;
    const declared = render.declaredEdits;
    const p = render.persistence;
    const per30 = (render.stageClearTimes.length / Math.max(1, stageSec)) * 30;
    const matchShare = declared && declared.declaredCount > 0 ? declared.matched.length / declared.declaredCount : null;
    const failures: string[] = [];
    const evidence: Evidence[] = [];

    if (i.cinemaEvidenceStatus === "stale" || i.cinemaEvidenceStatus === "invalid") {
      failures.push(i.cinemaEvidenceReason ?? `cinema-evidence sidecar was rejected (${i.cinemaEvidenceStatus})`);
    }
    if (blankRuns.length > 0) {
      const longestBlank = blankRuns.reduce((m, r) => Math.max(m, r.end - r.start), 0);
      failures.push(`${blankRuns.length} blank or corrupt frame run(s) detected (longest ${round(longestBlank, 2)} s)`);
      for (const run of blankRuns.slice(0, 3)) {
        evidence.push({ t: (run.start + run.end) / 2, note: `blank or corrupt frame run from ${round(run.start, 1)} s to ${round(run.end, 1)} s` });
      }
    }
    if (intra && intra.median < T.cinema.intraShotCorrelationMin) {
      failures.push(`intra-shot layout stability median ${round(intra.median, 2)} is below ${T.cinema.intraShotCorrelationMin}`);
      for (const w of intra.weakest.slice(0, 2)) {
        evidence.push({ t: w.t, note: `unstable intra-shot layout (correlation ${round(w.corr, 2)})` });
      }
    }
    if (matchShare !== null && matchShare < T.cinema.declaredTransitionMatchMin) {
      failures.push(`only ${declared!.matched.length} of ${declared!.declaredCount} declared transitions align with an observed visual change (needs ${Math.round(T.cinema.declaredTransitionMatchMin * 100)}%)`);
      for (const t of spread(declared!.unmatchedDeclaredTimes, 3)) {
        evidence.push({ t, note: `declared transition at ${round(t, 2)} s had no matching visual transition` });
      }
    }
    if (!intra && blankRuns.length === 0 && !declared && !p) {
      return skipped(1, "persistent-stage", "Shot stability and transition integrity (cinema)", true, "video too short or flat to measure intra-shot stability");
    }

    const stabilityScore = intra ? score(intra.median, 0.15, 0.85) : 4;
    const transitionScore = matchShare !== null ? score(matchShare, 0.4, 1.0) : 4;
    const blankPenalty = blankRuns.length > 0 ? 0 : 4;
    const cinemaScore = failures.length ? Math.min(2, stabilityScore, transitionScore, blankPenalty) : Math.min(stabilityScore, transitionScore);

    return {
      id: 1,
      key: "persistent-stage",
      name: "Shot stability and transition integrity (cinema)",
      gate: true,
      status: failures.length ? "fail" : "pass",
      score: round(cinemaScore, 1),
      summary: failures.length
        ? failures.join("; ")
        : `shots stay stable between cuts (intra-shot median ${intra ? round(intra.median, 2) : "n/a"}), zero blank/corrupt frames${declared ? `, ${declared.matched.length}/${declared.declaredCount} declared transitions aligned` : ""}`,
      metrics: {
        direction: "cinema",
        blankFrameRuns: blankRuns.length,
        intraShotCorrelationMedian: intra ? round(intra.median, 3) : null,
        intraShotCorrelationP10: intra ? round(intra.p10, 3) : null,
        declaredTransitions: declared ? declared.declaredCount : null,
        matchedTransitions: declared ? declared.matched.length : null,
        declaredTransitionMatchShare: matchShare === null ? null : round(matchShare, 3),
        unexplainedPixelDisruptions: declared ? declared.unexplainedSpikeTimes.length : null,
        layoutCorrelationMedian: p ? round(p.median, 3) : null,
        stageClearEvents: render.stageClearTimes.length,
        stageClearsPer30s: round(per30),
      },
      threshold: {
        blankFrameRunsMax: 0,
        blankFrameRunMinSec: T.cinema.blankFrameRunMinSec,
        intraShotCorrelationMin: T.cinema.intraShotCorrelationMin,
        declaredTransitionMatchMin: T.cinema.declaredTransitionMatchMin,
        declaredEditToleranceSec: T.cinema.declaredEditToleranceSec,
      },
      evidence,
      fix: failures.length
        ? "Eliminate blank or corrupt frames, keep visuals coherent within each shot between cuts, and ensure declared transition timestamps match the rendered MP4."
        : undefined,
    };
  }

  const profile = i.stageProfile ?? "default";
  const band = T.persistenceProfiles[profile];
  const p = render.persistence;
  // Clears are counted over the seconds the stage was measured: the story on a light ground, the whole video on a dark one.
  const per30 = (render.stageClearTimes.length / Math.max(1, stageSec)) * 30;
  const informative = film?.boundaries.filter((b) => film.kind === "node-graph" || b.outgoing > 0) ?? [];
  const cleared = informative.filter((b) => b.outgoing === 0 || b.kept / b.outgoing < 0.5);
  const keptShare = informative.length ? 1 - cleared.length / informative.length : null;
  const metrics: CriterionResult["metrics"] = {
    layoutCorrelationMedian: p ? round(p.median, 3) : null,
    layoutCorrelationP10: p ? round(p.p10, 3) : null,
    stageClearEvents: render.stageClearTimes.length,
    stageClearsPer30s: round(per30),
    boundaryKeptShare: keptShare === null ? null : round(keptShare),
    ...(render.stage
      ? {
          stageMeasuredSec: round(stageSec, 1),
          groundLevel: Number.isFinite(render.stage.groundLevel) ? Math.round(render.stage.groundLevel) : null,
          captionCardExcluded: render.stage.captionCardExcluded,
        }
      : {}),
    ...(profile === "default" ? {} : { stageProfile: profile }),
  };
  const threshold = { layoutCorrelationMedianMin: band.medianMin, stageClearsPer30sMax: band.clearsPer30sMax, boundaryKeptShareMin: T.persistence.boundaryCarryMin, lightGroundMin: T.persistence.lightGroundMin, lightInkFloor: T.persistence.lightInkFloor };
  if (!p && keptShare === null) return skipped(1, "persistent-stage", "One persistent stage", true, "video too short or flat to correlate layouts, and no film data");
  const failures: string[] = [];
  if (p && p.median < band.medianMin) failures.push(`layout correlates ${round(p.median, 2)} with two seconds earlier (needs ${band.medianMin})`);
  if (p && per30 > band.clearsPer30sMax) failures.push(`${render.stageClearTimes.length} stage clears (${round(per30, 1)} per 30 s, max ${band.clearsPer30sMax})`);
  if (keptShare !== null && keptShare < T.persistence.boundaryCarryMin) failures.push(`only ${Math.round(keptShare * 100)}% of beat boundaries keep the previous beat's elements on stage (needs ${Math.round(T.persistence.boundaryCarryMin * 100)}%)`);
  const evidence: Evidence[] = [
    ...spread(render.stageClearTimes, 3).map((t) => ({ t: t + 1, note: `stage cleared around ${round(t, 1)} s: ink coverage collapsed` })),
    ...cleared.slice(0, 2).map((b) => ({ t: b.t + 0.5, note: `film data: this beat boundary leaves ${b.kept} of ${b.outgoing} previous elements on stage` })),
    ...(p ? p.weakest.slice(0, 1).map((w) => ({ t: w.t, note: `layout least like two seconds earlier (correlation ${round(w.corr, 2)})` })) : []),
  ];
  const s = p ? Math.min(score(p.median, 0.3, 0.9), score(per30, 6, 1)) : score(keptShare ?? 0, 0, 1);
  return {
    id: 1, key: "persistent-stage", name: "One persistent stage", gate: true,
    status: failures.length ? "fail" : "pass", score: s,
    summary: failures.length ? failures.join("; ") : "the stage persists and transforms across beats",
    metrics, threshold, evidence,
    fix: failures.length ? "Keep one stage up for the whole film: each beat should transform what is already on screen (move, scale, retag, shrink into a card) instead of clearing it and drawing a new panel." : undefined,
  };
}

// Criterion 2: carry-over with transformation, from film data only (never pixel overlap in place).
function carryOver(i: ReviewInputs): CriterionResult {
  const { film, video } = i;
  if (!film) return skipped(2, "carry-over", "Carry-over with transformation", false, "needs aideos film data; pixel overlap in place measures stillness, not continuity");
  const hits = film.boundaries.filter((b) => b.transformed > 0);
  const every = HOUSE_PACE.carryOverPerSec;
  const perWindow = (hits.length / Math.max(1, video.durationSec)) * every;
  const ok = perWindow >= 1;
  return {
    id: 2, key: "carry-over", name: "Carry-over with transformation", gate: false,
    status: ok ? "pass" : "fail", score: score(perWindow, 0, 1.5),
    summary: `${hits.length} beat boundaries carry an element across while changing it (${round(perWindow, 2)} per ${every} s, needs at least 1)`,
    metrics: { transformedBoundaries: hits.length, perWindow: round(perWindow), windowSec: every },
    threshold: { perWindowMin: 1, windowSec: every },
    evidence: spread(hits.map((b) => b.t), 3).map((t) => ({ t: t + 0.5, note: "an element persists across this boundary and is transformed" })),
    fix: ok ? undefined : "At each beat boundary keep at least one named element and change its position, scale, shape or role (a graph that slides aside and shrinks into a flowchart card).",
  };
}

// Finds the start time of a cue phrase in timed narration, prioritizing a shot temporal range.
function cueStartSec(
  narration: Narration | null,
  cue: string,
  range?: { startSec?: number; endSec?: number },
): number | null {
  if (!narration?.timed) return null;
  const cueWords = cue.split(/\s+/).map(normalizeWord).filter(Boolean);
  if (!cueWords.length) return null;
  const matches: number[] = [];
  for (let i = 0; i <= narration.words.length - cueWords.length; i++) {
    if (cueWords.every((word, offset) => normalizeWord(narration.words[i + offset].word) === word)) {
      matches.push(narration.words[i].start);
    }
  }
  if (!matches.length) return null;
  if (!range || (range.startSec === undefined && range.endSec === undefined)) {
    return matches[0];
  }
  const min = range.startSec ?? 0;
  const max = range.endSec ?? Infinity;
  const inRange = matches.filter((t) => t >= min && t <= max);
  if (inRange.length > 0) return inRange[0];
  const nearRange = matches.filter((t) => t >= min - 0.5 && t <= max + 0.5);
  if (nearRange.length > 0) return nearRange[0];
  const mid = max === Infinity ? min : (min + max) / 2;
  return matches.reduce((best, t) => (Math.abs(t - mid) < Math.abs(best - mid) ? t : best), matches[0]);
}

// Checks one planned stage performance against the measured film in this output: identity, contact on its decisive word, and presence.
function performanceAdherence(
  planned: Extract<NonNullable<FilmFacts["lookPlan"]>, { schema: "aideos.look/2" }>["film"]["performances"][number],
  film: FilmFacts,
  narration: Narration | null,
  shot: { id: string; startSec: number; endSec: number; visibleAtStart: string[]; visibleAtEnd: string[] },
): { failures: string[]; evidence: Evidence[] } {
  const failures: string[] = [], evidence: Evidence[] = [];
  const where = film.format ? ` in the ${film.format} output` : "";
  const measured = film.performances?.find((p) => p.id === planned.id);
  if (!measured) return { failures: [`planned performance "${planned.id}" is missing from the film`], evidence: [{ t: shot.startSec, note: `planned performance ${planned.id}` }] };
  if (measured.action !== planned.action || measured.actor !== planned.actor || measured.prop !== planned.prop) {
    failures.push(`performance "${planned.id}" is ${measured.actor} doing ${measured.action} with ${measured.prop}, but the plan says ${planned.actor} doing ${planned.action} with ${planned.prop}`);
  }
  if (!measured.character || measured.character.id !== planned.character.id || measured.character.version !== planned.character.version) {
    failures.push(`performance "${planned.id}" draws ${measured.character ? `${measured.character.id} v${measured.character.version}` : "an unverified character"}, but the plan names ${planned.character.id} v${planned.character.version}`);
  }
  if (planned.decisive.shotId === shot.id) {
    const cue = phraseFrame(narration, planned.decisive.phrase, planned.decisive.edge, shot, film.fps);
    if (cue === null) {
      failures.push(`performance "${planned.id}": decisive phrase "${planned.decisive.phrase}" was not found in the word timings of shot "${shot.id}"`);
      evidence.push({ t: shot.startSec, note: `decisive cue of ${planned.id}: ${planned.decisive.phrase}` });
    } else if (measured.contactFrame === null) {
      failures.push(`performance "${planned.id}" never makes contact; its decisive word "${planned.decisive.phrase}" is at ${round(cue / film.fps)} s`);
      evidence.push({ t: cue / film.fps, note: `${planned.id} should make contact on "${planned.decisive.phrase}"` });
    } else {
      const offset = measured.contactFrame - cue;
      if (Math.abs(offset) > T.planAdherence.contactCueToleranceFrames) {
        failures.push(`performance "${planned.id}" makes contact at frame ${measured.contactFrame}, ${Math.abs(offset)} frames ${offset > 0 ? "after" : "before"} its decisive word "${planned.decisive.phrase}" at frame ${cue}`);
        evidence.push({ t: measured.contactFrame / film.fps, note: `${planned.id} contact, ${offset} frames from "${planned.decisive.phrase}"` });
      }
      const unseen = [planned.actor, planned.prop].filter((id) => !measured.presentAtContact.includes(id));
      if (unseen.length) {
        failures.push(`at the contact of "${planned.id}" ${unseen.join(" and ")} ${unseen.length > 1 ? "are" : "is"} not on stage${where} (hidden or mostly outside the frame)`);
        evidence.push({ t: measured.contactFrame / film.fps, note: `${unseen.join(", ")} not in frame at ${planned.id} contact` });
      }
    }
  } else {
    const missing = [planned.actor, planned.prop].filter((id) => !shot.visibleAtStart.includes(id) && !shot.visibleAtEnd.includes(id));
    if (missing.length) {
      failures.push(`shot "${shot.id}" carries performance "${planned.id}" but ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not on stage${where} at its start or end`);
      evidence.push({ t: shot.startSec, note: `${missing.join(", ")} absent from ${shot.id}` });
    }
  }
  return { failures, evidence };
}

// Compares measured scene facts with the authored look plan without making it a review gate.
function planAdherence(i: ReviewInputs): CriterionResult {
  const { film, narration, video } = i;
  const selection = film?.lookPlanSelection;
  if (selection?.kind === "stale-cut") {
    return {
      id: 13,
      key: "plan-adherence",
      name: "Look plan adherence",
      gate: false,
      status: "fail",
      score: 0,
      summary: selection.reason ?? "reel/cut.json is stale against the long film",
      metrics: {
        planSource: selection.kind,
        expectedShots: null,
        lookHash: selection.lookHash ? selection.lookHash.slice(0, 12) : null,
        cutHash: selection.cutHash ? selection.cutHash.slice(0, 12) : null,
      },
      threshold: { gate: "non-gate until calibrated on proof and two or three more films" },
      evidence: [],
      fix: "Refresh reel/cut.json hashes and rebuild the derived reel (aideos reel check && aideos reel build) so the cut matches the current long film.",
    };
  }
  if (selection?.kind === "missing-cut" || selection?.kind === "invalid") {
    const res = skipped(13, "plan-adherence", "Look plan adherence", false, selection.reason ?? `look plan unavailable (${selection.kind})`);
    res.metrics = {
      planSource: selection.kind,
      expectedShots: null,
      lookHash: selection.lookHash ? selection.lookHash.slice(0, 12) : null,
    };
    return res;
  }
  const lookPlan = film?.lookPlan;
  if (!film || !lookPlan) return skipped(13, "plan-adherence", "Look plan adherence", false, "needs film data with a valid design/look.json");
  if (!narration?.timed) return skipped(13, "plan-adherence", "Look plan adherence", false, "needs word timings to verify plan cues");
  const stagePlan = lookPlan.schema === "aideos.look/2" ? lookPlan : null;

  const failures: string[] = [];
  const evidence: Evidence[] = [];
  const planShots = lookPlan.shots;
  const measuredShots = film.planShots ?? [];
  const measuredById = new Map(measuredShots.map((shot) => [shot.id, shot]));
  let motionShots = 0;
  let carriedObjects = 0;
  let visibleCarriedObjects = 0;
  let cameraPoses = 0;
  let deviceShots = 0;
  let performanceShots = 0;

  if (film.kind !== "scene" || measuredShots.length === 0) {
    failures.push("the look plan requires a measurable scene film");
  }
  if (stagePlan && !film.performances) failures.push("the look plans a Three stage film but the film has no stage performances");

  for (const shot of planShots) {
    const measured = measuredById.get(shot.id);
    if (!measured) {
      failures.push(`planned shot "${shot.id}" is missing from film data`);
      continue;
    }
    if (measured.stage === "anchor") {
      failures.push(`shot "${shot.id}" uses an opaque anchor stage that clears the scene`);
      evidence.push({ t: measured.startSec, note: `shot ${shot.id} clears the planned scene stage` });
    }
    if (shot.treatment === "device") {
      deviceShots++;
      if (measured.stage !== "inset") {
        failures.push(`device shot "${shot.id}" is not placed in the inset stage`);
        evidence.push({ t: measured.startSec, note: `device shot ${shot.id} does not preserve the scene inset` });
      }
    }

    const shotPerformances = stagePlan && "performances" in shot ? stagePlan.film.performances.filter((p) => shot.performances.includes(p.id)) : [];
    if (shotPerformances.length) {
      // A performance shot is judged by its action: contact on the decisive word, actor and prop on stage. Anticipation may start before the cue.
      const before = failures.length;
      for (const planned of shotPerformances) {
        const result = performanceAdherence(planned, film, narration, measured);
        failures.push(...result.failures);
        evidence.push(...result.evidence);
      }
      if (failures.length === before) performanceShots++;
    } else if (shot.treatment === "scene") {
      const cue = cueStartSec(narration, shot.cue, { startSec: measured.startSec, endSec: measured.endSec });
      const candidates = measured.motions.filter((motion) => shot.carries.includes(motion.castId));
      const timely = cue === null ? [] : candidates.filter((motion) => Math.abs(motion.startSec - cue) <= T.planAdherence.cueToleranceSec);
      if (cue === null || timely.length === 0) {
        failures.push(cue === null
          ? `scene shot "${shot.id}" cue "${shot.cue}" was not found in word timings`
          : `scene shot "${shot.id}" has no motion on a carried cast object within ${T.planAdherence.cueToleranceSec}s of its cue`);
        evidence.push({ t: cue ?? measured.startSec, note: `planned motion cue for ${shot.id}: ${shot.cue}` });
      } else {
        motionShots++;
      }
    }
  }

  for (let index = 0; index < planShots.length - 1; index++) {
    const outgoing = planShots[index];
    const incoming = planShots[index + 1];
    const before = measuredById.get(outgoing.id);
    const after = measuredById.get(incoming.id);
    for (const castId of outgoing.carries.filter((id) => incoming.carries.includes(id))) {
      carriedObjects++;
      if (before?.visibleAtEnd.includes(castId) && after?.visibleAtStart.includes(castId)) visibleCarriedObjects++;
      else {
        failures.push(`carried object "${castId}" is not visible on both sides of ${outgoing.id}/${incoming.id}`);
        evidence.push({ t: before?.endSec ?? 0, note: `planned carry-over ${castId} at ${outgoing.id}/${incoming.id}` });
      }
    }
  }

  const poses = lookPlan.film.camera;
  const cameraFrames = film.cameraKeyframes ?? [];
  let previousFrame = -1;
  // A stage film without camera keyframes holds the centred wide camera; that fixed camera is the plan's wide pose.
  const fixedWideStage = Boolean(stagePlan) && cameraFrames.length === 0 && film.camera.moves.length === 0;
  for (const pose of poses) {
    if (fixedWideStage && /\bwide\b/i.test(pose.pose)) { cameraPoses++; continue; }
    const shot = planShots.find((candidate) => candidate.id === pose.at || candidate.cue === pose.at);
    const measuredShot = shot ? measuredById.get(shot.id) : undefined;
    const shotRange = measuredShot ? { startSec: measuredShot.startSec, endSec: measuredShot.endSec } : undefined;
    const poseRange = shotRange ?? (previousFrame >= 0 ? { startSec: previousFrame / film.fps, endSec: film.durationSec } : undefined);
    const cueTime = shot ? cueStartSec(narration, shot.cue, poseRange) : cueStartSec(narration, pose.at, poseRange);
    const frame = cameraFrames.map((time) => ({ time, frame: Math.round(time * film.fps) }))
      .find((keyframe) => keyframe.frame > previousFrame && (measuredShot
        ? keyframe.time >= measuredShot.startSec && keyframe.time <= measuredShot.endSec
        : cueTime !== null && Math.abs(keyframe.time - cueTime) <= T.planAdherence.cueToleranceSec));
    if (!frame) {
      failures.push(`planned camera pose at "${pose.at}" has no ordered camera keyframe`);
      if (cueTime !== null) evidence.push({ t: cueTime, note: `planned camera pose: ${pose.pose}` });
    } else {
      cameraPoses++;
      previousFrame = frame.frame;
    }
  }

  const deviceIndexes = planShots.map((shot, index) => shot.treatment === "device" ? index : -1).filter((index) => index >= 0);
  const maxDevices = Math.max(1, Math.ceil(planShots.length / 4));
  if (deviceIndexes.some((index, position) => position > 0 && index === deviceIndexes[position - 1] + 1)) failures.push("device shots are adjacent; at least one scene shot must separate them");
  if (deviceShots > maxDevices) failures.push(`device count ${deviceShots} exceeds the one-in-four limit of ${maxDevices}`);

  const checks = planShots.length + carriedObjects + poses.length + 2;
  const passedChecks = Math.max(0, checks - failures.length);
  const adherence = checks ? passedChecks / checks : 0;
  return {
    id: 13, key: "plan-adherence", name: "Look plan adherence", gate: false,
    status: failures.length ? "fail" : "pass", score: score(adherence, 0, 1),
    summary: failures.length ? failures.join("; ") : `all ${planShots.length} planned shots, ${carriedObjects} carried objects and ${poses.length} camera poses match the plan${stagePlan ? ` in the ${film.format ?? "reviewed"} output (presence from projected geometry; raster visibility unmeasured)` : ""}`,
    metrics: {
      planSource: selection?.kind ?? "long",
      expectedShots: planShots.length,
      ...(selection?.lookHash ? { lookHash: selection.lookHash.slice(0, 12) } : {}),
      ...(selection?.cutHash ? { cutHash: selection.cutHash.slice(0, 12) } : {}),
      plannedShots: planShots.length, sceneMotionShots: motionShots, ...(stagePlan ? { performanceShots, performancesPlanned: stagePlan.film.performances.length } : {}), carriedObjects, visibleCarriedObjects, cameraPoses, cameraPosesPlanned: poses.length, deviceShots, devicesAllowed: maxDevices, stageClears: failures.filter((failure) => failure.includes("clears the scene")).length, adherence: round(adherence), durationSec: round(video.durationSec),
    },
    threshold: { cueToleranceSec: T.planAdherence.cueToleranceSec, visibleOpacityMin: T.planAdherence.visibleOpacityMin, ...(stagePlan ? { contactCueToleranceFrames: T.planAdherence.contactCueToleranceFrames, stagePresentShareMin: T.planAdherence.stagePresentShareMin } : {}), gate: "non-gate until calibrated on proof and two or three more films" },
    evidence: evidence.slice(0, 6),
    fix: failures.length ? "Bring scene motion, performance contacts, carry-over, camera poses, device spacing and stage treatment back into line with design/look.json." : undefined,
  };
}

// Criterion 3: animation cues land on spoken words more often than chance.
function cueTiming(i: ReviewInputs): CriterionResult {
  const { film, narration } = i;
  if (!film || (film.clipStarts.length === 0 && film.performanceContacts.length === 0)) return skipped(3, "cue-timing", "Cues aimed at spoken words", false, "needs a scene film with animation clips or evaluated performances");
  if (!narration?.timed) return skipped(3, "cue-timing", "Cues aimed at spoken words", false, "needs word timings");
  const tol = T.audioSync.cueToleranceSec;
  const clipStarts = [...new Set(film.clipStarts.map((t) => Math.round(t * 1000) / 1000))];
  const performanceContacts = film.performanceContacts.map((t) => Math.round(t * 1000) / 1000);
  const cueEvents = [...clipStarts, ...performanceContacts];
  const share = shareNearWordStarts(narration.words, cueEvents, tol);
  const chance = chanceNearWordStarts(narration.words, tol);
  const lift = share - chance;
  const ok = lift >= 0.15;
  return {
    id: 3, key: "cue-timing", name: "Cues aimed at spoken words", gate: false,
    status: ok ? "pass" : "fail", score: score(lift, 0, 0.4),
    summary: `${Math.round(share * 100)}% of ${cueEvents.length} cue events (${clipStarts.length} SVG clip starts and ${performanceContacts.length} performance contacts) sit within ${Math.round(tol * 1000)} ms of a word start; chance alone gives ${Math.round(chance * 100)}%`,
    metrics: { clipStarts: clipStarts.length, performanceContacts: performanceContacts.length, cueEvents: cueEvents.length, shareNearWordStart: round(share), chanceShare: round(chance), lift: round(lift) },
    threshold: { liftMin: 0.15, toleranceSec: tol },
    evidence: [],
    fix: ok ? undefined : "Aim each cue at the spoken word it depicts (createCues(timing).word(shot, phrase)) instead of at a fraction of the shot.",
  };
}

// Seconds of the end card at the tail of the reviewed video (0 when the film has none).
function endCardSec(film: ReviewInputs["film"]): number {
  return film?.endCard ? film.endCard.endSec - film.endCard.startSec : 0;
}

// Criterion 4: a camera that moves, from film data (gate).
function camera(i: ReviewInputs): CriterionResult {
  const { film, video } = i;
  if (!film) return skipped(4, "camera", "Camera that does something", true, "camera is read from film data, not pixels; pass --film or review an aideos film");
  const cam = film.camera;
  // The end card holds the final stage on purpose, so only the story owes camera moves.
  const need = Math.max(1, Math.floor((video.durationSec - endCardSec(film)) / T.camera.movePerSec));
  const metrics = { cameraKind: cam.kind, moves: cam.moves.length, movesNeeded: need, subThresholdMoves: cam.driftOnly, maxSpeedWidthPerSec: round(cam.maxSpeed, 3) };
  const threshold = { movePerSec: T.camera.movePerSec, maxSpeedWidthPerSec: T.camera.maxSpeedWidthPerSec };
  const failures: string[] = [];
  if (!cam.available) failures.push("the film has no camera track");
  else if (cam.moves.length < need) failures.push(`${cam.moves.length} camera moves, needs at least ${need} (one per ${T.camera.movePerSec} s)`);
  if (cam.maxSpeed > T.camera.maxSpeedWidthPerSec) failures.push(`fastest move travels ${round(cam.maxSpeed, 2)} frame widths per second (max ${T.camera.maxSpeedWidthPerSec})`);
  return {
    id: 4, key: "camera", name: "Camera that does something", gate: true,
    status: failures.length ? "fail" : "pass", score: cam.available ? score(cam.moves.length / need, 0, 1.5) : 0,
    summary: failures.length ? failures.join("; ") : `${cam.moves.length} purposeful camera moves`,
    metrics, threshold,
    evidence: spread(cam.moves.map((m) => m.t), 3).map((t) => ({ t: t + 0.5, note: "camera move" })),
    fix: failures.length ? `Add a slow camera move that changes what is framed at least once every ${T.camera.movePerSec} s (push in on the detail being explained, pull back for the payoff), none faster than 20% of the frame width per second.` : undefined,
  };
}

// Criterion 5: burned-in captions at the declared position, default bottom (gate).
function captions(i: ReviewInputs): CriterionResult {
  const { render, silences } = i;
  if (productionCaptionsOff(i.production)) {
    return {
      id: 5, key: "captions", name: "Captions intentionally disabled", gate: true,
      status: i.productionVerified ? "pass" : "fail", score: i.productionVerified ? 4 : 0,
      summary: i.productionVerified ? "Native export verified with narration captions disabled"
        : "Could not verify the caption setting against the complete native export",
      metrics: { captionsDisabled: true, productionRenderVerified: Boolean(i.productionVerified) },
      threshold: {}, evidence: [],
    };
  }
  // The end card's spoken line is narration too, captioned like the story.
  const cardWords = i.film?.endCard?.words ?? [];
  const narration = i.narration?.timed && cardWords.length
    ? { ...i.narration, words: [...i.narration.words, ...cardWords], text: `${i.narration.text} ${cardWords.map((w) => w.word).join(" ")}` }
    : i.narration;
  if (!render.ocrRan) return skipped(5, "captions", "Captions at placed position (default bottom)", true, "OCR was not run");
  if (!narration && !i.video.hasAudio) return skipped(5, "captions", "Captions at placed position (default bottom)", true, "no narration: the video has no audio and no narration was given");
  // Only narrated moments are held to having a caption: with timed words, within a second of a word; otherwise outside any silence.
  const narratedSamples = render.samples.filter((s) => (narration?.timed ? narration.words.some((w) => s.t >= w.start - 1 && s.t <= w.end + 1) : !silences.some((x) => x.end - x.start >= 1 && s.t >= x.start && s.t <= x.end)));
  if (narratedSamples.length === 0) return skipped(5, "captions", "Captions at placed position (default bottom)", true, "no narrated moments to check");
  const format = i.format ?? (i.video.width < i.video.height ? "reel" : "long");
  // Evaluates each narrated sample, qualifying short 1-2 word OCR rows when they match scheduled caption text or nearby spoken words.
  const evaluated = narratedSamples.map((s) => {
    let hasCaption = s.hasCaption;
    let captionText = s.captionText;
    let captionLines = s.captionLines;
    if (!hasCaption && s.captionCandidateRows && s.captionCandidateRows.length > 0) {
      const nearbyNarration = narration?.timed
        ? narration.words.filter((w) => w.end >= s.t - 1.5 && w.start <= s.t + 1.5).map((w) => w.word).join(" ")
        : "";
      const expected = [s.scheduledCaptionText ?? "", nearbyNarration].filter(Boolean).join(" ").trim();
      if (expected) {
        const matchedRows = s.captionCandidateRows.filter((row) => matchesScheduledCaption(row.text, expected));
        if (matchedRows.length > 0) {
          hasCaption = true;
          captionText = matchedRows.map((row) => row.text).join(" ");
          captionLines = matchedRows.length;
        }
      }
    }
    const hud = evaluateCaptionHudCollision(s.captionRectUsed, i.video.width, i.video.height, format);
    return { sample: s, hasCaption, captionText, captionLines, hud };
  });
  const withCaption = evaluated.filter((e) => e.hasCaption);
  const coverage = withCaption.length / evaluated.length;
  const tooTall = withCaption.filter((e) => e.captionLines > T.captions.maxLines).length;
  const matches = narration
    ? withCaption
        .map((e) => {
          // Compare against scheduled caption text when present, or spoken narration window (with numeric equivalence).
          if (e.sample.scheduledCaptionText && matchesScheduledCaption(e.captionText, e.sample.scheduledCaptionText)) {
            return 1;
          }
          return captionMatch(e.captionText, narration, e.sample.t);
        })
        .filter((m): m is number => m !== null)
    : [];
  const match = matches.length ? matches.reduce((a, b) => a + b, 0) / matches.length : null;
  const checkedHudSamples = evaluated.filter((e) => Boolean(e.sample.captionRectUsed));
  const hudCollisions = checkedHudSamples.filter((e) => e.hud.collides);
  const hudZones = [...new Set(hudCollisions.flatMap((e) => e.hud.zones))] as CaptionHudZone[];
  const failures: string[] = [];
  if (coverage < T.captions.coverageMin) failures.push(`captions on screen in ${Math.round(coverage * 100)}% of narrated moments (needs ${Math.round(T.captions.coverageMin * 100)}%)`);
  if (withCaption.length && tooTall / withCaption.length > 0.1) failures.push(`${tooTall} caption frames run past ${T.captions.maxLines} lines`);
  if (match !== null && match < 0.7) failures.push(`only ${Math.round(match * 100)}% of caption words are in the narration`);
  const isReel = format === "reel";
  const z = T.captions.reelSafeZone;
  const bandDesc = isReel
    ? `9:16 reel safe zone (y ${Math.round(z.top * 100)}-${Math.round(z.bottom * 100)}%, x ${Math.round(z.left * 100)}-${Math.round(z.right * 100)}%)`
    : "default bottom quarter";
  const missing = evaluated.filter((e) => !e.hasCaption).map((e) => e.sample.t);
  const hudNote = hudCollisions.length > 0
    ? `; HUD collision diagnostic: ${hudCollisions.length}/${checkedHudSamples.length} caption frames overlap Shorts/Reels ${hudZones.join(", ")} HUD zone(s)`
    : "";
  return {
    id: 5, key: "captions", name: "Captions at placed position (default bottom)", gate: true,
    status: failures.length ? "fail" : "pass", score: score(coverage, 0, 0.9),
    summary: (failures.length ? failures.join("; ") : `captions present in ${Math.round(coverage * 100)}% of narrated moments`) + hudNote,
    metrics: {
      narratedSamples: evaluated.length,
      captionSamples: withCaption.length,
      coverage: round(coverage),
      overTwoLineFrames: tooTall,
      captionWordMatch: match === null ? null : round(match),
      ...(checkedHudSamples.length > 0
        ? {
            hudCollisionFrames: hudCollisions.length,
            hudCollisionShare: round(hudCollisions.length / checkedHudSamples.length),
            ...(hudZones.length > 0 ? { hudCollisionZones: hudZones.join(", ") } : {}),
          }
        : {}),
    },
    threshold: { coverageMin: T.captions.coverageMin, maxLines: T.captions.maxLines, wordHeightMinPx: T.captions.wordHeightMin, wordMatchMin: 0.7 },
    evidence: [
      ...spread(missing, 4).map((t) => ({ t, note: `narrated moment with no caption in the checked band (${bandDesc})` })),
      ...(failures.length === 0 && hudCollisions.length > 0
        ? spread(hudCollisions.map((e) => e.sample.t), 2).map((t) => ({ t, note: `caption rectangle overlaps Shorts/Reels ${hudZones.join(", ")} HUD zone` }))
        : []),
    ],
    fix: failures.length ? `Burn in captions at their declared position (${bandDesc}, word-highlighted, two lines at most, 36 px or more at 1080p) for all narrated time; keep artwork out of that band.` : undefined,
  };
}

// Criterion 6: text is large and contrasty enough to read (gate).
function readability(i: ReviewInputs): CriterionResult {
  const { render } = i;
  if (!render.ocrRan) return skipped(6, "readability", "Readability", true, "OCR was not run");
  const total = render.samples.reduce((a, s) => a + s.words, 0);
  if (total === 0) return skipped(6, "readability", "Readability", true, "no on-screen text found");
  const small = render.samples.reduce((a, s) => a + s.smallWords, 0) / total;
  const faint = render.samples.reduce((a, s) => a + s.lowContrastWords, 0) / total;
  const failures: string[] = [];
  if (small > T.readability.smallShareMax) failures.push(`${Math.round(small * 100)}% of on-screen words are under ${T.readability.wordHeightMin} px tall at 1080p (max ${Math.round(T.readability.smallShareMax * 100)}%)`);
  if (faint > T.readability.lowContrastShareMax) failures.push(`${Math.round(faint * 100)}% of words have contrast under ${T.readability.contrastMin}:1 (max ${Math.round(T.readability.lowContrastShareMax * 100)}%)`);
  const worst = [...render.samples].filter((s) => s.words > 0).sort((a, b) => b.smallWords / b.words + b.lowContrastWords / b.words - (a.smallWords / a.words + a.lowContrastWords / a.words)).slice(0, 3).map((s) => s.t).sort((a, b) => a - b);
  return {
    id: 6, key: "readability", name: "Readability", gate: true,
    status: failures.length ? "fail" : "pass", score: Math.min(score(small, 0.9, 0.2), score(faint, 0.3, 0)),
    summary: failures.length ? failures.join("; ") : "on-screen text is large and contrasty enough",
    metrics: { words: total, smallShare: round(small), lowContrastShare: round(faint) },
    threshold: { wordHeightMinPx: T.readability.wordHeightMin, smallShareMax: T.readability.smallShareMax, contrastMin: T.readability.contrastMin, lowContrastShareMax: T.readability.lowContrastShareMax },
    evidence: failures.length ? worst.map((t) => ({ t, note: "frame with the most small or faint text" })) : [],
    fix: failures.length ? "Set essential text at 24 px or more at 1080p (labels 20 px at least), and keep it at 4.5:1 contrast or better against what is behind it." : undefined,
  };
}

// Criterion 7: no text overlap, nothing in the edge margin (gate).
function overlap(i: ReviewInputs): CriterionResult {
  const { render, film } = i;
  if (!render.ocrRan && !film) return skipped(7, "overlap", "No overlap or clipping", true, "OCR was not run and there is no film data");
  const bad = render.samples.filter((s) => s.overlaps > 0 || s.offSafe > 0);
  const share = render.samples.length ? bad.length / render.samples.length : 0;
  const nodeOverlaps = film?.nodeOverlaps ?? [];
  const failures: string[] = [];
  if (share > T.overlap.badFrameShareMax) failures.push(`${bad.length} of ${render.samples.length} sampled frames show overlapping text or text inside the ${T.overlap.safeMarginPx}px edge margin`);
  if (nodeOverlaps.length) failures.push(`canvas nodes overlap: ${nodeOverlaps.slice(0, 3).join(", ")}`);
  return {
    id: 7, key: "overlap", name: "No overlap or clipping", gate: true,
    status: failures.length ? "fail" : "pass", score: nodeOverlaps.length ? 0 : score(share, 0.3, 0),
    summary: failures.length ? failures.join("; ") : "no overlapping or edge-crowded text found",
    metrics: { sampledFrames: render.samples.length, badFrames: bad.length, badFrameShare: round(share), nodeOverlaps: nodeOverlaps.length },
    threshold: { badFrameShareMax: T.overlap.badFrameShareMax, safeMarginPx: T.overlap.safeMarginPx },
    evidence: spread(bad.map((s) => s.t), 3).map((t) => ({ t, note: "overlapping or edge-crowded text" })),
    fix: failures.length ? "Move or resize the overlapping elements, and keep text at least 24 px (1080p) inside every frame edge." : undefined,
  };
}

// Criterion 8: picture and sound agree (gate).
function audioSync(i: ReviewInputs): CriterionResult {
  const { video, film, narration } = i;
  const audioDurationSec = video.audioDurationSec;
  if (audioDurationSec === null && !i.production) return skipped(8, "audio-sync", "Audio sync", true, "the video has no audio track");
  const failures: string[] = [];
  const silent = i.production?.voice === "off" && i.production.music === "off" && i.production.sfx === "off";
  const lengthDiff = audioDurationSec === null ? null : Math.abs(audioDurationSec - video.durationSec);
  if (audioDurationSec === null && !silent) failures.push("the production expects sound but the video has no audio track");
  if (lengthDiff !== null && lengthDiff > T.audioSync.lengthToleranceSec) failures.push(`audio is ${round(audioDurationSec!, 2)} s but the picture is ${round(video.durationSec, 2)} s`);
  if (i.production && !i.productionVerified) failures.push("the complete native export could not be matched to the production controls");
  // The delivered video is the story plus the compulsory end card.
  const cardSec = endCardSec(film);
  const filmDiff = film ? Math.abs(film.durationSec + cardSec - video.durationSec) : null;
  if (filmDiff !== null && filmDiff > T.audioSync.lengthToleranceSec) failures.push(`the film's shots add up to ${round(film!.durationSec, 2)} s${cardSec > 0 ? ` plus a ${round(cardSec, 1)} s end card` : ""} but the rendered video is ${round(video.durationSec, 2)} s`);
  const cuts = film && narration?.timed ? cutsThroughWords(narration.words, film.shotBoundaries, T.audioSync.boundaryToleranceSec) : null;
  if (cuts && cuts.length) failures.push(`${cuts.length} shot boundaries cut through a spoken word (${cuts.slice(0, 3).map((c) => `"${c.word}" at ${round(c.t, 1)} s`).join(", ")})`);
  const tail = narration?.timed && narration.words.length ? narration.words[narration.words.length - 1].end - video.durationSec : null;
  if (tail !== null && tail > T.audioSync.lengthToleranceSec) failures.push(`narration runs ${round(tail, 2)} s past the end of the video`);
  return {
    id: 8, key: "audio-sync", name: "Audio sync", gate: true,
    status: failures.length ? "fail" : "pass", score: failures.length ? clamp(2 - failures.length, 0, 2) : 4,
    summary: failures.length ? failures.join("; ") : i.production?.voice === "off"
      ? "Delivered length matches authored shot timing with narration disabled"
      : "picture and narration are locked" + (cuts === null ? " (shot boundaries not checked: needs film data and word timings)" : ""),
    metrics: { audioVideoLengthDiffSec: lengthDiff === null ? null : round(lengthDiff, 3), filmVideoLengthDiffSec: filmDiff === null ? null : round(filmDiff, 3), shotBoundariesChecked: cuts === null ? 0 : film!.shotBoundaries.length, boundariesThroughWords: cuts ? cuts.length : null },
    threshold: { lengthToleranceSec: T.audioSync.lengthToleranceSec, boundaryToleranceSec: T.audioSync.boundaryToleranceSec },
    evidence: (cuts ?? []).slice(0, 3).map((c) => ({ t: c.t, note: `shot boundary cuts through "${c.word}"` })),
    fix: failures.length ? i.production?.voice === "off" ? "Re-export the complete film using its authored shot timing and score." : "Derive shot lengths and the film length from the measured narration, and place every shot boundary inside a pause." : undefined,
  };
}

// Criterion 9: pacing (stillness, cuts, dead air, speaking rate, beat length) at the house pace; `profile` picks the narration pace window.
function pacing(i: ReviewInputs, profile: PacingProfileName): CriterionResult {
  const { render, video, narration, film, silences } = i;
  const direction = i.direction ?? "canvas";
  const isCinema = direction === "cinema";
  const declared = render.declaredEdits;
  const failures: string[] = [];
  const storyEnd = film?.endCard?.startSec ?? video.durationSec;
  const staticRuns = storyRanges([
    ...render.staticRuns,
    ...(film?.stageSpans ?? []).filter((span) => span.segment === "story" && span.motion === "holding")
      .map((span) => ({ start: span.from / film!.fps, end: span.to / film!.fps })),
  ], storyEnd).filter((run) => run.end - run.start > T.pacing.staticRunMaxSec);
  const longest = staticRuns.reduce((m, r) => Math.max(m, r.end - r.start), 0);
  if (staticRuns.length) failures.push(`the picture holds unchanged for ${round(longest, 1)} s (max ${T.pacing.staticRunMaxSec} s)`);
  const authoredCutCount = declared ? declared.declaredCount : render.hardCutTimes.length;
  const cutsPerMin = (authoredCutCount / Math.max(1, video.durationSec)) * 60;
  if (!isCinema && cutsPerMin > T.pacing.hardCutsPerMinMax) {
    failures.push(`${authoredCutCount} hard cuts (${round(cutsPerMin, 1)} per minute, max ${T.pacing.hardCutsPerMinMax}): the film plays as separate panels`);
  }
  const deadAirMaxSec = i.allowSilencePauses
    ? Math.max(T.pacing.deadAirMaxSec, i.silenceToleranceSec ?? T.pacing.deadAirMaxSec)
    : T.pacing.deadAirMaxSec;
  let deadAir = 0;
  if (narration?.timed) deadAir = pauses(narration.words, deadAirMaxSec).length;
  else if (video.audioDurationSec !== null) deadAir = storyRanges(silences, storyEnd).filter((s) => s.start > 1 && s.end < storyEnd - 1 && s.end - s.start > deadAirMaxSec).length;
  if (deadAir > 0) failures.push(`${deadAir} stretches of dead air longer than ${deadAirMaxSec} s inside the narration`);
  const wpm = narration?.timed ? wordsPerMinute(narration.words) : narration ? (narration.text.split(/\s+/).filter(Boolean).length / video.durationSec) * 60 : null;
  const band = T.pacingProfiles[profile];
  if (wpm !== null && (wpm < band.wpmMin || wpm > band.wpmMax) && narration?.timed) failures.push(`narration runs at ${Math.round(wpm)} words per minute (window ${band.wpmMin} to ${band.wpmMax})`);
  const meanBeat = film && film.shotDurations.length ? film.shotDurations.reduce((a, b) => a + b, 0) / film.shotDurations.length : null;
  const beatMax = T.pacing.meanBeatMaxSec;
  if (meanBeat !== null && meanBeat > beatMax) failures.push(`the mean beat lasts ${round(meanBeat, 1)} s (max ${beatMax} s)`);
  const unexplainedSpikes = declared ? declared.unexplainedSpikeTimes : [];
  const summaryParts: string[] = [];
  if (failures.length) {
    summaryParts.push(failures.join("; "));
  } else if (isCinema) {
    summaryParts.push(
      declared
        ? `cinema pacing in range (${declared.declaredCount} declared transitions, ${round(cutsPerMin, 1)}/min, ${unexplainedSpikes.length} unexplained pixel spikes)`
        : "cinema pacing in range: no static holds or dead air; narration pace is in range",
    );
  } else {
    summaryParts.push("no static holds, cuts or dead air; narration pace is in range");
  }
  if (!isCinema && declared && unexplainedSpikes.length > 0) {
    summaryParts.push(`${unexplainedSpikes.length} unexplained pixel spike(s) outside declared transitions`);
  }
  return {
    id: 9, key: "pacing", name: "Pacing", gate: false,
    status: failures.length ? "fail" : "pass", score: Math.round(clamp(4 - failures.length * 1.5, 0, 4) * 10) / 10,
    summary: summaryParts.join("; "),
    metrics: {
      longestStaticSec: round(longest, 1),
      hardCuts: authoredCutCount,
      hardCutsPerMin: round(cutsPerMin, 1),
      ...(declared
        ? {
            declaredTransitions: declared.declaredCount,
            matchedTransitions: declared.matched.length,
            pixelSpikes: declared.totalPixelSpikes,
            unexplainedPixelDisruptions: unexplainedSpikes.length,
            declaredEditSource: declared.source,
          }
        : {}),
      deadAirStretches: deadAir,
      wordsPerMinute: wpm === null ? null : Math.round(wpm),
      meanBeatSec: meanBeat === null ? null : round(meanBeat, 1),
      ...(profile === "default" ? {} : { pacingProfile: profile }),
      ...(isCinema ? { direction: "cinema" } : {}),
      ...(i.allowSilencePauses ? { allowSilencePauses: true } : {}),
    },
    threshold: {
      staticRunMaxSec: T.pacing.staticRunMaxSec,
      ...(isCinema ? {} : { hardCutsPerMinMax: T.pacing.hardCutsPerMinMax }),
      deadAirMaxSec,
      wpmMin: band.wpmMin,
      wpmMax: band.wpmMax,
      meanBeatMaxSec: beatMax,
    },
    evidence: [
      ...staticRuns.slice(0, 2).map((r) => ({ t: (r.start + r.end) / 2, note: "picture unchanged here" })),
      ...(declared
        ? spread(unexplainedSpikes, 3).map((t) => ({ t, note: "unexplained pixel disruption (no declared transition within tolerance)" }))
        : spread(render.hardCutTimes, 3).map((t) => ({ t, note: "hard cut" }))),
    ],
    fix: failures.length
      ? isCinema
        ? `Keep every shot in motion, trim pauses over ${T.pacing.deadAirMaxSec} s, and keep narration pace within ${band.wpmMin} to ${band.wpmMax} wpm.`
        : `Replace cuts with continuous transforms of the same stage, give every beat something that moves, trim pauses over ${T.pacing.deadAirMaxSec} s, and split or merge narration lines so beats average at most ${beatMax} s.`
      : undefined,
  };
}

// Digit groups of a spoken number as written with thousands separators ("100000000" -> 100, 000, 000).
function digitGroups(n: number): string[] {
  const s = String(Math.round(n));
  if (s.length <= 3) return [s];
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",").split(",");
}

// Criterion 11: numbers on screen are said in the narration.
function grounding(i: ReviewInputs): CriterionResult {
  const { render, narration } = i;
  if (!narration) return skipped(11, "grounding", "Numbers grounded in narration", false, "needs the narration (word timings or text)");
  if (!render.ocrRan) return skipped(11, "grounding", "Numbers grounded in narration", false, "OCR was not run");
  const spoken = new Set<number>(spokenNumbers(narration.text));
  const groups = new Set([...spoken].filter((n) => n >= 1000).flatMap(digitGroups));
  const seen = new Map<string, number>();
  for (const s of render.samples) {
    for (const raw of s.numbers) {
      const tok = raw.replace(/%$/, "");
      // Leading-zero integers are chapter and step numbers, and very long tokens are OCR runs: neither is a claim.
      if (/^0\d/.test(tok) || tok.replace(/[,.]/g, "").length > 9) continue;
      if (!seen.has(tok)) seen.set(tok, s.t);
    }
  }
  const ungrounded = [...seen.entries()].filter(([tok]) => {
    const v = Number(tok.replace(/,/g, ""));
    return !(spoken.has(v) || groups.has(tok.replace(/,/g, "")) || spoken.has(Math.round(v)) || v === 0);
  });
  return {
    id: 11, key: "grounding", name: "Numbers grounded in narration", gate: false,
    status: ungrounded.length > T.grounding.ungroundedMax ? "fail" : "pass",
    score: score(ungrounded.length, 6, 0),
    summary: ungrounded.length ? `${ungrounded.length} on-screen numbers are not said in the narration: ${ungrounded.slice(0, 8).map(([t]) => t).join(", ")}` : `all ${seen.size} on-screen numbers are said in the narration`,
    metrics: { distinctNumbersOnScreen: seen.size, ungrounded: ungrounded.length, ungroundedList: ungrounded.slice(0, 12).map(([t]) => t).join(" ") },
    threshold: { ungroundedMax: T.grounding.ungroundedMax },
    evidence: ungrounded.slice(0, 3).map(([tok, t]) => ({ t, note: `"${tok}" is on screen but never spoken` })),
    fix: ungrounded.length ? "Say every number the picture shows, or mark it as illustrative; remove numbers that are only decoration." : undefined,
  };
}

// Criterion 12: loudness and true peak.
function loudness(i: ReviewInputs): CriterionResult {
  const l = i.loudness;
  if (!l) return skipped(12, "loudness", "Loudness and mix", false, "the video has no audio track");
  const failures: string[] = [];
  if (l.integratedLufs < T.loudness.lufsMin || l.integratedLufs > T.loudness.lufsMax) failures.push(`integrated loudness ${l.integratedLufs} LUFS (window ${T.loudness.lufsMin} to ${T.loudness.lufsMax})`);
  if (l.truePeakDb > T.loudness.truePeakMaxDb) failures.push(`true peak ${l.truePeakDb} dBFS (max ${T.loudness.truePeakMaxDb})`);
  const music = i.musicUnderVoice;
  if (music?.status === "unavailable") failures.push(`music under voice could not be measured: ${music.reason}`);
  if (music?.status === "measured" && music.minimumGapDb < T.loudness.musicUnderVoiceMinDb) {
    failures.push(`music is only ${round(music.minimumGapDb, 1)} dB under narration at ${round(music.worstTimeSec, 1)} s (min ${T.loudness.musicUnderVoiceMinDb}, design target ${T.loudness.musicUnderVoiceTargetDb})`);
  }
  return {
    id: 12, key: "loudness", name: "Loudness and mix", gate: false,
    status: failures.length ? "fail" : "pass", score: failures.length ? 1 : 4,
    summary: failures.length ? failures.join("; ") : `${l.integratedLufs} LUFS, true peak ${l.truePeakDb} dBFS${music?.status === "measured" ? `, music at least ${round(music.minimumGapDb, 1)} dB under speech` : ""}`,
    metrics: { integratedLufs: l.integratedLufs, truePeakDb: l.truePeakDb, musicMeasurement: music?.status ?? "no film data",
      ...(music?.status === "measured" ? { musicUnderVoiceDb: round(music.gapDb), musicMinimumGapDb: round(music.minimumGapDb),
        musicWorstTimeSec: music.worstTimeSec, speechWindows: music.speechWindows } : {}) },
    threshold: { lufsMin: T.loudness.lufsMin, lufsMax: T.loudness.lufsMax, truePeakMaxDb: T.loudness.truePeakMaxDb, musicUnderVoiceMinDb: T.loudness.musicUnderVoiceMinDb, musicUnderVoiceTargetDb: T.loudness.musicUnderVoiceTargetDb },
    evidence: music?.status === "measured" && music.minimumGapDb < T.loudness.musicUnderVoiceMinDb ? [{ t: music.worstTimeSec, note: "music masks narration in this speech window" }] : [],
    fix: failures.length ? "Keep music at least 12 dB under speech (design target 18 dB). Normalise the mix to between -18 and -14 LUFS integrated with true peak at or below -1 dBFS." : undefined,
  };
}

// Computes every criterion's verdict from the measured inputs, in rubric order.
export function evaluateCriteria(i: ReviewInputs): CriterionResult[] {
  const reel = (i.format ?? (i.video.width < i.video.height ? "reel" : "long")) === "reel";
  const criteria = [persistentStage(i), carryOver(i), planAdherence(i), cueTiming(i), camera(i), captions(i), readability(i), overlap(i), audioSync(i), pacing(i, reel ? i.pacingProfile ?? "default" : "default"), grounding(i), loudness(i)];
  if (i.narration?.timed) criteria.push(narrationFlow(i));
  if (i.narrationCheck) criteria.push(narrationScript(i.narrationCheck));
  if (reel) criteria.push(reelLength(Math.max(i.video.durationSec, i.video.containerDurationSec ?? 0, i.video.audioDurationSec ?? 0)), reelHook(i.narration, i.film));
  return criteria;
}

// Criterion 17: whether the voice says every line of the script once. The check itself runs when the narration is made, and a narration that fails it is never kept.
function narrationScript({ checked, detail, listenTo }: NarrationCheckStatus): CriterionResult {
  const name = "Narration says every line";
  if (!checked) return skipped(17, "narration-script", name, false, detail);
  return { id: 17, key: "narration-script", name, gate: false, status: "pass", score: null, summary: listenTo ? `${detail} Check this word: ${listenTo}` : detail, metrics: {}, threshold: {}, evidence: [] };
}

// Criterion 16: standing narration flow gate - no unwanted mid-sentence silence gaps (owner feedback 2026-11-28).
export function narrationFlow(i: ReviewInputs): CriterionResult {
  const name = "Narration flow (no mid-sentence gaps)";
  const { narration, silences } = i;
  if (!narration?.timed || narration.words.length === 0) {
    return skipped(16, "narration-flow", name, true, "needs timed narration words");
  }
  const sentences = sentenceSpansFromWords(narration.words);
  if (sentences.length === 0) {
    return skipped(16, "narration-flow", name, true, "the narration words carry no sentence punctuation, so sentence spans cannot be measured");
  }
  const maxGapSec = i.allowSilencePauses
    ? Math.max(T.narrationFlow.maxInSentenceGapSec, i.silenceToleranceSec ?? T.narrationFlow.maxInSentenceGapSec)
    : T.narrationFlow.maxInSentenceGapSec;
  const wordGaps = detectInSentenceWordGaps(narration.words, maxGapSec);
  const audioSilences = detectInSentenceSilences(narration.words, silences, maxGapSec);
  // Combine acoustic and word-timing gaps, deduplicating overlapping detections of the same pause.
  const combined: InSentenceGap[] = [...audioSilences];
  for (const gap of wordGaps) {
    const overlaps = combined.some((existing) => Math.min(existing.endSec, gap.endSec) > Math.max(existing.startSec, gap.startSec));
    if (!overlaps) combined.push(gap);
  }
  combined.sort((a, b) => a.startSec - b.startSec);
  const worstSec = combined.reduce((m, g) => Math.max(m, g.durationSec), 0);
  const ok = combined.length === 0;
  return {
    id: 16,
    key: "narration-flow",
    name,
    gate: true,
    status: ok ? "pass" : "fail",
    score: ok ? 4 : Math.round(clamp(4 - combined.length * 1.5, 0, 2) * 10) / 10,
    summary: ok
      ? `all ${sentences.length} sentences flow with no mid-sentence silence over ${maxGapSec} s`
      : `${combined.length} unwanted silence gap(s) over ${maxGapSec} s inside a sentence (longest ${round(worstSec, 2)} s)`,
    metrics: {
      sentencesChecked: sentences.length,
      inSentenceGaps: combined.length,
      longestInSentenceGapSec: round(worstSec, 3),
      ...(i.allowSilencePauses ? { allowSilencePauses: true } : {}),
    },
    threshold: { maxInSentenceGapSec: maxGapSec },
    evidence: combined.slice(0, 4).map((g) => ({
      t: g.startSec,
      note: `${round(g.durationSec, 2)} s silence inside sentence: "${g.sentenceText.slice(0, 60)}"`,
    })),
    fix: ok
      ? undefined
      : `Synthesize and place each sentence whole, break pauses only at sentence and clause ends, and trim mid-sentence silences over ${maxGapSec} s in narration assembly.`,
  };
}

/** Openers that greet or announce the video instead of stating a fact, matched on the lowercased first sentence. */
const GREETING_OPENERS: RegExp[] = [
  /^(?:hi|hello|hey|hiya|howdy|yo|greetings|welcome)\b/,
  /^good (?:morning|afternoon|evening|day)\b/,
  /^what'?s up\b/,
  /^(?:so|okay|ok|alright|right),? (?:today|let'?s|welcome)\b/,
  /^today,? (?:we|i|let'?s)\b/,
  /^in (?:this|today'?s) (?:video|short|reel|clip|episode)\b/,
  /^let'?s (?:talk|learn|dive|look|explore|find out|get started|begin)\b/,
  /^(?:my name is|i'?m [a-z]+ and|before we (?:begin|start))\b/,
];

// True when a spoken word ends a sentence (. ! ? with optional closing quotes), not an abbreviation such as "U.S." or "Dr.".
function endsSentence(word: string): boolean {
  return isSentenceEndingWord(word);
}

/** The fallback line for a reel whose opening has no real picture: it passes, and says what is missing and what to do. */
const HOOK_IMAGE_FALLBACK =
  "no real image in the first seconds, so the plain fact hook stands (not a failure). "
  + "To use the real-image hook, add a green-list picture (own screen recording, public chart or release post with credit, openly licensed) in the first seconds and record it in evidence/hook-rights.json; "
  + "a picture that is not on the green list needs the owner's yes through the main firstmate";

/** What the real-image part of the hook check found in the opening seconds. */
interface HookImageVerdict {
  /** Why the hook fails on its picture; empty when it passes. */
  failures: string[];
  /** The line added to a passing summary: the picture used, or the fallback line. */
  note: string;
  metrics: CriterionResult["metrics"];
  evidence: Evidence[];
}

// Checks the real picture in the hook window against the owner's green list: none passes with a fallback line, a non-green one fails naming the owner's yes.
function hookImage(film: FilmFacts | null): HookImageVerdict {
  const windowSec = T.hook.imageWindowSec;
  if (!film?.pictures) return { failures: [], note: "real image not checked: no film data", metrics: { hookImage: "not measured", hookImageWindowSec: windowSec }, evidence: [] };
  const inWindow = film.pictures.filter((p) => p.startSec < windowSec && p.endSec > 0).sort((a, b) => a.startSec - b.startSec);
  if (inWindow.length === 0) return { failures: [], note: HOOK_IMAGE_FALLBACK, metrics: { hookImage: "none", hookImageWindowSec: windowSec }, evidence: [] };
  const failures: string[] = [];
  const evidence: Evidence[] = [];
  const greens: string[] = [];
  for (const p of inWindow) {
    const record = film.pictureRights?.[p.src];
    const what = `${p.kind === "video" ? "footage clip" : "image"} "${p.src}"`;
    if (record?.rights === "green") {
      greens.push(p.src);
      continue;
    }
    const why = !record
      ? "rights unclear (no green-list record in evidence/hook-rights.json)"
      : record.rights === "amber"
        ? "amber (news photos of named people, social screenshots or a lab's launch clip)"
        : "red list (film, TV, sports, music or news agency material)";
    failures.push(`the opening ${what} is ${why}: it needs the owner's yes before this reel ships`);
    evidence.push({ t: Math.max(0, p.startSec), note: `${what} shows from ${round(p.startSec, 2)} s and is not on the green list` });
  }
  return {
    failures,
    note: failures.length ? "" : `real image in the hook: ${greens.join(", ")} (green list)`,
    metrics: { hookImage: failures.length ? "needs owner yes" : "green", hookImageWindowSec: windowSec, hookImageCount: inWindow.length, hookImageNotGreen: failures.length },
    evidence,
  };
}

// Criterion 15: the reel opens on a hook (gating): first word and first sentence on the narration, plus a real green-list picture when the opening has one.
export function reelHook(narration: Narration | null, film: FilmFacts | null = null): CriterionResult {
  const name = "Reel hook";
  if (!narration?.timed || narration.words.length === 0) return skipped(15, "hook", name, true, "needs timed narration words");
  const words = narration.words;
  const end = words.findIndex((w) => endsSentence(w.word));
  // Word timings without sentence punctuation cannot say where the first sentence stops, so nothing is guessed.
  if (end < 0) return skipped(15, "hook", name, true, "the narration words carry no sentence punctuation, so the first sentence cannot be measured");
  const sentence = words.slice(0, end + 1);
  const count = sentence.filter((w) => /[a-z0-9]/i.test(w.word)).length;
  const text = sentence.map((w) => w.word).join(" ").toLowerCase().replace(/[\u2018\u2019]/g, "'").trim();
  const greeting = GREETING_OPENERS.some((re) => re.test(text));
  const firstStart = words[0].start;
  const voiceFailures: string[] = [];
  if (firstStart >= T.hook.firstWordMaxSec) voiceFailures.push(`the voice starts at ${round(firstStart, 2)} s (must start before ${T.hook.firstWordMaxSec} s)`);
  if (count < T.hook.sentenceWordsMin || count > T.hook.sentenceWordsMax) voiceFailures.push(`the first sentence is ${count} words (must be ${T.hook.sentenceWordsMin} to ${T.hook.sentenceWordsMax})`);
  if (greeting) voiceFailures.push("the first sentence is a greeting or an intro instead of a statement of fact");
  const image = hookImage(film);
  const failures = [...voiceFailures, ...image.failures];
  const fixes: string[] = [];
  if (voiceFailures.length) fixes.push("Open the reel on a 10 to 16 word statement of fact or paradox with no greeting or intro, and start the voice at the very start of the film.");
  if (image.failures.length) fixes.push("Get the owner's yes for the named picture through the main firstmate, or replace it with a green-list picture (own screen recording, public chart or release post with credit, openly licensed) recorded in evidence/hook-rights.json, or take it out of the opening seconds so the plain fact hook stands. Never use it silently.");
  return {
    id: 15, key: "hook", name, gate: true,
    status: failures.length ? "fail" : "pass", score: Math.round(clamp(4 - failures.length * 1.5, 0, 4) * 10) / 10,
    summary: failures.length ? failures.join("; ") : `the voice starts at ${round(firstStart, 2)} s on a ${count} word opening sentence; ${image.note}`,
    metrics: { firstWordStartSec: round(firstStart, 2), firstSentenceWords: count, greetingOpener: greeting, ...image.metrics },
    threshold: { firstWordMaxSec: T.hook.firstWordMaxSec, sentenceWordsMin: T.hook.sentenceWordsMin, sentenceWordsMax: T.hook.sentenceWordsMax },
    evidence: [{ t: firstStart, note: `first word "${words[0].word}" starts here` }, ...image.evidence],
    fix: fixes.length ? fixes.join(" ") : undefined,
  };
}

// Enforces the captain's delivered reel cap on the container's measured duration, including its card.
export function reelLength(durationSec: number): CriterionResult {
  const cap = DELIVERY_CONFIG.reel.maxSec, passed = durationSec <= cap;
  return { id: 14, key: "reel-length", name: "Reel delivered length", gate: true,
    status: passed ? "pass" : "fail", score: passed ? 4 : 0,
    summary: `${durationSec.toFixed(3)} s including the end card; ${passed ? "within" : `${(durationSec - cap).toFixed(3)} s over`} the ${cap} s cap`,
    metrics: { durationSec, capSec: cap }, threshold: { maxSec: cap }, evidence: [],
    ...(passed ? {} : { fix: "Shorten reel/cut.json, check and rebuild the reel, then render it again. Never trim or speed up the render." }),
  };
}
