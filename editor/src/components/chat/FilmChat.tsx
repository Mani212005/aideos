/**
 * File Description: The conversation about the film, beside it and never over it. It shows who is there and whether they are ready, what the owner asked for with every comment ticked off as it is done, what each message changed (See it, Undo), the goldfish while somebody works with a Stop, questions with ready answers, new spoken lines to agree to, the team at work on a wish, and the field where words and comments go out.
 * Inputs and outputs: the film's chat, its team, the agent status and the film in view -> messages, stops and undos, and jumps to the changed moment.
 * Used by: editor/src/App.tsx.
 */

import { useEffect, useState, type ReactNode } from "react";
import { PanelLeftClose, Play, Plus, Settings2, Square, Undo2 } from "lucide-react";
import { activeCommandLabel, type FilmLiveActivity } from "../../../../backend/agentBridge/liveActivityTypes";
import type { ChatMessage, ScriptOffer, SpokenProposal } from "../../../../backend/studioChat/types";
import type { AgentId, Connection, TokenUsage } from "../../../../backend/agentRun/connectionTypes";
import type { Work } from "../../../../backend/team/types";
import type { MakerAndWish } from "../../state/useMakerAndWish";
import type { TankOpenRequest } from "../../state/useStudioMakers";
import type { Seat } from "../../../../backend/team/types";
import type { DraftMessage, FilmChat as FilmChatState } from "../../state/useFilmChat";
import { useLiveActivity } from "../../state/useLiveActivity";
import { Goldfish } from "../Goldfish";
import { Button, Spinner, cn } from "../ui";
import type { FilmComments } from "../../state/useFilmComments";
import { formatTimecode } from "../../utils/time";
import { AnswerText } from "./AnswerText";
import { ApprovalCard } from "./ApprovalCard";
import { CopyButton } from "./CopyButton";
import { answerCopyText, errorCopyText, messageCopyText } from "./copyText";
import { Composer, type FilmInView } from "./Composer";
import { OrderCard } from "./OrderCard";
import { isStartOrderWish } from "./orderCardModel";
import { PlainErrorBox } from "./PlainErrorBox";
import { SentComments } from "./SentComments";
import { useFollowDown } from "./useFollowDown";
import { useElapsed } from "../../state/useElapsed";
import { Problem } from "./Problem";
import { isOpen, type FilmTeam, type Wish } from "../../state/useFilmTeam";
import { LiveActivityFeed } from "../team/LiveActivityFeed";
import { needsReading, TeamCard } from "../team/TeamCard";
import { TeamButton, type Who } from "../team/TeamButton";
import { chatPickerSeat, formatTokenUsage, sumTokenUsage } from "../team/teamModels";
import { whyNot } from "../team/teamWords";

/** Requests that need no typing. */
const QUICK_REQUESTS = ["Remove filler words", "Trim dead air", "Add a title at the start", "Mute the sound of the footage"];

// What the change of a line does to the rest of the film, in one sentence.
function effectOf({ longerSec, voice, needsRecording }: SpokenProposal): string {
  const by = Math.abs(longerSec);
  const length = by < 0.3 ? "The film stays about as long" : `The film gets about ${by < 1.05 && by > 0.95 ? "1 second" : `${by.toFixed(1)} seconds`} ${longerSec > 0 ? "longer" : "shorter"}`;
  const who = needsRecording ? "Your own voice speaks this film, so you record only this line. The rest of your recording stays."
    : voice === "own" ? "Your recording already has these words, so there is nothing to record."
      : "The same voice says only this line again.";
  return `${who} ${length}; captions and pictures after it move along.`;
}

// The owner's own words in a bubble, with room to their left for the copy button.
function OwnWords({ copy, comments = false, children }: { copy: string; comments?: boolean; children: ReactNode }) {
  return (
    <div className={cn("group/copy relative max-w-full rounded-lg bg-select-tint font-sans text-sm text-ink", comments ? "ml-4 p-1" : "ml-8 self-end px-3 py-2")}>
      {children}
      <CopyButton text={copy} label="Copy your message" className="-left-7 top-1.5" />
    </div>
  );
}

