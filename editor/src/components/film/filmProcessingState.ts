/**
 * File Description: Pure state derivation for the Film page processing screen: decides whether to show the Film editor or the real processing / next-action screen, maps real film and team work state to honest steps without fake percentages, and gives every state one clear next action.
 * Inputs and outputs: active film, format, readiness, missing-line count, team wishes, maker status and rough-draft toggle -> FilmScreenState with real steps and actions.
 * Used by: editor/src/App.tsx, editor/src/components/film/FilmProcessingScreen.tsx, and backend/filmProcessingState.test.ts.
 */

import type { AgentAlternative, Job } from "../../../../backend/agentRun/connectionTypes";
import { JOB_LABEL, JOBS, type Work } from "../../../../backend/team/types";
import type { Film } from "../../../../src/dl/schema";
import type { Format } from "../../formats";
import type { Wish } from "../../state/useFilmTeam";

/** Sentence written by workStore when the Studio closed mid-work. */
const STUDIO_CLOSED_PREFIX = "The Studio was closed while this was not finished.";

const DISK_FULL_PATTERN = /\bENOSPC\b|no space left on device|disk(?: is)? full/i;

const ACTIVE_STATES: ReadonlySet<Work["state"]> = new Set(["waiting", "working", "needs_you"]);
const PRIORITY_STATES: ReadonlyArray<Work["state"]> = ["needs_you", "working", "waiting"];

type ProcessingStepId = "script" | "voice" | "pictures" | "flow" | "review";
type ProcessingStepState = "done" | "active" | "pending" | "failed" | "stopped" | "needs_you";

export interface ProcessingStep {
  id: ProcessingStepId;
  label: string;
  state: ProcessingStepState;
  detail: string;
  /** Only populated from a real running FilmCheck percentage; never invented. */
  percent?: number;
}

type FilmProcessingKind =
  | "working"
  | "ready"
  | "disk_full"
  | "failed"
  | "restarted"
  | "stopped"
  | "lines_missing"
  | "no_voice"
  | "no_maker"
  | "maker_blocked"
  | "ready_to_make";

interface ProcessingQuestion {
  work: Work;
  jobLabel: string;
  question: string;
  choices: string[];
}

interface ProcessingStuck {
  work: Work;
  jobLabel: string;
  reason: string;
  alternatives: AgentAlternative[];
}

interface ProcessingNeedsRoom {
  work: Work;
  reason: string;
}

export interface FilmProcessingView {
  kind: FilmProcessingKind;
  headline: string;
  detail: string;
  steps: ProcessingStep[];
  canWatchRoughDraft: boolean;
  /** True while the film is still in the maker connection check on load. */
  connecting?: boolean;
  /** Real start timestamp for the elapsed clock while working. */
  startedAt?: string;
  /** Real current job label and scene while working. */
  activeJobLabel?: string;
  activeSceneId?: string;
  /** Only set when a running FilmCheck reports a measured percent. */
  checkPercent?: number;
  /** Failed job names when a finished wish was incomplete. */
  incompleteJobs?: string;
  /** For ready state: true only when the final Check step passed. */
  checked?: boolean;
  /** For maker_blocked state: true when the refusal is about signing in, allowance, balance, or maker settings. */
  canManageMakers?: boolean;
  /** Error/fault text from whyNotShown or a failed run. */
  errorDetail?: string;
  /** Real question from a team job awaiting owner input. */
  asking?: ProcessingQuestion;
  /** Real maker hold with alternative makers the owner can pick. */
  stuck?: ProcessingStuck;
  /** Final check paused because this Mac needs more disk space. */
  needsRoom?: ProcessingNeedsRoom;
  /** Wish associated with this screen (open, ready, failed, or stopped). */
  wish: Wish | null;
  /** Number of script lines still missing the owner's voice. */
  linesToRecordCount: number;
  /** True when the other format (Wide or Tall) already has a voice. */
  otherFormatReady: boolean;
  format: Format;
  shortOnly: boolean;
}

interface RoughDraftBanner {
  status: string;
  working: boolean;
}

export type FilmScreenState =
  | { mode: "editor"; roughDraftBanner?: RoughDraftBanner }
  | { mode: "processing"; view: FilmProcessingView };

