/**
 * File Description: The prompt pack of a shot film. From a film's shots (the screenplay's narration and visual direction), and when they exist the blocking references, the film's style and the takes already handed over, it writes for each shot the text a connected agent (Codex, Antigravity, Claude) gives its OWN image and video tools: a set prompt (the place only, no people), one prompt per character (kept apart from the set, as the reference reel does), a start-frame prompt that joins them, a video prompt in the reel's structure (visual, a SOUND RULE line, timed AUDIO lines), and a take and cost log skeleton the agent fills. aideos generates nothing and calls no image or video service (docs/GOOD_VIDEO.md, "Where pictures come from"); this module is pure text and data and does no I/O.
 * Inputs and outputs: a PromptPackInput (shots, optional style, setting, characters, sound rule, audio beats, blocking and takes) -> a PromptPack (per-shot prompts, log skeletons, warnings and policy problems) or its markdown form.
 * Used by: backend/promptPack/load.ts, backend/mcp/promptPackTools.ts, backend/promptPack/promptPack.test.ts.
 */

import { NO_LOGO_RULE, NO_TEXT_RULE, promptProblems, type PromptRuleKey } from "../pictures/policy";

/** The schema tag of a prompt pack. */
export const PROMPT_PACK_SCHEMA = "aideos.promptpack/1";

/** The prompt rules a shot prompt is held to: no logos or brand marks, no named brands, studios or artists, no text in a picture. People are allowed (a shot film has characters). */
const SHOT_PROMPT_RULES: readonly PromptRuleKey[] = ["logos", "named", "text"];

/** The sound rule used when the film names none: foley and room tone only, because AIDeos lays the narration and the music itself. */
export const DEFAULT_SOUND_RULE =
  "A full, present sound of the place from the first frame to the last, never thin or silent: room tone and foley that match what the picture shows. " +
  "No speech, no singing, no music and no on-screen words, because the narration and the music are added later in AIDeos.";

/** One shot of the film as the pack reads it. */
export interface PromptPackShot {
  id: string;
  durationSec: number;
  /** The chapter the shot belongs to, when the film names one. */
  chapter?: string;
  /** What the narrator says over the shot. Kept in the pack for the agent; never put in a prompt. */
  narration?: string;
  /** The screenplay's visual direction for the shot. */
  visual?: string;
}

/** A character the agent describes once for the whole film. */
export interface PackCharacter {
  id: string;
  /** How the screenplay names them ("the king"). */
  label: string;
  /** What they look like, for the character prompt. Falls back to the label. */
  description?: string;
}

/** One timed sound line for a shot. */
export interface AudioBeat {
  atSec: number;
  sound: string;
}

/** A camera keyframe of a blocking scene. */
export interface PackKeyframe {
  t: number;
  position: [number, number, number];
  lookAt: [number, number, number];
}

/** The blocking reference of one shot. */
export interface PackBlockingShot {
  /** The start frame, relative to the film package. */
  referenceFile: string;
  fov?: number;
  keyframes?: PackKeyframe[];
}

/** The blocking render the pack reads: its name, the colour code of its figures and its shots. */
export interface PackBlocking {
  name: string;
  /** The mannequin colour code: `label` says whom the figure stands for. */
  cast: Array<{ id: string; label?: string; color?: string }>;
  shots: Record<string, PackBlockingShot>;
}

/** One take already handed over for a shot. */
export interface PackTake {
  take: number;
  tool?: string;
  model?: string;
  seed?: string;
  pinned?: boolean;
}

/** Everything the pack is built from. */
export interface PromptPackInput {
  film: string;
  title?: string;
  shots: PromptPackShot[];
  /** The film's one style paragraph, pasted at the top of every prompt. */
  style?: string;
  /** One paragraph about the place, shared by the set prompts. */
  setting?: string;
  characters?: PackCharacter[];
  soundRule?: string;
  /** Timed sound lines per shot id; a shot without them gets lines derived from its visual direction. */
  audio?: Record<string, AudioBeat[]>;
  blocking?: PackBlocking;
  takes?: Record<string, PackTake[]>;
}

/** The set prompt: the place only. */
export interface SetPrompt {
  prompt: string;
  /** The grey-box reference frame to hand to the image tool for layout, light and camera. */
  referenceImage?: string;
}

/** The prompt of one character, kept apart from the set. */
export interface CharacterPrompt {
  id: string;
  label: string;
  prompt: string;
}

/** One entry the agent fills after a generation. Every field the pack cannot know is null. */
export interface LogEntry {
  take: number;
  tool: string | null;
  model: string | null;
  seed: string | null;
  credits: number | null;
  cost: string | null;
  verdict: string | null;
  notes: string;
}

