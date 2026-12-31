/**
 * File Description: The owner's storyboard strip under the idea field on the Start page: one stitched grid of numbered pictures that can be reordered by mouse drag, touch drag, or keyboard arrow keys, and removed individually.
 * Inputs and outputs: ordered draft pictures and reorder/remove callbacks -> accessible stitched picture strip using Studio colour tokens.
 * Used by: editor/src/components/shell/StartBox.tsx.
 */

import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../ui";

/** Custom drag data type so reordering tiles never collides with external file drops on the Start form. */
export const STORYBOARD_DRAG_MIME = "application/x-aideos-storyboard-index";

/** Minimum touch travel in CSS pixels before a tap becomes a reorder drag. */
const TOUCH_DRAG_THRESHOLD_PX = 8;

export interface StoryboardDraftPicture {
  id: string;
  file: File;
  previewUrl: string;
}

export interface StoryboardStripProps {
  items: readonly StoryboardDraftPicture[];
  disabled: boolean;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onRemove: (id: string) => void;
}

function gridColumnsClass(count: number): string {
  if (count <= 1) return "grid-cols-1";
  if (count === 2) return "grid-cols-2";
  if (count === 3) return "grid-cols-2 sm:grid-cols-3";
  return "grid-cols-2 sm:grid-cols-4";
}