export interface FilmProcessingInput {
  film: Pick<Film, "id" | "title" | "scene" | "design" | "voiceover" | "shots" | "production">;
  reelFilm: Pick<Film, "id" | "title" | "scene" | "design" | "voiceover" | "shots" | "production"> | null;
  format: Format;
  shortOnly: boolean;
  formatReady: boolean;
  otherFormatReady: boolean;
  linesToRecordCount: number;
  openWish: Wish | null;
  latestWish: Wish | null;
  hasMaker: boolean;
  makerMissing: boolean;
  makerConnecting: boolean;
  /** Plain refusal sentence when the maker has no allowance, no balance, is signed out, or cannot work now. */
  makerTrouble?: string | null;
  /** Exact refusal sentence returned when starting the team automatically or manually failed. */
  teamRefused?: string | null;
  fault: string | null;
  watchingRoughDraft: boolean;
  readyDismissedForWishId: string | null;
  seenWorkingWishId: string | null;
}

/** True when a film only has the automatic simple scenes built from script (no design or pipeline build yet). */
export function isAutomaticSimpleFilm(film: Pick<Film, "scene" | "design">): boolean {
  return !film.scene && !film.design;
}

/** True when an error text indicates the local disk ran out of space. */
export function isDiskFullError(text: string | undefined | null): boolean {
  return Boolean(text && DISK_FULL_PATTERN.test(text));
}

/** True when work ended because the Studio process closed or restarted. */
export function isStudioRestarted(work: Pick<Work, "state" | "result">): boolean {
  return work.state === "stopped" && Boolean(work.result?.startsWith(STUDIO_CLOSED_PREFIX));
}

/** Short plain sentence shown in chat when the owner starts production from an accepted script (with or without voice). Team instructions go in backend/team/jobPrompt.ts, never here. */
export function makeFilmWishPrompt(format: Format, shortOnly: boolean, voiceOff = false): string {
  if (voiceOff) {
    if (shortOnly) return "Make my Short from my script.";
    if (format === "reel") return "Make the Short from my script.";
    return "Make the film from my script.";
  }
  if (shortOnly) return "Make my Short from my script and my voice.";
  if (format === "reel") return "Make the Short from my script and my voice.";
  return "Make the film from my script and my voice.";
}

// Picks the most informative work item for a given job role.
function newestForJob(works: Work[], job: Job): Work | undefined {
  const matching = works.filter((w) => w.job === job);
  if (matching.length === 0) return undefined;
  for (const state of PRIORITY_STATES) {
    const found = matching.find((w) => w.state === state);
    if (found) return found;
  }
  return matching[matching.length - 1];
}

// First non-empty line of a failure or status note.
function firstLine(text: string | undefined): string {
  if (!text) return "";
  return text.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
}

// Names of jobs in a wish that failed and were not replaced by a later passing run.
function failedJobNames(wish: Wish | null): string {
  if (!wish) return "";
  const left = wish.jobs.filter(
    ({ state, job, endedAt }) =>
      state === "failed" &&
      !wish.jobs.some((other) => other.job === job && other.state === "done" && (other.startedAt ?? "") >= (endedAt ?? "")),
  );
  return JOBS.filter((job) => left.some((w) => w.job === job))
    .map((job) => JOB_LABEL[job])
    .join(" and ");
}

// Maps a real job's Work record into a ProcessingStep state and plain-word detail.
function mapJobStep(
  id: "pictures" | "flow" | "review",
  label: string,
  work: Work | undefined,
  filmHasDesign: boolean,
  wishDone: boolean,
): ProcessingStep {
  if (!work) {
    if (filmHasDesign && id !== "review") return { id, label, state: "done", detail: "Done" };
    if (id === "review" && wishDone) return { id, label, state: "pending", detail: "Not checked yet" };
    return { id, label, state: "pending", detail: wishDone ? "Not run" : "Left" };
  }
  if (work.state === "working") {
    const percent = work.check?.state === "running" && typeof work.check.percent === "number" ? work.check.percent : undefined;
    return {
      id,
      label,
      state: "active",
      detail: work.now ?? "Working",
      ...(percent !== undefined ? { percent } : {}),
    };
  }
  if (work.state === "needs_you") {
    return { id, label, state: "needs_you", detail: "Needs your answer" };
  }
  if (work.state === "waiting") {
    if (work.needsRoom) return { id, label, state: "needs_you", detail: "Waiting for disk space" };
    if (work.alternatives) return { id, label, state: "needs_you", detail: work.now ?? "Waiting for maker" };
    return { id, label, state: "pending", detail: work.now ?? "Starts soon" };
  }
  if (work.state === "done") {
    if (id === "review" && work.check && !work.check.passed) {
      return {
        id,
        label,
        state: "needs_you",
        detail: work.check.faults.length ? `${work.check.faults.length} found` : "Needs a look",
      };
    }
    return { id, label, state: "done", detail: id === "review" ? "Checked" : "Done" };
  }
  if (work.state === "failed") {
    return { id, label, state: "failed", detail: firstLine(work.result) || "Did not finish" };
  }
  return { id, label, state: "stopped", detail: isStudioRestarted(work) ? "Studio restarted" : "Stopped" };
}

