/**
 * File Description: How wide the owner made the chat panel: the limits for a window, and keeping the choice in this browser.
 * Inputs and outputs: a wanted width, the window's width and a storage -> the width the panel may have; null stands for the normal width.
 * Used by: editor/src/components/chat/ChatEdge.tsx, backend/chatWidth.test.ts.
 */

const CHAT_WIDTH_KEY = "aideos.chatWidth";
export const MIN_CHAT_WIDTH = 280;
const MAX_CHAT_WIDTH = 720;
/** The largest part of the window the chat may take, so the page beside it stays usable. */
const MAX_SHARE = 0.5;

/** The widest the chat may be in a window of this width. The panel's CSS in FilmChat.tsx says the same. */
export function maxChatWidth(windowWidth: number): number {
  return Math.max(MIN_CHAT_WIDTH, Math.min(MAX_CHAT_WIDTH, Math.floor(windowWidth * MAX_SHARE)));
}

/** A wanted width held between the limits. */
export function clampChatWidth(width: number, windowWidth: number): number {
  return Math.round(Math.max(MIN_CHAT_WIDTH, Math.min(maxChatWidth(windowWidth), width)));
}

/** The remembered width, or null for the normal one. A kept width stays as it was chosen; a small window only shows less of it. */
export function readChatWidth(storage: Pick<Storage, "getItem">): number | null {
  const kept = Number(storage.getItem(CHAT_WIDTH_KEY));
  return Number.isFinite(kept) && kept >= MIN_CHAT_WIDTH ? Math.min(MAX_CHAT_WIDTH, Math.round(kept)) : null;
}

/** Remembers a width, or forgets it for null. */
export function keepChatWidth(storage: Pick<Storage, "setItem" | "removeItem">, width: number | null): void {
  if (width === null) storage.removeItem(CHAT_WIDTH_KEY);
  else storage.setItem(CHAT_WIDTH_KEY, String(width));
}
