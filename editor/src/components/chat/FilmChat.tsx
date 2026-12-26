/**
 * File Description: The one place in the Studio where the owner talks to the agent: a panel docked beside the film, never over it. It shows who is there and whether they are ready, the conversation with what each message changed in the film (See it, Undo), what the agent does right now with a Stop, its questions with ready answers, and the field to write in.
 * Inputs and outputs: the film's chat, the agent status and the film in view -> messages, stops and undos, and jumps to the changed moment.
 * Used by: editor/src/App.tsx.
 */

import { useEffect, useRef, useState } from "react";
import { PanelRightClose, Plus, Settings2, Square, Undo2 } from "lucide-react";
import type { ChatMessage } from "../../../../backend/studioChat/types";
import { agentName, type AgentStatus } from "../../state/useAgentStatus";
import type { FilmChat as FilmChatState } from "../../state/useFilmChat";
import { Button, Note, Spinner, cn } from "../ui";
import { Composer, type FilmInView } from "./Composer";

/** Requests that need no typing. */
const QUICK_REQUESTS = ["Remove filler words", "Trim dead air", "Add a title at the start", "Mute the sound of the footage"];

/** Formats seconds as m:ss. */
export function clock(sec: number): string {
  const whole = Math.max(0, Math.floor(sec));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Seconds since an ISO time, counting while `running`. */
function useElapsed(since: string | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, since]);
  return since ? Math.max(0, (now - Date.parse(since)) / 1000) : 0;
}

interface MessageProps {
  message: ChatMessage;
  filmId: string;
  name: string;
  /** True for the newest message, whose question can still be answered. */
  last: boolean;
  busy: boolean;
  onStop: () => void;
  onUndo: () => void;
  onSee: (atSec: number) => void;
  onAnswer: (text: string) => void;
  onAgain: () => void;
}

// What the owner wrote, and what came of it.
function Message({ message, filmId, name, last, busy, onStop, onUndo, onSee, onAnswer, onAgain }: MessageProps) {
  const working = message.state === "working";
  const elapsed = useElapsed(message.startedAt, working);
  const { change, moment } = message;
  const references = message.pictures.filter((picture) => picture.kind === "reference");
  const quiet = message.state === "answered" && !change && !message.choices?.length;
  return (
    <li className="flex flex-col gap-3" data-chat-state={message.state}>
      <div className="ml-8 self-end rounded-lg bg-select-tint px-3 py-2 font-sans text-sm text-ink">
        <p className="whitespace-pre-wrap break-words">{message.text}</p>
        {references.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {references.map((picture) => <img key={picture.file} src={`/api/chat/${filmId}/picture/${picture.file}`} alt="Your picture" className="h-16 w-16 rounded-lg object-cover" />)}
          </div>
        ) : null}
        {moment ? (
          <button type="button" onClick={() => onSee(moment.atSec)} className="mt-1 font-sans text-xs text-ink-soft hover:underline" title="Go to this moment">
            At {clock(moment.atSec)}{moment.point ? ", the spot you pointed at" : ""}
          </button>
        ) : null}
      </div>

      {message.answer ? <p className={cn("mr-4 whitespace-pre-wrap break-words font-sans text-sm", working ? "text-ink-soft" : "text-ink")}>{message.answer}</p> : null}

      {message.state === "waiting" ? <p className="font-sans text-sm text-ink-soft">Waits until {name} is done with the message before.</p> : null}
      {working ? (
        <div role="status" className="flex items-center gap-2 font-sans text-sm text-ink-soft">
          <Spinner />
          <span className="min-w-0 flex-1">{message.doing}<span className="tabular-nums">, {clock(elapsed)}</span></span>
          <Button size="xs" onClick={onStop}><Square className="h-3 w-3" aria-hidden /> Stop</Button>
        </div>
      ) : null}

      {change ? (
        <div data-testid="chat-change" className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-2 pl-3">
          <div className="min-w-0 flex-1">
            <p className={cn("font-sans text-sm font-semibold", change.undone && "text-ink-soft line-through")}>{change.title}</p>
            <p className="font-sans text-xs text-ink-soft">{change.undone ? "Undone. The film is as it was before." : `Changed, ${clock(change.fromSec)} to ${clock(change.toSec)}`}</p>
          </div>
          {change.undone ? null : (
            <>
              <Button size="sm" onClick={() => onSee(change.fromSec)}>See it</Button>
              <Button size="sm" onClick={onUndo} disabled={busy}><Undo2 className="h-3.5 w-3.5" aria-hidden /> Undo</Button>
            </>
          )}
        </div>
      ) : null}
      {quiet ? <p className="font-sans text-xs text-ink-soft">The film did not change.</p> : null}
      {message.state === "stopped" ? <p className="font-sans text-sm text-ink-soft">You stopped this.{change ? "" : " The film did not change."}</p> : null}
      {message.state === "failed" ? (
        <Note tone="danger">
          <span className="flex flex-col items-start gap-2">
            <span>{message.error}</span>
            <Button size="xs" onClick={onAgain} disabled={busy}>Send again</Button>
          </span>
        </Note>
      ) : null}
      {last && message.state === "answered" && message.choices ? (
        <div className="flex flex-col items-start gap-1.5">
          {message.choices.map((choice) => (
            <button key={choice} type="button" onClick={() => onAnswer(choice)} className="nb-interactive rounded-lg border border-select bg-paper-2 px-3 py-2 text-left font-sans text-sm text-ink hover:bg-select-tint">{choice}</button>
          ))}
        </div>
      ) : null}
    </li>
  );
}

