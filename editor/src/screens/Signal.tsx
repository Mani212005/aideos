/**
 * File Description: Signal entrance to the narrated film studio.
 * Inputs and outputs: entry action -> theme switch, animated wave and route to Films.
 * Used by: App.tsx.
 */

import { ArrowRight, AudioLines } from "lucide-react";
import { Button, ThemeToggle } from "../components/ui";
import { SignalWave } from "./SignalWave";
import "./signal.css";

// Present the entrance independently of film loading and editor keyboard shortcuts.
export function Signal({ onExplore }: { onExplore: () => void }) {
  return (
    <main className="signal">
      <header className="flex items-center justify-between">
        <strong className="flex items-center gap-2 font-title text-[26px] tracking-[-0.054em]">
          <svg aria-hidden="true" className="h-8 w-9 text-primary" viewBox="0 0 36 30" fill="currentColor">
            <path d="M0 28 14 2h8L8 28zm13 0 11-20 11 20h-9l-2-5-3 5Z" />
          </svg>
          AIDeos
        </strong>
        <ThemeToggle />
      </header>
      <div className="signal-lead">
        <div>
          <div className="flex items-center gap-3 font-mono text-xs font-semibold uppercase tracking-[0.14em]">
            <AudioLines aria-hidden size={26} className="text-select" />
            Narrated film studio
          </div>
          <h1>AIDeos<span className="text-select" aria-hidden>.</span></h1>
        </div>
        <div>
          <p>Start with a script.<br />Cut to the sound of your voice.</p>
          <Button className="signal-explore" onClick={onExplore}>
            Explore more <ArrowRight aria-hidden size={22} />
          </Button>
        </div>
      </div>
      <SignalWave />
    </main>
  );
}
