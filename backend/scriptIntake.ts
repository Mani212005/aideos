/**
 * File Description: Isomorphic Claude screenplay parser/serializer shared by the browser Studio editor
 * and the backend dev server. Turns timestamped, tag-based Claude scripts ([VISUAL]/[NARRATION]/[ON SCREEN],
 * plus legacy VO:/Voiceover:/Narrator:/VISUAL:/ON-SCREEN TEXT: conventions) into structured segments, back
 * into canonical markdown, and into strictly-spoken narration text. Contains no Node-only imports so it can
 * be bundled for the browser as-is.
 * Inputs and outputs: raw script text or structured ScriptData -> bidirectional parsed segments, beats, spoken blocks, and formatted screenplay.
 * Used by: backend/scriptToFilm.ts, backend/pipeline/run.ts, backend/pipeline/director.ts, backend/audio.ts, the Studio script-to-TTS route through assertScriptReadyForSynthesis, and editor/src/state/startFilm.ts.
 */

import { formatDurationSec } from "./formatDurationSec";
import {
  type BeatType,
  type ScriptIssue,
  type SegmentHeaderInfo,
  SCREENPLAY_START,
  STORY_START,
  classifyScreenplayLine,
  classifyStoryLine,
  continuedFragmentIssue,
  matchBoldSpokenLabel,
  narrationStartsWithTitle,
  stepScreenplay,
  stepStory,
} from "./screenplayLines";

/** The three beat kinds a Claude screenplay segment can repeat in any order (defined by the line classifier). */
export type { BeatType };

/** One direction/dialogue/overlay beat inside a segment, in document order. */
export interface ScriptBeat {
  type: BeatType;
  text: string;
}

/** One timestamped scene/section of a screenplay, holding its ordered beats. */
export interface ScriptSegment {
  id: string;
  title: string;
  timeStart?: string;
  timeEnd?: string;
  beats: ScriptBeat[];
}

