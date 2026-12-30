/**
 * File Description: Shows the first reading or the editable Voice Booth script with its film and Short decks.
 * Inputs and outputs: Script, deck previews, labels and edit callback -> reading lines or editable script.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import type { TeleprompterLine, VoiceBoothDecks } from "../../../backend/audio/voiceBooth/teleprompterDecks";
import { cueBadgeTone, formatSec } from "./boothDisplay";
import { Badge } from "./ui";

// The ordered breath lines of one deck, each with its cue badge.
function DeckLines({ deck }: { deck: TeleprompterLine[] }) {
  return (
    <ol className="flex max-h-56 flex-col gap-2 overflow-y-auto pr-1">
      {deck.map((line) => (
        <li key={line.id} className="rounded-md border border-line bg-sunken p-2.5 text-xs">
          <div className="mb-1">
            <Badge tone={cueBadgeTone(line.cue)}>{line.cue}</Badge>
          </div>
          <p className="text-ink">{line.text}</p>
        </li>
      ))}
    </ol>
  );
}

interface BoothSetupProps {
  firstVoice: boolean;
  scriptText: string;
  decks: VoiceBoothDecks | null;
  primaryScript: string;
  primaryFormat: string;
  shortScript: string;
  withShort: boolean;
  onScriptChange: (text: string) => void;
}

export function BoothSetup({
  firstVoice, scriptText, decks, primaryScript, primaryFormat, shortScript, withShort, onScriptChange,
}: BoothSetupProps) {
  return firstVoice ? (
    <ol data-testid="vb-lines" aria-label="Your lines" className="mx-auto flex max-w-2xl flex-col gap-3 font-sans text-lg leading-relaxed text-ink">
      {decks?.longDeck.map((line) => <li key={line.id}>{line.text}</li>)}
    </ol>
  ) : (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="vb-script-input" className="text-sm font-semibold text-ink">
            {primaryScript}
          </label>
        </div>
        <textarea
          id="vb-script-input"
          value={scriptText}
          onChange={(ev) => onScriptChange(ev.target.value)}
          rows={5}
          placeholder="Paste your narration script here (screenplay tags like [NARRATION] are stripped automatically)..."
          className="w-full rounded-lg border border-line bg-paper-2 p-3 font-sans text-sm text-ink placeholder:text-ink-soft focus:border-select focus:outline-hidden"
        />
      </div>

      {decks && decks.longDeck.length > 0 ? (
        <div className={withShort ? "grid grid-cols-1 gap-4 md:grid-cols-2" : "grid gap-4"}>
          <div className="flex flex-col gap-3 rounded-lg border border-line bg-paper-2 p-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-ink">{primaryScript}</h3>
                <p className="text-xs text-ink-soft">
                  {decks.stats.longLineCount} breath lines - ~{formatSec(decks.stats.estimatedLongSec)}
                </p>
              </div>
              <Badge tone="select">{primaryFormat}</Badge>
            </div>
            <DeckLines deck={decks.longDeck} />
          </div>

          {withShort && (<div className="flex flex-col gap-3 rounded-lg border border-line bg-paper-2 p-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-ink">{shortScript}</h3>
                <p className="text-xs text-ink-soft">
                  {decks.stats.shortLineCount} breath lines - ~{formatSec(decks.stats.estimatedShortSec)}
                </p>
              </div>
              <Badge tone="warn">Short</Badge>
            </div>
            <DeckLines deck={decks.shortDeck} />
          </div>)}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-line bg-sunken p-6 text-center text-sm text-ink-soft">
          Paste the script for {primaryScript} to prepare the teleprompter.
        </div>
      )}
    </div>
  );
}