/** Builds the ordered, honest step list from the real film state and team work items. */
export function buildProcessingSteps(input: {
  activeFilm: Pick<Film, "scene" | "design" | "shots" | "production">;
  formatReady: boolean;
  linesToRecordCount: number;
  wish: Wish | null;
}): ProcessingStep[] {
  const { activeFilm, formatReady, linesToRecordCount, wish } = input;
  const jobs = wish ? wish.jobs : [];
  const wishDone = Boolean(wish && (wish.lead.state === "done" || wish.lead.readyToExport === true));
  const filmHasDesign = !isAutomaticSimpleFilm(activeFilm);

  const scriptWork = newestForJob(jobs, "script");
  let scriptStep: ProcessingStep;
  if (scriptWork) {
    scriptStep = {
      id: "script",
      label: "Script",
      state:
        scriptWork.state === "working"
          ? "active"
          : scriptWork.state === "done"
            ? "done"
            : scriptWork.state === "failed"
              ? "failed"
              : scriptWork.state === "stopped"
                ? "stopped"
                : scriptWork.state === "needs_you"
                  ? "needs_you"
                  : "pending",
      detail:
        scriptWork.state === "working"
          ? scriptWork.now ?? "Writing the script"
          : scriptWork.state === "done"
            ? "Approved"
            : scriptWork.state === "failed"
              ? firstLine(scriptWork.result) || "Did not finish"
              : scriptWork.state === "stopped"
                ? "Stopped"
                : "Up next",
    };
  } else {
    const hasScriptText = formatReady || activeFilm.shots.some((s) => Boolean(s.scriptText?.trim()));
    scriptStep = {
      id: "script",
      label: "Script",
      state: hasScriptText ? "done" : "pending",
      detail: hasScriptText ? "Approved" : "Write your script",
    };
  }

  let voiceStep: ProcessingStep;
  if (activeFilm.production?.voice === "off") {
    voiceStep = { id: "voice", label: "Voice", state: "done", detail: "No voice" };
  } else if (linesToRecordCount > 0) {
    voiceStep = {
      id: "voice",
      label: "Voice",
      state: "needs_you",
      detail: linesToRecordCount === 1 ? "1 line left to record" : `${linesToRecordCount} lines left to record`,
    };
  } else if (formatReady) {
    voiceStep = { id: "voice", label: "Voice", state: "done", detail: "Timed" };
  } else {
    voiceStep = { id: "voice", label: "Voice", state: "pending", detail: "Needs recording" };
  }

  if (wish?.lead.solo && jobs.length === 0) {
    const solo = wish.lead;
    const nowText = (solo.now ?? "").toLowerCase();
    const soloPercent = solo.check?.state === "running" && typeof solo.check.percent === "number" ? solo.check.percent : undefined;
    const checkingNow = solo.check?.state === "running" || /check|stills/.test(nowText);
    const movingNow = !checkingNow && /timeline|move|flow/.test(nowText);
    const soloChecked = solo.check?.state === "done" && solo.check.passed === true;

    let picturesStep: ProcessingStep;
    let flowStep: ProcessingStep;
    let reviewStep: ProcessingStep;

    if (wishDone) {
      picturesStep = filmHasDesign
        ? { id: "pictures", label: "Pictures", state: "done", detail: "Done" }
        : { id: "pictures", label: "Pictures", state: "pending", detail: "Not run" };
      flowStep = filmHasDesign
        ? { id: "flow", label: "Movement", state: "done", detail: "Done" }
        : { id: "flow", label: "Movement", state: "pending", detail: "Not run" };
      reviewStep = solo.check?.state === "done" && !solo.check.passed
        ? { id: "review", label: "Check", state: "needs_you", detail: solo.check.faults.length ? `${solo.check.faults.length} found` : "Needs a look" }
        : soloChecked
          ? { id: "review", label: "Check", state: "done", detail: "Checked" }
          : { id: "review", label: "Check", state: "pending", detail: "Not checked yet" };
    } else if (solo.state === "working") {
      picturesStep = checkingNow || movingNow
        ? { id: "pictures", label: "Pictures", state: "done", detail: "Done" }
        : { id: "pictures", label: "Pictures", state: "active", detail: solo.now ?? "Drawing" };
      flowStep = checkingNow
        ? { id: "flow", label: "Movement", state: "done", detail: "Done" }
        : movingNow
          ? { id: "flow", label: "Movement", state: "active", detail: solo.now ?? "Editing" }
          : { id: "flow", label: "Movement", state: "pending", detail: "Left" };
      reviewStep = checkingNow
        ? { id: "review", label: "Check", state: "active", detail: solo.now ?? "Checking", ...(soloPercent !== undefined ? { percent: soloPercent } : {}) }
        : { id: "review", label: "Check", state: "pending", detail: "Left" };
    } else {
      picturesStep = mapJobStep("pictures", "Pictures", solo, filmHasDesign, wishDone);
      flowStep = mapJobStep("flow", "Movement", undefined, filmHasDesign, wishDone);
      reviewStep = mapJobStep("review", "Check", undefined, filmHasDesign, wishDone);
    }

    return [scriptStep, voiceStep, picturesStep, flowStep, reviewStep];
  }

  const picturesStep = mapJobStep("pictures", "Pictures", newestForJob(jobs, "pictures"), filmHasDesign, wishDone);
  const flowStep = mapJobStep("flow", "Movement", newestForJob(jobs, "flow"), filmHasDesign, wishDone);
  const reviewStep = mapJobStep("review", "Check", newestForJob(jobs, "review"), filmHasDesign, wishDone);

  return [scriptStep, voiceStep, picturesStep, flowStep, reviewStep];
}

