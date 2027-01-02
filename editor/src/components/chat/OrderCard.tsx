/**
 * File Description: The opening message card in the film chat after the first page is sent: shows what was chosen (format, voice, cuts, channel, look, model, pictures, and any other demands) as short labelled lines, then the verbatim script folded when long, with a copy button for the full order.
 * Inputs and outputs: filmId, FilmOrder, optional opening wish/seat/team and connections -> one calm message card with expandable script and copy button.
 * Used by: editor/src/components/chat/FilmChat.tsx.
 */

import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { Connection } from "../../../../backend/agentRun/connectionTypes";
import type { FilmOrder } from "../../../../backend/studioChat/types";
import type { Seat, Team, Work } from "../../../../backend/team/types";
import { CopyButton } from "./CopyButton";
import { extractOrderScript, foldScript, formatOrderModel, orderCopyText, orderLinesWithModel } from "./orderCardModel";

export interface OrderCardProps {
  filmId: string;
  order: FilmOrder;
  /** The opening Lead wish text when started from the first page, so the exact submitted prompt text is shown. */
  wishWhat?: string;
  /** The seat that took the order (opening Lead seat, or active maker seat before a wish starts). */
  seat: Seat | null;
  /** The film's team, used only when multiple seats differ across jobs. */
  team: Team | null;
  /** Jobs spawned under the opening wish, if any. */
  jobs?: readonly Work[];
  connections: readonly Connection[];
}

/** Shows the exact first-page choices and verbatim script handed to the model. */
export function OrderCard({ filmId, order, wishWhat, seat, team, jobs = [], connections }: OrderCardProps) {
  const [expanded, setExpanded] = useState(false);
  const modelLine = formatOrderModel(seat, team, connections, jobs);
  const lines = orderLinesWithModel(order, modelLine);
  const script = extractOrderScript(wishWhat, order.script);
  const scriptState = foldScript(script);
  const copy = orderCopyText(lines, order.pictures, script);
  const pictureCount = order.pictures.length;

  return (
    <section
      data-testid="chat-order"
      aria-label="Your order"
      className="group/copy relative flex flex-col gap-2.5 rounded-lg border border-line bg-select-tint p-3 font-sans text-sm text-ink"
    >
      <div className="flex items-center justify-between gap-2 pr-7">
        <p className="text-xs font-semibold text-ink-soft">Your order</p>
      </div>
      <CopyButton text={copy} label="Copy your order" className="right-1.5 top-1.5" />

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs leading-relaxed">
        {lines.map(({ label, value }) => (
          <div key={label} className="contents">
            <dt className="font-medium text-ink-soft">{label}</dt>
            <dd className="min-w-0 break-words text-ink">{value}</dd>
          </div>
        ))}
        {pictureCount > 0 ? (
          <div className="contents">
            <dt className="font-medium text-ink-soft">Pictures</dt>
            <dd className="min-w-0 text-ink">
              <span>{pictureCount === 1 ? "1 picture" : `${pictureCount} pictures`}</span>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {order.pictures.map((pic) => (
                  <img
                    key={pic.file}
                    src={`/api/films/${encodeURIComponent(filmId)}/storyboard/owner/${encodeURIComponent(pic.file)}`}
                    alt={pic.name}
                    title={`${pic.order}. ${pic.name}`}
                    className="h-10 w-14 rounded border border-line bg-sunken object-contain"
                  />
                ))}
              </div>
            </dd>
          </div>
        ) : null}
      </dl>

      {script ? (
        <div className="flex flex-col gap-1 border-t border-line pt-2">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-xs font-medium text-ink-soft">Script</p>
            {scriptState.folded ? (
              <span className="text-xs tabular-nums text-ink-mute">
                {scriptState.wordCount === 1 ? "1 word" : `${scriptState.wordCount} words`}
              </span>
            ) : null}
          </div>
          <p data-testid="order-script-body" className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">
            {scriptState.folded && !expanded ? scriptState.preview : script}
          </p>
          {scriptState.folded ? (
            <button
              type="button"
              data-testid="order-script-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded((open) => !open)}
              className="mt-0.5 inline-flex items-center gap-1 self-start rounded text-xs font-medium text-ink-soft hover:text-ink"
            >
              {expanded ? (
                <>
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                  Show less
                </>
              ) : (
                <>
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                  Show full script
                </>
              )}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