/** Slugifies arbitrary text into a lowercase, hyphenated id safe for the Film schema. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Strips markdown emphasis/quote markup, tags, and normalizes dashes/whitespace in beat body text. */
function cleanBeatText(text: string): string {
  return text
    .replace(/^\[?\s*(?:VISUAL(?:S|\s+DIRECTION|\s+CUE)?|NARRATION|NARRATOR|VOICEOVER|VO|ON[-\s]*SCREEN(?:\s+TEXT)?|TEXT\s+OVERLAY)\s*:\s*/i, "")
    .replace(/\]\s*$/, "")
    .replace(/["“”]/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\u2014/g, " - ")
    .replace(/\u2013/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parses a raw Claude/legacy screenplay into an ordered list of segments, each holding its
 * VISUAL / NARRATION / ON SCREEN beats in document order. Roundtrips cleanly with
 * `serializeSegmentsToScript`.
 */
export function parseClaudeScript(raw: string): ScriptSegment[] {
  const lines = (raw || "").split(/\r?\n/);
  const segments: ScriptSegment[] = [];
  const usedIds = new Set<string>();

  let current: ScriptSegment | null = null;
  let currentBeatType: BeatType | null = null;
  let bodyLines: string[] = [];

  const flushBeat = () => {
    if (currentBeatType && current) {
      const text = cleanBeatText(bodyLines.join(" "));
      if (text) current.beats.push({ type: currentBeatType, text });
    }
    currentBeatType = null;
    bodyLines = [];
  };

  const flushSegment = () => {
    flushBeat();
    if (current && current.beats.length > 0) segments.push(current);
    current = null;
  };

  const openSegment = (header: SegmentHeaderInfo) => {
    flushSegment();
    const base = header.explicitId || slugify(header.title) || `segment-${segments.length + 1}`;
    let id = base;
    let n = 2;
    while (usedIds.has(id)) {
      id = `${base}-${n}`;
      n++;
    }
    usedIds.add(id);
    current = {
      id,
      title:
        header.title ||
        (header.timeStart
          ? header.timeEnd
            ? `${header.timeStart}-${header.timeEnd}`
            : header.timeStart
          : `Segment ${segments.length + 1}`),
      timeStart: header.timeStart,
      timeEnd: header.timeEnd,
      beats: [],
    };
  };

  let state = SCREENPLAY_START;
  for (let index = 0; index < lines.length; index++) {
    if (state.phase === "ended") break;
    const line = classifyScreenplayLine(lines[index], { next: lines[index + 1] });
    const step = stepScreenplay(state, line);
    state = step.state;
    for (const effect of step.effects) {
      if (effect === "flush-beat") flushBeat();
      else if (effect === "open-section") openSegment(line.header as SegmentHeaderInfo);
      else if (effect === "open-implicit-section") openSegment({ title: "Segment 1" });
      else if (effect === "start-beat") {
        currentBeatType = line.beat ?? null;
        if (line.inline) bodyLines.push(line.inline);
      } else if (effect === "append-line") bodyLines.push(line.text);
      else if (effect === "end") flushSegment();
    }
  }
  flushSegment();

  return segments;
}

/** The per-shot fields a film manifest carries that a screenplay can be rebuilt from. */
export interface ScreenplayShotSource {
  ch?: string;
  dur?: number;
  scriptText?: string;
  visualDirection?: string;
}

// Rebuilds a screenplay from a film's shots (one segment per chapter) for a package with no script.md.
export function screenplayFromFilmShots(shots: ScreenplayShotSource[]): string {
  const segments: ScriptSegment[] = [];
  let clock = 0;
  for (const shot of shots) {
    const start = clock;
    clock += shot.dur ?? 0;
    if (!shot.scriptText?.trim()) continue;
    const title = shot.ch?.trim() || "Untitled";
    let seg = segments[segments.length - 1];
    if (!seg || seg.title !== title) {
      seg = { id: slugify(title) || `segment-${segments.length + 1}`, title, timeStart: formatDurationSec(start), beats: [] };
      segments.push(seg);
    }
    seg.timeEnd = formatDurationSec(clock);
    if (shot.visualDirection?.trim()) seg.beats.push({ type: "visual", text: shot.visualDirection.trim() });
    seg.beats.push({ type: "narration", text: shot.scriptText.trim() });
  }
  return segments.length ? serializeSegmentsToScript(segments) : "";
}

/** Serializes structured segments back into canonical `[VISUAL]`/`[NARRATION]`/`[ON SCREEN]` markdown. */
export function serializeSegmentsToScript(segments: ScriptSegment[]): string {
  const lines: string[] = [];

  segments.forEach((seg, i) => {
    if (i > 0) lines.push("");

    let headerLine = "##";
    if (seg.timeStart && seg.timeEnd) {
      headerLine += ` ${seg.timeStart}-${seg.timeEnd}`;
      if (seg.title) headerLine += ` - ${seg.title}`;
    } else if (seg.timeStart) {
      headerLine += ` ${seg.timeStart}`;
      if (seg.title && seg.title !== seg.timeStart) headerLine += ` - ${seg.title}`;
    } else if (seg.title) {
      headerLine += ` ${seg.title}`;
    } else {
      headerLine += ` ${seg.id}`;
    }

    const autoId = slugify(seg.title) || seg.id;
    if (seg.id && seg.id !== autoId) headerLine += ` (${seg.id})`;

    lines.push(headerLine);
    lines.push("");

    seg.beats.forEach((beat) => {
      const tag = beat.type === "visual" ? "VISUAL" : beat.type === "narration" ? "NARRATION" : "ON SCREEN";
      lines.push(`[${tag}]`);
      lines.push(beat.text);
      lines.push("");
    });
  });

  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n") + "\n";
}

/** The fewest words by which a title taken from the opening of a paragraph is told apart from a heading the narrator would read aloud. */
const DERIVED_TITLE_MIN_WORDS = 4;

/** The most characters of a headline taken from a paragraph. */
const HEADLINE_CHARS = 36;
/** Words that leave a sentence hanging, so no title ends on them. */
const HANGING_WORDS = new Set(("a an the this that these those and or but so if as than while when where who which what how why of to in on at by for from with into onto over under about like is was are were be been has have had do does did "
  + "will would can could should may might must not no i he she it we you they his her its their my your our one some every each").split(" "));

/** Cuts a text to a title that reads whole: all of it when it fits, else up to the end of a part of the sentence, else after a word that can end it, with `more` to say that it goes on. */
export function wholeTitle(text: string, maxLength: number, more = "..."): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLength) return clean;
  const words = clean.split(" ");
  let end = words.length;
  while (end > 0 && words.slice(0, end).join(" ").length > maxLength) end -= 1;
  for (let part = end; part >= DERIVED_TITLE_MIN_WORDS; part -= 1) {
    if (/[,;:.!?]$/.test(words[part - 1])) return words.slice(0, part).join(" ").replace(/[,;:.]$/, "");
  }
  // The title that ends after so many words.
  const cut = () => `${words.slice(0, end).join(" ").replace(/[,;:]$/, "")}${more}`;
  while (end > 1 && (cut().length > maxLength || HANGING_WORDS.has(words[end - 1].toLowerCase().replace(/[^a-z]/g, "")))) end -= 1;
  return end > 0 && cut().length <= maxLength ? cut() : clean.slice(0, maxLength);
}

/** True when a title is the opening of its own paragraph: a section of a plain story that has no heading of its own. Scripts from before titles were cut whole keep theirs. */
function isDerivedHeadline(title: string, narration: string): boolean {
  const now = title.trim(), opening = openingSentence(narration), long = now.split(/\s+/).length >= DERIVED_TITLE_MIN_WORDS;
  return (now === deriveHeadlineFromText(narration) && (long || now.endsWith("..."))) || (long && now === firstWords(opening, HEADLINE_CHARS));
}

// The sentence a paragraph opens with, without marks of writing.
function openingSentence(text: string): string {
  const clean = text
    .replace(/^#+\s*/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/["“”`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const opening = clean.split(/[.?!]\s+/)[0] || clean;
  // A very short first sentence reads like a heading that leaked into the narration, so the title goes on into the next one.
  return opening.split(/\s+/).length < DERIVED_TITLE_MIN_WORDS ? clean : opening;
}

// As many whole words as fit: how titles were cut before.
function firstWords(text: string, maxLength: number): string {
  const words = text.split(" ");
  let end = words.length;
  while (end > 0 && words.slice(0, end).join(" ").length > maxLength) end -= 1;
  return words.slice(0, end || 5).join(" ");
}

/** Extracts a short summary headline for a paragraph. */
function deriveHeadlineFromText(text: string): string {
  return wholeTitle(openingSentence(text), HEADLINE_CHARS);
}

/** One run of the user's story: an optional `#Tag` heading and the paragraphs that follow it. */
interface PlainStorySection {
  tag?: string;
  paragraphs: string[];
}

/** Normalizes one story paragraph for speech: links, code ticks, emphasis, quotes and long dashes go; the words stay. */
function cleanStoryParagraph(text: string): string {
  return cleanBeatText(text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/`([^`]+)`/g, "$1"));
}

/**
 * Splits a plain-text story into its `#Tag` sections and blank-line paragraph groups, keeping each
 * paragraph's own words (lines of one paragraph are joined with single spaces). A paragraph that
 * follows a `#Tag` belongs to that tag's section; a paragraph with no tag is a section of its own.
 * A bare title line directly above a paragraph is a heading (the line classifier decides), so it
 * becomes that paragraph's section tag instead of being joined into the narration; each such line
 * is returned in `issues` so the caller can tell the user.
 */
function readPlainStory(raw: string): { sections: PlainStorySection[]; issues: ScriptIssue[] } {
  const sections: PlainStorySection[] = [];
  const issues: ScriptIssue[] = [];
  let tag: string | undefined;
  let lines: string[] = [];

  const flushParagraph = () => {
    const text = cleanStoryParagraph(lines.join(" "));
    lines = [];
    if (!text) return;
    const last = sections[sections.length - 1];
    if (tag !== undefined && last && last.tag === tag) last.paragraphs.push(text);
    else sections.push({ tag, paragraphs: [text] });
  };

  const rawLines = (raw || "").split(/\r?\n/);
  let phase = STORY_START;
  rawLines.forEach((rawLine, index) => {
    const line = classifyStoryLine(rawLine, { paragraphStart: phase === STORY_START, next: rawLines[index + 1] });
    const step = stepStory(phase, line);
    phase = step.phase;
    for (const effect of step.effects) {
      if (effect === "flush-paragraph") flushParagraph();
      else if (effect === "set-tag") tag = line.storyTag;
      else if (effect === "append-line") {
        lines.push(line.text);
        const issue = continuedFragmentIssue(line, index + 1);
        if (issue) issues.push(issue);
      }
      else if (effect === "report-heading") {
        issues.push({
          kind: "heading-line",
          severity: "notice",
          line: index + 1,
          text: line.text,
          message: `line ${index + 1} "${line.text}" is a chapter heading directly above its paragraph, so it is used as the section title and is not narrated or captioned`,
        });
      }
    }
  });
  flushParagraph();
  return { sections, issues };
}

/**
 * Checks a script before synthesis. A tagged screenplay whose narration begins
 * with its own section title is an error (the heading leaked into the spoken text); a plain
 * story's heading lines are reported as notices saying they became section titles instead of narration.
 */
export function checkScriptIntake(raw: string): ScriptIssue[] {
  if (!raw || !raw.trim()) return [];
  const segments = parseClaudeScript(raw);
  if (!segments.some((seg) => seg.beats.length > 0)) return readPlainStory(raw).issues;
  const issues: ScriptIssue[] = [];
  const lines = raw.split(/\r?\n/);
  let state = SCREENPLAY_START;
  for (let index = 0; index < lines.length; index++) {
    if (state.phase === "ended") break;
    const line = classifyScreenplayLine(lines[index], { next: lines[index + 1] });
    const issue = continuedFragmentIssue(line, index + 1);
    if (issue) issues.push(issue);
    state = stepScreenplay(state, line).state;
  }
  for (const seg of segments) {
    for (const beat of seg.beats) {
      if (beat.type === "narration" && narrationStartsWithTitle(seg.title, beat.text) && !isDerivedHeadline(seg.title, beat.text)) {
        issues.push({
          kind: "narration-starts-with-title",
          severity: "error",
          text: beat.text,
          message: `the narration of section "${seg.title}" begins with its own title, so the narrator would read the heading aloud: "${beat.text.slice(0, 60)}"; remove the title from the narration`,
        });
      }
    }
  }
  return issues;
}

/** Reports non-blocking issues, then rejects title leaks at each script-to-synthesis entry. */
export function assertScriptReadyForSynthesis(raw: string, onNotice?: (issue: ScriptIssue) => void): ScriptIssue[] {
  const issues = checkScriptIntake(raw);
  const notices = issues.filter((issue) => issue.severity === "notice");
  for (const issue of notices) onNotice?.(issue);
  const blocking = issues.filter((issue) => issue.severity === "error");
  if (blocking.length) throw new Error(blocking.map((issue) => issue.message).join("; "));
  return notices;
}

/**
 * Deterministically turns a user's plain-text story (paragraphs plus `#Start` / `#Conclusion` style
 * markers) into the internal segments, with no agent involved. Each `#Tag` opens a section holding
 * its paragraphs, each untagged paragraph is a section of its own, every paragraph becomes one
 * NARRATION beat with the user's words, and its VISUAL and ON SCREEN slots start empty for the
 * agent to fill. Timestamps are estimated from word counts at the chosen voice speed.
 */
export function plainTextToSegments(raw: string, options?: { speed?: number }): ScriptSegment[] {
  const speed = options?.speed ?? 1;
  const usedIds = new Set<string>();
  const segments: ScriptSegment[] = [];
  let clock = 0;

  readPlainStory(raw).sections.forEach((section, idx) => {
    const title = section.tag || deriveHeadlineFromText(section.paragraphs[0]) || `Part ${idx + 1}`;
    const base = slugify(title) || `part-${idx + 1}`;
    let id = base;
    for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
    usedIds.add(id);

    const start = clock;
    const beats: ScriptBeat[] = [];
    for (const paragraph of section.paragraphs) {
      clock += estimateNarrationSeconds(paragraph, speed);
      beats.push({ type: "visual", text: "" }, { type: "onscreen", text: "" }, { type: "narration", text: paragraph });
    }
    segments.push({ id, title, timeStart: formatDurationSec(start), timeEnd: formatDurationSec(Math.max(clock, start + 1)), beats });
  });

  return segments;
}

/** Reads the settings a script file may carry on lines of their own ("Cut on the beat: on") and returns the script without them, so they are never narrated. */
export function readScriptSettings(raw: string): { script: string; cutOnBeat?: "on" | "off" } {
  let cutOnBeat: "on" | "off" | undefined;
  const script = raw.replace(/^[ \t]*cut on (?:the )?beat[ \t]*:[ \t]*(on|off)[ \t]*(?:\r?\n|$)/gim, (_line, value: string) => {
    cutOnBeat = value.toLowerCase() === "on" ? "on" : "off";
    return "";
  });
  return cutOnBeat ? { script, cutOnBeat } : { script: raw };
}

/**
 * The one entry point from what the user wrote to the internal tagged script. A script that already
 * carries tags (or is blank) comes back byte for byte, so converting twice or converting a tagged
 * script changes nothing; a plain-text story is converted by `plainTextToSegments`.
 */
export function plainTextToTaggedScript(raw: string, options?: { speed?: number }): string {
  if (!raw || !raw.trim() || hasScreenplayTags(raw)) return raw;
  const segments = plainTextToSegments(raw, options);
  return segments.length > 0 ? serializeSegmentsToScript(segments) : raw;
}

/** True when the raw text contains at least one recognizable VISUAL/NARRATION/ON SCREEN beat. */
export function hasScreenplayTags(raw: string): boolean {
  return parseClaudeScript(raw).some((seg) => seg.beats.length > 0);
}

/** A line omitted from spoken narration because it was unclear whether it should be read aloud. */
export interface SkippedSpokenLine {
  id: string;
  text: string;
  reason: string;
  /** Index in the spoken blocks array where this line appeared in the script. */
  insertIndex: number;
}

/** Leading keywords that mark a parenthetical as a stage, audio, camera or delivery direction rather than speech. */
const STAGE_CUE_RE = /^(?:(?:soft|loud|gentle|slow|quick|short|long|brief|dramatic|subtle|light|heavy|quiet|slight)\s+)?(?:pause|beat|silence|breath|breathe|sighs?|laughs?|laughter|chuckles?|smiles?|nods?|shrugs?|leans?\s+in|look(?:s|ing)?\s+at\s+(?:camera|lens|viewer)|camera|cut(?:\s+to)?|fade(?:\s+in|\s+out)?|zoom(?:\s+in|\s+out)?|pan(?:\s+left|\s+right|\s+to)?|push(?:\s+in)?|pull(?:\s+back)?|tilt|track|dolly|music|sfx|sound(?:\s+effect)?|audio|b-?roll|visuals?|on[-\s]?screen|screen|graphic|graphics|title(?:\s+card)?|lower\s+third|overlay|text\s+on\s+screen|show(?:s|ing)?\b|point(?:s|ing)?\b|gesture|whispers?|whispering|softly|slowly|faster|quietly|loudly|dramatic|hold(?:\s+on)?|intro|outro|transition|end\s+card|montage|voiceover|vo)\b/i;

/** Returns the inner text when a whole line is one balanced parenthetical (ignoring outer emphasis), else null. */
function standaloneParenText(rawLine: string): string | null {
  const trimmed = rawLine.trim().replace(/^(?:\*\*|\*|_)+/, "").replace(/(?:\*\*|\*|_)+$/, "").trim();
  if (!trimmed.startsWith("(") || !trimmed.endsWith(")")) return null;
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === "(") depth++;
    else if (trimmed[i] === ")") {
      depth--;
      if (depth === 0 && i < trimmed.length - 1) return null;
    }
  }
  return depth === 0 ? trimmed.slice(1, -1).trim() : null;
}

/** Strips inline bracketed notes ([camera push 1.2x]) and parenthetical stage cues ((pause), (Music swells)) from spoken text. */
function cleanSpokenNotes(text: string): string {
  const withLinks = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  return withLinks
    .replace(/\s*\[[^\]\n]{1,160}\]\s*/g, " ")
    .replace(/\s*\(([^()\n]{1,120})\)\s*/g, (whole, inner: string) => (STAGE_CUE_RE.test(inner.trim()) ? " " : whole))
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Finds stage directions, camera cues, or non-spoken labels written inside narration text (used to guard agent script writes). */
export function findSpokenNotes(text: string): string[] {
  const found: string[] = [];
  const withoutLinks = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  for (const m of withoutLinks.matchAll(/\[[^\]\n]{1,160}\]/g)) {
    found.push(m[0]);
  }
  for (const m of withoutLinks.matchAll(/\(([^()\n]{1,120})\)/g)) {
    if (STAGE_CUE_RE.test(m[1].trim())) found.push(m[0]);
  }
  for (const line of withoutLinks.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^\*{0,2}(?:VISUAL(?:S|\s+DIRECTION|\s+CUE)?|ON[-\s]SCREEN(?:\s+TEXT)?|SFX|AUDIO|MUSIC|CAMERA|B-?ROLL|GRAPHICS?|SCREEN|DIRECTION|STAGE\s+DIRECTION|NOTES?)\s*(?::\*{0,2}|\*{0,2}:)/i.test(trimmed)) {
      found.push(trimmed.slice(0, 60));
    }
  }
  return found;
}