// Describes what the team is currently doing for the headline and rough-draft banner.
function describeRunningActivity(wish: Wish): {
  headline: string;
  detail: string;
  activeJobLabel: string;
  activeSceneId?: string;
  checkPercent?: number;
  asking?: ProcessingQuestion;
  stuck?: ProcessingStuck;
  needsRoom?: ProcessingNeedsRoom;
} {
  const all = [wish.lead, ...wish.jobs];
  const roomWork = all.find((w) => w.state === "waiting" && w.needsRoom);
  const stuckWork = all.find((w) => w.state === "waiting" && w.alternatives && !w.needsRoom);
  const askingWork = all.find((w) => w.state === "needs_you" && !w.readyToExport && !w.script);
  const activeWork = [...wish.jobs, wish.lead].find((w) => w.state === "working");
  const checkPercent =
    activeWork?.check?.state === "running" && typeof activeWork.check.percent === "number"
      ? activeWork.check.percent
      : undefined;

  const needsRoom = roomWork
    ? {
        work: roomWork,
        reason: roomWork.now ?? "Free some space on this Mac to run the final check; your film is safe.",
      }
    : undefined;

  const stuck = stuckWork
    ? {
        work: stuckWork,
        jobLabel: stuckWork.solo ? "All jobs" : JOB_LABEL[stuckWork.job],
        reason: stuckWork.now ?? (stuckWork.solo ? "Waiting for its maker." : `${JOB_LABEL[stuckWork.job]} is waiting for its maker.`),
        alternatives: stuckWork.alternatives ?? [],
      }
    : undefined;

  const asking = askingWork
    ? {
        work: askingWork,
        jobLabel: askingWork.solo ? "All jobs" : JOB_LABEL[askingWork.job],
        question: askingWork.question ?? (askingWork.solo ? "Waiting for your answer before going on." : "Your team has a question before going on."),
        choices: askingWork.choices ?? [],
      }
    : undefined;

  if (asking) {
    return {
      headline: asking.work.storyboard
        ? "Your storyboard is ready"
        : asking.work.solo
          ? "Your turn"
          : `${asking.jobLabel} needs your answer`,
      detail: asking.work.storyboard
        ? "Open the Storyboard tab to review the pictures before filming."
        : asking.choices.length > 0
          ? "Choose an answer below, or write your own."
          : "Write your answer below.",
      activeJobLabel: asking.jobLabel,
      asking,
      stuck,
      needsRoom,
    };
  }
  if (needsRoom) {
    return {
      headline: "Not enough disk space",
      detail: needsRoom.reason,
      activeJobLabel: needsRoom.work.solo ? "All jobs" : JOB_LABEL[needsRoom.work.job],
      needsRoom,
    };
  }
  if (stuck) {
    return {
      headline: stuck.work.solo ? "Waiting to continue" : `${stuck.jobLabel} is waiting`,
      detail: "Pick another maker below, or manage your makers.",
      activeJobLabel: stuck.jobLabel,
      stuck,
    };
  }
  if (activeWork) {
    const jobLabel = activeWork.solo ? "All jobs" : JOB_LABEL[activeWork.job];
    const now = activeWork.now ?? (activeWork.solo ? "Making your film" : activeWork.job === "orchestrator" ? "Planning your film" : `Working on ${jobLabel.toLowerCase()}`);
    return {
      headline: now,
      detail: activeWork.solo
        ? activeWork.sceneId ? `Scene ${activeWork.sceneId}` : "Working on your film."
        : activeWork.sceneId ? `${jobLabel}, scene ${activeWork.sceneId}` : `${jobLabel} is at work.`,
      activeJobLabel: jobLabel,
      activeSceneId: activeWork.sceneId,
      checkPercent,
    };
  }
  const leadNow = wish.lead.now ?? (wish.lead.solo ? "Starting" : "Starting your team");
  return {
    headline: leadNow,
    detail: wish.lead.solo ? "Getting ready to build the scenes." : "Your team is getting ready to build the scenes.",
    activeJobLabel: wish.lead.solo ? "All jobs" : JOB_LABEL[wish.lead.job],
  };
}

