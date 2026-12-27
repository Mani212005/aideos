/**
 * File Description: Keeps the newest words of the conversation in sight. It follows whatever makes the conversation grow or its place smaller, and lets go as soon as the owner scrolls up to read. A new message takes them down again, and so does scrolling to the end.
 * Inputs and outputs: the id of the newest message -> refs for the scrolling element and for what it holds.
 * Used by: editor/src/components/chat/FilmChat.tsx.
 */

import { useEffect, useLayoutEffect, useRef } from "react";

/** How far from the end still counts as the end (px). */
const AT_END_PX = 40;

/** Follows a growing list down. */
export function useFollowDown(newest: string | undefined) {
  const log = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  useLayoutEffect(() => {
    following.current = true;
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [newest]);

  useEffect(() => {
    const node = log.current, held = content.current;
    if (!node || !held) return;
    let top = node.scrollTop;
    // Growing content moves the end away without anybody scrolling, so only a move up lets go.
    const onScroll = () => {
      if (node.scrollHeight - node.scrollTop - node.clientHeight < AT_END_PX) following.current = true;
      else if (node.scrollTop < top) following.current = false;
      top = node.scrollTop;
    };
    const sizes = new ResizeObserver(() => {
      if (following.current) node.scrollTop = node.scrollHeight;
    });
    node.addEventListener("scroll", onScroll, { passive: true });
    sizes.observe(node);
    sizes.observe(held);
    return () => {
      node.removeEventListener("scroll", onScroll);
      sizes.disconnect();
    };
  }, []);

  return { log, content };
}
