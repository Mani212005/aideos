/**
 * File Description: Relay navigation for Films and the four production lenses.
 * Inputs and outputs: stages, active view, status flags and selection callback -> accessible rail.
 * Used by: editor/src/App.tsx.
 */

import { Library } from "lucide-react";
import type { ReactNode } from "react";
import { Button, ThemeToggle, cn } from "../ui";

export interface Lens<Id extends string> {
  id: Id;
  label: string;
  icon: ReactNode;
  title: string;
}

export interface LensBarProps<Id extends string> {
  lenses: ReadonlyArray<Lens<Id>>;
  active: Id | "films";
  flags: Partial<Record<Id, "warn" | "success">>;
  onSelect: (id: Id | "films") => void;
}

// Keep the marker on the active item as the rail scrolls in short windows.
export function LensBar<Id extends string>({ lenses, active, flags, onSelect }: LensBarProps<Id>) {
  const views: Lens<Id | "films">[] = [
    { id: "films", label: "Films", icon: <Library size={21} aria-hidden />, title: "Films" },
    ...lenses,
  ];
  const index = views.findIndex((view) => view.id === active);

  return (
    <div className="flex shrink-0 items-center border-b border-line bg-paper-2 pr-2 md:w-24 md:flex-col md:border-b-0 md:border-r md:pb-6 md:pr-0">
      <nav aria-label="Production stages" className="relative flex min-h-0 w-full flex-1 gap-1 overflow-auto bg-paper-2 p-2 md:flex-col md:gap-2 md:px-3 md:py-4">
        <span
          aria-hidden
          className="absolute left-0 top-9 hidden h-8 w-1 rounded-r bg-primary transition-transform duration-[var(--nb-marker)] ease-nb md:block"
          style={{ transform: `translateY(${index * 80}px)` }}
        />
        {views.map((lens, i) => {
          const on = lens.id === active;
          const flag = lens.id === "films" ? undefined : flags[lens.id];
          return (
            <Button
              key={lens.id}
              tone="ghost"
              onClick={() => onSelect(lens.id)}
              title={i === 0 ? lens.title : `${lens.title} (${i})`}
              aria-current={on ? "page" : undefined}
              aria-description={flag === "warn" ? "Needs attention" : flag === "success" ? "Ready" : undefined}
              className={cn(
                "relative h-14 min-w-0 flex-1 flex-col gap-1 px-1 text-xs md:h-[72px] md:flex-none md:text-sm",
                on && "bg-select-tint text-select hover:bg-select-tint",
              )}
            >
              {lens.icon}
              <span>{lens.label}</span>
              {flag && <span className={cn("absolute right-1 top-1 h-2 w-2 rounded-full md:right-3 md:top-3", flag === "warn" ? "bg-warn" : "bg-success")} aria-hidden />}
            </Button>
          );
        })}
      </nav>
      <ThemeToggle />
    </div>
  );
}
