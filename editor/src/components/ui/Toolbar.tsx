/**
 * File Description: Toolbar primitives for the Aideos editor chrome.
 * Toolbar is the seam-bounded control strip above working surfaces, ToolbarGroup clusters related
 * controls, and ToolbarDivider draws the hairline seam between clusters. Keeping these here means
 * every toolbar in the editor has the same height, padding and separator weight.
 * Inputs and outputs: toolbar actions and children -> horizontal action toolbar.
 * Used by: editor/src/components/ui/index.ts, editor header and panels.
 */

import React from "react";
import { cn } from "./cn";

export type ToolbarProps = React.HTMLAttributes<HTMLDivElement>;

/** Control strip with a bottom hairline seam against the surface it sits on. */
export function Toolbar({ className, children, ...rest }: ToolbarProps) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-paper px-panel py-2 text-ink",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

export type ToolbarGroupProps = React.HTMLAttributes<HTMLDivElement>;

/** Cluster of related toolbar controls. */
export function ToolbarGroup({ className, children, ...rest }: ToolbarGroupProps) {
  return (
    <div className={cn("flex items-center gap-1", className)} {...rest}>
      {children}
    </div>
  );
}

/** Hairline vertical seam between toolbar clusters. */
export function ToolbarDivider() {
  return <div aria-hidden className="h-6 w-px shrink-0 bg-line" />;
}