/** Decides what the Film page shows right now: the real Processing Screen or the Film editor. */
export function deriveFilmScreen(input: FilmProcessingInput): FilmScreenState {
  const {
    film,
    reelFilm,
    format,
    shortOnly,
    formatReady,
    otherFormatReady,
    linesToRecordCount,
    openWish,
    latestWish,
    makerMissing,
    makerConnecting,
    makerTrouble,
    teamRefused,
    fault,
    watchingRoughDraft,
    readyDismissedForWishId,
    seenWorkingWishId,
  } = input;
  const activeFilm = format === "reel" && reelFilm ? reelFilm : film;
  const simpleFilm = isAutomaticSimpleFilm(activeFilm);
  const relevantWish = openWish ?? latestWish;

  const base = {
    linesToRecordCount,
    otherFormatReady,
    format,
    shortOnly,
  };

  // 1. Finished production wish waiting for Watch / Export ("Your film is ready").
  const readyWish =
    openWish && openWish.lead.state === "needs_you" && openWish.lead.readyToExport === true
      ? openWish
      : latestWish &&
          latestWish.lead.state === "done" &&
          latestWish.lead.readyToExport === true &&
          seenWorkingWishId === latestWish.lead.id
        ? latestWish
        : null;
  if (readyWish && readyDismissedForWishId !== readyWish.lead.id && formatReady) {
    const incomplete = failedJobNames(readyWish);
    const reviewWork = readyWish.lead.solo ? readyWish.lead : newestForJob(readyWish.jobs, "review");
    const reviewPassed = Boolean(
      reviewWork &&
      (readyWish.lead.solo
        ? (reviewWork.check?.state === "done" && reviewWork.check.passed === true)
        : reviewWork.state === "done" && reviewWork.check?.passed !== false),
    );
    const steps = buildProcessingSteps({ activeFilm, formatReady, linesToRecordCount, wish: readyWish });
    const unbuiltSteps = steps.filter((s) => (s.id === "pictures" || s.id === "flow") && s.state !== "done");
    const unbuiltNames = unbuiltSteps.map((s) => s.label).join(" and ");
    const checked = !incomplete && unbuiltSteps.length === 0 && reviewPassed;
    const headline = incomplete
      ? "Part of your film did not finish"
      : unbuiltSteps.length === 2
        ? "Your film is not built yet"
        : unbuiltSteps.length === 1
          ? "Part of your film is not built yet"
          : checked
            ? "Your film is ready"
            : "Your film is built, not checked yet";
    const detail = incomplete
      ? `${incomplete} did not finish. You can watch what is ready, continue making it, or export.`
      : unbuiltSteps.length > 0
        ? `${unbuiltNames} ${unbuiltSteps.length === 1 ? "has" : "have"} not run yet. Continue making your film, or watch the rough draft.`
        : checked
          ? "Checked and ready. Watch your film or export it when you are happy with it."
          : "The scenes are built, but the final check has not passed yet. Run the check, watch your film, or export.";
    return {
      mode: "processing",
      view: {
        ...base,
        kind: "ready",
        headline,
        detail,
        steps,
        canWatchRoughDraft: false,
        checked,
        incompleteJobs: incomplete || undefined,
        wish: readyWish,
      },
    };
  }

  // 2. Active team work on an undesigned or unvoiced film -> real Processing Screen (or rough draft with return banner).
  const openIsWorking = Boolean(
    openWish &&
      ACTIVE_STATES.has(openWish.lead.state) &&
      !openWish.lead.readyToExport &&
      !openWish.lead.script,
  );
  if (openIsWorking && openWish && (simpleFilm || !formatReady)) {
    const activity = describeRunningActivity(openWish);
    if (watchingRoughDraft && formatReady) {
      return {
        mode: "editor",
        roughDraftBanner: {
          status: `Rough draft - ${activity.headline}`,
          working: true,
        },
      };
    }
    const steps = buildProcessingSteps({ activeFilm, formatReady, linesToRecordCount, wish: openWish });
    return {
      mode: "processing",
      view: {
        ...base,
        kind: "working",
        headline: activity.headline,
        detail: activity.detail,
        steps,
        canWatchRoughDraft: formatReady,
        startedAt: openWish.lead.startedAt,
        activeJobLabel: activity.activeJobLabel,
        activeSceneId: activity.activeSceneId,
        checkPercent: activity.checkPercent,
        asking: activity.asking,
        stuck: activity.stuck,
        needsRoom: activity.needsRoom,
        wish: openWish,
      },
    };
  }

  // 3. Missing lines to record in the owner's voice.
  if (linesToRecordCount > 0) {
    if (watchingRoughDraft && formatReady) {
      return {
        mode: "editor",
        roughDraftBanner: {
          status: linesToRecordCount === 1 ? "Rough draft - 1 line still needs your voice" : `Rough draft - ${linesToRecordCount} lines still need your voice`,
          working: false,
        },
      };
    }
    const steps = buildProcessingSteps({ activeFilm, formatReady, linesToRecordCount, wish: relevantWish });
    return {
      mode: "processing",
      view: {
        ...base,
        kind: "lines_missing",
        headline: linesToRecordCount === 1 ? "One line still needs your voice" : `${linesToRecordCount} lines still need your voice`,
        detail: "Record the missing lines on the Script page so the team can finish your film.",
        steps,
        canWatchRoughDraft: formatReady,
        wish: relevantWish,
      },
    };
  }

  // 4. No voice yet for this shape.
  if (!formatReady) {
    const steps = buildProcessingSteps({ activeFilm, formatReady, linesToRecordCount, wish: relevantWish });
    const headline = otherFormatReady
      ? format === "long"
        ? "The wide film has no voice yet"
        : "The Short has no voice yet"
      : "Record your voice to start the film";
    const detail = otherFormatReady
      ? format === "long"
        ? "Your Short is ready in Tall view. Record the full film on the Script page to make and export the wide film."
        : "Your full film is ready in Wide view. Record the Short on the Script page to make and export it."
      : "Your voice sets the timing of every scene. Record or add a voice on the Script page first.";
    return {
      mode: "processing",
      view: {
        ...base,
        kind: "no_voice",
        headline,
        detail,
        steps,
        canWatchRoughDraft: false,
        errorDetail: fault ? `With a voice this film still cannot be shown. ${fault}` : undefined,
        wish: relevantWish,
      },
    };
  }

  // 5. Already designed or pipeline-built film, or the owner clicked Watch on a finished wish -> straight to the Film editor.
  if (!simpleFilm || (latestWish?.lead.readyToExport === true && readyDismissedForWishId === latestWish.lead.id)) {
    return { mode: "editor" };
  }

  // 6. Automatic simple film (not yet designed, no active work) -> never presented as the finished result.
  const steps = buildProcessingSteps({ activeFilm, formatReady, linesToRecordCount, wish: latestWish });

  if (latestWish?.lead.state === "failed") {
    const diskFull = isDiskFullError(latestWish.lead.result);
    if (watchingRoughDraft) {
      return {
        mode: "editor",
        roughDraftBanner: {
          status: diskFull ? "Rough draft - disk full" : "Rough draft - team work failed",
          working: false,
        },
      };
    }
    return {
      mode: "processing",
      view: {
        ...base,
        kind: diskFull ? "disk_full" : "failed",
        headline: diskFull ? "Your disk is full" : "Could not finish the film",
        detail: diskFull
          ? "Free up disk space on this computer, then try again. Your work is saved."
          : "Your work is saved. Try again to finish designing the film.",
        errorDetail: diskFull ? undefined : firstLine(latestWish.lead.result) || "Your team stopped with an error.",
        steps,
        canWatchRoughDraft: true,
        wish: latestWish,
      },
    };
  }

  if (latestWish?.lead.state === "stopped") {
    const restarted = isStudioRestarted(latestWish.lead);
    if (watchingRoughDraft) {
      return {
        mode: "editor",
        roughDraftBanner: {
          status: restarted ? "Rough draft - Studio restarted" : "Rough draft - team stopped",
          working: false,
        },
      };
    }
    return {
      mode: "processing",
      view: {
        ...base,
        kind: restarted ? "restarted" : "stopped",
        headline: restarted ? "Studio restarted while your team was working" : "Stopped making the film",
        detail: restarted
          ? "Everything finished before the restart is saved. Continue to finish your film."
          : "Everything finished so far is saved. Continue whenever you are ready.",
        steps,
        canWatchRoughDraft: true,
        wish: latestWish,
      },
    };
  }

  if (makerMissing) {
    if (watchingRoughDraft) {
      return {
        mode: "editor",
        roughDraftBanner: {
          status: "Rough draft - no maker connected",
          working: false,
        },
      };
    }
    return {
      mode: "processing",
      view: {
        ...base,
        kind: "no_maker",
        headline: "Connect a maker to finish your film",
        detail:
          teamRefused ||
          "Your work is saved. Sign in to a maker so your team can design the scenes and movement.",
        steps,
        canWatchRoughDraft: true,
        wish: latestWish,
      },
    };
  }

  const blockReason = teamRefused || makerTrouble || null;
  if (blockReason) {
    const canManageMakers =
      Boolean(makerTrouble) ||
      /\b(?:sign(?:ed)?\s*(?:in|out)|connect|allowance|limit|credit|balance|money|billing|fund|quota|maker|account|key|token|ticked|enabled|not\s+found|install|claude|chatgpt|codex|antigravity|opencode)\b/i.test(
        blockReason,
      );
    if (watchingRoughDraft) {
      return {
        mode: "editor",
        roughDraftBanner: {
          status: "Rough draft - team cannot start yet",
          working: false,
        },
      };
    }
    return {
      mode: "processing",
      view: {
        ...base,
        kind: "maker_blocked",
        headline: "Your team cannot start yet",
        detail: blockReason,
        steps,
        canWatchRoughDraft: true,
        canManageMakers,
        wish: latestWish,
      },
    };
  }

  if (watchingRoughDraft) {
    return {
      mode: "editor",
      roughDraftBanner: {
        status: "Rough draft - not designed yet",
        working: false,
      },
    };
  }

  return {
    mode: "processing",
    view: {
      ...base,
      kind: "ready_to_make",
      headline: makerConnecting ? "Checking your makers" : "Ready to make your film",
      detail: makerConnecting
        ? "Your script is saved. Waiting for your makers to connect."
        : "Your script is saved. Start your team to design the scenes, movement, and final check.",
      steps,
      canWatchRoughDraft: true,
      connecting: makerConnecting,
      wish: latestWish,
    },
  };
}
