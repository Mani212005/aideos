/**
 * File Description: The card with which the owner approves what a film is made with before it is made: its style, its music and its channel. The music can be heard first, Approve takes one click, and Change lets the owner choose something else. A film that is not open can be put aside until its proposal changes; one line keeps it in reach.
 * Inputs and outputs: /api/approvals -> the first film that waits, and the owner's answer to it.
 * Used by: editor/src/components/chat/FilmChat.tsx.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import type { ApprovalChoice, ApprovalTrack, WaitingApproval } from "../../../../backend/filmApproval/types";
import { Button, Field, Select } from "../ui";
import { noAnswerSentence } from "../../state/ask";

/** How often the Studio asks what waits (ms). An agent proposes while the page is open. */
const POLL_MS = 5_000;

/** One request to the approvals, with what still waits afterwards or why it did not work. */
async function ask(path = "", init?: { method: "POST" | "PUT"; body: unknown }): Promise<{ waiting: WaitingApproval[] } | { error: string }> {
  try {
    const res = await fetch(`/api/approvals${path}`, init && { method: init.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) });
    const body = await res.json().catch(() => null);
    return res.ok && body ? body : { error: noAnswerSentence(res.status, body) };
  } catch {
    return { error: "The Studio is not running." };
  }
}

const ASIDE_KEY = "aideos_approvals_aside";

/** The proposals the owner put aside, by revision, so that a new proposal of the same film shows again. */
function readAside(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(ASIDE_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((one) => typeof one === "string") : [];
  } catch {
    return [];
  }
}

