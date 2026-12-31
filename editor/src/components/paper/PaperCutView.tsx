/**
 * File Description: Inline Paper Cut review sheet rendered inside the existing Paper Page when a film started from a dropped raw video clip: shows kept words on porcelain paper with removed cuts struck through inline, "Needs your ear" flagged items with both texts, edge-case notices, and one-click selection into the zero-shift audition footer.
 * Inputs and outputs: RawClipCutlist, selected cut id, filter state and selection/open-film callbacks -> inline porcelain Paper Cut sheet.
 * Used by: editor/src/components/paper/PaperPage.tsx.
 */

import { useMemo, useState } from "react";
import { Ear, Scissors } from "lucide-react";
import { shortCutReason, type RawClipCut, type RawClipCutlist } from "../../../../backend/rawClip/cutlist";
import { Button } from "../ui";
import { formatClock } from "./paperModel";

interface PaperCutViewProps {
  cutlist: RawClipCutlist;
  error: string | null;
  selectedCutId: string | null;
  onSelectCut: (cutId: string) => void;
  onOpenFilm: () => void;
}

type StreamToken =
  | { kind: "word"; key: string; text: string }
  | { kind: "cut"; key: string; cut: RawClipCut };

/** Builds a chronological stream of kept words and inline cut/flagged slips from the cutlist. */
function buildPaperStream(cutlist: RawClipCutlist): StreamToken[] {
  const cuts = cutlist.cuts.slice().sort((a, b) => a.start - b.start);
  const tokens: StreamToken[] = [];
  const emittedCuts = new Set<string>();

  for (let i = 0; i < cutlist.words.length; i++) {
    const w = cutlist.words[i];
    const mid = (w.start + w.end) / 2;
    // Emit any cuts that start at or before this word.
    for (const cut of cuts) {
      if (emittedCuts.has(cut.id)) continue;
      if (cut.start <= w.start + 0.03) {
        emittedCuts.add(cut.id);
        tokens.push({ kind: "cut", key: cut.id, cut });
      }
    }
    // Skip words already displayed inside a speech cut slip (pause cuts have no words inside them).
    const insideSpeechCut = cuts.some((c) => c.kind !== "pause" && mid >= c.start - 0.02 && mid <= c.end + 0.02);
    if (!insideSpeechCut) {
      tokens.push({ kind: "word", key: `w-${i}`, text: w.word });
    }
  }
  for (const cut of cuts) {
    if (!emittedCuts.has(cut.id)) tokens.push({ kind: "cut", key: cut.id, cut });
  }
  return tokens;
}

/** Inline porcelain Paper Cut sheet inside PaperPage. */
export function PaperCutView({ cutlist, error, selectedCutId, onSelectCut, onOpenFilm }: PaperCutViewProps) {
  const [earOnly, setEarOnly] = useState(false);

  const activeCutCount = cutlist.cuts.filter((c) => c.status === "cut").length;
  const earCount = cutlist.cuts.filter((c) => c.flagged && c.status === "kept").length;
  const stream = useMemo(() => buildPaperStream(cutlist), [cutlist]);
  const earItems = useMemo(() => cutlist.cuts.filter((c) => c.flagged), [cutlist.cuts]);

  return (
    <div className="pp-rawcut" data-testid="paper-cut-view">
      {error ? (
        <div className="pp-rawcut-notice" role="alert">{error}</div>
      ) : cutlist.noSpeech ? (
        <div className="pp-rawcut-notice" role="status" data-testid="pp-nospeech-notice">
          <span>No speech was heard in this clip, so nothing was cut and captions are off.</span>
          <Button size="xs" tone="primary" onClick={onOpenFilm}>Open film</Button>
        </div>
      ) : cutlist.badSound ? (
        <div className="pp-rawcut-notice" role="status" data-testid="pp-badsound-notice">
          Heavy background noise was heard in this clip. Listen to each cut before exporting.
        </div>
      ) : cutlist.veryLong ? (
        <div className="pp-rawcut-notice" role="status" data-testid="pp-verylong-notice">
          This clip is over 10 minutes long ({formatClock(cutlist.rawDurationSec)}). Review the flagged cuts below or trim on the Film page.
        </div>
      ) : null}

      {/* Quiet summary + "Needs your ear" filter */}
      <div className="pp-rawcut-summary">
        <span className="pp-rawcut-meta" aria-live="polite">
          <Scissors className="h-3.5 w-3.5" aria-hidden />
          {activeCutCount} {activeCutCount === 1 ? "cut" : "cuts"} removed ({formatClock(cutlist.rawDurationSec)} to {formatClock(cutlist.cleanedDurationSec)})
        </span>
        <div className="pp-rawcut-controls">
          <button
            type="button"
            className="pp-btn"
            aria-pressed={earOnly}
            onClick={() => setEarOnly((prev) => !prev)}
            data-testid="pp-filter-ear"
          >
            <Ear className="h-3.5 w-3.5" aria-hidden />
            <span>Needs your ear ({earCount})</span>
          </button>
        </div>
      </div>

      {earOnly ? (
        <div className="pp-ear-list" data-testid="pp-ear-list">
          {earItems.length === 0 ? (
            <p className="pp-tip">Nothing is waiting for your ear. Every clear repeat and pause was handled cleanly.</p>
          ) : (
            earItems.map((cut) => {
              const selected = cut.id === selectedCutId;
              return (
                <button
                  key={cut.id}
                  type="button"
                  className={`pp-ear-card${selected ? " pp-selected" : ""}${cut.status === "cut" ? " pp-cut-done" : ""}`}
                  onClick={() => onSelectCut(cut.id)}
                  data-testid="pp-ear-chip"
                >
                  <div className="pp-ear-card-head">
                    <span className="pp-ear-badge">{cut.status === "cut" ? "Cut" : "Needs your ear"}</span>
                    <span className="pp-tip">{formatClock(cut.start)}</span>
                  </div>
                  <p className="pp-ear-line">{cut.text}</p>
                  {cut.keptText ? <p className="pp-ear-kept">Kept reading: {cut.keptText}</p> : null}
                </button>
              );
            })
          )}
        </div>
      ) : (
        <div className="pp-rawcut-prose" data-testid="pp-rawcut-prose">
          {stream.map((token) => {
            if (token.kind === "word") {
              return <span key={token.key} className="pp-kept-word">{token.text} </span>;
            }
            const { cut } = token;
            const selected = cut.id === selectedCutId;
            const isCut = cut.status === "cut";
            const isEar = cut.flagged && cut.status === "kept";
            return (
              <button
                key={token.key}
                type="button"
                className={`pp-cut-slip${isCut ? " pp-is-cut" : ""}${isEar ? " pp-is-ear" : ""}${!isCut && !isEar ? " pp-is-restored" : ""}${selected ? " pp-selected" : ""}`}
                onClick={() => onSelectCut(cut.id)}
                data-testid={isEar ? "pp-ear-chip" : "pp-cut-chip"}
                title={cut.kind === "pause" ? shortCutReason(cut) : cut.keptText ? `${cut.reason} Kept: "${cut.keptText}"` : cut.reason}
              >
                <span className="pp-cut-text">{cut.kind === "pause" ? shortCutReason(cut) : cut.text}</span>
                {(!isCut || cut.kind !== "pause") && (
                  <span className="pp-cut-tag">{isCut ? shortCutReason(cut) : isEar ? "Needs your ear" : "Kept"}</span>
                )}
              </button>
            );
          })}
          {stream.length === 0 && !cutlist.noSpeech ? (
            <p className="pp-tip">No words were found in this clip.</p>
          ) : null}
        </div>
      )}
    </div>
  );
}
