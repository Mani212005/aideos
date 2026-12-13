/**
 * File Description: In-place loading shapes for pending Studio regions.
 * Inputs and outputs: optional announcement and shape dimensions -> non-interactive placeholder.
 * Used by: Studio screens while waiting for the first usable response.
 */

import { cn } from "./cn";

// Give one shape per pending region a label. Other shapes stay out of the accessibility tree.
export function Skeleton({ label, className }: { label?: string; className?: string }) {
  return (
    <span
      role={label ? "status" : undefined}
      aria-hidden={label ? undefined : true}
      className={cn("nb-skeleton block h-4 shrink-0 rounded-lg", className)}
    >
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
}

// Reserve a heading and rows inside the existing scroll area without creating focus targets.
export function SkeletonRows({ label, rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div className="flex flex-col gap-3">
      <Skeleton label={label} className="h-6 w-1/3" />
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-10" />
      ))}
    </div>
  );
}
