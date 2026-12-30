/**
 * File Description: Notes side pane (or compact popover) for the Paper Page: per-paragraph Visual and On-screen notes, plain "Build scenes" action for the open script (Full film or Short), one-click "Start from full film" on Short, and the narration change list.
 * Inputs and outputs: Active paragraph, build-scenes state, narration log and edit callbacks -> calm Notes pane.
 * Used by: editor/src/components/paper/PaperPage.tsx.
 */

import { useState } from "react";
import { ChevronDown, ChevronRight, Copy, History, Image, Loader2, Sparkles, Type, X } from "lucide-react";
import type { NarrationLogEntry } from "../../../../backend/narrationLog";
import { REBUILD_QUESTION } from "../../../../backend/scriptToFilm";
import { spokenPairs, stripSpokenMarkup } from "../../../../src/dl/spokenMarkup";
import { Button } from "../ui";
import { padLineNumber, type PaperParagraph } from "./paperModel";

export interface NarrationSummary {
  status: "loading" | "loaded" | "none";
  entries: NarrationLogEntry[];
  totalLines: number;
  silentCount: number;
  hasVoice: boolean;
}

interface PaperNotesPaneProps {
  compact: boolean;
  readOnly: boolean;
  activeShape: "long" | "reel";
  paragraph: PaperParagraph | null;
  paragraphIndex: number;
  lineNumber: number;
  hasText: boolean;
  canStartFromFull: boolean;
  shortHasWords: boolean;
  buildingScenes: boolean;
  askRebuild: boolean;
  narration: NarrationSummary;
  onChangeNotes: (patch: Partial<Pick<PaperParagraph, "visual" | "onScreen">>) => void;
  onBuildScenes: (confirmRebuild?: boolean) => void;
  onCancelRebuild: () => void;
  onStartFromFull: () => void;
  onClose: () => void;
}

