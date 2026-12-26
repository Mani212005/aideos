/**
 * File Description: The `aideos review` orchestrator: resolves what to review, measures the rendered
 * video (picture, text, audio) plus film data and narration where they exist, evaluates the rubric
 * criteria, extracts evidence frames for what failed, and writes review.json. The JSON is the
 * interface other tools read (the Gemini review loop includes it as context); the process exit code
 * is non-zero when any gate criterion fails. Deterministic: same video, same report.
 * Inputs and outputs: video path, optional film data, and voiceover -> ReviewReport JSON.
 * Used by: backend/cli.ts, backend/allCheck/round.ts, scripts/calibrate_review.ts (measureReview).
 */

import { REPO_ROOT as repositoryRoot } from "../paths";

import type { Film } from "../../src/dl/schema";
import { filmDirection, type FilmDirection } from "../../src/dl/productionControls";
import { measureCinemaMusic, measureMusicUnderVoice } from "./music";
import fs from "node:fs";
import path from "node:path";
import { loadVideoPackage, resolvePackageDir } from "../videoPackageLoader";
import { evaluateCriteria, type ReviewInputs } from "./criteria";
import { THRESHOLDS, type PacingProfileName, type StageProfileName } from "./thresholds";
import { detectSilences, extractStill, measureLoudness } from "./media";
import { probeVideo } from "../media/probe";
import { prepareCaptionReview } from "./captionRegion";
import { matchesProductionRender } from "../renderJob";
import { measureRender, type RenderOptions } from "./renderFacts";
import { loadFilmFacts, type FilmFacts } from "./source";
import { loadNarration, type Narration } from "./speech";
import { stageTruth } from "./stageTruth";
import { captionLookupFromEvidence, loadCinemaEvidence, type CinemaEvidenceLoadResult } from "./cinemaEvidence";
import type { CriterionResult, ReviewReport } from "./types";
import { cinemaInputs, formatInputs, type FormatPlanSelection } from "../reelCut/store";
import { latestDeliveredMaster } from "../deliveredMaster";
import { narrationCheckStatus } from "../narrationCheckStatus";
import { readFilm } from "../pipeline/filmStore";
import { resolveChannelDefaults } from "../channels/store";

const REPO_ROOT = repositoryRoot;

/** What to review and the optional extra inputs. */
export interface ReviewRequest {
  format?: "long" | "reel";
  /** A film slug under videos/ or the path of an mp4. */
  target: string;
  /** Path of a film.json to read the camera, persistence and geometry from. */
  film?: string;
  /** Path of word timings (JSON) or narration text for audio sync, caption matching and grounding. */
  words?: string;
  /** Optional path to a SHA-256-verified cinema-evidence.json sidecar with declared edits and caption rectangles. */
  evidence?: string;
  /** Opt-in creative direction override ("canvas" default, or "cinema"). */
  direction?: FilmDirection;
  /** Where review.json and review/ evidence frames go. */
  outDir?: string;
  /** Do not write anything (used by tests and dry runs). */
  noWrite?: boolean;
  skipOcr?: boolean;
  /** Opt-in narration pace window (for example `reel-fast`); applies to reel reviews only. */
  pacingProfile?: PacingProfileName;
  /** Optional local channel slug (~/.aideos/channels/<slug>) to apply silence tolerance and rubric defaults. */
  channel?: string;
  /** Override atmospheric silence pause tolerance directly; defaults to the channel profile when --channel is set. */
  allowSilencePauses?: boolean;
  /** Maximum intentional silence duration in seconds when allowSilencePauses is enabled. */
  silenceToleranceSec?: number;
  onProgress?: (message: string) => void;
}

/** The resolved inputs of a review. */
export interface ResolvedTarget {
  format?: "long" | "reel";
  subject: string;
  mp4: string;
  film: string | null;
  words: string | null;
  evidence?: string;
  plan?: FormatPlanSelection;
  outDir: string;
}