/** Shows what waits for the owner's approval, or nothing. */
export function ApprovalCard({ filmId }: { filmId: string }) {
  const [waiting, setWaiting] = useState<WaitingApproval[]>([]);
  const [aside, setAside] = useState(readAside);
  // An answer that was asked for before a newer one must not overwrite it.
  const asked = useRef(0);
  const load = useCallback(async (...request: Parameters<typeof ask>): Promise<string | null> => {
    const turn = ++asked.current, answer = await ask(...request);
    if ("error" in answer) return answer.error;
    if (turn === asked.current) setWaiting(answer.waiting);
    return null;
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);
  /** Keeps what is put aside, without the proposals that wait no more. */
  const putAside = (revisions: string[]) => {
    const kept = revisions.filter((one) => waiting.some(({ revision }) => revision === one));
    setAside(kept);
    localStorage.setItem(ASIDE_KEY, JSON.stringify(kept));
  };

  // The open film comes first. Then one that was not started, because nobody can open that.
  const here = waiting.find(({ film }) => film === filmId), others = waiting.filter(({ film, started }) => film !== filmId && !started);
  const shown = here ?? others.find(({ revision }) => !aside.includes(revision));
  if (shown) {
    return <Waiting key={shown.revision} approval={shown} send={(method, body) => load(`/${shown.film}`, { method, body })} onNotNow={here ? undefined : () => putAside([...aside, shown.revision])} />;
  }
  if (!others.length) return null;
  return (
    <button type="button" data-testid="approvals-aside" onClick={() => putAside([])} className="shrink-0 border-t border-line px-4 py-2 text-left font-sans text-xs text-ink-soft hover:text-ink hover:underline">
      {others.length === 1 ? "1 film waits for your approval" : `${others.length} films wait for your approval`}
    </button>
  );
}

/** One film that waits. Only a film that is not the open one can be put aside. */
function Waiting({ approval, send, onNotNow }: { approval: WaitingApproval; send: (method: "POST" | "PUT", body: unknown) => Promise<string | null>; onNotNow?: () => void }) {
  const { revision, style, music, channelName, title } = approval;
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Sends the owner's answer and shows why it was not taken. */
  const answer = async (method: "POST" | "PUT", body: unknown) => {
    setBusy(true);
    setProblem(await send(method, body));
    setBusy(false);
  };
  return (
    <section aria-label="Waits for your approval" data-testid="approval-card" className="flex max-h-[60%] shrink-0 flex-col gap-3 overflow-y-auto border-t border-line p-4 font-sans text-sm">
      <h3 className="font-semibold text-ink">{onNotNow ? <>May <q className="break-words">{title}</q> be made like this?</> : "May this film be made like this?"}</h3>
      {changing ? (
        <Change approval={approval} busy={busy} onBack={() => setChanging(false)} onChoose={(choice) => void answer("PUT", { revision, ...choice })} />
      ) : (
        <>
          <dl className="flex flex-col gap-2">
            <div><dt className="text-xs text-ink-soft">Style</dt><dd className="text-ink">{style.name}</dd><dd className="text-xs text-ink-soft">{style.summary}</dd></div>
            <div>
              <dt className="text-xs text-ink-soft">Music</dt>
              <dd className="text-ink">{music.name}</dd>
              {music.exact ? null : <dd className="text-xs text-ink-soft">It is chosen for each part when the film has its scenes. Examples:</dd>}
              {music.tracks.length ? <dd className="mt-1"><Tracks tracks={music.tracks} onProblem={setProblem} /></dd> : null}
            </div>
            <div><dt className="text-xs text-ink-soft">Channel</dt><dd className="text-ink">{channelName}</dd></div>
          </dl>
          <div className="flex gap-1.5">
            <Button size="sm" tone="primary" disabled={busy} onClick={() => void answer("POST", { revision })}>Approve</Button>
            <Button size="sm" disabled={busy} onClick={() => { setProblem(null); setChanging(true); }}>Change</Button>
            {onNotNow ? <Button size="sm" tone="ghost" disabled={busy} onClick={onNotNow}>Not now</Button> : null}
          </div>
        </>
      )}
      {problem ? <p role="alert" className="text-danger-text">{problem}</p> : null}
    </section>
  );
}

/** The pieces of music, one of which can play. */
function Tracks({ tracks, onProblem }: { tracks: ApprovalTrack[]; onProblem: (problem: string | null) => void }) {
  const [playing, setPlaying] = useState<number | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  // Only the newest click may start a sound.
  const turn = useRef(0);
  const stop = useCallback(() => {
    turn.current++;
    player.current?.pause();
    player.current = null;
    setPlaying(null);
  }, []);
  useEffect(() => stop, [stop]);

  /** Plays one piece, or stops it when it plays. */
  const toggle = async (index: number) => {
    const again = playing === index;
    stop();
    onProblem(null);
    if (again) return;
    const mine = turn.current, { item, src } = tracks[index];
    setPlaying(index);
    try {
      let address = src;
      if (item) {
        const res = await fetch(`/api/audio-library/${encodeURIComponent(item)}/preview`, { method: "POST" });
        address = res.ok ? (await res.json()).src : undefined;
      }
      if (!address) throw new Error("no address");
      if (mine !== turn.current) return;
      const audio = new Audio(address);
      audio.volume = 0.5;
      audio.onended = stop;
      player.current = audio;
      await audio.play();
    } catch {
      if (mine !== turn.current) return;
      stop();
      onProblem("This music cannot be played now.");
    }
  };
  return (
    <ul className="flex flex-col gap-1">
      {tracks.map(({ title, part }, index) => (
        <li key={`${index} ${title}`} className="flex items-center gap-2">
          <Button size="sm" iconOnly aria-label={playing === index ? `Stop ${title}` : `Listen to ${title}`} title={playing === index ? "Stop" : "Listen"} onClick={() => void toggle(index)}>
            {playing === index ? <Pause className="h-3.5 w-3.5" aria-hidden /> : <Play className="h-3.5 w-3.5" aria-hidden />}
          </Button>
          <span className="min-w-0 flex-1 truncate text-ink" title={title}>{title}</span>
          {part ? <span className="shrink-0 text-xs text-ink-soft">{part}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** The choices of the owner's channels. A choice that another one does not allow falls back to the first that is allowed. */
function Change({ approval: { channels, choice }, busy, onBack, onChoose }: { approval: WaitingApproval; busy: boolean; onBack: () => void; onChoose: (choice: ApprovalChoice) => void }) {
  const [picked, setPicked] = useState(choice);
  const channel = channels.find(({ id }) => id === picked.channel) ?? channels[0];
  if (!channel) return <p className="text-ink-soft">There is no channel to choose from.</p>;
  const style = channel.styles.find(({ id }) => id === picked.style) ?? channel.styles[0];
  const music = style.music.find(({ id }) => id === picked.music) ?? style.music[0];
  const chosen: ApprovalChoice = { channel: channel.id, style: style.id, music: music.id };
  const same = chosen.channel === choice.channel && chosen.style === choice.style && chosen.music === choice.music;
  return (
    <>
      <Field label="Style" htmlFor="approval-style" hint={style.summary}>
        <Select id="approval-style" value={style.id ?? ""} onChange={(e) => setPicked({ ...chosen, style: channel.styles.find(({ id }) => (id ?? "") === e.target.value)!.id })}>
          {channel.styles.map(({ id, name }) => <option key={id ?? ""} value={id ?? ""}>{name}</option>)}
        </Select>
      </Field>
      <Field label="Music" htmlFor="approval-music">
        <Select id="approval-music" value={music.id} onChange={(e) => setPicked({ ...chosen, music: style.music.find(({ id }) => id === e.target.value)!.id })}>
          {style.music.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </Select>
      </Field>
      <Field label="Channel" htmlFor="approval-channel">
        <Select id="approval-channel" value={channel.id} onChange={(e) => setPicked({ ...chosen, channel: e.target.value })}>
          {channels.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </Select>
      </Field>
      <div className="flex gap-1.5">
        <Button size="sm" tone="primary" disabled={busy || same} onClick={() => onChoose(chosen)}>Use this</Button>
        <Button size="sm" disabled={busy} onClick={onBack}>Back</Button>
      </div>
    </>
  );
}
