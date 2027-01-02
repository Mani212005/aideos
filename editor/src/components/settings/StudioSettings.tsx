/**
 * File Description: Calm Studio Settings page opened from the header gear: houses account-level YouTube channel connection, team/subscriptions entry, and light/dark Studio appearance. Holds only real existing Studio settings.
 * Inputs and outputs: open state, team/connect callbacks and close handler -> open hairline Settings view.
 * Used by: editor/src/App.tsx.
 */

import { BrandBook } from "./BrandBook";
import { ClaudeControlSection } from "./ClaudeControlSection";
import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useStudioTheme } from "../../state/useStudioTheme";
import { YouTubeAccount } from "../YouTubeAccount";
import { Button, SegmentedTabs } from "../ui";
import "../testSwim/testSwim.css";

export interface StudioSettingsProps {
  open: boolean;
  filmTitle: string;
  onClose: () => void;
  onOpenTeam: () => void;
  onOpenConnections: () => void;
}

/** Calm settings surface opened from the header gear. */
export function StudioSettings({ open, filmTitle, onClose, onOpenTeam, onOpenConnections }: StudioSettingsProps) {
  const [book, setBook] = useState(false);
  const { dark, toggle } = useStudioTheme();

  useEffect(() => {
    if (!open || book) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, book, onClose]);

  if (!open) return null;

  return (
    <div className="st-settings" role="dialog" aria-label="Studio settings" data-testid="studio-settings" onPointerDown={(e) => e.stopPropagation()}>
      <div className="st-settings-inner">
        <div className="flex flex-col items-start gap-2 border-b border-line pb-5">
          <Button tone="ghost" size="sm" className="-ml-2.5" onClick={onClose}>
            <ArrowLeft className="h-4 w-4" aria-hidden /> Back to {filmTitle}
          </Button>
          <h1 className="font-brand text-4xl font-normal tracking-tight text-ink">Settings</h1>
        </div>

        <section className="st-settings-sec">
          <div>
            <h2 className="text-sm font-semibold text-ink">Brand</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-soft">Logo, colours, voice and end card for new films.</p>
          </div>
          <div><Button size="md" onClick={() => setBook(true)}>Brand book</Button></div>
          {book && <BrandBook onBack={() => setBook(false)} />}
        </section>

        <section className="st-settings-sec">
          <div>
            <h2 className="text-sm font-semibold text-ink">YouTube channel</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-soft">
              Read-only access for views and retention on published films. Aideos never uploads or changes videos.
            </p>
          </div>
          <div>
            <YouTubeAccount shown={null} checkAgain={0} onChange={() => {}} onSignedIn={() => {}} />
          </div>
        </section>

        <section className="st-settings-sec">
          <div>
            <h2 className="text-sm font-semibold text-ink">Team &amp; subscriptions</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-soft">
              Choose who works on your films and manage connected AI plans.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button size="md" onClick={() => { onClose(); onOpenTeam(); }}>Who makes your films</Button>
            <Button tone="ghost" size="md" onClick={() => { onClose(); onOpenConnections(); }}>Subscriptions</Button>
          </div>
        </section>

        <section className="st-settings-sec">
          <div>
            <h2 className="text-sm font-semibold text-ink">Use AIDeos from Claude</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-soft">
              Control this Studio from Claude Code on this Mac. Only apps with this key can connect.
            </p>
          </div>
          <div>
            <ClaudeControlSection />
          </div>
        </section>

        <section className="st-settings-sec">
          <div>
            <h2 className="text-sm font-semibold text-ink">Appearance</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-soft">
              Ink at night, Porcelain by day.
            </p>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm text-ink">Studio theme</span>
            <SegmentedTabs
              ariaLabel="Studio theme"
              value={dark ? "dark" : "light"}
              onChange={(next) => {
                if ((next === "dark") !== dark) toggle();
              }}
              items={[
                { value: "dark", label: "Ink" },
                { value: "light", label: "Porcelain" },
              ]}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
