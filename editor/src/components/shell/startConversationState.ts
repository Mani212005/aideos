/**
 * File Description: Pure state, step ordering, natural-language answer parsing, and submission mapping for the conversational start page. Keeps the Short 3-minute rule, pasted script detection, channel-set look skipping, dual-format side-by-side steps, and storyboard-or-auto choice in one browser-safe module.
 * Inputs and outputs: user text, button/wheel picks, and available channels -> next step, updated state, order summary lines, and VisionAnswers + storyboardMode + worker wish.
 * Used by: editor/src/components/shell/StartConversation.tsx, backend/startConversation.test.ts.
 */

import { NO_CHANNEL, YOU_DECIDE, type VisionAnswers, type VoiceAnswer } from "../../../../src/vision";

export type StartShape = "tall" | "wide";
export type StartVoice = "own" | "clone" | "studio" | "none";
export type StartLook = "cine" | "paper" | "clean" | "dark";
export type StartMode = "show" | "auto";

export type StartStep =
  | "shape"
  | "time"
  | "time_tall"
  | "time_wide"
  | "voice"
  | "voice_tall"
  | "voice_wide"
  | "channel"
  | "look"
  | "guess"
  | "mode";

export interface StartChannel {
  slug: string;
  displayName: string;
  description?: string;
  look?: "cinematic-3d" | null;
  darkroomPreset?: string;
  colours?: { primary?: string; accent?: string; ink?: string; paper?: string } | null;
  sampleFilmIds?: string[];
}

interface StartGuess {
  who: string;
  feel: string;
  music: string;
}

export interface StartAnswers {
  shape?: "ok";
  time_tall?: number;
  time_wide?: number;
  voice_tall?: StartVoice;
  voice_wide?: StartVoice;
  channel?: string;
  look?: StartLook;
  guess?: "ok";
  mode?: StartMode;
}

interface StartSnapshot {
  formats: StartShape[];
  answers: StartAnswers;
  guess: StartGuess;
  pendingVoice?: StartVoice;
}

export interface StartState {
  text: string;
  script: boolean;
  formats: StartShape[];
  answers: StartAnswers;
  pendingVoice?: StartVoice;
  guess: StartGuess;
  note: string;
  wheel: Partial<Record<StartShape, number>>;
  history: StartSnapshot[];
}

export interface StartSubmission {
  vision: VisionAnswers;
  storyboardMode: StartMode;
  isPastedScript: boolean;
  scriptAccepted: boolean;
  teamWish: string;
}

/** Maximum duration of a tall Short in seconds (3 minutes). */
export const SHORT_MAX_SEC = 180;
/** Minimum duration of any film in seconds. */
export const MIN_LENGTH_SEC = 5;
/** Plain-word rule shown when a user asks for a Short longer than 3 minutes. */
export const SHORT_RULE_NOTE = "A Short can only be 3 minutes, that is the rule. So I take 3:00.";
/** Plain-word message shown when free text does not match a known answer. */
export const NOT_SURE_NOTE = "I am not sure I got that. Try one of these.";

export const SHAPE_NAMES: Record<StartShape, string> = {
  tall: "Short",
  wide: "Wide film",
};

const SHAPE_SAY: Record<StartShape, string> = {
  tall: "your Short",
  wide: "your wide film",
};

export const DEFAULT_WHEEL_SEC: Record<StartShape, number> = {
  tall: 45,
  wide: 300,
};

export interface LookOption {
  id: StartLook;
  label: string;
  subtitle: string;
}

export const LOOK_OPTIONS: readonly LookOption[] = [
  { id: "cine", label: "Cinematic 3D", subtitle: "Real light and depth" },
  { id: "paper", label: "Warm 2.5D", subtitle: "Friendly drawn scenes" },
  { id: "clean", label: "Clean diagrams", subtitle: "Simple and very clear" },
  { id: "dark", label: "Dark glass", subtitle: "Quiet, technical" },
];

