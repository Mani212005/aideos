/**
 * File Description: The inline pronunciation markup of a script, `{written|spoken}`: what a viewer reads, and what the voice says when that differs.
 * Inputs and outputs: script text with markup -> the written text alone.
 * Used by: backend/narrationPronunciation.ts, editor/src/utils/sceneName.ts, editor/src/components/{DesignView,ClipInspector}.tsx. It also runs in the browser.
 */

/** Matches one `{written|spoken}` pair. */
export const INLINE_SPOKEN_RE = /\{([^|}]*)\|([^}]*)\}/g;

/** The text as it is read on screen: every pair becomes its written part. */
export function stripSpokenMarkup(text: string): string {
  return text.replace(INLINE_SPOKEN_RE, "$1");
}