/** Notes content shared by the desktop side pane and compact popover. */
export function PaperNotesPane({
  compact,
  readOnly,
  activeShape,
  paragraph,
  paragraphIndex,
  lineNumber,
  hasText,
  canStartFromFull,
  shortHasWords,
  buildingScenes,
  askRebuild,
  narration,
  onChangeNotes,
  onBuildScenes,
  onCancelRebuild,
  onStartFromFull,
  onClose,
}: PaperNotesPaneProps) {
  const [changesOpen, setChangesOpen] = useState(false);
  const [confirmCopyFull, setConfirmCopyFull] = useState(false);

  const headingLabel = paragraph?.title && !/^Part \d+$/i.test(paragraph.title)
    ? paragraph.title
    : `Paragraph ${padLineNumber(paragraphIndex + 1)}`;

  const narrationSummaryText = narration.status === "loading"
    ? "Checking narration..."
    : !narration.hasVoice || narration.status === "none" || narration.totalLines === 0
      ? "No narration yet."
      : narration.silentCount === 0
        ? "Every line has a recording."
        : `${narration.silentCount} of ${narration.totalLines} ${narration.totalLines === 1 ? "line needs" : "lines need"} recording.`;

  const body = (
    <>
      {paragraph ? (
        <div>
          <div className="pp-note-title">
            <strong>{headingLabel}</strong>
            <span>Line {padLineNumber(lineNumber)}</span>
          </div>

          <label className="pp-note-field">
            <span>
              <Image className="h-3.5 w-3.5" aria-hidden />
              Visual
            </span>
            <textarea
              readOnly={readOnly}
              value={paragraph.visual}
              onChange={(e) => onChangeNotes({ visual: e.target.value })}
              placeholder="What is seen in this part"
              rows={2}
              spellCheck={false}
            />
          </label>

          <label className="pp-note-field">
            <span>
              <Type className="h-3.5 w-3.5" aria-hidden />
              On-screen
            </span>
            <textarea
              readOnly={readOnly}
              value={paragraph.onScreen}
              onChange={(e) => onChangeNotes({ onScreen: e.target.value })}
              placeholder="Words shown on screen"
              rows={2}
              spellCheck={false}
            />
          </label>

          {paragraph.rawMarkup && spokenPairs(paragraph.rawMarkup).length > 0 && (
            <p className="pp-tip">
              The voice says{" "}
              {[...new Map(spokenPairs(paragraph.rawMarkup).map((pair) => [`${pair.written}|${pair.spoken}`, pair])).values()]
                .map((pair) => `"${pair.spoken}" for ${pair.written}`)
                .join(", ")}
            </p>
          )}
        </div>
      ) : (
        <p className="pp-tip">Write a line on the page to add visual or on-screen notes for it.</p>
      )}

      {/* Scenes action: right beside visual & on-screen notes, acting on whichever script is open */}
      <div className="border-t border-line pt-3">
        <p className="pp-pop-group-label">Scenes</p>
        <p className="pp-tip mb-2.5">
          {activeShape === "reel"
            ? "Turn this Short's words and notes into scenes for the Short."
            : "Turn these words and notes into scenes for the film."}
        </p>

        {askRebuild ? (
          <div role="alert" data-testid="ask-rebuild-scenes" className="flex flex-col gap-2 rounded-lg border border-line bg-sunken p-2.5 text-xs text-ink">
            <p className="m-0 leading-relaxed">
              {activeShape === "reel"
                ? "This Short is already designed. Building the scenes again removes its drawings and design from the Short."
                : REBUILD_QUESTION}
            </p>
            <div className="flex gap-2">
              <Button size="xs" tone="primary" onClick={onCancelRebuild}>Keep</Button>
              <Button size="xs" tone="ghost" onClick={() => onBuildScenes(true)}>Build again</Button>
            </div>
          </div>
        ) : (
          <Button
            size="sm"
            tone="default"
            disabled={readOnly || buildingScenes || !hasText}
            onClick={() => onBuildScenes(false)}
            data-testid="pp-build-scenes"
            className="w-full justify-center"
          >
            {buildingScenes ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Sparkles className="h-3.5 w-3.5" aria-hidden />}
            <span>{buildingScenes ? "Building scenes..." : "Build scenes from script"}</span>
          </Button>
        )}
      </div>

      {/* One-click copy from full film when viewing Short */}
      {activeShape === "reel" && canStartFromFull && !readOnly && (
        <div className="border-t border-line pt-3">
          {confirmCopyFull ? (
            <div className="flex flex-col gap-2 rounded-lg border border-line bg-sunken p-2.5 text-xs text-ink">
              <p className="m-0 leading-relaxed">Replace the Short's words with a copy of the full film?</p>
              <div className="flex gap-2">
                <Button size="xs" tone="ghost" onClick={() => setConfirmCopyFull(false)}>Cancel</Button>
                <Button
                  size="xs"
                  tone="primary"
                  onClick={() => {
                    setConfirmCopyFull(false);
                    onStartFromFull();
                  }}
                >
                  Copy full film
                </Button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="pp-text-action"
              onClick={() => (shortHasWords ? setConfirmCopyFull(true) : onStartFromFull())}
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              <span>Start from full film</span>
            </button>
          )}
        </div>
      )}

      {/* Narration changes log */}
      <div className="border-t border-line pt-3" data-testid="narration-changes">
        <button
          type="button"
          className="flex w-full items-center justify-between gap-2 border-0 bg-transparent p-0 text-left text-xs font-semibold text-ink"
          aria-expanded={changesOpen}
          onClick={() => setChangesOpen((v) => !v)}
        >
          <span className="inline-flex items-center gap-1.5">
            <History className="h-3.5 w-3.5 text-ink-soft" aria-hidden />
            <span>Narration changes</span>
          </span>
          {changesOpen ? <ChevronDown className="h-3.5 w-3.5 text-ink-soft" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5 text-ink-soft" aria-hidden />}
        </button>

        <p className="pp-tip mt-1.5">{narrationSummaryText}</p>

        {changesOpen && (
          <div className="mt-2.5">
            {narration.entries.length === 0 ? (
              <p className="pp-tip">No changes yet. Edits you or your agent make appear here.</p>
            ) : (
              <ul className="m-0 flex max-h-56 list-none flex-col gap-2 overflow-y-auto p-0">
                {narration.entries.map((entry) => (
                  <li key={entry.id} className="flex flex-col gap-0.5 border-t border-line pt-2 text-xs text-ink" data-testid="narration-change">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded border border-line bg-sunken px-1.5 font-mono text-[11px] font-semibold">
                        {entry.source === "agent" ? "Agent" : "You"}
                      </span>
                      <span className="font-medium">{entry.kind}</span>
                      <span className="ml-auto font-mono text-[11px] text-ink-soft">
                        {new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </div>
                    {entry.before !== undefined && (
                      <div className="break-words text-ink-soft line-through">{stripSpokenMarkup(entry.before)}</div>
                    )}
                    {entry.after !== undefined && (
                      <div className="break-words">{stripSpokenMarkup(entry.after)}</div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </>
  );

  if (compact) {
    return (
      <aside className="pp-pop" role="dialog" aria-label="Notes" style={{ right: 14, top: 64 }}>
        <div className="pp-pop-heading">
          <h2>Notes</h2>
          <button type="button" className="pp-btn pp-btn-icon" onClick={onClose} aria-label="Close notes" title="Close notes">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="flex flex-col gap-4">{body}</div>
      </aside>
    );
  }

  return (
    <aside className="pp-notes-pane" aria-label="Notes" data-testid="pp-notes-pane">
      <div className="pp-notes-bar">
        <strong>Notes</strong>
        <button type="button" className="pp-btn pp-btn-icon" onClick={onClose} aria-label="Close notes" title="Close notes">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      {body}
    </aside>
  );
}