export interface VoiceOption {
  id: StartVoice;
  label: string;
  subtitle: string;
  pairSubtitle: string;
}

export const VOICE_OPTIONS: readonly VoiceOption[] = [
  { id: "own", label: "I record it", subtitle: "Later, on the recording page", pairSubtitle: "Recorded later" },
  { id: "clone", label: "My cloned voice", subtitle: "Sounds like you", pairSubtitle: "Sounds like you" },
  { id: "studio", label: "A Studio voice", subtitle: "Ready at once", pairSubtitle: "Ready at once" },
  { id: "none", label: "No voice", subtitle: "Music and words", pairSubtitle: "Music and words" },
];

const VOICE_TO_VISION: Record<StartVoice, VoiceAnswer> = {
  own: "own-recording",
  clone: "cloned-voice",
  studio: "other-voice",
  none: "no-voice",
};

/** Formats seconds as m:ss (for example 45 -> "0:45", 300 -> "5:00"). */
export function formatMmSs(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

// True when the opening text looks like a pasted finished script rather than a short request.
function isPastedScriptText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const words = trimmed.split(/\s+/).length;
  const lower = trimmed.toLowerCase();
  return words > 45 && !/^(hey|hi|make|create|i want|write|please)\b/.test(lower);
}

/** Creates a blank conversation state ready for the user's opening text. */
export function freshStartState(): StartState {
  return {
    text: "",
    script: false,
    formats: [],
    answers: {},
    guess: {
      who: "Curious viewers, no background needed",
      feel: "Clear understanding, then follow",
      music: "Calm, a little wonder",
    },
    note: "",
    wheel: {},
    history: [],
  };
}

// Returns a snapshot of the answer state for Back navigation.
function snapshotState(state: StartState): StartSnapshot {
  return {
    formats: [...state.formats],
    answers: { ...state.answers },
    guess: { ...state.guess },
    pendingVoice: state.pendingVoice,
  };
}

/** Pushes the current state onto history before a user change. */
export function pushHistory(state: StartState): StartState {
  return {
    ...state,
    history: [...state.history, snapshotState(state)],
  };
}

/** Restores the most recent history snapshot, or returns null when at the first question. */
export function popHistory(state: StartState): StartState | null {
  if (state.history.length === 0) return null;
  const prev = state.history[state.history.length - 1];
  return {
    ...state,
    formats: [...prev.formats],
    answers: { ...prev.answers },
    guess: { ...prev.guess },
    pendingVoice: prev.pendingVoice,
    note: "",
    history: state.history.slice(0, -1),
  };
}

/** Returns the look fixed by the chosen channel, or null when the channel lets each film choose. */
export function channelFixedLook(channelSlug: string | undefined, channels: readonly StartChannel[]): StartLook | null {
  if (!channelSlug || channelSlug === NO_CHANNEL) return null;
  const channel = channels.find((c) => c.slug === channelSlug);
  if (!channel) return null;
  if (channel.look === "cinematic-3d") return "cine";
  return null;
}

/** Suggests a preview look for a channel card or backdrop when the user hovers or picks it. */
export function channelPreviewLook(channel: StartChannel): StartLook {
  if (channel.look === "cinematic-3d") return "cine";
  if (channel.darkroomPreset === "noir-grain" || channel.darkroomPreset === "chalk-board") return "dark";
  if (channel.darkroomPreset === "watercolor-paper" || channel.darkroomPreset === "35mm-warm") return "paper";
  return "clean";
}

/** Applies any channel-fixed look onto the answers object. */
export function applyChannelLook(answers: StartAnswers, channels: readonly StartChannel[]): StartAnswers {
  const fixed = channelFixedLook(answers.channel, channels);
  return fixed ? { ...answers, look: fixed } : answers;
}

