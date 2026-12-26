/**
 * File Description: The one control that says who does something, and changes it: a button with the maker and the model, and a small window with makers, models and thinking levels beside each other. A choice counts at once. Arrow keys move, Enter chooses, Escape closes.
 * Inputs and outputs: the seat, the makers and the job -> the changed seat.
 * Used by: editor/src/components/team/TeamBoard.tsx, editor/src/components/team/WorkList.tsx, the message field of the chat.
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, Plus } from "lucide-react";
import { cn } from "../ui";
import type { Connection, Job, Seat } from "./contract";
import { effortWord, seatWords, whyNot } from "./teamWords";

/** The least room between the window and the edge of the screen. */
const EDGE_PX = 12;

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
    <div data-column role="radiogroup" aria-label={title} className={cn("flex min-h-0 flex-col gap-0.5 overflow-y-auto p-2", className)}>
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
            {note ? <span className="block truncate text-xs font-normal text-ink-soft">{note}</span> : null}
          </span>
          <Check aria-hidden className={cn("h-3.5 w-3.5 shrink-0", !chosen && "invisible")} />
        </button>
      ))}
      {children}
    </div>
  );
}

// Moves the focus with the arrow keys: up and down in a column, left and right between columns.
function onArrows(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
  event.preventDefault();
  const buttonsOf = (column: Element) => [...column.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const columns = [...event.currentTarget.querySelectorAll("[data-column]")];
  const at = columns.findIndex((column) => column.contains(document.activeElement));
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    const column = columns[at + (event.key === "ArrowRight" ? 1 : -1)];
    if (column) (column.querySelector<HTMLButtonElement>('[aria-checked="true"]:not(:disabled)') ?? buttonsOf(column)[0])?.focus();
    return;
  }
  const buttons = at < 0 ? [] : buttonsOf(columns[at]);
  const now = buttons.indexOf(document.activeElement as HTMLButtonElement);
  buttons[(now + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
}

export interface SeatPickerProps {
  seat: Seat;
  connections: Connection[];
  /** The job it is for; makers that cannot do it are not offered. */
  job?: Job;
  onChange: (seat: Seat) => void;
  /** Opens the screen where makers are connected. */
  onConnect: () => void;
  /** Where the window opens from the button. */
  side?: "above" | "below";
  align?: "left" | "right";
  /** Only the maker on the button; the window still shows everything. */
  short?: boolean;
  /** Without a frame, for a line of text. */
  quiet?: boolean;
  className?: string;
}

/** Shows who does something and lets the owner change it. */
export function SeatPicker({ seat, connections, job, onChange, onConnect, side = "below", align = "right", quiet = false, short = false, className }: SeatPickerProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const pane = useRef<HTMLDivElement>(null);
  // The window stays on the screen, also when its button is near the edge.
  useLayoutEffect(() => {
    const node = pane.current;
    if (!open || !node) return;
    const { left, right } = node.getBoundingClientRect();
    const over = Math.max(0, right + EDGE_PX - document.documentElement.clientWidth) || Math.min(0, left - EDGE_PX);
    if (over) node.style.transform = `translateX(${-over}px)`;
  }, [open]);
  const { name, detail } = seatWords(seat, connections);
  const maker = connections.find((one) => one.id === seat.agent);
  const model = maker?.models.find((one) => one.id === seat.model);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]:not(:disabled), [role="radio"]:not(:disabled)')?.focus();
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  return (
    <div
      ref={root}
      className={cn("relative inline-flex min-w-0", className)}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title="Change who does this"
        onClick={() => setOpen(!open)}
        className={cn(
          "inline-flex min-w-0 items-center gap-1.5 rounded-lg font-sans text-ink nb-interactive",
          quiet ? "-mx-1.5 h-6 px-1.5 text-xs text-ink-soft hover:bg-sunken hover:text-ink" : "h-9 border border-line bg-paper-3 px-3 text-sm hover:bg-sunken",
          open && (quiet ? "bg-sunken text-ink" : "border-select"),
        )}
      >
        <span className="min-w-0 truncate"><span className={cn(!quiet && "font-semibold")}>{name}</span>{detail && !short ? <span className="text-ink-soft"> {detail}</span> : null}</span>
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
            "absolute z-50 grid h-[276px] w-[500px] max-w-[90vw] grid-cols-[158px_1fr_136px] overflow-hidden rounded-lg border border-line bg-paper-2 shadow-frame",
            side === "above" ? "bottom-full mb-2" : "top-full mt-2",
            align === "right" ? "right-0" : "left-0",
          )}
        >
          <Column
            title="Who"
            className="border-r border-line bg-paper"
            choices={connections.map((one) => {
              const reason = whyNot(one, job);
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
              { key: "", label: `${name} chooses`, chosen: !seat.model, onChoose: () => onChange({ agent: seat.agent }) },
              ...(maker?.models ?? []).map((one) => ({
                key: one.id, label: one.name, chosen: one.id === seat.model,
                onChoose: () => onChange({ agent: seat.agent, model: one.id, ...(seat.effort && one.efforts.includes(seat.effort) ? { effort: seat.effort } : {}) }),
              })),
            ]}
          />
          {model && model.efforts.length > 0 ? (
            <Column
              title="Thinking"
              className="border-l border-line"
              choices={[
                { key: "", label: "Usual", chosen: !seat.effort, onChoose: () => onChange({ agent: seat.agent, model: seat.model }) },
                ...model.efforts.map((effort) => ({ key: effort, label: effortWord(effort), chosen: effort === seat.effort, onChoose: () => onChange({ ...seat, effort }) })),
              ]}
            />
          ) : <div className="border-l border-line" />}
        </div>
      ) : null}
    </div>
  );
}
