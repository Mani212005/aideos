/**
 * File Description: The control that says who works, and changes it: a button with the maker and the model, and a small window with makers, models and thinking levels beside each other. A choice counts at once. Arrow keys move, Enter chooses, Escape closes.
 * Inputs and outputs: the seat and the makers -> the changed seat.
 * Used by: editor/src/components/chat/FilmChat.tsx, editor/src/components/shell/StartBox.tsx.
 */

import { useId, type ReactNode } from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import { cn } from "../ui";
import type { AgentId, Connection } from "../../../../backend/agentRun/connectionTypes";
import { effortsFor } from "../../../../backend/agentRun/connectionTypes";
import { OtherModel } from "./OtherModel";
import { effortWord, inSentence, modelsToShow, seatWords, whyNot, withEffort, withModel } from "./teamWords";
import { onArrows, usePopover } from "./usePopover";

interface Choice {
  key: string;
  label: string;
  note?: string;
  chosen: boolean;
  disabled?: boolean;
  onChoose: () => void;
}

// One column of the window.
function Column({ title, choices, className, children }: { title: string; choices: Choice[]; className?: string; children?: ReactNode }) {
  return (
    <div data-column role="radiogroup" aria-label={title} className={cn("flex min-h-0 flex-col gap-0.5 border-line p-2 max-sm:border-x-0 max-sm:border-b sm:overflow-y-auto", className)}>
      <p className="px-2 pb-1 pt-1 font-sans text-xs text-ink-soft">{title}</p>
      {choices.map(({ key, label, note, chosen, disabled, onChoose }) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={chosen}
          disabled={disabled}
          onClick={onChoose}
          className={cn(
            "flex min-h-9 w-full shrink-0 items-center gap-2 rounded-lg px-2 py-1 text-left font-sans text-sm nb-interactive",
            chosen ? "bg-select-tint font-semibold text-select-text" : "text-ink hover:bg-sunken",
            disabled && "text-ink-soft hover:bg-transparent",
          )}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate">{label}</span>
            {note ? <span className="block text-xs font-normal text-ink-soft">{note}</span> : null}
          </span>
          <Check aria-hidden className={cn("h-3.5 w-3.5 shrink-0", !chosen && "invisible")} />
        </button>
      ))}
      {children}
    </div>
  );
}

/** Who works. Without a model or a thinking level the maker's own choice counts. */
export interface Seat {
  agent: AgentId;
  model?: string;
  effort?: string;
}

export interface SeatPickerProps {
  seat: Seat;
  /** Why the maker in the seat cannot work now, such as "Back at 09:30". */
  trouble: string | null;
  connections: Connection[];
  /** Where the window opens. */
  below?: boolean;
  onChange: (seat: Seat) => void;
  /** Opens the screen where makers are connected. */
  onConnect: () => void;
}

/** Shows who works and lets the owner change it. */
export function SeatPicker({ seat, trouble, connections, below = false, onChange, onConnect }: SeatPickerProps) {
  const { open, setOpen, root, button, pane, onKeyDown, onBlur } = usePopover();
  const id = useId();
  const { name, detail } = seatWords(seat, connections);
  const maker = connections.find((one) => one.id === seat.agent);
  const efforts = effortsFor(maker?.models ?? [], seat.model);

  return (
    <div
      ref={root}
      className="relative inline-flex min-w-0 max-w-full"
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    >
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={`${[name, detail].filter(Boolean).join(" ")}${trouble ? `, ${inSentence(trouble)}` : ""}. Change who does this`}
        onClick={() => setOpen(!open)}
        className={cn("inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 font-sans text-xs text-ink-soft nb-interactive hover:bg-sunken hover:text-ink", open && "bg-sunken text-ink")}
      >
        <span className="min-w-0 truncate">{name}{trouble ? <span className="text-warn">, {inSentence(trouble)}</span> : detail ? <span className="text-ink-soft"> {detail}</span> : null}</span>
        <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-ink-soft" />
      </button>
      {open ? (
        <div
          ref={pane}
          id={id}
          role="dialog"
          aria-label="Who does this"
          onKeyDown={onArrows}
          className={cn(
            "absolute left-0 z-50 grid w-[500px] max-w-[calc(100vw-24px)] grid-cols-[158px_1fr_136px] sm:h-[276px] max-sm:max-h-[60vh] max-sm:w-64 max-sm:grid-cols-1 max-sm:overflow-y-auto sm:overflow-hidden rounded-lg border border-line bg-paper-2 shadow-frame", below ? "top-full mt-1" : "bottom-full mb-2",
          )}
        >
          <Column
            title="Who"
            className="border-r border-line bg-paper"
            choices={connections.filter((one) => one.enabled || one.id === seat.agent).map((one) => {
              const reason = whyNot(one);
              return { key: one.id, label: one.name, note: reason ?? undefined, chosen: one.id === seat.agent, disabled: reason !== null, onChoose: () => { if (one.id !== seat.agent) onChange({ agent: one.id }); } };
            })}
          >
            <button type="button" onClick={() => { setOpen(false); onConnect(); }} className="mt-auto flex min-h-9 shrink-0 items-center gap-2 rounded-lg px-2 font-sans text-sm text-ink-soft nb-interactive hover:bg-sunken hover:text-ink">
              <Plus aria-hidden className="h-3.5 w-3.5" />Connect another
            </button>
          </Column>
          <Column
            title="Model"
            choices={[
              { key: "", label: `${name} chooses`, note: "The model it uses when nobody picks one", chosen: !seat.model, onChoose: () => onChange(maker ? withModel(seat, maker) : { agent: seat.agent }) },
              ...(maker ? modelsToShow(maker).map((one) => ({ key: one.id, label: one.name, chosen: one.id === seat.model, onChoose: () => onChange(withModel(seat, maker, one.id)) })) : []),
              ...(seat.model && !maker?.models.some(({ id: one }) => one === seat.model) ? [{ key: seat.model, label: seat.model, chosen: true, onChoose: () => undefined }] : []),
            ]}
          >
            {maker?.anyModel ? <OtherModel key={maker.id} className="text-left" onChoose={(model) => onChange(withModel(seat, maker, model))} /> : null}
          </Column>
          {efforts.length > 0 ? (
            <Column
              title="Thinking"
              className="border-l border-line"
              choices={[
                { key: "", label: "Usual", chosen: !seat.effort, onChoose: () => onChange(withEffort(seat)) },
                ...efforts.map((effort) => ({ key: effort, label: effortWord(effort), chosen: effort === seat.effort, onChoose: () => onChange(withEffort(seat, effort)) })),
              ]}
            />
          ) : <div className="border-l border-line max-sm:hidden" />}
        </div>
      ) : null}
    </div>
  );
}