/** Returns the ordered steps for the current state. */
export function stepsFor(state: StartState, channels: readonly StartChannel[]): StartStep[] {
  const timeSteps: StartStep[] = state.script
    ? []
    : state.formats.length > 1
      ? ["time"]
      : state.formats.map((f) => (f === "tall" ? "time_tall" : "time_wide"));
  const voiceSteps: StartStep[] = state.formats.length > 1
    ? ["voice"]
    : state.formats.map((f) => (f === "tall" ? "voice_tall" : "voice_wide"));
  const lookSteps: StartStep[] = channelFixedLook(state.answers.channel, channels) ? [] : ["look"];
  return ["shape", ...timeSteps, ...voiceSteps, "channel", ...lookSteps, "guess", "mode"];
}

/** True when a step has its answer filled in. */
export function isStepAnswered(state: StartState, step: StartStep): boolean {
  if (step === "time") {
    return state.formats.length > 0 && state.formats.every((f) => typeof state.answers[f === "tall" ? "time_tall" : "time_wide"] === "number");
  }
  if (step === "voice") {
    return state.formats.length > 0 && state.formats.every((f) => Boolean(state.answers[f === "tall" ? "voice_tall" : "voice_wide"]));
  }
  return Boolean(state.answers[step]);
}

/** Returns the next unanswered step, or null when ready for the order card. */
export function nextStep(state: StartState, channels: readonly StartChannel[]): StartStep | null {
  return stepsFor(state, channels).find((step) => !isStepAnswered(state, step)) ?? null;
}

/** Splits a step name into its base kind and optional shape suffix. */
export function splitStep(step: StartStep): { base: string; shape?: StartShape } {
  const [base, raw] = step.split("_");
  return { base, shape: raw === "tall" || raw === "wide" ? raw : undefined };
}

/** True when any selected shape uses the owner's own recorded voice. */
export function usesOwnVoice(state: StartState): boolean {
  return state.formats.some((f) => state.answers[f === "tall" ? "voice_tall" : "voice_wide"] === "own");
}

/** The heading shown for a step (or the order card when step is null). */
export function questionHeading(step: StartStep | null, state: StartState): string {
  if (!step) return `Ready. Shall I make ${state.formats.length > 1 ? "them" : "it"}?`;
  const { base, shape } = splitStep(step);
  switch (base) {
    case "shape":
      return "Tall, wide, or both?";
    case "time":
      return shape ? `How long should ${SHAPE_SAY[shape]} be?` : "How long should they be?";
    case "voice":
      return shape ? "Who tells the story?" : "Who tells each film?";
    case "channel":
      return "Which channel is it for?";
    case "look":
      return "Which of these feels right?";
    case "guess":
      return "I filled in the rest. Is that right?";
    case "mode":
      return "See the storyboard first, or go auto?";
    default:
      return "Ready. Shall I make it?";
  }
}

// Parses every length mentioned in a sentence into seconds.
function parseLengthsSec(lower: string, many: boolean): number[] {
  const re = /(\d+):(\d\d)|(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)\b(?:\s*(and)?\s*(\d+)\s*(?:seconds?|secs?|s)\b)?|(\d+(?:\.\d+)?)\s*(seconds?\b|secs?\b|s\b)?/g;
  const out: number[] = [];
  for (const match of lower.matchAll(re)) {
    if (match[1] && match[2]) {
      out.push(Math.round(Number(match[1]) * 60 + Number(match[2])));
    } else if (match[3]) {
      const mins = Number(match[3]);
      if (match[4] && many && match[5]) {
        out.push(Math.round(mins * 60), Math.round(Number(match[5])));
      } else {
        out.push(Math.round(mins * 60 + (match[5] ? Number(match[5]) : 0)));
      }
    } else if (match[6]) {
      const val = Number(match[6]);
      if (match[7] || val > 20) out.push(Math.round(val));
      else out.push(Math.round(val * 60));
    }
  }
  return out.filter((n) => Number.isFinite(n) && n > 0);
}