/** The take and cost log skeleton of one shot. */
export interface ShotLog {
  /** The takes already handed over for this shot. */
  handedOver: PackTake[];
  /** The next take number: one past the highest handed over. */
  nextTake: number;
  /** A blank entry for that take. */
  entry: LogEntry;
}

/** A policy problem found in the words that came from the film (not in the fixed rules). */
export interface PackProblem {
  shot: string | null;
  field: string;
  problem: string;
}

/** The pack of one shot. */
export interface ShotPack {
  id: string;
  index: number;
  durationSec: number;
  chapter?: string;
  narration?: string;
  visual: string | null;
  camera: string | null;
  image: {
    set: SetPrompt;
    characters: CharacterPrompt[];
    startFrame: { prompt: string; referenceImage?: string };
  };
  video: {
    prompt: string;
    durationSec: number;
    soundRule: string;
    audio: AudioBeat[];
    /** Which image starts the clip: the start frame the agent makes from `image.startFrame`. */
    startFrom: "image.startFrame";
  };
  log: ShotLog;
}

/** The whole pack. */
export interface PromptPack {
  schema: typeof PROMPT_PACK_SCHEMA;
  film: string;
  title?: string;
  style: string | null;
  blocking: string | null;
  totalDurationSec: number;
  /** What the agent must know before it runs the prompts. */
  notes: string[];
  warnings: string[];
  problems: PackProblem[];
  shots: ShotPack[];
}

/** Rounds seconds to a stable 2 decimals for text and timings. */
function secs(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Formats seconds the way the audio lines show them ("2.5"). */
function secText(value: number): string {
  return String(secs(value));
}

/** Collapses whitespace so a prompt never carries line breaks from the screenplay. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Ends a sentence with a full stop when it has no closing mark. */
function sentence(text: string): string {
  const clean = oneLine(text);
  return /[.!?]$/.test(clean) ? clean : `${clean}.`;
}

/** Splits a visual direction into its sentences, in order. */
function clauses(visual: string): string[] {
  return oneLine(visual)
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.replace(/[.!?]+$/, "").trim())
    .filter(Boolean);
}

/** Lower-cases a label and drops a leading article so "the king" matches "The King sits". */
function nameKey(label: string): string {
  return oneLine(label).toLowerCase().replace(/^(the|a|an)\s+/, "");
}

/** True when a name (a label or id) is spoken in the text, as whole words. */
function mentions(text: string, name: string): boolean {
  const key = nameKey(name);
  if (!key) return false;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/-/g, "[- ]");
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, "i").test(text);
}

/** Describes a camera move from its keyframes: locked off, push in, pull back or a move. */
function describeCamera(shot: PackBlockingShot | undefined, durationSec: number): string | null {
  const frames = shot?.keyframes;
  if (!shot || !frames || frames.length === 0) return null;
  const fov = shot.fov !== undefined ? `, ${secText(shot.fov)} degree vertical field of view` : "";
  if (frames.length === 1) return `locked off${fov}`;
  const first = frames[0];
  const last = frames[frames.length - 1];
  const distance = (frame: PackKeyframe): number => Math.hypot(...frame.position.map((v, i) => v - frame.lookAt[i]) as [number, number, number]);
  const from = distance(first);
  const to = distance(last);
  const kind = to < from * 0.95 ? "push in" : to > from * 1.05 ? "pull back" : "move";
  return `${kind} over ${secText(durationSec)} s, fast start and a long settle (ease-out-expo)${fov}`;
}

/** Lines of timed sound: the film's own beats when given, else one line per sentence of the visual direction across the shot. */
function audioBeats(shot: PromptPackShot, given: AudioBeat[] | undefined): AudioBeat[] {
  if (given && given.length > 0) {
    return [...given].sort((a, b) => a.atSec - b.atSec).map((beat) => ({ atSec: secs(beat.atSec), sound: oneLine(beat.sound) }));
  }
  const parts = shot.visual ? clauses(shot.visual) : [];
  if (parts.length === 0) return [{ atSec: 0, sound: "Room tone of the place, steady for the whole shot." }];
  const step = shot.durationSec / parts.length;
  return parts.map((part, index) => ({ atSec: secs(index * step), sound: `Foley and ambience that match: ${part}.` }));
}

/** Renders the AUDIO lines as the reel does: a time window, then the sound. */
function audioLines(beats: AudioBeat[], durationSec: number): string[] {
  return beats.map((beat, index) => {
    const end = index + 1 < beats.length ? beats[index + 1].atSec : durationSec;
    return `${secText(beat.atSec)}-${secText(end)} s: ${beat.sound}`;
  });
}

