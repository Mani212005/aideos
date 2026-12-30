/**
 * File Description: The last choice under a maker's models: a field for the exact name of a model that the maker's own list does not carry. The maker's program takes it or refuses it when it works, and its answer stands in the chat.
 * Inputs and outputs: a typed name -> the name as the chosen model.
 * Used by: editor/src/components/team/FishEditor.tsx.
 */

import { useState } from "react";
import { cn } from "../ui";

/** A quiet button that turns into the field. */
export function OtherModel({ className, onChoose }: { className?: string; onChoose: (model: string) => void }) {
  const [name, setName] = useState<string | null>(null);
  if (name === null) return <button type="button" onClick={() => setName("")} className={cn("min-h-8 shrink-0 rounded-lg px-2 font-sans text-xs text-ink-soft nb-interactive hover:bg-sunken hover:text-ink", className)}>Another model...</button>;
  return (
    <input
      autoFocus
      value={name}
      maxLength={120}
      spellCheck={false}
      autoCapitalize="off"
      aria-label="Exact name of the model"
      placeholder="Exact name, then Enter"
      onChange={(event) => setName(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          setName(null);
          return;
        }
        // The arrows and Enter belong to the field, not to the window or the message around it.
        event.stopPropagation();
        if (event.key !== "Enter") return;
        event.preventDefault();
        const typed = event.currentTarget.value.trim();
        if (!typed) return;
        onChoose(typed);
        setName(null);
      }}
      className="min-h-9 w-full shrink-0 rounded-lg border border-line bg-paper px-2 font-sans text-xs text-ink"
    />
  );
}