// Escapes a string for literal RegExp matching.
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Matches a real channel by display name or slug, or "no channel".
function matchChannelInText(lower: string, channels: readonly StartChannel[]): string {
  if (/\bno channel\b|\bnone\b/.test(lower)) return NO_CHANNEL;
  for (const ch of channels) {
    const slugPattern = new RegExp(`\\b${escapeRegex(ch.slug.toLowerCase()).replace(/-/g, "[-\\s]?")}\\b`);
    const namePattern = new RegExp(`\\b${escapeRegex(ch.displayName.toLowerCase()).replace(/\s+/g, "\\s*")}\\b`);
    if (namePattern.test(lower) || slugPattern.test(lower)) return ch.slug;
  }
  return "";
}

/**
 * Reads user text (initial idea/script or follow-up message in the conversation bar) and extracts every answer it contains.
 * Returns the updated state and whether any answer changed.
 */
export function parseStartInput(
  rawText: string,
  prev: StartState,
  currentStep: StartStep | null | undefined,
  channels: readonly StartChannel[],
): { state: StartState; matched: boolean } {
  const text = rawText.trim();
  const lower = text.toLowerCase();
  const formats: StartShape[] = [...prev.formats];
  const answers: StartAnswers = { ...prev.answers };
  const guess: StartGuess = { ...prev.guess };
  let script = prev.script;
  let pendingVoice = prev.pendingVoice;
  let note = "";

  const before = JSON.stringify([formats, answers, guess]);
  const opening = !prev.text;
  const detectedScript = opening && isPastedScriptText(text);

  if (detectedScript) {
    script = true;
  } else {
    const stepPart = currentStep ? splitStep(currentStep) : null;
    const fk = stepPart?.shape;
    const wantsTall = /\b(tall|shorts?|reels?|vertical|phones?|both)\b/.test(lower);
    const wantsWide = /\b(wide|youtube|long|both)\b/.test(lower);

    if ((wantsTall || wantsWide) && (!currentStep || currentStep === "shape")) {
      formats.length = 0;
      if (wantsTall) formats.push("tall");
      if (wantsWide) formats.push("wide");
      answers.shape = "ok";
    }

    const activeFormats: StartShape[] = formats;
    const hasTimeHint = /\d+\s*(sec|min)|\d+:\d\d/.test(lower);
    if (currentStep?.startsWith("time") || (!currentStep && activeFormats.length > 0 && hasTimeHint)) {
      const targetFormats: StartShape[] = fk ? [fk] : activeFormats;
      const parsed = parseLengthsSec(lower, targetFormats.length > 1);
      const tPos = lower.search(/short|tall|reel/);
      const wPos = lower.search(/wide|long|youtube/);

      const assignTime = (shape: StartShape, sec: number | undefined) => {
        if (!sec) return;
        let clamped = sec;
        if (shape === "tall" && clamped > SHORT_MAX_SEC) {
          clamped = SHORT_MAX_SEC;
          note = SHORT_RULE_NOTE;
        }
        answers[shape === "tall" ? "time_tall" : "time_wide"] = Math.max(MIN_LENGTH_SEC, clamped);
      };

      if (targetFormats.length === 1) {
        assignTime(targetFormats[0], parsed[parsed.length - 1]);
      } else if (parsed.length > 1) {
        const order: StartShape[] = tPos > -1 && wPos > -1 && wPos < tPos ? ["wide", "tall"] : ["tall", "wide"];
        order.forEach((shape, i) => assignTime(shape, parsed[i]));
      } else if (parsed.length === 1) {
        if (currentStep && (tPos > -1) !== (wPos > -1)) {
          assignTime(tPos > -1 ? "tall" : "wide", parsed[0]);
        } else {
          targetFormats.forEach((shape) => assignTime(shape, parsed[0]));
        }
      }
    }

    for (const clause of lower.split(/,|;|\.|\band\b|\bbut\b/)) {
      const voice: StartVoice | "" = /clone/.test(clause)
        ? "clone"
        : /no voice|silent/.test(clause)
          ? "none"
          : /studio voice|other voice|computer voice/.test(clause)
            ? "studio"
            : /record|myself|my (own )?voice|\bme\b/.test(clause)
              ? "own"
              : "";
      if (!voice) continue;
      const cTall = /short|tall|reel/.test(clause);
      const cWide = /wide|long|youtube/.test(clause);
      if (fk) {
        answers[fk === "tall" ? "voice_tall" : "voice_wide"] = voice;
      } else if (activeFormats.length > 0) {
        for (const shape of activeFormats) {
          if (cTall === cWide || (shape === "tall" ? cTall : cWide)) {
            answers[shape === "tall" ? "voice_tall" : "voice_wide"] = voice;
          }
        }
      } else {
        pendingVoice = voice;
      }
    }

    const matchedChannel = matchChannelInText(lower, channels);
    if (matchedChannel) answers.channel = matchedChannel;

    const matchedLook: StartLook | "" = /2\.5|warm/.test(lower)
      ? "paper"
      : /3d|cinematic/.test(lower)
        ? "cine"
        : /clean|diagram/.test(lower)
          ? "clean"
          : /dark|glass/.test(lower)
            ? "dark"
            : "";
    if (matchedLook && !matchedChannel) answers.look = matchedLook;

    if (/\bauto\b|don.?t stop|run to the end|finish/.test(lower)) answers.mode = "auto";
    else if (/show me|storyboard/.test(lower)) answers.mode = "show";
  }

  if (pendingVoice && formats.length > 0) {
    for (const shape of formats) {
      const key = shape === "tall" ? "voice_tall" : "voice_wide";
      if (!answers[key]) answers[key] = pendingVoice;
    }
    pendingVoice = undefined;
  }

  const nextText = prev.text || text;
  if (currentStep === "guess" && JSON.stringify([formats, answers, guess]) === before) {
    if (!/^(yes|yeah|yep|ok|okay|sounds|good|right|perfect|sure)/.test(lower)) {
      guess.feel = text;
    }
    answers.guess = "ok";
  }

  const settledAnswers = applyChannelLook(answers, channels);
  const matched = JSON.stringify([formats, settledAnswers, guess]) !== before;

  return {
    state: {
      ...prev,
      text: nextText,
      script,
      formats,
      answers: settledAnswers,
      pendingVoice,
      guess,
      note,
    },
    matched,
  };
}

