/**
 * File Description: Pure Paper Page document model. Converts between stored screenplay markdown (script.md or reel/script.md) and paragraph-grouped numbered lines with Visual/On-screen notes and "not read aloud" items, plus line/paragraph editing and reading time helpers.
 * Inputs and outputs: Raw script markdown or PaperDoc mutations -> PaperDoc, serialized tagged markdown, flat numbered lines, and TeleprompterLine decks.
 * Used by: editor/src/components/paper/PaperPage.tsx and editor/src/components/paper/PaperNotesPane.tsx.
 */

import {
  extractSpokenWithSkipped,
  hasScreenplayTags,
  plainTextToTaggedScript,
  type SkippedSpokenLine,
} from "../../../../backend/scriptIntake";
import { scriptToStory, storyToScript, type StorySection } from "../../../../backend/storyScript";
import type { TeleprompterLine } from "../../../../backend/audio/voiceBooth/teleprompterDecks";
import { editWritten, stripSpokenMarkup } from "../../../../src/dl/spokenMarkup";

const SPEAKING_WPM = 150;

interface PaperLine {
  id: string;
  /** Visible text as typed by the user (preserving any spoken-markup mapping via rawNarration when present). */
  text: string;
}

export interface PaperParagraph {
  id: string;
  sectionId: string;
  title: string;
  timeStart?: string;
  timeEnd?: string;
  visual: string;
  onScreen: string;
  /** Raw narration preserved when the paragraph had {written|spoken} pronunciation markup. */
  rawMarkup?: string;
  lines: PaperLine[];
}

export interface PaperDoc {
  paragraphs: PaperParagraph[];
  notReadAloud: SkippedSpokenLine[];
}

export interface FlatPaperLine {
  id: string;
  text: string;
  paragraphIndex: number;
  lineInParagraph: number;
  globalIndex: number;
  isParagraphBreak: boolean;
}

let lineSeq = 0;
function nextLineId(prefix = "ln"): string {
  lineSeq += 1;
  return `${prefix}-${lineSeq}`;
}

/** Splits a long single-line paragraph into readable sentence lines while keeping short lines intact. */
function splitLongSentences(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [""];
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length <= 18) return [trimmed];
  // Protect common abbreviations (Mr., Dr., a.m., p.m., U.S.) and decimals before splitting.
  const sentences: string[] = [];
  let buf = "";
  const tokens = trimmed.split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    buf = buf ? `${buf} ${tok}` : tok;
    const endsSentence = /[.!?।]["'”’)\]]*$/.test(tok) && !/^(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|a\.m|p\.m|U\.S|U\.K)\.$/i.test(tok);
    if (endsSentence && i < tokens.length - 1) {
      sentences.push(buf);
      buf = "";
    }
  }
  if (buf) sentences.push(buf);
  return sentences.length > 0 ? sentences : [trimmed];
}

/** Extracts raw newline-preserved lines for each [NARRATION] block in a tagged script, in order. */
function rawNarrationLinesByBeat(rawScript: string): string[][] {
  if (!hasScreenplayTags(rawScript)) return [];
  const blocks: string[][] = [];
  const lines = rawScript.split(/\r?\n/);
  let inNarration = false;
  let current: string[] = [];
  const flush = () => {
    if (inNarration) {
      const cleaned = current.map((l) => l.trim()).filter(Boolean);
      if (cleaned.length > 0) blocks.push(cleaned);
    }
    inNarration = false;
    current = [];
  };
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^#{1,3}\s+/.test(trimmed) || /^---+$/.test(trimmed)) {
      flush();
      continue;
    }
    const bracket = trimmed.match(/^\[(VISUAL|NARRATION|NARRATOR|VOICEOVER|VO|ON[-\s]?SCREEN(?:\s+TEXT)?)\]\s*(.*)$/i);
    if (bracket) {
      flush();
      const tag = bracket[1].toUpperCase();
      if (tag.startsWith("NARRAT") || tag === "VOICEOVER" || tag === "VO") {
        inNarration = true;
        if (bracket[2].trim()) current.push(bracket[2].trim());
      }
      continue;
    }
    if (/^\*{0,2}(?:VISUAL|ON[-\s]SCREEN|VO|Voiceover|Narrator|Narration|SFX|AUDIO|MUSIC|CAMERA)\s*(?::\*{0,2}|\*{0,2}:)/i.test(trimmed)) {
      const vo = trimmed.match(/^\*{0,2}(?:VO|Voiceover|Narrator|Narration)\s*(?:\([^)]*\))?\s*(?::\*{0,2}|\*{0,2}:)\s*(.*)$/i);
      flush();
      if (vo) {
        inNarration = true;
        if (vo[1].trim()) current.push(vo[1].trim());
      }
      continue;
    }
    if (inNarration) {
      if (trimmed) current.push(trimmed);
    }
  }
  flush();
  return blocks;
}