/** Builds the pack of one shot and records the policy problems of the words it was made from. */
function buildShotPack(input: PromptPackInput, shot: PromptPackShot, index: number, characters: PackCharacter[], style: string, problems: PackProblem[], warnings: string[]): ShotPack {
  const visualText = shot.visual ? oneLine(shot.visual) : "";
  if (!visualText) warnings.push(`shot "${shot.id}" has no visual direction: write one in the screenplay before running its prompts`);
  const blockingShot = input.blocking?.shots[shot.id];
  const camera = describeCamera(blockingShot, shot.durationSec);
  const reference = blockingShot?.referenceFile;
  const given = input.audio?.[shot.id];

  const checkText = (field: string, text: string | undefined): void => {
    if (!text) return;
    for (const problem of promptProblems(text, SHOT_PROMPT_RULES)) problems.push({ shot: shot.id, field, problem });
  };
  checkText("visual", shot.visual);
  for (const beat of given ?? []) checkText("audio", beat.sound);

  const referenceLine = reference
    ? `Match the layout, light and camera of the grey-box reference frame ${reference}: its grey figures only mark where people stand and are not drawn.`
    : "";
  const setLines = [
    style,
    "Empty establishing frame of the set: the place only, with no people, no figures, no creatures and no silhouettes.",
    input.setting ? sentence(input.setting) : "",
    visualText ? `What happens here, set only (leave out everyone who appears): ${sentence(visualText)}` : "",
    camera ? `Camera: ${camera}.` : "",
    referenceLine,
    `${NO_TEXT_RULE} ${NO_LOGO_RULE}`,
  ].filter(Boolean);

  const text = `${shot.visual ?? ""} ${shot.narration ?? ""}`;
  const present = characters.filter((c) => mentions(text, c.label) || mentions(text, c.id));
  const colourOf = (c: PackCharacter): string | undefined => input.blocking?.cast.find((m) => m.id === c.id || (m.label && nameKey(m.label) === nameKey(c.label)))?.color;
  const characterPrompts: CharacterPrompt[] = present.map((c) => {
    const colour = colourOf(c);
    const lines = [
      style,
      `Character reference for ${c.label}: ${sentence(c.description ?? c.label)}`,
      "One figure only, full body, relaxed neutral pose, plain neutral background, soft even light.",
      colour ? `In the grey-box reference frame the ${colour} figure is ${c.label}.` : "",
      `${NO_TEXT_RULE} ${NO_LOGO_RULE}`,
    ].filter(Boolean);
    return { id: c.id, label: c.label, prompt: lines.join("\n") };
  });

  const startLines = [
    style,
    "Compose the start frame of the shot from the set image and the character references: the place as in the set image, each character looking exactly as in their reference.",
    visualText ? `The shot: ${sentence(visualText)}` : "",
    camera ? `Camera: ${camera}.` : "",
    reference ? `Match the layout, light and camera of the grey-box reference frame ${reference}: put each character where its grey figure stands.` : "",
    `${NO_TEXT_RULE} ${NO_LOGO_RULE}`,
  ].filter(Boolean);

  const soundRule = oneLine(input.soundRule ?? DEFAULT_SOUND_RULE);
  const beats = audioBeats(shot, given);
  const videoLines = [
    style,
    visualText ? sentence(visualText) : "",
    camera ? `Camera: ${camera}.` : "",
    "Begin on the supplied start frame and keep its place, its characters and its light for the whole clip.",
    `Length: ${secText(shot.durationSec)} s.`,
    "",
    `SOUND RULE: ${soundRule}`,
    "",
    "AUDIO:",
    ...audioLines(beats, shot.durationSec),
    "",
    NO_TEXT_RULE,
  ];

  const handed = [...(input.takes?.[shot.id] ?? [])].sort((a, b) => a.take - b.take);
  const nextTake = handed.reduce((max, take) => Math.max(max, take.take), 0) + 1;

  return {
    id: shot.id,
    index: index + 1,
    durationSec: secs(shot.durationSec),
    ...(shot.chapter ? { chapter: shot.chapter } : {}),
    ...(shot.narration ? { narration: oneLine(shot.narration) } : {}),
    visual: visualText || null,
    camera,
    image: {
      set: { prompt: setLines.join("\n"), ...(reference ? { referenceImage: reference } : {}) },
      characters: characterPrompts,
      startFrame: { prompt: startLines.join("\n"), ...(reference ? { referenceImage: reference } : {}) },
    },
    video: {
      prompt: videoLines.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
      durationSec: secs(shot.durationSec),
      soundRule,
      audio: beats,
      startFrom: "image.startFrame",
    },
    log: {
      handedOver: handed,
      nextTake,
      entry: { take: nextTake, tool: null, model: null, seed: null, credits: null, cost: null, verdict: null, notes: "" },
    },
  };
}