/** True when the script uses explicit narration beat tags ([NARRATION], VO:, Narrator:, Voiceover:). */
function hasExplicitNarrationTag(raw: string): boolean {
  return /(?:^|\r?\n)\s*(?:\[(?:NARRATION|NARRATOR|VOICEOVER|VO)\b|\*{0,2}(?:VO|Voiceover|Narrator|Narration)\s*(?:\([^)]*\))?\s*(?::\*{0,2}|\*{0,2}:))/i.test(raw);
}

/**
 * Extracts strictly the spoken narration blocks from a screenplay or plain story, plus any unclear lines
 * omitted from speech so the Voice Booth can show them under "Not read aloud" with one click to restore them.
 * Both the Voice Booth and TTS use this single shared rule so they always speak the same words.
 */
export function extractSpokenWithSkipped(raw: string): { spoken: string[]; skipped: SkippedSpokenLine[] } {
  if (!raw || !raw.trim()) return { spoken: [], skipped: [] };
  const spoken: string[] = [];
  const skipped: SkippedSpokenLine[] = [];
  let skipSeq = 0;
  const noteSkipped = (text: string, reason: string) => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) return;
    skipped.push({ id: `skipped-${++skipSeq}`, text: clean, reason, insertIndex: spoken.length });
  };

  const lines = raw.split(/\r?\n/);

  if (hasExplicitNarrationTag(raw)) {
    let state = SCREENPLAY_START;
    let beatLines: string[] = [];
    const flushNarration = () => {
      if (state.phase === "beat" && state.beat === "narration") {
        const joined = cleanSpokenNotes(cleanBeatText(beatLines.join(" ")));
        if (joined) spoken.push(joined);
      }
      beatLines = [];
    };

    for (let index = 0; index < lines.length; index++) {
      if (state.phase === "ended") break;
      const line = classifyScreenplayLine(lines[index], { next: lines[index + 1] });
      const step = stepScreenplay(state, line);

      if (step.effects.includes("flush-beat") || step.effects.includes("open-section") || step.effects.includes("end")) {
        flushNarration();
      }
      if (step.effects.includes("start-beat")) {
        beatLines = [];
        if (line.beat === "narration" && line.inline) {
          const paren = standaloneParenText(line.inline);
          if (paren !== null) {
            if (!STAGE_CUE_RE.test(paren)) noteSkipped(line.inline, "In parentheses");
          } else {
            beatLines.push(line.inline);
          }
        }
      } else if (step.effects.includes("append-line") && step.state.beat === "narration") {
        const paren = standaloneParenText(line.text);
        if (paren !== null) {
          if (!STAGE_CUE_RE.test(paren)) noteSkipped(line.text, "In parentheses");
        } else {
          beatLines.push(line.text);
        }
      } else if (line.cls === "prose" && !line.hashed && state.phase !== "beat") {
        const paren = standaloneParenText(line.text);
        if (paren !== null) {
          if (!STAGE_CUE_RE.test(paren)) noteSkipped(line.text, "In parentheses");
        } else {
          const cleaned = cleanSpokenNotes(cleanStoryParagraph(line.text));
          if (cleaned) noteSkipped(cleaned, "Outside a narration section");
        }
      }
      state = step.state;
    }
    flushNarration();
    return { spoken, skipped };
  }

  // Hybrid plain-text / lightweight-notes mode: no explicit [NARRATION]/VO: tags exist.
  // Keep every plain-text sentence, strip visual/on-screen/stage notes, and surface unclear lines.
  let phase = STORY_START;
  let paragraphLines: string[] = [];
  let inCodeFence = false;
  let skipAttachedBlock = false;

  const flushParagraph = () => {
    const text = cleanSpokenNotes(cleanStoryParagraph(paragraphLines.join(" ")));
    paragraphLines = [];
    if (text) spoken.push(text);
    phase = STORY_START;
  };

  for (let index = 0; index < lines.length; index++) {
    const rawLine = lines[index];
    const trimmed = rawLine.trim();

    if (trimmed.startsWith("```")) {
      flushParagraph();
      skipAttachedBlock = false;
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    if (!trimmed) {
      flushParagraph();
      skipAttachedBlock = false;
      continue;
    }

    const sp = classifyScreenplayLine(rawLine, { next: lines[index + 1] });
    if (sp.cls === "note") {
      flushParagraph();
      if (sp.note === "production-notes") break;
      skipAttachedBlock = false;
      continue;
    }
    if (sp.cls === "tag" && sp.beat !== "narration") {
      flushParagraph();
      // If a Visual: / [VISUAL] / [ON SCREEN] tag has no inline text, its attached lines before a blank line belong to it.
      skipAttachedBlock = !sp.inline;
      continue;
    }

    if (skipAttachedBlock) continue;

    const paren = standaloneParenText(trimmed);
    if (paren !== null) {
      flushParagraph();
      if (!STAGE_CUE_RE.test(paren)) noteSkipped(trimmed, "In parentheses");
      continue;
    }

    const boldLabel = matchBoldSpokenLabel(trimmed);
    if (boldLabel) {
      flushParagraph();
      const cleanedInline = cleanSpokenNotes(cleanStoryParagraph(boldLabel.inline));
      if (cleanedInline) {
        paragraphLines.push(boldLabel.inline);
        phase = "paragraph";
      }
      continue;
    }

    const storyLine = classifyStoryLine(rawLine, { paragraphStart: phase === STORY_START, next: lines[index + 1] });
    const step = stepStory(phase, storyLine);
    for (const effect of step.effects) {
      if (effect === "flush-paragraph") flushParagraph();
      else if (effect === "report-heading") noteSkipped(storyLine.text, "Looks like a heading");
      else if (effect === "append-line") paragraphLines.push(storyLine.text);
    }
    phase = step.phase;
  }
  flushParagraph();
  return { spoken, skipped };
}