// Finds the most recent title delivery or package render of a slug and identifies its format.
function findSlugOutput(slug: string, format?: "long" | "reel"): { mp4: string; format: "long" | "reel" } | null {
  const film = loadVideoPackage(slug)?.film;
  const title = film?.title;
  const pkgDir = resolvePackageDir(slug);
  const rendersDir = path.join(pkgDir, "renders");
  const candidates: string[] = [];

  if (fs.existsSync(rendersDir)) {
    candidates.push(
      path.join(rendersDir, "long.mp4"),
      path.join(rendersDir, `${slug}-long.mp4`),
      path.join(rendersDir, `${slug}.mp4`),
      path.join(rendersDir, "reel.mp4"),
      path.join(rendersDir, `${slug}-reel.mp4`),
    );
    candidates.push(...fs.readdirSync(rendersDir).filter((f) => f.endsWith(".mp4")).map((f) => path.join(rendersDir, f)));
  }

  if (fs.existsSync(pkgDir)) {
    candidates.push(...fs.readdirSync(pkgDir).filter((f) => f.endsWith(".mp4")).map((f) => path.join(pkgDir, f)));
  }

  const outDir = path.join(REPO_ROOT, "out");
  if (fs.existsSync(outDir)) {
    candidates.push(
      path.join(outDir, `${slug}-long.mp4`),
      path.join(outDir, `${slug}.mp4`),
      path.join(outDir, `${slug}-reel.mp4`),
    );
  }

  for (const cut of format ? [format] : ["long", "reel"] as const) {
    const cinema = path.join(rendersDir, "cinema", cut, cut + ".mp4");
    const inputs = cinemaInputs(slug, cut);
    if (inputs.independent || (fs.existsSync(inputs.manifestPath) && (!film || filmDirection(film) === "cinema"))) {
      if (fs.existsSync(cinema)) return { mp4: cinema, format: cut };
      continue;
    }
    const rendered = candidates.find((mp4) => (/(?:^|[-_])reel\.mp4$/.test(path.basename(mp4)) ? "reel" : "long") === cut && fs.existsSync(mp4));
    const delivered = title ? latestDeliveredMaster(slug, title, cut) : null;
    if (delivered && (!rendered || delivered.deliveredAtMs >= fs.statSync(rendered).mtimeMs)) return { mp4: delivered.path, format: cut };
    if (rendered) return { mp4: rendered, format: cut };
  }
  return null;
}

// Returns the path of a slug's requested output, when it has been rendered.
export function findSlugVideo(slug: string, format?: "long" | "reel"): string | null {
  return findSlugOutput(slug, format)?.mp4 ?? null;
}

// Works out the mp4, film data, narration and output folder for a slug or an mp4 path.
export function resolveTarget(req: ReviewRequest): ResolvedTarget {
  const asFile = path.resolve(req.target);
  if (/\.(mp4|mov|webm|mkv)$/i.test(req.target) || (fs.existsSync(asFile) && fs.statSync(asFile).isFile())) {
    if (!fs.existsSync(asFile)) throw new Error(`no video at ${asFile}`);
    const base = path.basename(asFile).replace(/\.[^.]+$/, "");
    return {
      subject: asFile,
      format: req.format,
      mp4: asFile,
      film: req.film ? path.resolve(req.film) : null,
      words: req.words ? path.resolve(req.words) : null,
      outDir: path.resolve(req.outDir ?? path.join(REPO_ROOT, ".frames", "review", base)),
    };
  }
  const slug = req.target;
  const pkgDir = resolvePackageDir(slug);
  // Cinema packages can have a long or independent reel manifest without a Canvas film.
  if (!fs.existsSync(path.join(pkgDir, "film.json")) &&
      !fs.existsSync(cinemaInputs(slug, "long").manifestPath) &&
      !cinemaInputs(slug, "reel").independent) {
    throw new Error(`"${slug}" is neither an mp4 nor a film: no film.json or Cinema manifest in videos/${slug}/`);
  }

  const output = findSlugOutput(slug, req.format);
  if (!output) throw new Error(`no rendered video for "${slug}": checked the title library, package renders and out/. Run aideos render or pass an mp4 path.`);
  const { mp4, format } = output;
  if (mp4 === path.join(pkgDir, "renders/cinema", format, format + ".mp4")) {
    return { subject: slug, format, mp4, film: null, words: path.join(path.dirname(mp4), "rendered-words.json"),
      evidence: path.join(path.dirname(mp4), "cinema-evidence.json"), outDir: path.resolve(req.outDir ?? pkgDir) };
  }
  const inputs = formatInputs(slug, format);
  const filmJson = inputs.film;
  if (!fs.existsSync(filmJson)) throw new Error(`"${slug}" is neither an mp4 nor a film: no videos/${slug}/film.json`);
  return {
    subject: slug,
    format,
    mp4,
    film: req.film ? path.resolve(req.film) : filmJson,
    words: req.words ? path.resolve(req.words) : fs.existsSync(inputs.words) ? inputs.words : null,
    ...(req.film ? {} : { plan: inputs.plan }),
    outDir: path.resolve(req.outDir ?? pkgDir),
  };
}