/** Stitched strip of numbered owner storyboard pictures with mouse, touch, and keyboard reordering. */
export function StoryboardStrip({ items, disabled, onReorder, onRemove }: StoryboardStripProps) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const dragIndexRef = useRef<number | null>(null);
  const touchDragRef = useRef<{
    pointerId: number;
    fromIndex: number;
    startX: number;
    startY: number;
    active: boolean;
    overIndex: number | null;
  } | null>(null);
  const tileRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingFocusId = useRef<string | null>(null);

  useEffect(() => {
    const id = pendingFocusId.current;
    if (!id) return;
    pendingFocusId.current = null;
    tileRefs.current.get(id)?.focus();
  }, [items]);

  if (items.length === 0) return null;

  const moveItem = (from: number, to: number) => {
    if (disabled || from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return;
    const moved = items[from];
    pendingFocusId.current = moved.id;
    onReorder(from, to);
    setAnnouncement(`Moved ${moved.file.name} to picture ${to + 1} of ${items.length}.`);
  };

  const removeItem = (index: number) => {
    if (disabled) return;
    const target = items[index];
    if (!target) return;
    const nextFocus = items[index + 1] ?? items[index - 1] ?? null;
    if (nextFocus) pendingFocusId.current = nextFocus.id;
    onRemove(target.id);
    setAnnouncement(`Removed ${target.file.name}.`);
  };

  const clearDrag = () => {
    dragIndexRef.current = null;
    setDragIndex(null);
    setDropIndex(null);
  };

  const tileIndexAtPoint = (clientX: number, clientY: number): number | null => {
    if (typeof document.elementsFromPoint !== "function") return null;
    for (const el of document.elementsFromPoint(clientX, clientY)) {
      const tile = (el as HTMLElement).closest?.("[data-storyboard-index]");
      if (tile instanceof HTMLElement) {
        const idx = Number(tile.dataset.storyboardIndex);
        if (Number.isInteger(idx) && idx >= 0 && idx < items.length) return idx;
      }
    }
    return null;
  };

  return (
    <div data-testid="start-storyboard-strip">
      <div
        role="list"
        aria-label="Your storyboard pictures"
        className={cn(
          "grid gap-[2px] overflow-hidden rounded-lg border-2 border-ink bg-ink",
          gridColumnsClass(items.length),
        )}
      >
        {items.map((item, index) => {
          const isDropTarget = dropIndex === index && dragIndex !== null && dragIndex !== index;
          const isDragging = dragIndex === index;
          return (
            <div
              key={item.id}
              ref={(node) => {
                if (node) tileRefs.current.set(item.id, node);
                else tileRefs.current.delete(item.id);
              }}
              role="listitem"
              tabIndex={disabled ? -1 : 0}
              draggable={!disabled}
              data-testid={`start-storyboard-item-${index + 1}`}
              data-storyboard-index={index}
              aria-label={`Picture ${index + 1} of ${items.length}: ${item.file.name}. Use arrow keys to reorder or Delete to remove.`}
              onKeyDown={(e) => {
                if (disabled) return;
                if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                  e.preventDefault();
                  moveItem(index, index - 1);
                } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                  e.preventDefault();
                  moveItem(index, index + 1);
                } else if (e.key === "Home") {
                  e.preventDefault();
                  moveItem(index, 0);
                } else if (e.key === "End") {
                  e.preventDefault();
                  moveItem(index, items.length - 1);
                } else if (e.key === "Delete" || e.key === "Backspace") {
                  e.preventDefault();
                  removeItem(index);
                }
              }}
              onDragStart={(e) => {
                if (disabled) {
                  e.preventDefault();
                  return;
                }
                dragIndexRef.current = index;
                setDragIndex(index);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData(STORYBOARD_DRAG_MIME, String(index));
              }}
              onDragOver={(e) => {
                if (dragIndexRef.current === null) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "move";
                if (dropIndex !== index) setDropIndex(index);
              }}
              onDragLeave={() => {
                if (dropIndex === index) setDropIndex(null);
              }}
              onDrop={(e) => {
                const from = dragIndexRef.current;
                if (from === null) return;
                e.preventDefault();
                e.stopPropagation();
                clearDrag();
                if (from !== index) moveItem(from, index);
              }}
              onDragEnd={clearDrag}
              onPointerDown={(e) => {
                if (disabled || (e.pointerType !== "touch" && e.pointerType !== "pen")) return;
                touchDragRef.current = {
                  pointerId: e.pointerId,
                  fromIndex: index,
                  startX: e.clientX,
                  startY: e.clientY,
                  active: false,
                  overIndex: null,
                };
              }}
              onPointerMove={(e) => {
                const state = touchDragRef.current;
                if (!state || state.pointerId !== e.pointerId) return;
                if (!state.active) {
                  const dx = e.clientX - state.startX;
                  const dy = e.clientY - state.startY;
                  if (Math.hypot(dx, dy) < TOUCH_DRAG_THRESHOLD_PX) return;
                  state.active = true;
                  dragIndexRef.current = state.fromIndex;
                  setDragIndex(state.fromIndex);
                  e.currentTarget.setPointerCapture(e.pointerId);
                }
                const targetIdx = tileIndexAtPoint(e.clientX, e.clientY);
                state.overIndex = targetIdx;
                setDropIndex(targetIdx);
              }}
              onPointerUp={(e) => {
                const state = touchDragRef.current;
                if (!state || state.pointerId !== e.pointerId) return;
                touchDragRef.current = null;
                const { active, fromIndex, overIndex } = state;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
                clearDrag();
                if (active && overIndex !== null && overIndex !== fromIndex) {
                  moveItem(fromIndex, overIndex);
                }
              }}
              onPointerCancel={(e) => {
                const state = touchDragRef.current;
                if (!state || state.pointerId !== e.pointerId) return;
                touchDragRef.current = null;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
                clearDrag();
              }}
              className={cn(
                "relative aspect-video touch-none select-none bg-paper-2 focus-visible:outline-[3px] focus-visible:outline-select focus-visible:-outline-offset-[3px]",
                items.length === 1 && "max-h-72",
                !disabled && "cursor-grab active:cursor-grabbing",
                isDragging && "opacity-60",
                isDropTarget && "outline outline-[3px] outline-select -outline-offset-[3px]",
              )}
            >
              <img
                src={item.previewUrl}
                alt={`Your picture ${index + 1}`}
                className="pointer-events-none block h-full w-full object-contain"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-1.5 top-1.5 grid h-[22px] min-w-[22px] place-items-center rounded-full bg-paper-2 px-1.5 text-xs font-bold text-ink ring-1 ring-ink/15 shadow-frame"
              >
                {index + 1}
              </span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Remove picture ${index + 1}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  removeItem(index);
                }}
                className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full bg-ink text-paper-2 transition-opacity hover:opacity-85 disabled:pointer-events-none disabled:opacity-40"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs text-ink-soft">
        The film follows your pictures in this order. Drag to change it. aideos fills the gaps.
      </p>
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </div>
  );
}