// A new spoken line: what the film says now, what it would say, and the owner's decision.
function SpokenLine({ spoken, busy, onSay, onLeave, onRecord, onSee }: { spoken: SpokenProposal; busy: boolean; onSay: () => void; onLeave: () => void; onRecord: () => void; onSee: (atSec: number) => void }) {
  if (spoken.state === "said") return null;
  if (spoken.state === "left") return <p className="font-sans text-xs text-ink-soft">The line stays as it was.</p>;
  const recording = spoken.state === "recording";
  const decision =
    spoken.state === "speaking" ? (
      <p role="status" className="flex items-center gap-2 text-ink-soft"><Spinner /> Speaking the new line</p>
    ) : (
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" tone="primary" disabled={busy} onClick={recording ? onRecord : onSay}>{spoken.needsRecording ? "Record this line" : "Change it"}</Button>
        <Button size="sm" disabled={busy} onClick={onLeave}>Leave it</Button>
      </div>
    );
  return (
    <div data-testid="chat-spoken" className="flex flex-col gap-3 rounded-lg border border-line p-3 font-sans text-sm">
      <button type="button" onClick={() => onSee(spoken.atSec)} className="self-start font-semibold text-ink hover:underline" title="Go to this scene">Scene {spoken.scene}, the spoken words</button>
      <dl className="flex flex-col gap-2">
        <div><dt className="text-xs text-ink-soft">Now</dt><dd className="break-words text-ink-soft">{spoken.before}</dd></div>
        <div><dt className="text-xs text-ink-soft">New</dt><dd className="break-words text-ink">{spoken.after}</dd></div>
      </dl>
      <p className="text-xs text-ink-soft">{recording ? "This line waits for your recording. Until then the film says the old one." : effectOf(spoken)}{spoken.shortKeepsOld ? " The Short has its own cut and keeps the old words until you make it again." : ""}</p>
      {spoken.problem ? <Problem actions={decision}>{spoken.problem}</Problem> : decision}
    </div>
  );
}

// A script shown without being written: its words, and the button that puts in exactly those.
function OfferedScript({ offered, put, busy, onPut }: { offered: ScriptOffer; put: boolean; busy: boolean; onPut: () => void }) {
  const name = offered.part === "short" ? "Short" : "script";
  return (
    <div data-testid="chat-offered-script" className="flex flex-col gap-2 rounded-lg border border-line p-3 font-sans text-sm">
      <p className="font-semibold text-ink">{offered.part === "short" ? "A script for the Short" : "A script for the full film"}</p>
      <div className="flex max-h-64 flex-col gap-2 overflow-y-auto text-ink">
        {offered.lines.map((line, index) => <p key={index} className="break-words">{line}</p>)}
      </div>
      {put ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" tone="primary" disabled={busy} onClick={onPut}>Put it in the {name}</Button>
          {offered.was.trim() ? <span className="text-xs text-ink-soft">It takes the place of the words there now.</span> : null}
        </div>
      )}
    </div>
  );
}

interface MessageProps {
  /** The name of who answers from here on, when somebody else answered before. */
  takesOver: string | null;
  message: ChatMessage;
  activity: FilmLiveActivity | null;
  comments: FilmComments;
  filmId: string;
  name: string;
  /** True for the newest message, whose question can still be answered. */
  last: boolean;
  /** Official tokens across the whole film, shown calmly when solo chat has no team card. */
  filmUsage?: TokenUsage;
  /** True when the film already has a team work card that displays the film token total. */
  hasTeamCard?: boolean;
  busy: boolean;
  onStop: () => void;
  onUndo: () => void;
  onSee: (atSec: number) => void;
  onOpenScript: (shape: "long" | "reel") => void;
  /** Plays the film from where it changed. */
  onWatch: (atSec: number) => void;
  onAnswer: (text: string) => void;
  onAgain: () => void;
  /** Gives the work to another maker (or another model on the same maker) and sends the message to it. */
  onInstead: (agent: AgentId, model?: string) => void;
  onSay: () => void;
  onLeave: () => void;
  /** Whether the shown script of this message is in. */
  offerIn: boolean;
  onPut: () => void;
  onRecord: () => void;
}

// Older conversations hold the name of the program.
const nameOf = ({ agentLabel }: ChatMessage) => (agentLabel === "Claude Code" ? "Claude" : agentLabel);

// The name of who answers a message, when another one answered the message before it.
function takesOver(messages: ChatMessage[], index: number): string | null {
  const now = nameOf(messages[index]), before = messages.slice(0, index).map(nameOf).filter(Boolean).pop();
  return now && before && now !== before ? now : null;
}

