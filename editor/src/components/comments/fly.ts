/**
 * File Description: Lets a comment's number travel from where it was written to where it now waits, so the eye can follow it.
 * Inputs and outputs: the place it leaves and the selector of the place it arrives at -> a short movement; nothing for somebody who wants no motion.
 * Used by: editor/src/components/comments/CommentCards.tsx.
 */

const FLY_MS = 460;
/** How long the arriving place may take to appear (frames). */
const FRAMES_TO_WAIT = 30;

/** Moves a copy of the number at `arrival` there from `from`. */
export function fly(from: DOMRect, arrival: string, frames = FRAMES_TO_WAIT): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const target = document.querySelector<HTMLElement>(arrival);
  if (!target) {
    if (frames > 0) requestAnimationFrame(() => fly(from, arrival, frames - 1));
    return;
  }
  const to = target.getBoundingClientRect();
  const copy = target.cloneNode(true) as HTMLElement;
  copy.removeAttribute("data-pin");
  Object.assign(copy.style, { position: "fixed", left: "0", top: "0", zIndex: "90", pointerEvents: "none" });
  document.body.append(copy);
  target.style.visibility = "hidden";
  const at = (left: number, top: number, scale: number) => ({ transform: `translate(${left}px, ${top}px) scale(${scale})` });
  const flight = copy.animate([
    at(from.left, from.top, 1.15),
    { ...at((from.left + to.left) / 2, Math.min(from.top, to.top) - 30, 1.1), offset: 0.45 },
    at(to.left, to.top, 1),
  ], { duration: FLY_MS, easing: "cubic-bezier(0.4, 0, 0.2, 1)" });
  /** Shows the real number, however the flight ends. */
  const land = () => {
    copy.remove();
    target.style.visibility = "";
  };
  flight.onfinish = land;
  flight.oncancel = land;
}
