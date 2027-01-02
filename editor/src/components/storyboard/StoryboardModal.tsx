/**
 * File Description: Large single-picture review modal for the visual storyboard: lets the owner step Before/Next through pictures, click any spot on the picture to place a pin, write what should change (no preset options), and save or remove the comment.
 * Inputs and outputs: ordered frames, active index, format, image URL helper, and save/navigate/close callbacks -> accessible modal overlay inside the storyboard workspace.
 * Used by: editor/src/components/storyboard/StoryboardView.tsx.
 */

import { useEffect, useRef, useState, type MouseEvent } from "react";
import type {
  StoryboardFormat,
  StoryboardFrame,
  StoryboardPin,
} from "../../../../src/storyboard/storyboardTypes";
import { formatTimecode } from "../../utils/time";
import { Button, Spinner, cn } from "../ui";

export interface StoryboardModalProps {
  frames: readonly StoryboardFrame[];
  index: number;
  format: StoryboardFormat;
  styleFrameId?: string | null;
  readOnly: boolean;
  canComment: boolean;
  busy: boolean;
  imageUrl: (frame: StoryboardFrame) => string;
  onIndexChange: (nextIndex: number) => void;
  onSaveComment: (frameId: string, text: string, pin: StoryboardPin | null) => Promise<boolean>;
  onClose: () => void;
}