// Extracts a still for every evidence time of the criteria that failed, so each finding can be looked at.
function attachEvidenceFrames(mp4: string, criteria: CriterionResult[], outDir: string, durationSec: number, format: "long" | "reel"): void {
  const evidenceDir = format === "reel" ? "review.reel" : "review";
  const frameDir = path.join(outDir, evidenceDir);
  for (const c of criteria) {
    if (c.status !== "fail") continue;
    for (const e of c.evidence.slice(0, 4)) {
      const t = Math.min(Math.max(0, e.t), Math.max(0, durationSec - 0.1));
      const name = `${c.key}-${t.toFixed(1)}s.jpg`;
      if (extractStill(mp4, t, path.join(frameDir, name))) e.frame = path.posix.join(evidenceDir, name);
    }
  }
}

// Builds ordered, concrete recommendations from the failures, gate failures first.
function recommend(criteria: CriterionResult[]): string[] {
  const failed = criteria.filter((c) => c.status === "fail" && c.fix);
  return [...failed.filter((c) => c.gate), ...failed.filter((c) => !c.gate)].map((c) => `${c.gate ? "[gate] " : ""}${c.name}: ${c.fix}`);
}

/** One review's measured inputs, before any criterion is scored; `inputs.stageProfile` is the film's own declaration. */
export interface MeasuredReview {
  target: ResolvedTarget;
  format: "long" | "reel";
  inputs: ReviewInputs;
  cinemaEvidence: CinemaEvidenceLoadResult;
}

// Measures the video, film data and narration of one review into the inputs the criteria score.
export async function measureReview(req: ReviewRequest): Promise<MeasuredReview> {
  const target = resolveTarget(req);
  const video = probeVideo(target.mp4);
  const format = target.format ?? (video.width < video.height ? "reel" : "long");
  let film: FilmFacts | null = null;
  let audioFilm: Film | null = null;
  let captionRectAt: RenderOptions["captionRectAt"] = undefined;
  let captionTextAt: RenderOptions["captionTextAt"] = undefined;
  if (target.film) {
    if (!fs.existsSync(target.film)) throw new Error(`no film data at ${target.film}`);
    // Stage presence and camera are measured in this video's own output, so a reel is never judged by the long crop.
    const loaded = loadFilmFacts(target.film, { width: video.width, height: video.height }, { planSelection: target.plan });
    film = loaded.facts;
    audioFilm = loaded.film;
    const prepared = prepareCaptionReview(loaded.film, video.width, video.height);
    if (prepared && typeof prepared !== "function")
      throw new Error(`Placed caption review unavailable: ${prepared.unavailable}`);
    captionRectAt = prepared;
  }
  const explicitEvidence = req.evidence
    ? path.resolve(req.evidence)
    : audioFilm?.cinemaEvidence && target.film
      ? path.resolve(path.dirname(target.film), audioFilm.cinemaEvidence)
      : target.evidence ?? null;
  const cinemaEvidence = await loadCinemaEvidence(target.mp4, explicitEvidence);
  const verifiedEvidence = cinemaEvidence.status === "verified" ? cinemaEvidence.evidence : null;
  if (verifiedEvidence?.captions?.length && captionRectAt === undefined) {
    const lookup = captionLookupFromEvidence(verifiedEvidence);
    captionRectAt = lookup.rectAt;
    captionTextAt = lookup.textAt;
  } else if (verifiedEvidence?.captions?.length) {
    captionTextAt = captionLookupFromEvidence(verifiedEvidence).textAt;
  }
  const declaredEditTimes = verifiedEvidence?.edits.length
    ? verifiedEvidence.edits.map((e) => e.timeSec)
    : film?.declaredEdits?.length
      ? film.declaredEdits.map((e) => e.timeSec)
      : undefined;
  const declaredEditSource: RenderOptions["declaredEditSource"] = verifiedEvidence?.edits.length
    ? "sidecar"
    : film?.declaredEdits?.length
      ? "film"
      : undefined;
  const direction: FilmDirection = req.direction ?? verifiedEvidence?.direction ?? (target.evidence ? "cinema" : filmDirection(audioFilm));

  let narration: Narration | null = null;
  if (target.words && audioFilm?.production?.voice !== "off") {
    if (!fs.existsSync(target.words)) throw new Error(`no narration at ${target.words}`);
    narration = loadNarration(target.words);
  }
  req.onProgress?.(`measuring ${path.basename(target.mp4)} (${video.width}x${video.height}, ${video.durationSec.toFixed(1)} s)`);
  const render = await measureRender(target.mp4, video, {
    skipOcr: req.skipOcr,
    onProgress: req.onProgress,
    captionRectAt,
    captionTextAt,
    declaredEditTimes,
    declaredEditSource,
    storyEndSec: film?.endCard?.startSec ?? null,
  });
  const loudness = video.hasAudio ? measureLoudness(target.mp4) : null;
  const silences = video.hasAudio ? detectSilences(target.mp4, video.durationSec) : [];
  const musicUnderVoice = audioFilm ? await measureMusicUnderVoice(audioFilm, format, req.onProgress)
    : verifiedEvidence?.direction === "cinema" ? await measureCinemaMusic(path.dirname(target.mp4)) : undefined;
  const production = audioFilm?.production;
  const narrationCheck = target.subject === target.mp4 ? null : narrationCheckStatus(resolvePackageDir(target.subject));
  const productionVerified = audioFilm?.production ? await matchesProductionRender(audioFilm, target.mp4, format) : undefined;
  const channelDefaults = req.channel ? resolveChannelDefaults(req.channel) : undefined;
  const allowSilencePauses = req.allowSilencePauses ?? channelDefaults?.allowSilencePauses;
  const silenceToleranceSec = req.silenceToleranceSec ?? channelDefaults?.silenceToleranceSec;
  return {
    target,
    format,
    cinemaEvidence,
    inputs: {
      video,
      render,
      film,
      narration,
      ...(narrationCheck && production?.voice !== "off" ? { narrationCheck } : {}),
      loudness,
      silences,
      format,
      direction,
      cinemaEvidenceStatus: cinemaEvidence.status,
      cinemaEvidenceReason: "reason" in cinemaEvidence ? cinemaEvidence.reason : undefined,
      musicUnderVoice,
      production,
      productionVerified,
      pacingProfile: req.pacingProfile,
      stageProfile: audioFilm?.stageProfile,
      ...(req.channel ? { channel: req.channel } : {}),
      ...(allowSilencePauses !== undefined ? { allowSilencePauses } : {}),
      ...(silenceToleranceSec !== undefined ? { silenceToleranceSec } : {}),
    },
  };
}

