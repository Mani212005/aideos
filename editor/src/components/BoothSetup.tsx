/**
 * File Description: Shows the Voice Booth first page: choosing Full film or Short when a film has both shapes, editing the Short's lines when it has no Short script of its own, reviewing lines to say without delivery-cue jargon, and restoring unclear lines from "Not read aloud".
 * Inputs and outputs: Script, decks, chosen shape, Short line toggles and unclear lines -> clean setup screen.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import { Minus, Plus } from "lucide-react";
import type { SkippedSpokenLine } from "../../../backend/scriptIntake";
import type { TeleprompterLine } from "../../../backend/audio/voiceBooth/teleprompterDecks";
import { formatSec } from "./boothDisplay";
import { Badge, Button, cn } from "./ui";

interface DeckSummary {
  lineCount: number;
  estimatedSec: number;
}

interface BoothSetupProps {
  firstVoice: boolean;
  scriptText: string;
  primaryScript: string;
  primaryFormat: string;
  withShort: boolean;
  recordChoice: "long" | "short";
  onRecordChoice: (choice: "long" | "short") => void;
  longDeck: TeleprompterLine[];
  shortDeck: TeleprompterLine[];
  longStats: DeckSummary;
  shortStats: DeckSummary;
  hasOwnShortScript: boolean;
  selectedShortIndices: Set<number>;
  onToggleShortLine: (index: number) => void;
  notReadAloud: SkippedSpokenLine[];
  onPutBackSkipped: (id: string) => void;
  longVoiced: boolean;
  shortVoiced: boolean;
  onScriptChange: (text: string) => void;
}

/** Shows lines that looked like notes or headings, with one click to include any of them in the reading script. */
function NotReadAloudBox({
  items,
  onPutBack,
}: {
  items: SkippedSpokenLine[];
  onPutBack: (id: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section
      data-testid="vb-not-read-aloud"
      aria-label="Not read aloud"
      className="flex flex-col gap-2.5 rounded-lg border border-line bg-sunken p-4"
    >
      <div>
        <h3 className="text-xs font-semibold text-ink">
          Not read aloud ({items.length})
        </h3>
        <p className="mt-0.5 text-xs text-ink-soft">
          These lines looked like notes or headings. Put back anything you want to say.
        </p>
      </div>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-paper px-3 py-2 text-xs text-ink"
          >
            <div className="min-w-0 flex-1">
              <p className="break-words text-ink">{item.text}</p>
              <p className="mt-0.5 text-ink-soft">{item.reason}</p>
            </div>
            <Button
              size="xs"
              tone="ghost"
              onClick={() => onPutBack(item.id)}
              title="Put this line back into the script you read aloud"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              <span>Put back</span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Calm numbered reading list with no delivery-cue badges. */
function PlainLineList({
  lines,
  testId,
  large = false,
}: {
  lines: TeleprompterLine[];
  testId?: string;
  large?: boolean;
}) {
  return (
    <ol
      data-testid={testId}
      aria-label="Your lines"
      className={cn(
        "flex flex-col gap-2",
        large ? "mx-auto max-w-2xl gap-3 font-sans text-lg leading-relaxed text-ink" : "max-h-64 overflow-y-auto pr-1",
      )}
    >
      {lines.map((line, index) => (
        <li
          key={line.id}
          className={cn(
            large
              ? "flex gap-3"
              : "flex items-start gap-2.5 rounded-md border border-line bg-sunken px-3 py-2 text-sm text-ink",
          )}
        >
          <span className="shrink-0 pt-0.5 font-mono text-xs tabular-nums text-ink-soft">
            {index + 1}
          </span>
          <p className="min-w-0 flex-1 text-ink">{line.text}</p>
        </li>
      ))}
    </ol>
  );
}

export function BoothSetup({
  firstVoice,
  scriptText,
  primaryScript,
  withShort,
  recordChoice,
  onRecordChoice,
  longDeck,
  shortDeck,
  longStats,
  shortStats,
  hasOwnShortScript,
  selectedShortIndices,
  onToggleShortLine,
  notReadAloud,
  onPutBackSkipped,
  longVoiced,
  shortVoiced,
  onScriptChange,
}: BoothSetupProps) {
  const showChoice = withShort;
  const activeIsShort = showChoice && recordChoice === "short";
  const excludedForShort = !hasOwnShortScript
    ? longDeck
        .map((line, index) => ({ line, index }))
        .filter(({ index }) => !selectedShortIndices.has(index))
    : [];

  // Single-shape first recording: calm reading lines directly, plus "Not read aloud" if anything was omitted.
  if (firstVoice && !showChoice) {
    return (
      <div className="flex flex-col gap-5">
        <PlainLineList lines={longDeck} testId="vb-lines" large />
        <NotReadAloudBox items={notReadAloud} onPutBack={onPutBackSkipped} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Choice between Full film and Short whenever the film has both shapes (including before any voice exists) */}
      {showChoice && (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold text-ink">What do you want to record?</p>
          <div
            role="radiogroup"
            aria-label="What to record"
            data-testid="vb-record-choice"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          >
            <button
              type="button"
              role="radio"
              aria-checked={recordChoice === "long"}
              data-testid="vb-choice-long"
              onClick={() => onRecordChoice("long")}
              className={cn(
                "flex flex-col gap-1 rounded-xl border p-4 text-left",
                recordChoice === "long"
                  ? "border-select bg-select-tint"
                  : "border-line bg-paper-2 hover:bg-sunken",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-ink">Full film</span>
                {longVoiced ? <Badge tone="success">Has voice</Badge> : null}
              </div>
              <span className="text-xs text-ink-soft">
                {longStats.lineCount} {longStats.lineCount === 1 ? "line" : "lines"} - ~{formatSec(longStats.estimatedSec)}
              </span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={recordChoice === "short"}
              data-testid="vb-choice-short"
              onClick={() => onRecordChoice("short")}
              className={cn(
                "flex flex-col gap-1 rounded-xl border p-4 text-left",
                recordChoice === "short"
                  ? "border-select bg-select-tint"
                  : "border-line bg-paper-2 hover:bg-sunken",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-ink">Short</span>
                {shortVoiced ? <Badge tone="success">Has voice</Badge> : null}
              </div>
              <span className="text-xs text-ink-soft">
                {shortStats.lineCount} {shortStats.lineCount === 1 ? "line" : "lines"} - ~{formatSec(shortStats.estimatedSec)}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Editable script box for pasting or adjusting script text (hidden on clean first-voice when script is already loaded) */}
      {(!firstVoice || longDeck.length === 0) && (
        <div className="flex flex-col gap-2">
          <label htmlFor="vb-script-input" className="text-sm font-semibold text-ink">
            {primaryScript}
          </label>
          <textarea
            id="vb-script-input"
            value={scriptText}
            onChange={(ev) => onScriptChange(ev.target.value)}
            rows={4}
            placeholder="Paste your narration script here (notes and tags are left out automatically)..."
            className="w-full rounded-lg border border-line bg-paper-2 p-3 font-sans text-sm text-ink placeholder:text-ink-soft focus:border-select focus:outline-none"
          />
        </div>
      )}

      {/* Lines to say for the selected shape */}
      {activeIsShort ? (
        shortDeck.length > 0 || excludedForShort.length > 0 ? (
          <div className="flex flex-col gap-4 rounded-lg border border-line bg-paper-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-ink">Lines for the Short</h3>
                <p className="text-xs text-ink-soft">
                  {hasOwnShortScript
                    ? "Reading this film's own Short script."
                    : `${shortStats.lineCount} ${shortStats.lineCount === 1 ? "line" : "lines"} - ~${formatSec(shortStats.estimatedSec)}. Take lines out or put them back before recording.`}
                </p>
              </div>
            </div>

            {hasOwnShortScript ? (
              <PlainLineList lines={shortDeck} testId="vb-lines" />
            ) : (
              <>
                {shortDeck.length > 0 ? (
                  <ol
                    data-testid="vb-lines"
                    aria-label="Short lines to read"
                    className="flex max-h-60 flex-col gap-2 overflow-y-auto pr-1"
                  >
                    {longDeck.map((line, index) => {
                      if (!selectedShortIndices.has(index)) return null;
                      return (
                        <li
                          key={line.id}
                          className="flex items-start justify-between gap-3 rounded-md border border-line bg-sunken px-3 py-2 text-sm text-ink"
                        >
                          <p className="min-w-0 flex-1 text-ink">{line.text}</p>
                          <Button
                            size="xs"
                            tone="ghost"
                            aria-label={`Take out line: ${line.text}`}
                            onClick={() => onToggleShortLine(index)}
                            title="Take this line out of the Short"
                          >
                            <Minus className="h-3.5 w-3.5" aria-hidden />
                            <span>Take out</span>
                          </Button>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className="rounded-md border border-dashed border-line bg-sunken p-4 text-center text-xs text-ink-soft">
                    No lines selected for the Short. Put back at least one line below to record.
                  </p>
                )}

                {excludedForShort.length > 0 && (
                  <div
                    data-testid="vb-short-excluded"
                    className="flex flex-col gap-2 border-t border-line pt-3"
                  >
                    <p className="text-xs font-semibold text-ink-soft">
                      Left out of the Short ({excludedForShort.length})
                    </p>
                    <ul className="flex max-h-44 flex-col gap-1.5 overflow-y-auto pr-1">
                      {excludedForShort.map(({ line, index }) => (
                        <li
                          key={line.id}
                          className="flex items-start justify-between gap-3 rounded-md border border-line bg-paper px-3 py-2 text-xs text-ink-soft"
                        >
                          <p className="min-w-0 flex-1">{line.text}</p>
                          <Button
                            size="xs"
                            tone="ghost"
                            aria-label={`Put back line: ${line.text}`}
                            onClick={() => onToggleShortLine(index)}
                            title="Include this line in the Short"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden />
                            <span>Put back</span>
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-line bg-sunken p-6 text-center text-sm text-ink-soft">
            Paste a script to prepare the Short.
          </div>
        )
      ) : longDeck.length > 0 ? (
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-paper-2 p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink">
                {showChoice ? "Lines for the Full film" : "Lines to read"}
              </h3>
              <p className="text-xs text-ink-soft">
                {longStats.lineCount} {longStats.lineCount === 1 ? "line" : "lines"} - ~{formatSec(longStats.estimatedSec)}
              </p>
            </div>
          </div>
          <PlainLineList lines={longDeck} testId="vb-lines" />
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-line bg-sunken p-6 text-center text-sm text-ink-soft">
          Paste the script for {primaryScript} to prepare the teleprompter.
        </div>
      )}

      <NotReadAloudBox items={notReadAloud} onPutBack={onPutBackSkipped} />
    </div>
  );
}