export interface FilmChatProps {
  chat: FilmChatState;
  status: AgentStatus | null;
  film: FilmInView;
  /** Shows a moment of the film. */
  onSee: (atSec: number) => void;
  onSettings: () => void;
  onClose: () => void;
}

/** The chat panel. */
export function FilmChat({ chat, status, film, onSee, onSettings, onClose }: FilmChatProps) {
  const name = agentName(status);
  const busy = chat.messages.some((message) => message.state === "working" || message.state === "waiting");
  const [problem, setProblem] = useState<string | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const missing = status !== null && !status.chatAgent;
  const word = !status ? "Connecting" : missing ? "Not connected" : busy ? "working" : "ready";

  // Follows the conversation down, unless the owner scrolled up to read.
  const latest = chat.messages[chat.messages.length - 1];
  const pinned = useRef(true);
  useEffect(() => {
    if (pinned.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [chat.messages.length, latest?.answer, latest?.state, latest?.change]);

  /** Runs a request and shows its refusal. */
  const run = async (request: Promise<string | null>) => setProblem(await request);
  /** Sends words without the field: a quick request or a ready answer. */
  const say = (text: string) => void run(chat.send({ text, moment: film.moment, pictures: [] }));

  return (
    <aside aria-label={`Talk to ${name}`} data-testid="film-chat" className="flex min-h-0 w-full shrink-0 flex-col border-l border-line bg-paper-2 max-md:h-[45vh] max-md:border-l-0 max-md:border-t md:w-[320px] min-[1400px]:w-[360px]">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line pl-4 pr-2">
        <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", !status || missing ? "bg-ink-mute" : busy ? "animate-pulse bg-info" : "bg-success")} />
        <h2 className="min-w-0 flex-1 truncate font-sans text-sm text-ink-soft"><strong className="font-semibold text-ink">{name}</strong>, {word}</h2>
        {chat.messages.length > 0 ? (
          <Button tone="ghost" size="sm" iconOnly disabled={busy} onClick={() => void run(chat.clear())} title="Start a new conversation" aria-label="Start a new conversation"><Plus className="h-4 w-4" aria-hidden /></Button>
        ) : null}
        <Button tone="ghost" size="sm" iconOnly onClick={onSettings} title="Choose who does the work" aria-label="Choose who does the work"><Settings2 className="h-4 w-4" aria-hidden /></Button>
        <Button tone="ghost" size="sm" iconOnly onClick={onClose} title="Hide this panel" aria-label="Hide this panel"><PanelRightClose className="h-4 w-4" aria-hidden /></Button>
      </div>

      <div
        ref={log}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
        onScroll={(event) => {
          const node = event.currentTarget;
          pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40;
        }}
      >
        {missing ? (
          <Note tone="warn">
            {status.installed.length
              ? "No agent is chosen. Choose one with the button at the top of this panel."
              : "Claude Code is not installed on this Mac. Install it from claude.com/claude-code, sign in once, and reload this page."}
          </Note>
        ) : null}
        {chat.messages.length === 0 && !missing ? (
          <div className="mt-auto flex flex-col gap-3">
            <p className="font-sans text-sm text-ink-soft">Watch the film and write what you want different, in your own words. {name} sees the moment you are at.</p>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REQUESTS.map((request) => <Button key={request} size="sm" disabled={!status} onClick={() => say(request)}>{request}</Button>)}
            </div>
          </div>
        ) : null}
        <ul className="flex flex-col gap-6">
          {chat.messages.map((message) => (
            <Message
              key={message.id}
              message={message}
              filmId={film.id}
              name={name}
              last={message === latest}
              busy={busy}
              onStop={() => void run(chat.stop(message.id))}
              onUndo={() => void run(chat.undo(message.id))}
              onSee={onSee}
              onAnswer={say}
              onAgain={() => void run(chat.again(message.id))}
            />
          ))}
        </ul>
        {problem ?? chat.unreadable ? <p role="alert" className="font-sans text-sm text-danger-text">{problem ?? chat.unreadable}</p> : null}
      </div>

      <Composer key={film.id} film={film} agentName={name} disabled={!status || missing} onSend={chat.send} />
    </aside>
  );
}