// Reviews one video end to end and returns the report (and writes it unless asked not to).
export async function reviewVideo(req: ReviewRequest): Promise<ReviewReport> {
  const { target, format, inputs, cinemaEvidence } = await measureReview(req);
  const { video, film, narration, production, direction } = inputs;
  const truth = film ? stageTruth(film, narration) : undefined;
  const criteria = evaluateCriteria(inputs);

  if (!req.noWrite) attachEvidenceFrames(target.mp4, criteria, target.outDir, video.durationSec, format);
  const scored = criteria.filter((c) => c.score !== null);
  const gateFailures = criteria.filter((c) => c.gate && c.status === "fail").map((c) => c.key);
  const planSelection = film?.lookPlanSelection;
  const report: ReviewReport = {
    schema: "aideos.review/1",
    format,
    ...(direction === "cinema" ? { direction } : {}),
    subject: target.subject,
    createdAt: new Date().toISOString(),
    video,
    ...(film?.stage ? { stage: film.stage } : {}),
    ...(truth ? { stageTruth: truth } : {}),
    sources: {
      film: target.film,
      words: production?.voice === "off" ? null : target.words,
      narrationTextOnly: Boolean(narration && !narration.timed),
      ...(planSelection && planSelection.kind !== "absent"
        ? {
            planSource: planSelection.kind,
            expectedShots: planSelection.expectedShots,
            ...(planSelection.reason ? { planReason: planSelection.reason } : {}),
          }
        : {}),
      ...(cinemaEvidence.status !== "absent"
        ? {
            cinemaEvidence: cinemaEvidence.path,
            cinemaEvidenceStatus: cinemaEvidence.status,
            ...("reason" in cinemaEvidence ? { cinemaEvidenceReason: cinemaEvidence.reason } : {}),
          }
        : {}),
    },
    criteria,
    gateFailures,
    softFailures: criteria.filter((c) => !c.gate && c.status === "fail").map((c) => c.key),
    passed: gateFailures.length === 0,
    meanScore: scored.length ? Math.round((scored.reduce((a, c) => a + (c.score ?? 0), 0) / scored.length) * 100) / 100 : null,
    recommendations: recommend(criteria),
    outDir: req.noWrite ? null : target.outDir,
  };
  if (!req.noWrite) {
    fs.mkdirSync(target.outDir, { recursive: true });
    fs.writeFileSync(path.join(target.outDir, format === "reel" ? "review.reel.json" : "review.json"), JSON.stringify(report, null, 2) + "\n");
  }
  return report;
}

