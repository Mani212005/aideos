/**
 * File Description: Single-undo inline caption text input shared by the Cinema Shot Inspector's on-still caption bar and Text tab list.
 * Inputs and outputs: Caption id, saved text, draft state, disabled/class/focus props, and commit callbacks -> controlled text input committing on blur/Enter and canceling on Escape.
 * Used by: editor/src/components/cinema/CinemaStillStage.tsx, editor/src/components/cinema/CinemaTextTab.tsx.
 */

import type { CaptionDraft } from "./cinemaInspectorShared";

interface CinemaCaptionInputProps {
  id?: string;
  testId?: string;
  ariaLabel?: string;
  captionId: string;
  savedText: string;
  draftCaption: CaptionDraft | null;
  disabled: boolean;
  className: string;
  onFocus?: () => void;
  onDraftChange: (draft: CaptionDraft | null) => void;
  onCommitCaption: (captionId: string, originalText: string, nextText: string) => void;
}

// Single-undo inline caption text input shared by the on-still caption bar and the Text tab list.
export function CinemaCaptionInput({
  id,
  testId,
  ariaLabel,
  captionId,
  savedText,
  draftCaption,
  disabled,
  className,
  onFocus,
  onDraftChange,
  onCommitCaption,
}: CinemaCaptionInputProps) {
  const value = draftCaption?.id === captionId ? draftCaption.text : savedText;

  return (
    <input
      id={id}
      type="text"
      data-testid={testId}
      disabled={disabled}
      aria-label={ariaLabel}
      value={value}
      onFocus={onFocus}
      onChange={(e) => onDraftChange({ id: captionId, text: e.target.value })}
      onBlur={() => {
        if (draftCaption && draftCaption.id === captionId) {
          onCommitCaption(captionId, savedText, draftCaption.text);
          onDraftChange(null);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          onDraftChange(null);
          e.currentTarget.blur();
        }
      }}
      className={className}
    />
  );
}
