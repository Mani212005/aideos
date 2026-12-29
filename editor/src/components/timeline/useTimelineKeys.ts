/**
 * File Description: Keyboard shortcuts for playback, editing and zoom in the timeline.
 * Inputs and outputs: playhead, selection and editor actions -> window keydown listener.
 * Used by: editor/src/components/TimelineEditor.tsx.
 */

import { useCallback, useEffect, type Dispatch, type SetStateAction } from "react";
import type { TimelineTool } from "../TimelineEditor";

/** Shortcut keys that edit the film or pick an editing tool. */
const EDIT_KEYS = new Set(["s", "v", "c", "n", "r", "R", "Delete", "Backspace"]);

interface TimelineKeysOptions {
  currentFrame: number;
  fps: number;
  contentEndSec: number;
  readOnly: boolean;
  selectionCount: number;
  onSeekFrame: (frame: number) => void;
  onTogglePlay: () => void;
  splitAtPlayhead: () => void;
  deleteSelection: () => void;
  setTool: (tool: TimelineTool) => void;
  setSnapEnabled: Dispatch<SetStateAction<boolean>>;
  setRippleEnabled: Dispatch<SetStateAction<boolean>>;
  zoomBy: (factor: number) => void;
  zoomToFit: () => void;
}

/** Route timeline shortcuts to the same actions as the toolbar. */
export function useTimelineKeys({
  currentFrame,
  fps,
  contentEndSec,
  readOnly,
  selectionCount,
  onSeekFrame,
  onTogglePlay,
  splitAtPlayhead,
  deleteSelection,
  setTool,
  setSnapEnabled,
  setRippleEnabled,
  zoomBy,
  zoomToFit,
}: TimelineKeysOptions) {
  /** Nudge the playhead by whole frames. */
  const nudgePlayhead = useCallback(
    (frames: number) => {
      onSeekFrame(Math.max(0, Math.round(currentFrame + frames)));
    },
    [currentFrame, onSeekFrame],
  );

  // Timeline keyboard shortcuts. Typing in a field never triggers them.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable ||
        target?.closest?.('[role="dialog"]')
      ) {
        return;
      }

      // Undo (Cmd/Ctrl+Z) is the app shell's: a second handler here would ask twice per press.
      if (e.metaKey || e.ctrlKey) return;
      if (readOnly && EDIT_KEYS.has(e.key)) return;

      switch (e.key) {
        case " ":
          e.preventDefault();
          onTogglePlay();
          break;
        case "s":
          e.preventDefault();
          splitAtPlayhead();
          break;
        case "v":
          setTool("select");
          break;
        case "c":
          setTool("razor");
          break;
        case "n":
          setSnapEnabled((prev) => !prev);
          break;
        case "r":
        case "R":
          e.preventDefault();
          setRippleEnabled((prev) => !prev);
          break;
        case "Delete":
        case "Backspace":
          if (selectionCount > 0) {
            e.preventDefault();
            deleteSelection();
          }
          break;
        case "ArrowLeft":
          e.preventDefault();
          nudgePlayhead(e.shiftKey ? -fps : -1);
          break;
        case "ArrowRight":
          e.preventDefault();
          nudgePlayhead(e.shiftKey ? fps : 1);
          break;
        case "Home":
          e.preventDefault();
          onSeekFrame(0);
          break;
        case "End":
          e.preventDefault();
          onSeekFrame(Math.round(contentEndSec * fps));
          break;
        case "=":
        case "+":
          zoomBy(1.2);
          break;
        case "-":
          zoomBy(1 / 1.2);
          break;
        case "f":
          zoomToFit();
          break;
        default:
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    readOnly,
    contentEndSec,
    deleteSelection,
    fps,
    nudgePlayhead,
    onSeekFrame,
    onTogglePlay,
    selectionCount,
    setTool,
    setSnapEnabled,
    setRippleEnabled,
    splitAtPlayhead,
    zoomBy,
    zoomToFit,
  ]);
}
