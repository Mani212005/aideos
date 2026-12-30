/**
 * File Description: Calm Studio Settings page opened from the header gear: houses account-level YouTube channel connection, team/subscriptions entry, and light/dark Studio appearance. Holds only real existing Studio settings.
 * Inputs and outputs: open state, team/connect callbacks and close handler -> open hairline Settings view.
 * Used by: editor/src/App.tsx.
 */

import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { getEarCheck, setEarCheck } from "../../state/panelRequests";
import { useStudioTheme } from "../../state/useStudioTheme";
import { YouTubeAccount } from "../YouTubeAccount";
import { Button, Note, SegmentedTabs, Switch } from "../ui";
import "../testSwim/testSwim.css";

interface EarCheckReply {
  earCheck: { allowed: boolean; notice: string };
}

export interface StudioSettingsProps {
  open: boolean;
  filmTitle: string;
  onClose: () => void;
  onOpenTeam: () => void;
  onOpenConnections: () => void;
}

/** Calm settings surface opened from the header gear. */
export function StudioSettings({ open, filmTitle, onClose, onOpenTeam, onOpenConnections }: StudioSettingsProps) {
  const { dark, toggle } = useStudioTheme();
  const [earCheck, setEarCheckState] = useState<{ allowed: boolean; notice: string } | null>(null);
  const [savingEarCheck, setSavingEarCheck] = useState(false);
  const [earCheckError, setEarCheckError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void getEarCheck<EarCheckReply>()
      .then((body) => {
        if (active) {
          setEarCheckState(body.earCheck);
          setEarCheckError(null);
        }
      })
      .catch((error: unknown) => {
        if (active) setEarCheckError(error instanceof Error ? error.message : String(error));
      });
    return () => { active = false; };
  }, [open]);

  const toggleEarCheck = (allowed: boolean) => {
    setSavingEarCheck(true);
    setEarCheckError(null);
    void setEarCheck<EarCheckReply>(allowed)
      .then((body) => setEarCheckState(body.earCheck))
      .catch((error: unknown) => setEarCheckError(error instanceof Error ? error.message : String(error)))
      .finally(() => setSavingEarCheck(false));
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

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
            <h2 className="text-sm font-semibold text-ink">Ear-check on cuts</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-soft">
              {earCheck?.notice ?? "Off until you turn it on. When on, short pieces of your voice (about 3 seconds around each cut) leave this computer to Google Gemini through your signed-in account so it can listen for clipped words or leftover repeats."}
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm text-ink">Listen to voice cuts</span>
              <Switch
                on={earCheck?.allowed ?? false}
                onChange={toggleEarCheck}
                disabled={!earCheck || savingEarCheck}
                label="Ear-check on cuts"
                data-testid="settings-ear-check-switch"
              />
            </div>
            {earCheckError ? <Note tone="danger">{earCheckError}</Note> : null}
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