// What the owner wrote, and what came of it.
function Message({ takesOver: newcomer, message, activity, comments, filmId, name, last, filmUsage, hasTeamCard = false, busy, onStop, onUndo, onSee, onOpenScript, onWatch, onAnswer, onAgain, onInstead, onSay, onLeave, onRecord, offerIn, onPut }: MessageProps) {
  const working = message.state === "working";
  const elapsed = useElapsed(message.startedAt, working);
  const liveStep = working ? activeCommandLabel(activity, message.id) : null;
  const { change, moment } = message;
  const references = message.pictures.filter((picture) => picture.kind === "reference");
  const quiet = message.state === "answered" && !message.toTeam && !change && !message.undid && !message.choices?.length && !message.spoken && !message.offered;
  return (
    <li className="flex flex-col gap-3" data-chat-state={message.state}>
      {newcomer ? <p data-testid="chat-takes-over" className="text-center font-sans text-xs text-ink-soft">{newcomer} answers from here</p> : null}
      <OwnWords copy={messageCopyText(message)} comments={message.comments !== undefined}>
        {message.comments ? <SentComments message={message} comments={comments} /> : null}
        {message.comments && !message.words ? null : <p className={cn("whitespace-pre-wrap break-words", message.comments && "px-2 pb-1.5 pt-1")}>{message.words ?? message.text}</p>}
        {references.length > 0 ? (
          <div className={cn("mt-2 flex flex-wrap gap-1.5", message.comments && "px-2 pb-1.5")}>
            {references.map((picture) => <img key={picture.file} src={`/api/chat/${filmId}/picture/${picture.file}`} alt="Your picture" className="h-16 w-16 rounded-lg object-cover" />)}
          </div>
        ) : null}
        {moment ? (
          <button type="button" onClick={() => onSee(moment.atSec)} className="mt-1 font-sans text-xs text-ink-soft hover:underline" title="Go to this moment">
            At {formatTimecode(moment.atSec)}{moment.point ? ", the spot you pointed at" : ""}
          </button>
        ) : null}
      </OwnWords>

      {message.answer ? (
        <div className="group/copy relative pr-7">
          <AnswerText answer={message.answer} className={working ? "text-ink-soft" : "text-ink"} />
          <CopyButton text={answerCopyText(message.answer)} label="Copy the answer" className="right-0 top-0" />
        </div>
      ) : null}

      {message.atTeam === "unread" ? <p data-testid="chat-team-unread" className="font-sans text-sm text-ink-soft">Your team reads this at its next step.</p> : null}
      {message.state === "waiting" ? <p className="font-sans text-sm text-ink-soft">Waits until {name} is done with the message before.</p> : null}
      {working ? (
        <div role="status" className="overflow-hidden rounded-lg border border-line font-sans text-sm">
          <div className="flex items-center gap-3 p-3">
            <Goldfish working className="mr-1 mt-3 h-14 w-14" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-ink">{name} is working</p>
              <p className="line-clamp-2 text-ink-soft">{liveStep ?? message.doing}<span className="tabular-nums">, {formatTimecode(elapsed)}</span></p>
              <p data-testid="job-usage" className="text-xs tabular-nums text-ink-soft">Tokens: {formatTokenUsage(message.usage)}</p>
            </div>
            <Button size="sm" onClick={onStop}><Square className="h-3 w-3" aria-hidden /> Stop</Button>
          </div>
          <LiveActivityFeed activity={activity} wishId={message.id} active />
        </div>
      ) : null}
      {!working && last && !hasTeamCard && (message.state === "answered" || message.state === "stopped" || message.state === "failed") && message.startedAt ? (
        <p data-testid="film-usage" className="font-sans text-xs tabular-nums text-ink-soft">
          Film tokens: {formatTokenUsage(filmUsage)}
        </p>
      ) : null}

      {message.spoken && !working ? <SpokenLine spoken={message.spoken} busy={busy} onSay={onSay} onLeave={onLeave} onRecord={onRecord} onSee={onSee} /> : null}
      {message.offered && !working ? <OfferedScript offered={message.offered} put={offerIn} busy={busy} onPut={onPut} /> : null}
      {change ? (
        <div data-testid="chat-change" tabIndex={-1} className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-2 pl-3 outline-hidden">
          <div className="min-w-0 flex-1">
            <p className={cn("font-sans text-sm font-semibold", change.undone && "text-ink-soft line-through")}>{change.title}</p>
            <p className="font-sans text-xs text-ink-soft">{change.undone ? `Undone. The ${change.script === "only" ? "script" : "film"} is as it was before.` : change.script === "only" ? change.scriptParts?.includes("short") ? "On the Short tab." : "On the Script page." : `Changed, ${formatTimecode(change.fromSec)} to ${formatTimecode(change.toSec)}`}</p>
          </div>
          {change.undone ? null : (
            <>
              {change.script === "only"
                ? <Button size="sm" onClick={() => onOpenScript(change.scriptParts?.includes("short") ? "reel" : "long")} title="Open it on the Script page">{change.scriptParts?.includes("short") ? "Open the Short" : "Open the script"}</Button>
                : <Button size="sm" onClick={() => onWatch(change.fromSec)} title="Play the film from here"><Play className="h-3.5 w-3.5" aria-hidden /> See it</Button>}
              <Button size="sm" onClick={onUndo} disabled={busy}><Undo2 className="h-3.5 w-3.5" aria-hidden /> Undo</Button>
            </>
          )}
        </div>
      ) : null}
      {quiet ? <p className="font-sans text-xs text-ink-soft">The film did not change.</p> : null}
      {message.state === "stopped" ? <p className="font-sans text-sm text-ink-soft">You stopped this.{change ? "" : " The film did not change."}</p> : null}
      {message.state === "failed" ? (
        <PlainErrorBox
          raw={errorCopyText(message)}
          context={{
            kind: "chat",
            hasChanges: Boolean(change),
            hasAlternatives: !change && Boolean(message.alternatives?.length),
            retryLabel: "Send again",
          }}
          actions={
            <>
              {change ? null : message.alternatives?.map((other) => (
                <Button
                  key={`${other.id}:${other.model ?? ""}`}
                  size="xs"
                  tone="primary"
                  onClick={() => onInstead(other.id, other.model)}
                  disabled={busy}
                >
                  {other.label ?? `Use ${other.name} instead`}
                </Button>
              ))}
              <Button size="xs" onClick={onAgain} disabled={busy}>Send again</Button>
            </>
          }
        />
      ) : null}
      {last && message.state === "answered" && message.choices ? (
        <div className="flex flex-col items-start gap-1.5">
          {message.choices.map((choice) => (
            <button key={choice} type="button" onClick={() => onAnswer(choice)} className="nb-interactive max-w-full whitespace-normal break-words rounded-lg border border-select bg-paper-2 px-3 py-2 text-left font-sans text-sm leading-snug text-ink hover:bg-select-tint">{choice}</button>
          ))}
        </div>
      ) : null}
    </li>
  );
}

