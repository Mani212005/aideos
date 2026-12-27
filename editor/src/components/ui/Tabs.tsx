/**
 * File Description: Navigation primitives for the Aideos editor chrome.
 * SegmentedTabs is the horizontal segmented switcher used for panel and sub-view modes.
 * Inputs and outputs: tab items, active key, and onChange -> tabbed navigation header.
 * Used by: editor/src/components/ui/index.ts, editor stages.
 */

import React from "react";
import { cn } from "./cn";

export interface SegmentedTabItem<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  /** Optional count or state suffix rendered in mono after the label. */
  suffix?: React.ReactNode;
  title?: string;
  /** Says more than the label where the label is short. */
  ariaLabel?: string;
}

export interface SegmentedTabsProps<T extends string> {
  items: ReadonlyArray<SegmentedTabItem<NoInfer<T>>>;
  value: T;
  onChange: (value: NoInfer<T>) => void;
  size?: "sm" | "md";
  className?: string;
  ariaLabel?: string;
}

/** Horizontal segmented switcher where the active segment is a light key on a quiet ground. */
export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  size = "md",
  className,
  ariaLabel,
}: SegmentedTabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn("inline-flex shrink-0 items-stretch gap-0.5 rounded-lg bg-sunken p-1", className)}
    >
      {items.map((item) => {
        const isActive = item.value === value;
        return (
          <button
            key={item.value}
            role="tab"
            type="button"
            aria-selected={isActive}
            aria-label={item.ariaLabel}
            title={item.title ?? item.label}
            onClick={() => onChange(item.value)}
            className={cn(
              "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md font-sans font-semibold leading-none",
              "transition-colors duration-nb ease-nb",
              size === "sm" ? "min-h-7 px-3 text-xs" : "min-h-8 px-4 text-sm",
              isActive ? "bg-paper-2 text-ink shadow-frame" : "text-ink-soft hover:text-ink",
            )}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.suffix ? <span className="font-mono text-xs opacity-80">{item.suffix}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