/** Human-readable voice label for the order summary. */
export function voiceLabel(voice: StartVoice | undefined): string {
  return VOICE_OPTIONS.find((v) => v.id === voice)?.label ?? "";
}

/** Human-readable look label for the order summary. */
export function lookLabel(look: StartLook | undefined): string {
  return LOOK_OPTIONS.find((l) => l.id === look)?.label ?? "Cinematic 3D";
}

/** Plain sentence telling the owner where the Studio will stop. */
export function stopSummaryText(state: StartState): string {
  const own = usesOwnVoice(state);
  const auto = state.answers.mode === "auto";
  if (own) {
    const start = state.script ? "Your recording" : "The script, your recording";
    return `${start}${auto ? "" : ", the storyboard"}, then Export`;
  }
  if (auto) {
    return state.script ? "Nothing, until Export" : "The script once, then Export";
  }
  return "The storyboard once, then Export";
}

/** Builds the complete real settings payload sent to /api/projects/new and the worker team. */
export function buildStartSubmission(
  state: StartState,
  channels: readonly StartChannel[],
  storyboardCount = 0,
): StartSubmission {
  const formats: StartShape[] = state.formats.length > 0 ? state.formats : ["wide"];
  const two = formats.length > 1;
  const channelSlug = state.answers.channel || NO_CHANNEL;
  const fixedLook = channelFixedLook(channelSlug, channels);
  const chosenLook = fixedLook ?? state.answers.look ?? "cine";
  const lookOption = LOOK_OPTIONS.find((l) => l.id === chosenLook);
  const styleText = fixedLook
    ? `${lookOption?.label ?? "Cinematic 3D"} (set by channel)`
    : lookOption
      ? `${lookOption.label} - ${lookOption.subtitle}`
      : YOU_DECIDE;

  const lengthFor = (shape: StartShape): string => {
    if (state.script) return "as long as the pasted script";
    const sec = state.answers[shape === "tall" ? "time_tall" : "time_wide"] ?? DEFAULT_WHEEL_SEC[shape];
    return formatMmSs(shape === "tall" ? Math.min(SHORT_MAX_SEC, sec) : sec);
  };

  const shapeText = two
    ? `Both: Tall Short (9:16) ${lengthFor("tall")} and Wide film (16:9) ${lengthFor("wide")}`
    : formats[0] === "tall"
      ? `Tall Short (9:16), ${lengthFor("tall")}`
      : `Wide film (16:9), ${lengthFor("wide")}`;

  const primaryFormat: StartShape = formats.includes("wide") ? "wide" : "tall";
  const primaryVoice: StartVoice = state.answers[primaryFormat === "tall" ? "voice_tall" : "voice_wide"] ?? "own";
  const visionVoice: VoiceAnswer = VOICE_TO_VISION[primaryVoice];
  const shortVoiceValue: StartVoice | undefined = two ? state.answers.voice_tall ?? primaryVoice : undefined;
  const shortVisionVoice: VoiceAnswer | undefined =
    shortVoiceValue && VOICE_TO_VISION[shortVoiceValue] !== visionVoice ? VOICE_TO_VISION[shortVoiceValue] : undefined;
  const storyboardMode: StartMode = state.answers.mode ?? "show";

  const extraParts: string[] = [];
  if (state.script) {
    extraParts.push("Pasted finished script: keep every spoken word exactly as written.");
  }
  if (two) {
    const shortVoice = state.answers.voice_tall ?? primaryVoice;
    const wideVoice = state.answers.voice_wide ?? primaryVoice;
    extraParts.push(
      `Short (9:16): ${lengthFor("tall")}, ${voiceLabel(shortVoice)}. Wide film (16:9): ${lengthFor("wide")}, ${voiceLabel(wideVoice)}.`,
    );
  }
  extraParts.push(
    storyboardMode === "auto"
      ? "Run mode: Auto (run straight through after script/recording and wait at Export)."
      : "Run mode: Show the storyboard once before drawing the film.",
  );

  const vision: VisionAnswers = {
    channel: channelSlug,
    voice: visionVoice,
    ...(shortVisionVoice ? { shortVoice: shortVisionVoice } : {}),
    shape: shapeText,
    style: styleText,
    audience: state.guess.who.trim() || YOU_DECIDE,
    feeling: state.guess.feel.trim() || YOU_DECIDE,
    music: state.guess.music.trim() || YOU_DECIDE,
    extra: extraParts.join(" ") || YOU_DECIDE,
  };

  const baseWish = state.text.trim() || (storyboardCount > 0 ? "Make a film from my storyboard." : "");
  const wishLines = [baseWish];
  if (state.script) {
    wishLines.push("This is a finished script. Keep every spoken word exactly as written.");
  }
  wishLines.push(`Shape and length: ${shapeText}.`);
  if (two && state.answers.voice_tall !== state.answers.voice_wide) {
    wishLines.push(
      `Voices: Short uses ${voiceLabel(state.answers.voice_tall)}, Wide film uses ${voiceLabel(state.answers.voice_wide)}.`,
    );
  }
  wishLines.push(`Look: ${lookOption?.label ?? "Cinematic 3D"}.`);
  wishLines.push(storyboardMode === "auto" ? "Mode: Auto, run to the end and wait at Export." : "Mode: Show me the storyboard once before drawing.");

  // A pasted finished script in Auto mode never stops for script approval: computer voice is synthesized automatically, and own-voice stops only for recording.
  const scriptAccepted = state.script && storyboardMode === "auto";

  return {
    vision,
    storyboardMode,
    isPastedScript: state.script,
    scriptAccepted,
    teamWish: wishLines.join("\n\n"),
  };
}