// Names the persistent-stage window that scored a report (the profile criterion 1 recorded, else the explainer default), or null when criterion 1 was not scored.
export function reportStageProfile(report: ReviewReport): StageProfileName | null {
  const stage = report.criteria.find((c) => c.key === "persistent-stage");
  if (!stage || stage.status === "skipped") return null;
  const recorded = stage.metrics.stageProfile;
  return typeof recorded === "string" && Object.prototype.hasOwnProperty.call(THRESHOLDS.persistenceProfiles, recorded) ? (recorded as StageProfileName) : "default";
}

// Names the gate criteria that could not be measured. They are not passes, so every place that says a review passed names them.
export function uncheckedGates(report: ReviewReport): string[] {
  return report.criteria.filter((c) => c.gate && c.status === "skipped").map((c) => c.key);
}

// Formats a report as plain text a person or an agent can act on.
export function formatReview(report: ReviewReport): string {
  let verdict = report.passed ? "PASS" : "FAIL";
  const softFailures = report.softFailures.length;
  if (report.passed && softFailures > 0) {
    verdict = `GATES PASSED WITH ${softFailures} NON-GATE FAILURE${softFailures === 1 ? "" : "S"}`;
  }
  const unchecked = uncheckedGates(report);
  if (report.passed && unchecked.length > 0) {
    verdict = `${softFailures > 0 ? verdict : "GATES PASSED"}, NOT CHECKED: ${unchecked.join(", ")};`;
  }
  const lines = [
    `${verdict} ${report.subject}: ${report.video.width}x${report.video.height}, ${report.video.durationSec.toFixed(1)} s, mean score ${report.meanScore ?? "n/a"}/4`,
    ...(report.direction === "cinema" ? ["  direction: cinema"] : []),
    `  stage profile: ${reportStageProfile(report) ?? "not scored"}`,
    ...(report.sources.planSource ? [`  plan source: ${report.sources.planSource}${report.sources.expectedShots !== null && report.sources.expectedShots !== undefined ? ` (${report.sources.expectedShots} expected shots)` : ""}${report.sources.planReason ? ` - ${report.sources.planReason}` : ""}`] : []),
    ...(report.sources.cinemaEvidenceStatus && report.sources.cinemaEvidenceStatus !== "absent" ? [`  cinema evidence: ${report.sources.cinemaEvidenceStatus}${report.sources.cinemaEvidenceReason ? ` - ${report.sources.cinemaEvidenceReason}` : ""}`] : []),
  ];
  const truth = report.stageTruth;
  if (truth) {
    lines.push(`  stage (${truth.format}): ${truth.characters.length} character(s) drawn, ${truth.hidden.length} hidden; camera ${truth.camera.summary}`);
    for (const p of truth.performances) lines.push(`    ${p.id}: contact frame ${p.contactFrame ?? "none"}, cue "${p.decisive.phrase}" frame ${p.cueFrame ?? "not found"}${p.offsetFrames === null ? "" : ` (${p.offsetFrames >= 0 ? "+" : ""}${p.offsetFrames})`}`);
    lines.push(`    unmeasured: ${truth.unmeasured.join("; ")}`);
  }
  for (const c of report.criteria) {
    const mark = c.status === "pass" ? "pass" : c.status === "fail" ? "FAIL" : "not checked";
    lines.push(`  ${mark} ${String(c.id).padStart(2)} ${c.gate ? "[gate] " : "       "}${c.name}${c.score === null ? "" : ` (${c.score}/4)`}: ${c.summary}`);
    if (c.status === "fail") for (const e of c.evidence.slice(0, 3)) lines.push(`         at ${e.t.toFixed(1)} s${e.frame ? ` (${e.frame})` : ""}: ${e.note}`);
  }
  if (report.recommendations.length) {
    lines.push("Recommendations:");
    report.recommendations.forEach((r, i) => lines.push(`  ${i + 1}. ${r}`));
  }
  lines.push("This review does not say the film is finished: run aideos gate for that.");
  if (report.outDir) lines.push(`Report: ${path.join(report.outDir, report.format === "reel" ? "review.reel.json" : "review.json")}`);
  return lines.join("\n");
}

// Reviews every rendered delivery of a slug, or the one format/file explicitly selected.
export async function reviewFormats(req: ReviewRequest): Promise<ReviewReport[]> {
  if (req.format || !/^[a-z0-9-]+$/.test(req.target)) return [await reviewVideo(req)];
  const selected = readFilm(req.target)?.production?.formats;
  const formats = [...(selected ?? (["long", "reel"] as const).filter((format) => findSlugVideo(req.target, format)))];
  if (!formats.includes("reel") && cinemaInputs(req.target, "reel").independent) formats.push("reel");
  if (!formats.length) return [await reviewVideo(req)];
  const reports: ReviewReport[] = [];
  for (const format of formats) reports.push(await reviewVideo({ ...req, format }));
  return reports;
}