// The owner asks for the team in the words themselves.
const ASKS_TEAM = /\b(?:let|have|get|ask) the team\b/i;
const ONLY_ASKS = /^(?:please )?(?:let|have|get|ask) the team (?:to )?(?:do|make) (?:it|this|that)(?: please)?[.!]?$/i;

// Puts the wishes of the team between the messages, in the order they began. One that waits for its start is the newest.
function inOrder(messages: ChatMessage[], wishes: Wish[]): Array<{ message: ChatMessage; index: number } | { wish: Wish }> {
  const began = (at: string | undefined) => (at ? Date.parse(at) : Infinity);
  return [...messages.map((message, index) => ({ at: began(message.at), message, index })), ...wishes.map((wish) => ({ at: began(wish.lead.startedAt), wish }))].sort((one, other) => (one.at === other.at ? 0 : one.at - other.at));
}

// What the owner answered the team on one wish, in the order they said it.
const answersIn = ({ lead, jobs }: Wish): string[] => [lead, ...jobs].flatMap(({ said }) => said ?? []).sort((one, other) => Date.parse(one.at) - Date.parse(other.at)).map(({ text }) => text);

export interface FilmChatProps {
  chat: FilmChatState;
  team: FilmTeam;
  /** Work ids whose question or maker hold is already displayed on the main Film screen, so they are not repeated in the sidebar. */
  shownElsewhereWorkIds?: readonly string[];
  /** Opens the Fish Tank window. */
  onOpenTank: (request?: TankOpenRequest) => void;
  /** Asks whether what a piece of the team's work changed shall be taken back. */
  onUndoWork: (work: Work) => void;
  /** Shows the words that wait for a yes. */
  onWords: () => void;
  onOpenStoryboard?: () => void;
  onExport: () => void;
  maker: MakerAndWish;
  /** The makers the owner can give the work to. */
  connections: Connection[];
  /** Gives the work to somebody else from the next message on; answers with why not. */
  onSeat: (seat: Seat) => Promise<string | null>;
  film: FilmInView;
  comments: FilmComments;
  /** Shows a moment of the film. */
  onSee: (atSec: number) => void;
  onOpenScript: (shape: "long" | "reel") => void;
  /** Plays the film from a moment. */
  onWatch: (atSec: number) => void;
  /** Asks whether the change of a message shall be taken back. */
  onUndo: (message: ChatMessage) => void;
  /** Opens the Voice Booth on the line that waits for the owner's voice. */
  onRecord: () => void;
  onClose: () => void;
}