/** Focused modal to inspect one storyboard picture, point at a spot, and leave a plain-text change note. */
export function StoryboardModal({
  frames,
  index,
  format,
  styleFrameId = null,
  readOnly,
  canComment,
  busy,
  imageUrl,
  onIndexChange,
  onSaveComment,
  onClose,
}: StoryboardModalProps) {
  const frame = frames[index];
  const [text, setText] = useState(frame?.comment?.text ?? "");
  const [pin, setPin] = useState<StoryboardPin | null>(frame?.comment?.pin ?? null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const picRef = useRef<HTMLDivElement | null>(null);

  const savedCommentText = frame?.comment?.text ?? "";
  const savedPinX = frame?.comment?.pin?.x;
  const savedPinY = frame?.comment?.pin?.y;

  // Sync draft note & pin whenever the owner steps to another picture.
  useEffect(() => {
    setText(savedCommentText);
    setPin(
      typeof savedPinX === "number" && typeof savedPinY === "number"
        ? { x: savedPinX, y: savedPinY }
        : null,
    );
  }, [frame?.id, savedCommentText, savedPinX, savedPinY]);

  // Escape closes the modal; ArrowLeft/ArrowRight step between pictures when not typing in the note box.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (document.activeElement === textareaRef.current) return;
      if (event.key === "ArrowLeft" && index > 0) {
        event.preventDefault();
        onIndexChange(index - 1);
      } else if (event.key === "ArrowRight" && index < frames.length - 1) {
        event.preventDefault();
        onIndexChange(index + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [frames.length, index, onClose, onIndexChange]);

  if (!frame) return null;

  const editable = canComment && !readOnly;
  const hasSavedComment = Boolean(frame.comment?.text.trim());
  const isTall = format === "reel";

  const handleImageClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!editable || !picRef.current) return;
    const rect = picRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100));
    setPin({ x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) });
    textareaRef.current?.focus();
  };

  const handleSave = async () => {
    if (!editable || busy) return;
    const ok = await onSaveComment(frame.id, text.trim(), text.trim() ? pin : null);
    if (ok) onClose();
  };

  const handleRemove = async () => {
    if (!editable || busy) return;
    const ok = await onSaveComment(frame.id, "", null);
    if (ok) onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="One picture"
      data-testid="storyboard-modal"
      className="absolute inset-0 z-20 grid place-items-center overflow-y-auto bg-matte/90 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex w-full max-w-[820px] flex-col">
        <div className="mb-2 flex items-center gap-2 font-sans text-sm text-matte-text">
          <button
            type="button"
            disabled={index <= 0}
            onClick={() => onIndexChange(Math.max(0, index - 1))}
            className="rounded-md px-2.5 py-1.5 font-semibold text-matte-text hover:bg-paper-2/15 disabled:opacity-40"
          >
            Before
          </button>
          <div className="min-w-0 flex-1 text-center">
            <strong className="font-semibold tabular-nums">
              {frame.order} of {frames.length}
            </strong>
            <span className="ml-2 text-xs tabular-nums opacity-80">
              {formatTimecode(frame.fromSec)} - {formatTimecode(frame.toSec)}
            </span>
            {styleFrameId === frame.id ? (
              <span
                title="Fixes characters and look for the film"
                className="ml-2 rounded-full bg-paper-2/20 px-2 py-0.5 text-[11px] font-semibold text-matte-text"
              >
                Style
              </span>
            ) : null}
          </div>
          <button
            type="button"
            disabled={index >= frames.length - 1}
            onClick={() => onIndexChange(Math.min(frames.length - 1, index + 1))}
            className="rounded-md px-2.5 py-1.5 font-semibold text-matte-text hover:bg-paper-2/15 disabled:opacity-40"
          >
            Next
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-2.5 py-1.5 font-semibold text-matte-text hover:bg-paper-2/15"
          >
            Close
          </button>
        </div>

        <div
          ref={picRef}
          data-testid="storyboard-modal-picture"
          onClick={handleImageClick}
          className={cn(
            "relative overflow-hidden rounded-[10px] leading-none",
            frame.source === "owner" ? "bg-paper-2" : "bg-matte",
            editable ? "cursor-crosshair" : "cursor-default",
            isTall ? "mx-auto max-h-[60vh] aspect-[9/16]" : "w-full aspect-video",
          )}
        >
          <img
            src={imageUrl(frame)}
            alt={`Picture ${frame.order}: ${frame.scriptLine || "storyboard frame"}`}
            className="block h-full w-full object-contain select-none"
            draggable={false}
          />
          {pin ? (
            <span
              data-testid="storyboard-modal-pin"
              aria-hidden
              className="pointer-events-none absolute -ml-[13px] -mt-[13px] h-[26px] w-[26px] rounded-full border-[3px] border-pin-ink bg-pin shadow-float"
              style={{ left: `${pin.x}%`, top: `${pin.y}%` }}
            />
          ) : null}
        </div>

        {frame.scriptLine ? (
          <p className="mt-2 px-1 font-sans text-xs leading-relaxed text-matte-text/90">
            {frame.scriptLine}
          </p>
        ) : null}

        <div className="mt-2.5 rounded-[10px] border border-line bg-paper-2 px-3.5 py-3 text-ink shadow-float">
          <textarea
            ref={textareaRef}
            data-testid="storyboard-comment-input"
            aria-label="What should change here"
            rows={2}
            value={text}
            readOnly={!editable || busy}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && editable && !busy) {
                event.preventDefault();
                void handleSave();
              }
            }}
            placeholder={
              editable
                ? "What should change here? Press on the picture to point at it."
                : "Comments can be changed once drawing finishes."
            }
            className="w-full resize-none border-0 bg-transparent font-sans text-base leading-snug text-ink placeholder:text-ink-soft outline-hidden"
          />
          {editable ? (
            <div className="mt-2 flex items-center gap-2.5">
              {hasSavedComment ? (
                <Button
                  size="md"
                  tone="ghost"
                  disabled={busy}
                  onClick={() => void handleRemove()}
                  data-testid="storyboard-remove-comment"
                >
                  Remove comment
                </Button>
              ) : null}
              <span className="flex-1" />
              <Button
                size="md"
                tone="primary"
                disabled={busy}
                onClick={() => void handleSave()}
                data-testid="storyboard-save-comment"
              >
                {busy ? <Spinner /> : null}
                Save comment
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
