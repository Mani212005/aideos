/**
 * File Description: The inline pronunciation markup of a script, `{written|spoken}`: what a viewer reads, and what the voice says when that differs.
 * Inputs and outputs: script text with markup -> the written text alone, its pairs, or the same text after an edit made in the written text.
 * Used by: backend/narrationPronunciation.ts, backend/pipeline/recordedNarration.ts, editor/src/utils/sceneName.ts, editor/src/components/{DesignView,ClipInspector,ScriptEditor,ReelPanel}.tsx. It also runs in the browser.
 */

/** Matches one `{written|spoken}` pair. */
export const INLINE_SPOKEN_RE = /\{([^|}]*)\|([^}]*)\}/g;

/** The text as it is read on screen: every pair becomes its written part. */
export function stripSpokenMarkup(text: string): string {
  return text.replace(INLINE_SPOKEN_RE, "$1");
}

/** The pairs of a text, in order: what is written and what is said for it. */
export function spokenPairs(text: string): Array<{ written: string; spoken: string }> {
  return [...text.matchAll(INLINE_SPOKEN_RE)].map(([, written, spoken]) => ({ written, spoken }));
}

/**
 * Applies an edit made in the written text to the text with its markup. Everything before and after the changed
 * part keeps its markup; a pair the edit touches is replaced by what was typed.
 */
export function editWritten(marked: string, next: string): string {
  const before = stripSpokenMarkup(marked);
  let head = 0;
  while (head < before.length && head < next.length && before[head] === next[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < next.length - head && before[before.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  const changedTo = before.length - tail;

  // Walks the marked text piece by piece (a pair, or one plain character) with its place in the written text.
  let start = "";
  let end = "";
  let written = 0;
  let headKept = 0;
  let tailKept = before.length;
  for (const [piece, pairWritten] of marked.matchAll(/\{([^|}]*)\|[^}]*\}|[^]/g)) {
    const from = written;
    written += (pairWritten ?? piece).length;
    if (written <= head) {
      start += piece;
      headKept = written;
    } else if (from >= changedTo) {
      if (!end) tailKept = from;
      end += piece;
    }
  }
  return start + next.slice(headKept, next.length - (before.length - tailKept)) + end;
}
