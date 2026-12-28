/**
 * File Description: The YouTube connection in the Check lens: choose Google's app file once, connect on Google's own page in a new tab, see which channel is connected, and disconnect. A password or token never reaches this page.
 * Inputs and outputs: /api/youtube-account -> the state of the connection and the buttons that fit it; tells its parent when the connection changes and when a sign-in just finished.
 * Used by: editor/src/components/YouTubePanel.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { YoutubeAccountView } from "../../../backend/youtube/routes";
import { Button, Note, Spinner } from "./ui";
import { answeredSentence } from "../state/ask";

const GUIDE = "https://github.com/Mani212005/aideos/blob/main/docs/YOUTUBE_NUMBERS.md#connect-your-channel";
/** How often to ask whether the owner has finished on Google's page. */
const WAIT_MS = 1500;

const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long" });

/** The connection row of the YouTube panel. */
export function YouTubeAccount({ shown, checkAgain, onChange, onSignedIn }: {
  /** A message the parent already shows, so it is not said twice. */
  shown: string | null;
  /** Looks at the connection again whenever this changes. */
  checkAgain: number;
  onChange: (connected: boolean) => void;
  onSignedIn: () => void;
}) {
  const [account, setAccount] = useState<YoutubeAccountView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  // Asks for the state, or takes one step and shows the state after it. Answers null when it did not work.
  const ask = useCallback(async (step?: string, body: unknown = {}): Promise<YoutubeAccountView | null> => {
    try {
      const response = await fetch(`/api/youtube-account${step ? `/${step}` : ""}`, step ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
      const answer = (await response.json()) as YoutubeAccountView & { error?: string };
      if (!response.ok) throw new Error(answeredSentence(response.status, answer));
      setAccount(answer);
      setError(null);
      return answer;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return null;
    }
  }, []);

  const act = async (step: string, body?: unknown) => {
    setBusy(true);
    const answer = await ask(step, body);
    setBusy(false);
    return answer;
  };

  useEffect(() => void ask(), [ask, checkAgain]);

  const connected = account !== null && account.channel !== null;
  useEffect(() => onChange(connected), [connected, onChange]);

  // While Google's page is open, looks for the end of the sign-in.
  const waiting = Boolean(account?.waitingAt);
  const signedIn = useRef(onSignedIn);
  useEffect(() => {
    signedIn.current = onSignedIn;
  });
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const timer = window.setInterval(() => {
      void ask().then((answer) => {
        if (stopped || !answer || answer.waitingAt) return;
        stopped = true;
        if (answer.channel !== null) signedIn.current();
      });
    }, WAIT_MS);
    return () => window.clearInterval(timer);
  }, [waiting, ask]);

  const connect = async () => {
    // The tab has to open during the click itself, or the browser blocks it.
    const tab = window.open("", "_blank");
    const answer = await act("start");
    if (!tab) return;
    if (!answer?.waitingAt) {
      tab.close();
      return;
    }
    tab.opener = null;
    tab.location.replace(answer.waitingAt);
  };

  if (!account) return error ? <Note tone="warn">{error}</Note> : null;
  const news = account.note ?? account.ended;
  return (
    <div data-testid="youtube-account" className="flex flex-col gap-2">
      {error ? <Note tone="warn">{error}</Note> : news && news !== shown ? <Note tone="info">{news}</Note> : null}
      <div className="flex flex-wrap items-center gap-2 font-sans text-xs text-ink-soft">
        {account.channel !== null ? (
          <>
            <span className="min-w-0 flex-1">
              Connected to <span className="font-semibold text-ink">{account.channel}</span>, read-only.
              {account.endsAt ? ` Google asks you to sign in again on ${dayOf(account.endsAt)}.` : ""}
            </span>
            <Button size="xs" tone="ghost" disabled={busy} onClick={() => void act("disconnect")}>Disconnect</Button>
          </>
        ) : account.waitingAt ? (
          <>
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <Spinner />
              <span>
                Finish the sign-in on Google's page. <a className="font-semibold text-ink underline" href={account.waitingAt} target="_blank" rel="noreferrer">Open it again</a>
              </span>
            </span>
            <Button size="xs" tone="ghost" onClick={() => void act("cancel")}>Cancel</Button>
          </>
        ) : (
          <>
            <span className="min-w-[260px] flex-1">
              {account.hasClient
                ? "Sign in on Google's own page. aideos can only read numbers; it can never upload, change or delete anything."
                : <>Connect your channel to see its real numbers. First choose the app file you downloaded from Google. <a className="font-semibold text-ink underline" href={GUIDE} target="_blank" rel="noreferrer">How to get it</a></>}
            </span>
            <input
              ref={picker}
              type="file"
              accept=".json,application/json"
              className="hidden"
              aria-label="Google app file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void file.text().then((text) => act("client", { file: text }));
              }}
            />
            <Button size="sm" tone={account.hasClient ? "ghost" : "default"} disabled={busy} onClick={() => picker.current?.click()}>{account.hasClient ? "Use another file" : "Choose app file"}</Button>
            {account.hasClient ? <Button size="sm" tone="primary" disabled={busy} onClick={() => void connect()}>Connect YouTube</Button> : null}
          </>
        )}
      </div>
    </div>
  );
}
