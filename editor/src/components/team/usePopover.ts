/**
 * File Description: How the small windows of the agent screens behave: they open beside their button, stay on the screen, close with Escape or a click elsewhere, give the focus back to the button, and are walked with the arrow keys.
 * Inputs and outputs: none -> the open state, the refs of the parts, and the key handlers.
 * Used by: editor/src/components/team/SeatPicker.tsx, editor/src/components/team/SmallChoice.tsx, editor/src/components/team/Connect.tsx.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

/** The least room between the window and the edge of the screen. */
const EDGE_PX = 12;

/** Moves the focus with the arrow keys: up and down in a part marked data-column, left and right between such parts. */
export function onArrows(event: KeyboardEvent<HTMLElement>): void {
  if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
  const buttonsOf = (column: Element) => [...column.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const columns = [...event.currentTarget.querySelectorAll("[data-column]")];
  const at = columns.findIndex((column) => column.contains(document.activeElement));
  if (at < 0) return;
  event.preventDefault();
  // A small window inside a list keeps its keys to itself.
  event.stopPropagation();
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    const column = columns[at + (event.key === "ArrowRight" ? 1 : -1)];
    if (column) (column.querySelector<HTMLButtonElement>('[aria-checked="true"]:not(:disabled)') ?? buttonsOf(column)[0])?.focus();
    return;
  }
  const buttons = buttonsOf(columns[at]);
  const now = buttons.indexOf(document.activeElement as HTMLButtonElement);
  buttons[(now + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
}

/** One small window and its button. */
export function usePopover() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pane = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const node = pane.current;
    if (!open || !node) return;
    const place = () => {
      node.style.transform = "";
      const { left, right } = node.getBoundingClientRect();
      const over = Math.max(0, right + EDGE_PX - document.documentElement.clientWidth) || Math.min(0, left - EDGE_PX);
      if (over) node.style.transform = `translateX(${-over}px)`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    (pane.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]:not(:disabled)') ?? pane.current?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus();
    // A long list opens at what is chosen.
    for (const chosen of pane.current?.querySelectorAll('[aria-checked="true"]') ?? []) chosen.scrollIntoView({ block: "nearest" });
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (!open || event.key !== "Escape") return;
    // Only this window closes, not the one it stands in.
    event.stopPropagation();
    close();
  };
  // Tab leaves the window, so it closes behind the focus.
  const onBlur = (event: React.FocusEvent) => {
    if (open && event.relatedTarget && !root.current?.contains(event.relatedTarget as Node)) setOpen(false);
  };
  return { open, setOpen, close, root, button, pane, onKeyDown, onBlur };
}
