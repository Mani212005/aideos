/**
 * File Description: The right edge of the chat panel, dragged or moved with the arrow keys to make the panel wider or narrower; a double click goes back to the normal width. While dragging only a style value changes, so nothing on the page draws again but the layout.
 * Inputs and outputs: the panel before this edge and the pointer or keys -> the width of the panel, remembered in this browser.
 * Used by: editor/src/App.tsx.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { clampChatWidth, keepChatWidth, maxChatWidth, MIN_CHAT_WIDTH, readChatWidth } from "../../state/chatWidth";

const STEP = 20;

// Puts a width on the page for the panel to read; null gives it back its normal width.
function show(width: number | null) {
  const { style } = document.documentElement;
  if (width === null) style.removeProperty("--chat-width");
  else style.setProperty("--chat-width", `${width}px`);
}

export function ChatEdge() {
  const edge = useRef<HTMLDivElement>(null);
  const drag = useRef<{ left: number; width: number } | null>(null);
  const [now, setNow] = useState(MIN_CHAT_WIDTH);
  const [most, setMost] = useState(() => maxChatWidth(window.innerWidth));
  const panel = () => edge.current?.previousElementSibling ?? null;

  useLayoutEffect(() => show(readChatWidth(localStorage)), []);
  // The panel is what has a width: the window changes it too.
  useEffect(() => {
    const aside = panel();
    if (!aside) return;
    const measure = () => {
      setNow(Math.round(aside.getBoundingClientRect().width));
      setMost(maxChatWidth(window.innerWidth));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(aside);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const choose = (width: number | null) => {
    show(width);
    keepChatWidth(localStorage, width);
  };
  const end = () => {
    if (!drag.current) return;
    keepChatWidth(localStorage, drag.current.width);
    drag.current = null;
    document.body.style.userSelect = "";
  };

  return (
    <div
      ref={edge}
      role="separator"
      aria-orientation="vertical"
      aria-label="Chat width"
      aria-valuenow={now}
      aria-valuemin={MIN_CHAT_WIDTH}
      aria-valuemax={most}
      tabIndex={0}
      title="Drag to resize the chat. Double click for the normal width."
      className="group relative z-10 -ml-1 -mr-1 hidden w-2 shrink-0 cursor-col-resize touch-none select-none md:block"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const left = panel()?.getBoundingClientRect().left ?? 0;
        drag.current = { left, width: now };
        document.body.style.userSelect = "none";
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        drag.current.width = clampChatWidth(event.clientX - drag.current.left, window.innerWidth);
        show(drag.current.width);
      }}
      onPointerUp={end}
      onLostPointerCapture={end}
      onDoubleClick={() => choose(null)}
      onKeyDown={(event) => {
        const to = { ArrowLeft: now - STEP, ArrowRight: now + STEP, Home: MIN_CHAT_WIDTH, End: most }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        choose(clampChatWidth(to, window.innerWidth));
      }}
    >
      <span aria-hidden className="absolute left-1/2 top-1/2 h-9 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-line group-hover:bg-select group-focus-visible:bg-select group-active:bg-select" />
    </div>
  );
}