export function FilmChat({ chat, team, shownElsewhereWorkIds, onOpenTank, onUndoWork, onWords, onOpenStoryboard, onExport, maker, connections, onSeat, film, comments, onSee, onOpenScript, onWatch, onUndo, onRecord, onClose }: FilmChatProps) {
  const { name, seat, trouble, connecting, missing, wish: open, asking, teamWorks, chatTone, word } = maker;
  const { busy } = chat;
  const activity = useLiveActivity(film.id);
  // A notice given while the team worked is gone once it stops: it may no longer be true.
  const [notice, setNotice] = useState<{ text: string; teamWorked: boolean } | null>(null);
  const problem = notice && !(notice.teamWorked && !teamWorks) ? notice.text : null;
  const setProblem = (text: string | null) => setNotice(text ? { text, teamWorked: teamWorks } : null);
  // While a wish is open the owner talks to the team, unless they chose the one agent. Comments always go to the one agent.
  const [chosen, setChosen] = useState<Who | null>(null);
  const { wishes } = team;
  const openId = open?.lead.id;
  useEffect(() => setChosen(null), [openId]);
  // While the team works only it can take words, so the field says so.
  const who: Who = comments.waiting.length > 0 ? "alone" : teamWorks ? "team" : chosen ?? (open ? "team" : "alone");

  // Whether the team has read a message changes with its work, so the conversation is read again as soon as that moves.
  const { refresh } = chat;
  const teamAt = wishes.map(({ lead }) => `${lead.id}:${lead.state}`).join();
  const unread = chat.messages.some(({ atTeam }) => atTeam !== undefined);
  useEffect(() => {
    if (unread) void refresh();
  }, [teamAt, unread, refresh]);
  // What was written to a wish of the team stands with that wish, above what came of it.
  const toldTo = (id: string) => chat.messages.filter(({ toTeam }) => toTeam === id);

  const latest = chat.messages[chat.messages.length - 1];
  const filmUsage = sumTokenUsage([
    ...wishes.flatMap(({ lead, jobs }) => [lead.usage, ...jobs.map((job) => job.usage)]),
    ...chat.messages.map((message) => message.usage),
  ]);
  const hasTeamCard = wishes.length > 0;
  const openingWishId = chat.order ? wishes.find(({ lead }) => isStartOrderWish(lead.what))?.lead.id : undefined;
  const { log, content } = useFollowDown(`${latest?.id} ${wishes[wishes.length - 1]?.lead.id} ${asking?.id}`);

  /** Runs a request and shows its refusal. */
  const run = async (request: Promise<string | null>) => setProblem(await request);
  /** Agrees to a new line; one for the owner's own voice goes on in the Voice Booth. */
  const sayLine = async ({ id, spoken }: ChatMessage) => {
    const refusal = await chat.sayLine(id);
    setProblem(refusal);
    if (!refusal && spoken?.needsRecording) onRecord();
  };
  /** Sends a message to the one agent, or the words to the team: as the answer it waits for, or as a wish. */
  const send = async (draft: DraftMessage): Promise<string | null> => {
    if (who === "alone" && !ASKS_TEAM.test(draft.text)) return chat.send(draft);
    if (draft.pictures.some(({ kind }) => kind === "reference")) return teamWorks ? "The team takes words only. Take your pictures out, then send." : `The team takes words only. Take your pictures out, or give this to ${name} alone.`;
    if (who === "team" && asking) return team.answer(asking.id, draft.text);
    // A wish is open: the words go to its Lead instead of becoming another wish.
    if (open) return chat.send({ ...draft, toTeam: true });
    // "Let the team do it" alone means what was asked before.
    const wish = ONLY_ASKS.test(draft.text.trim()) && latest ? latest.text : draft.text;
    return team.start(wish);
  };
  /** Goes on with a wish: with the jobs that did not work, or else with all of it. A Lead that still waits for the owner hears it as their answer. */
  const again = ({ lead }: Wish, missing: string): Promise<string | null> => {
    if (!missing) return team.start(lead.what);
    const words = `This did not work: ${missing}. Please do it again.`;
    // A second time the sentence of the first one goes.
    return isOpen(lead) ? team.answer(lead.id, words) : team.start(`${words}\n\n${lead.what.replace(/^This did not work: .*\n\n/, "")}`);
  };
  /** Sends words without the field: a quick request or a ready answer. */
  const say = (text: string) => void run(chat.send({ text, moment: film.moment, pictures: [] }));

  const messageRow = (message: ChatMessage, index: number) => (
    <Message
      key={message.id}
      takesOver={takesOver(chat.messages, index)}
      message={message}
      activity={activity}
      comments={comments}
      filmId={film.id}
      name={name}
      last={message === latest}
      filmUsage={filmUsage}
      hasTeamCard={hasTeamCard}
      busy={busy}
      onStop={() => void run(chat.stop(message.id))}
      onUndo={() => { setProblem(null); onUndo(message); }}
      onSee={onSee}
      onOpenScript={onOpenScript}
      onWatch={onWatch}
      onAnswer={say}
      onAgain={() => void run(chat.again(message.id))}
      onInstead={(agent, model) => void run(onSeat(model ? { agent, model } : { agent }).then((refusal) => refusal ?? chat.again(message.id)))}
      onSay={() => void sayLine(message)}
      offerIn={Boolean(message.offered?.putBy) && !chat.messages.find((one) => one.id === message.offered?.putBy)?.change?.undone}
      onPut={() => void run(chat.putScript(message.id))}
      onLeave={() => void run(chat.leaveLine(message.id))}
      onRecord={onRecord}
    />
  );

  const openTankForChat = (step?: "team" | "makers") => {
    onOpenTank({
      ...(step ? { step } : {}),
      mode: who,
      canSwitchMode: comments.waiting.length === 0,
      onMode: setChosen,
    });
  };

  const picker = chatPickerSeat({
    open,
    who,
    seat,
    team: team.team,
    trouble,
    troubleFor: (id) => {
      const connection = connections.find((one) => one.id === id);
      return connection && !connection.checking ? whyNot(connection) : null;
    },
  });

  return (
    <aside aria-label={`Talk to ${name}`} data-testid="film-chat" data-maker-state={word} className="flex min-h-0 w-full shrink-0 flex-col border-line bg-paper-2 max-md:order-last max-md:min-h-[260px] max-md:flex-1 max-md:border-t md:w-[clamp(280px,var(--chat-width,clamp(320px,28vw,420px)),max(280px,min(720px,50vw)))] md:border-r">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line pl-4 pr-2">
        {/* Ready needs no words: the model stands beside the send button. Anything else is said here. */}
        <div role="status" className="flex min-w-0 flex-1 items-center gap-2 font-sans text-sm text-ink-soft">
          {word === "ready" ? null : (
            <>
              <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", chatTone)} />
              <span className="truncate first-letter:uppercase" title={word}>{open ? (open.lead.solo ? word : `Your team ${word}`) : word}</span>
            </>
          )}
        </div>
        {chat.messages.length > 0 ? (
          <Button tone="ghost" size="sm" iconOnly disabled={busy} onClick={() => void run(chat.clear())} title="Start a new conversation" aria-label="Start a new conversation"><Plus className="h-4 w-4" aria-hidden /></Button>
        ) : null}
        <Button tone="ghost" size="sm" iconOnly onClick={() => openTankForChat()} title="Choose who does the work" aria-label="Choose who does the work"><Settings2 className="h-4 w-4" aria-hidden /></Button>
        <Button tone="ghost" size="sm" iconOnly onClick={onClose} title="Hide this panel" aria-label="Hide this panel"><PanelLeftClose className="h-4 w-4" aria-hidden /></Button>
      </div>

      <div
        ref={log}
        data-testid="chat-log"
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div ref={content} className="flex min-h-full flex-col gap-4 p-4">
        {missing ? (
          <div className="flex flex-col items-start gap-3">
            <p className="font-sans text-sm text-ink-soft">Nobody is connected who could work on the film. Connect a subscription you already have.</p>
            <Button size="md" tone="primary" onClick={() => openTankForChat("makers")}>Connect</Button>
          </div>
        ) : null}
        {chat.order && !openingWishId ? (
          <OrderCard
            filmId={film.id}
            order={chat.order}
            seat={seat}
            team={team.team}
            connections={connections}
          />
        ) : null}
        {chat.messages.length === 0 && wishes.length === 0 && !missing ? (
          <div className="mt-auto flex flex-col gap-3">
            <p className="font-sans text-sm text-ink-soft">Click the film where something should be different, or write it here in your own words. {name} sees the moment you are at.</p>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REQUESTS.map((request) => <Button key={request} size="sm" disabled={connecting} onClick={() => say(request)}>{request}</Button>)}
            </div>
          </div>
        ) : null}
        <ul className="flex flex-col gap-6">
          {inOrder(chat.messages.filter(({ toTeam }) => !wishes.some(({ lead }) => lead.id === toTeam)), wishes).map((entry) => "wish" in entry ? (
            <li key={entry.wish.lead.id} className="flex flex-col gap-3">
              {entry.wish.lead.id === openingWishId && chat.order ? (
                <OrderCard
                  filmId={film.id}
                  order={chat.order}
                  wishWhat={entry.wish.lead.what}
                  seat={entry.wish.lead.seat}
                  team={team.team}
                  jobs={entry.wish.jobs}
                  connections={connections}
                />
              ) : null}
              {/* A wish made of a message alone is shown as that message; the opening first-page wish is shown as the OrderCard above. */}
              {[
                ...(entry.wish.lead.id === openingWishId && chat.order
                  ? []
                  : toldTo(entry.wish.lead.id).some(({ text }) => entry.wish.lead.what.startsWith(text))
                    ? []
                    : [entry.wish.lead.what]),
                ...answersIn(entry.wish),
              ].map((text, at) => <OwnWords key={at} copy={text}><p className="whitespace-pre-wrap break-words">{text}</p></OwnWords>)}
              {toldTo(entry.wish.lead.id).length > 0 ? <ul className="flex flex-col gap-3">{toldTo(entry.wish.lead.id).map((message) => messageRow(message, chat.messages.indexOf(message)))}</ul> : null}
              <TeamCard
                filmId={film.id}
                wish={entry.wish}
                activity={activity}
                whole={entry.wish === open || (!open && entry.wish === wishes[wishes.length - 1])}
                busy={busy || teamWorks}
                shownElsewhereWorkIds={shownElsewhereWorkIds}
                filmUsage={filmUsage}
                connections={connections}
                onAnswer={(work, text) => void run(team.answer(work.id, text))}
                onAgree={(work) => void run(team.agree(work.id, work.script?.rev))}
                onStop={(work) => void run(team.stop(work.id))}
                onUndo={onUndoWork}
                onWatch={onWatch}
                onInstead={(job, agent, model) => void run(team.instead(job, agent, model))}
                onCheckAgain={(work) => void run(team.checkAgain(work.id))}
                onAgain={(missing) => void run(again(entry.wish, missing))}
                onWords={onWords}
                onOpenStoryboard={onOpenStoryboard}
                onRecord={onRecord}
                onExport={() => { void run(team.agree(entry.wish.lead.id)); onExport(); }}
              />
            </li>
          ) : messageRow(entry.message, entry.index))}
        </ul>
        {problem ?? chat.unreadable ? <Problem className="text-sm">{(problem ?? chat.unreadable)!}</Problem> : null}
        </div>
      </div>

      <ApprovalCard filmId={film.id} />
      <Composer key={film.id} film={film} agentName={name} disabled={connecting || missing} busy={busy} comments={comments} onSend={send}
        forTeam={who === "alone" ? null : asking ? (needsReading(asking) ? "Or say it: make it funnier, shorter..." : "Or answer in your own words") : open?.lead.solo ? "Tell the model what you want" : "Tell your team what you want"}
        picker={picker.seat ? (
          <TeamButton
            compact
            who={picker.who}
            seat={picker.seat}
            team={team.team}
            trouble={picker.trouble}
            connections={connections}
            onOpen={() => openTankForChat("team")}
          />
        ) : null}
      />
    </aside>
  );
}