/**
 * Extracts strictly the spoken NARRATION dialogue from a Claude/legacy screenplay or plain story,
 * one paragraph per beat, guaranteed to contain zero VISUAL, ON SCREEN, or stage-direction text.
 */
export function extractSpokenBlocks(raw: string): string[] {
  return extractSpokenWithSkipped(raw).spoken;
}

/** The most chapters a film has; more sections than this are grouped evenly into chapters. */
export const MAX_CHAPTERS = 12;

// Maps each used section index (sorted, unique) to its chapter: one chapter per section up to MAX_CHAPTERS, else evenly grouped.
// The film compiler (pipeline/design.ts) and the chapter breaths of the narration both use it, so their chapters agree.
export function chaptersBySection(usedSections: readonly number[]): Map<number, number> {
  const count = Math.min(MAX_CHAPTERS, usedSections.length);
  return new Map(usedSections.map((sIdx, i): [number, number] => [sIdx, Math.min(count - 1, Math.floor((i * count) / usedSections.length))]));
}

/** Identifies which spoken narration beats mark the beginning of a new chapter in a Claude screenplay. */
export function detectChapterStartsFromScript(raw: string): boolean[] {
  const sections = parseClaudeScript(raw);
  const beats: Array<{ sectionIndex: number; text: string }> = [];
  sections.forEach((section, sectionIndex) => {
    for (const beat of section.beats) {
      if (beat.type === "narration" && beat.text.trim()) {
        beats.push({ sectionIndex, text: beat.text.trim() });
      }
    }
  });

  const usedSections = [...new Set(beats.map((b) => b.sectionIndex))].sort((a, b) => a - b);
  if (usedSections.length <= 1) {
    return new Array(beats.length).fill(false);
  }

  const chapterIndexBySection = chaptersBySection(usedSections);

  let lastChapterIdx = -1;
  return beats.map((b, i) => {
    const chapterIdx = chapterIndexBySection.get(b.sectionIndex) ?? 0;
    const isStart = i === 0 || chapterIdx !== lastChapterIdx;
    lastChapterIdx = chapterIdx;
    return isStart;
  });
}

