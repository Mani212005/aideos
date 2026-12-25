/**
 * File Description: An on/off switch (role "switch") for settings that stay set, such as whether clip previews may leave the computer. The track uses the primary accent when on and the sunken surface when off, with the label beside it, so the state reads at a glance and one click flips it.
 * Inputs and outputs: on state, change handler, label and optional busy flag -> an accessible switch button.
 * Used by: editor/src/components/UserAssetsPanel.tsx.
 */

import React from "react";
import { cn } from "./cn";

export interface SwitchProps {
  on: boolean;
  onChange: (next: boolean) => void;
  /** The visible label; also the accessible name. */
  label: React.ReactNode;
  /** The word shown after the label for the current state (defaults to On or Off). */
  stateText?: string;
  disabled?: boolean;
  title?: string;
  className?: string;
  "data-testid"?: string;
}

/** A labelled on/off switch. */
export function Switch({ on, onChange, label, stateText, disabled = false, title, className, ...rest }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      title={title}
      onClick={() => onChange(!on)}
      data-testid={rest["data-testid"]}
      className={cn("group inline-flex min-w-0 items-center gap-2 rounded text-left nb-interactive disabled:cursor-not-allowed disabled:opacity-50", className)}
    >
      <span
        aria-hidden
        className={cn(
          "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors duration-nb ease-nb",
          on ? "border-primary bg-primary" : "border-line bg-sunken",
        )}
      >
        <span
          className={cn(
            "absolute h-3 w-3 rounded-full transition-transform duration-nb ease-nb",
            on ? "translate-x-[15px] bg-primary-ink" : "translate-x-[2px] bg-ink-mute",
          )}
        />
      </span>
      <span className="min-w-0 font-sans text-xs font-semibold text-ink">{label}</span>
      <span className={cn("font-mono text-xs", on ? "text-ink" : "text-ink-mute")}>{stateText ?? (on ? "On" : "Off")}</span>
    </button>
  );
}