/** Builds the prompt pack of a film. Pure and deterministic: the same input always gives the same pack. */
export function buildPromptPack(input: PromptPackInput): PromptPack {
  if (!Array.isArray(input.shots) || input.shots.length === 0) throw new Error("a prompt pack needs at least one shot");
  const seen = new Set<string>();
  for (const shot of input.shots) {
    if (!shot.id || seen.has(shot.id)) throw new Error(`shot id "${shot.id}" is empty or repeated`);
    if (!(shot.durationSec > 0)) throw new Error(`shot "${shot.id}" needs a duration above 0 seconds`);
    seen.add(shot.id);
  }
  const warnings: string[] = [];
  const problems: PackProblem[] = [];
  const style = input.style ? oneLine(input.style) : "";
  if (!style) warnings.push("the film has no style paragraph: pass `style` (or set pictures.style in design/design.json) so every prompt shares one look");
  for (const [field, text] of [["style", input.style], ["setting", input.setting], ["soundRule", input.soundRule]] as const) {
    if (!text) continue;
    for (const problem of promptProblems(text, SHOT_PROMPT_RULES)) problems.push({ shot: null, field, problem });
  }
  const characters = (input.characters ?? []).map((c) => ({ ...c }));
  for (const c of characters) {
    for (const problem of promptProblems(c.description ?? c.label, SHOT_PROMPT_RULES)) problems.push({ shot: null, field: `character ${c.id}`, problem });
  }
  if (characters.length === 0) warnings.push("no characters were given: the shots get a set prompt and a video prompt only; pass `characters` to get a prompt per character");
  if (input.blocking) {
    for (const shot of input.shots) if (!input.blocking.shots[shot.id]) warnings.push(`the blocking render "${input.blocking.name}" has no reference for shot "${shot.id}"`);
  }

  const shots = input.shots.map((shot, index) => buildShotPack(input, shot, index, characters, style, problems, warnings));
  for (const shot of shots) {
    for (const beat of shot.video.audio) {
      if (beat.atSec < 0 || beat.atSec >= shot.durationSec) warnings.push(`shot "${shot.id}" has an audio line at ${secText(beat.atSec)} s outside its ${secText(shot.durationSec)} s`);
    }
  }

  return {
    schema: PROMPT_PACK_SCHEMA,
    film: input.film,
    ...(input.title ? { title: input.title } : {}),
    style: style || null,
    blocking: input.blocking?.name ?? null,
    totalDurationSec: secs(input.shots.reduce((sum, shot) => sum + shot.durationSec, 0)),
    notes: [
      "aideos generates nothing and calls no image or video service: run each prompt on your own image and video tools.",
      "Per shot: make the set image and each character image (image.set, image.characters), compose the start frame (image.startFrame), then make the clip (video.prompt) from that start frame.",
      "Hand each clip and picture back with aideos_add_clip and aideos_add_picture, and fill log.entry for every take (tool, model, seed, credits or cost, verdict).",
      "A prompt carries no narration: the voiceover, captions and music are laid by AIDeos.",
    ],
    warnings,
    problems,
    shots,
  };
}

/** Renders a pack as markdown an owner can read: one section per shot with its prompts and log skeleton. */
export function renderPromptPackMarkdown(pack: PromptPack): string {
  const out: string[] = [];
  out.push(`# Prompt pack: ${pack.title ?? pack.film}`, "");
  out.push(`Film \`${pack.film}\`, ${pack.shots.length} ${pack.shots.length === 1 ? "shot" : "shots"}, ${secText(pack.totalDurationSec)} s. Blocking: ${pack.blocking ?? "none"}.`, "");
  for (const note of pack.notes) out.push(`- ${note}`);
  if (pack.warnings.length) out.push("", "## Warnings", "", ...pack.warnings.map((w) => `- ${w}`));
  if (pack.problems.length) out.push("", "## Policy problems", "", ...pack.problems.map((p) => `- ${p.shot ? `shot \`${p.shot}\`` : "film"}, ${p.field}: ${p.problem}`));
  for (const shot of pack.shots) {
    out.push("", `## Shot ${shot.index}: \`${shot.id}\` (${secText(shot.durationSec)} s)`, "");
    if (shot.narration) out.push(`Narration (not in any prompt): ${shot.narration}`, "");
    out.push("### Image: set", "", "```", shot.image.set.prompt, "```", "");
    for (const c of shot.image.characters) out.push(`### Image: character ${c.label}`, "", "```", c.prompt, "```", "");
    out.push("### Image: start frame", "", "```", shot.image.startFrame.prompt, "```", "");
    out.push("### Video", "", "```", shot.video.prompt, "```", "");
    out.push("### Take and cost log", "", "```json", JSON.stringify(shot.log, null, 2), "```");
  }
  return `${out.join("\n")}\n`;
}
