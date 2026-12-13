/**
 * File Description: Signal entrance to the narrated film studio.
 * Inputs and outputs: entry action -> theme switch, animated wave and route to Films.
 * Used by: App.tsx.
 */

import { ArrowRight, AudioLines } from "lucide-react";
import { Brand } from "../components/shell/Brand";
import { Button, ThemeToggle } from "../components/ui";
import { SignalWave } from "./SignalWave";
import "./signal.css";

// Present the entrance independently of film loading and editor keyboard shortcuts.
export function Signal({ onExplore }: { onExplore: () => void }) {
  return (
    <main className="signal">
      <header className="flex items-center justify-between">
        <Brand large />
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