/** Removes inline bracket/stage-cue notes while keeping dialogue quotes intact for editing on the Paper Page. */
function cleanEditableSpokenLine(rawLine: string): string {
  const visible = stripSpokenMarkup(rawLine).trim();
  if (!visible) return "";
  // Rely on the one shared spoken rule to drop standalone stage cues and unclear lines (already in notReadAloud).
  if (extractSpokenWithSkipped(`[NARRATION]\n${visible}`).spoken.length === 0) return "";
  return visible
    .replace(/\s*\[[^\]\n]{1,160}\]\s*/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Parses raw script markdown (script.md or reel/script.md) into a PaperDoc with numbered lines, notes and skipped lines. */
export function parsePaperDoc(rawScript: string): PaperDoc {
  if (!rawScript || !rawScript.trim()) {
    return { paragraphs: [], notReadAloud: [] };
  }
  const { skipped } = extractSpokenWithSkipped(rawScript);
  const sections = scriptToStory(rawScript);
  const rawBeats = rawNarrationLinesByBeat(rawScript);

  const paragraphs: PaperParagraph[] = [];
  let beatIdx = 0;

  for (const section of sections) {
    for (const para of section.paragraphs) {
      const rawBeat = rawBeats[beatIdx];
      beatIdx += 1;
      const hasMarkup = /\{[^|{}]+\|[^|{}]+\}/.test(para.narration);
      const written = stripSpokenMarkup(para.narration).trim();
      let splitLines: string[];
      if (rawBeat && rawBeat.length > 1 && !hasMarkup) {
        splitLines = rawBeat
          .map(cleanEditableSpokenLine)
          .filter(Boolean);
      } else {
        const cleaned = hasMarkup ? written : cleanEditableSpokenLine(written);
        splitLines = cleaned.includes("\n")
          ? cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
          : splitLongSentences(cleaned);
      }
      if (splitLines.length === 0) continue;
      paragraphs.push({
        id: para.id || nextLineId("p"),
        sectionId: section.id,
        title: section.title,
        timeStart: section.timeStart,
        timeEnd: section.timeEnd,
        visual: para.visual.filter((v) => v.trim()).join("\n"),
        onScreen: para.onScreen.filter((v) => v.trim()).join("\n"),
        rawMarkup: hasMarkup ? para.narration : undefined,
        lines: splitLines.map((text) => ({ id: nextLineId("ln"), text })),
      });
    }
  }

  return { paragraphs, notReadAloud: skipped };
}

/** Creates a fresh PaperDoc with a single empty line ready to type. */
export function emptyPaperDoc(): PaperDoc {
  return {
    paragraphs: [
      {
        id: nextLineId("p"),
        sectionId: "part-1",
        title: "Part 1",
        visual: "",
        onScreen: "",
        lines: [{ id: nextLineId("ln"), text: "" }],
      },
    ],
    notReadAloud: [],
  };
}

/** Serializes a PaperDoc back to the internal tagged screenplay markdown stored in script.md / reel/script.md. */
export function serializePaperDoc(doc: PaperDoc): string {
  const nonEmptyParagraphs = doc.paragraphs.filter(
    (p) => p.lines.some((l) => l.text.trim()) || p.visual.trim() || p.onScreen.trim(),
  );
  if (nonEmptyParagraphs.length === 0) return "";

  const sections: StorySection[] = [];
  for (let i = 0; i < nonEmptyParagraphs.length; i++) {
    const p = nonEmptyParagraphs[i];
    const joinedVisible = p.lines
      .map((l) => l.text.trim())
      .filter(Boolean)
      .join("\n");
    const narration = p.rawMarkup
      ? editWritten(p.rawMarkup, joinedVisible.replace(/\s*\n+\s*/g, " "))
      : joinedVisible;
    const visual = p.visual.split("\n").map((s) => s.trim()).filter(Boolean);
    const onScreen = p.onScreen.split("\n").map((s) => s.trim()).filter(Boolean);
    const prev = sections[sections.length - 1];
    if (prev && prev.id === p.sectionId) {
      prev.paragraphs.push({ id: p.id, narration, visual, onScreen });
    } else {
      sections.push({
        id: p.sectionId || `part-${i + 1}`,
        title: p.title || `Part ${i + 1}`,
        timeStart: p.timeStart,
        timeEnd: p.timeEnd,
        paragraphs: [{ id: p.id, narration, visual, onScreen }],
      });
    }
  }
  return storyToScript(sections);
}

/** Flattens a PaperDoc into ordered numbered lines with paragraph break markers. */
export function flattenPaperLines(doc: PaperDoc): FlatPaperLine[] {
  const result: FlatPaperLine[] = [];
  let globalIndex = 0;
  doc.paragraphs.forEach((para, paragraphIndex) => {
    para.lines.forEach((line, lineInParagraph) => {
      result.push({
        id: line.id,
        text: line.text,
        paragraphIndex,
        lineInParagraph,
        globalIndex,
        isParagraphBreak: paragraphIndex > 0 && lineInParagraph === 0,
      });
      globalIndex += 1;
    });
  });
  return result;
}

/** Builds a TeleprompterLine deck from all non-empty spoken lines in the PaperDoc. */
export function paperDocToDeck(doc: PaperDoc, prefix: "long" | "short"): TeleprompterLine[] {
  const flat = flattenPaperLines(doc).filter((l) => l.text.trim().length > 0);
  return flat.map((line, index) => {
    const wordCount = line.text.trim().split(/\s+/).filter(Boolean).length;
    const estimatedSec = Number(((wordCount / SPEAKING_WPM) * 60).toFixed(1));
    return {
      id: `${prefix}-${index + 1}`,
      text: line.text.trim(),
      wordCount,
      estimatedSec,
    };
  });
}

/** Counts spoken words and estimated reading time in seconds across the document. */
export function paperReadingStats(doc: PaperDoc): { wordCount: number; lineCount: number; estimatedSec: number } {
  let wordCount = 0;
  let lineCount = 0;
  for (const para of doc.paragraphs) {
    for (const line of para.lines) {
      const trimmed = line.text.trim();
      if (!trimmed) continue;
      lineCount += 1;
      wordCount += trimmed.split(/\s+/).filter(Boolean).length;
    }
  }
  return {
    wordCount,
    lineCount,
    estimatedSec: Math.ceil((wordCount / SPEAKING_WPM) * 60),
  };
}

/** Formats seconds as m:ss (e.g. "0:42", "1:03"). */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/** Formats a 1-based line number as 2+ digits ("01", "02", "10", "100"). */
export function padLineNumber(n: number): string {
  return String(n).padStart(2, "0");
}

/** Updates one line's text without mutating the previous PaperDoc. */
export function updateLineText(doc: PaperDoc, paragraphIndex: number, lineInParagraph: number, text: string): PaperDoc {
  return {
    ...doc,
    paragraphs: doc.paragraphs.map((para, pi) =>
      pi !== paragraphIndex
        ? para
        : {
            ...para,
            lines: para.lines.map((ln, li) => (li !== lineInParagraph ? ln : { ...ln, text })),
          },
    ),
  };
}

/** Updates Visual or On-screen notes on one paragraph. */
export function updateParagraphNotes(
  doc: PaperDoc,
  paragraphIndex: number,
  patch: Partial<Pick<PaperParagraph, "visual" | "onScreen">>,
): PaperDoc {
  return {
    ...doc,
    paragraphs: doc.paragraphs.map((para, pi) => (pi !== paragraphIndex ? para : { ...para, ...patch })),
  };
}

/** Splits a line at cursorOffset on Enter. Pressing Enter on an empty line starts a new paragraph. */
export function splitLineOnEnter(
  doc: PaperDoc,
  paragraphIndex: number,
  lineInParagraph: number,
  cursorOffset: number,
): { doc: PaperDoc; focusLineId: string } {
  const para = doc.paragraphs[paragraphIndex];
  if (!para) {
    const fresh = emptyPaperDoc();
    return { doc: fresh, focusLineId: fresh.paragraphs[0].lines[0].id };
  }
  const line = para.lines[lineInParagraph];
  if (!line) return { doc, focusLineId: para.lines[0]?.id ?? "" };

  // Pressing Enter on an empty line (that isn't the sole line of a paragraph) promotes it to a new paragraph.
  if (!line.text.trim() && para.lines.length > 1) {
    const beforeLines = para.lines.slice(0, lineInParagraph);
    const afterLines = para.lines.slice(lineInParagraph + 1);
    const newLineId = nextLineId("ln");
    const nextParagraphs = [...doc.paragraphs];
    if (beforeLines.length > 0) {
      nextParagraphs[paragraphIndex] = { ...para, lines: beforeLines };
      const newPara: PaperParagraph = {
        id: nextLineId("p"),
        sectionId: `part-${nextParagraphs.length + 1}`,
        title: `Part ${nextParagraphs.length + 1}`,
        visual: "",
        onScreen: "",
        lines: [{ id: newLineId, text: "" }, ...afterLines],
      };
      nextParagraphs.splice(paragraphIndex + 1, 0, newPara);
      return { doc: { ...doc, paragraphs: nextParagraphs }, focusLineId: newLineId };
    }
  }

  const head = line.text.slice(0, cursorOffset);
  const tail = line.text.slice(cursorOffset);
  const newLineId = nextLineId("ln");
  const nextLines = [...para.lines];
  nextLines[lineInParagraph] = { ...line, text: head };
  nextLines.splice(lineInParagraph + 1, 0, { id: newLineId, text: tail });

  const nextParagraphs = doc.paragraphs.map((p, pi) => (pi === paragraphIndex ? { ...p, lines: nextLines } : p));
  return { doc: { ...doc, paragraphs: nextParagraphs }, focusLineId: newLineId };
}

/** Splits into a new paragraph below the current line (Shift+Enter or explicit action). */
export function startNewParagraphBelow(
  doc: PaperDoc,
  paragraphIndex: number,
  lineInParagraph: number,
  cursorOffset: number,
): { doc: PaperDoc; focusLineId: string } {
  const para = doc.paragraphs[paragraphIndex];
  if (!para) {
    const fresh = emptyPaperDoc();
    return { doc: fresh, focusLineId: fresh.paragraphs[0].lines[0].id };
  }
  const line = para.lines[lineInParagraph];
  const head = line.text.slice(0, cursorOffset);
  const tail = line.text.slice(cursorOffset);
  const stayLines = [...para.lines.slice(0, lineInParagraph), { ...line, text: head }];
  const moveLines = para.lines.slice(lineInParagraph + 1);
  const newLineId = nextLineId("ln");
  const newPara: PaperParagraph = {
    id: nextLineId("p"),
    sectionId: `part-${doc.paragraphs.length + 1}`,
    title: `Part ${doc.paragraphs.length + 1}`,
    visual: "",
    onScreen: "",
    lines: [{ id: newLineId, text: tail }, ...moveLines],
  };
  const nextParagraphs = [...doc.paragraphs];
  nextParagraphs[paragraphIndex] = { ...para, lines: stayLines };
  nextParagraphs.splice(paragraphIndex + 1, 0, newPara);
  return { doc: { ...doc, paragraphs: nextParagraphs }, focusLineId: newLineId };
}

/** Removes an empty line or merges a line at offset 0 with the previous line on Backspace. */
export function mergeOrRemoveOnBackspace(
  doc: PaperDoc,
  paragraphIndex: number,
  lineInParagraph: number,
): { doc: PaperDoc; focusLineId: string; caretOffset: number } | null {
  const para = doc.paragraphs[paragraphIndex];
  if (!para) return null;
  const line = para.lines[lineInParagraph];
  if (!line) return null;

  // First line in the whole document: nothing before it.
  if (paragraphIndex === 0 && lineInParagraph === 0) return null;

  if (lineInParagraph > 0) {
    const prev = para.lines[lineInParagraph - 1];
    const caretOffset = prev.text.length;
    const mergedText = line.text ? (prev.text ? `${prev.text} ${line.text}` : line.text) : prev.text;
    const nextLines = para.lines.filter((_, li) => li !== lineInParagraph);
    nextLines[lineInParagraph - 1] = { ...prev, text: mergedText };
    const nextParagraphs = doc.paragraphs.map((p, pi) => (pi === paragraphIndex ? { ...p, lines: nextLines } : p));
    return { doc: { ...doc, paragraphs: nextParagraphs }, focusLineId: prev.id, caretOffset };
  }

  // First line of paragraph > 0: merge into the previous paragraph.
  const prevPara = doc.paragraphs[paragraphIndex - 1];
  const prevLast = prevPara.lines[prevPara.lines.length - 1];
  const caretOffset = prevLast.text.length;
  const nextParagraphs = [...doc.paragraphs];

  if (!line.text) {
    const remaining = para.lines.slice(1);
    if (remaining.length === 0) {
      nextParagraphs.splice(paragraphIndex, 1);
    } else {
      nextParagraphs[paragraphIndex] = { ...para, lines: remaining };
    }
    return { doc: { ...doc, paragraphs: nextParagraphs }, focusLineId: prevLast.id, caretOffset };
  }

  const mergedPrevLines = [
    ...prevPara.lines.slice(0, -1),
    { ...prevLast, text: prevLast.text ? `${prevLast.text} ${line.text}` : line.text },
    ...para.lines.slice(1),
  ];
  nextParagraphs[paragraphIndex - 1] = {
    ...prevPara,
    visual: [prevPara.visual, para.visual].filter(Boolean).join("\n"),
    onScreen: [prevPara.onScreen, para.onScreen].filter(Boolean).join("\n"),
    lines: mergedPrevLines,
  };
  nextParagraphs.splice(paragraphIndex, 1);
  return { doc: { ...doc, paragraphs: nextParagraphs }, focusLineId: prevLast.id, caretOffset };
}

/** Inserts pasted multi-line or tagged text cleanly into the document at the focused line. */
export function insertPastedText(
  doc: PaperDoc,
  paragraphIndex: number,
  lineInParagraph: number,
  rawPaste: string,
): PaperDoc {
  const cleaned = rawPaste.trim();
  if (!cleaned) return doc;
  const parsed = parsePaperDoc(hasScreenplayTags(cleaned) ? cleaned : plainTextToTaggedScript(cleaned));
  if (parsed.paragraphs.length === 0) return doc;

  // If the current document is empty (one blank line), replace it cleanly.
  const flat = flattenPaperLines(doc);
  if (flat.every((l) => !l.text.trim())) {
    return parsed;
  }

  const nextParagraphs = [...doc.paragraphs];
  const para = nextParagraphs[paragraphIndex];
  if (!para) return { ...doc, paragraphs: [...doc.paragraphs, ...parsed.paragraphs] };

  const currentLine = para.lines[lineInParagraph];
  if (parsed.paragraphs.length === 1 && !currentLine.text.trim()) {
    const nextLines = [...para.lines];
    nextLines.splice(lineInParagraph, 1, ...parsed.paragraphs[0].lines);
    nextParagraphs[paragraphIndex] = { ...para, lines: nextLines };
    return { ...doc, paragraphs: nextParagraphs };
  }

  nextParagraphs.splice(paragraphIndex + 1, 0, ...parsed.paragraphs);
  return {
    ...doc,
    paragraphs: nextParagraphs,
    notReadAloud: [...doc.notReadAloud, ...parsed.notReadAloud],
  };
}

/** Restores a skipped "not read aloud" line back into the script as a real spoken line. */
export function restoreSkippedLine(doc: PaperDoc, itemId: string): { doc: PaperDoc; restoredLineId: string | null } {
  const item = doc.notReadAloud.find((s) => s.id === itemId);
  if (!item) return { doc, restoredLineId: null };
  const remaining = doc.notReadAloud.filter((s) => s.id !== itemId);
  const cleanText = item.text.replace(/^\((.+)\)$/, "$1").trim() || item.text.trim();
  const newLineId = nextLineId("ln");
  const newPara: PaperParagraph = {
    id: nextLineId("p"),
    sectionId: `part-${doc.paragraphs.length + 1}`,
    title: `Part ${doc.paragraphs.length + 1}`,
    visual: "",
    onScreen: "",
    lines: [{ id: newLineId, text: cleanText }],
  };
  const nextParagraphs = [...doc.paragraphs];
  const insertAt = Math.max(0, Math.min(item.insertIndex, nextParagraphs.length));
  nextParagraphs.splice(insertAt, 0, newPara);
  return { doc: { paragraphs: nextParagraphs, notReadAloud: remaining }, restoredLineId: newLineId };
}