/** Spoken pace the duration estimates assume at voice speed 1. */
export const SPOKEN_WORDS_PER_MINUTE = 150;

/**
 * Estimates how long a narration line takes to say, from its word count, the chosen voice speed
 * (1 is normal, below 1 is slower) and a natural breathing buffer. Pure, so the studio, the pipeline
 * and the tests all agree on one number before any audio exists.
 */
export function estimateNarrationSeconds(narrationText: string, speed = 1): number {
  const words = narrationText.split(/\s+/).filter(Boolean).length;
  const pace = Math.min(2, Math.max(0.5, Number.isFinite(speed) && speed > 0 ? speed : 1));
  const spokenSec = (words / (SPOKEN_WORDS_PER_MINUTE * pace)) * 60;
  const breathingBuffer = 0.5 + Math.min(0.3, words * 0.01);
  return Math.max(0.5, Math.min(90, Number((spokenSec + breathingBuffer).toFixed(2))));
}

/**
 * What every agent-facing prompt says about the user's script, in one place so no instruction can drift back
 * to asking for a reformat. The user's story is already converted (deterministically, by Aideos) before any
 * agent is involved, and the voice-over is stored per line.
 */
export const STORY_SCRIPT_RULES =
  "The script is the user's own story, already converted by Aideos into the internal tagged structure (one NARRATION line per paragraph, empty VISUAL and ON SCREEN slots). " +
  "Fill only the VISUAL and ON SCREEN slots. Keep the user's narration as it is: it needs no reformatting, restructuring or retagging, and its voice-over must not be regenerated. " +
  "You may edit or write narration when asked, including the whole script from a topic or an empty project; every narration change is recorded in the visible change list, and only the lines you changed are re-recorded.";
