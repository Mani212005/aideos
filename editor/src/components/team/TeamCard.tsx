/**
 * File Description: The team at work on one wish, in the conversation: a fish for each job, who does what now in plain words, how each job ended with See it and Undo, a Stop for one or all, and what the team needs from the owner: a yes to the words, an answer, one of their recordings, somebody for a job whose maker cannot work, or a look at the finished film.
 * Inputs and outputs: one wish with its jobs -> answers, stops, undos and jumps to what changed.
 * Used by: editor/src/components/chat/FilmChat.tsx.
 */

import { Fragment, useState, type ReactNode } from "react";
import { Check, Play, RotateCcw, Square, Undo2, X } from "lucide-react";
import { activeCommandLabel, type FilmLiveActivity } from "../../../../backend/agentBridge/liveActivityTypes";
import type { AgentId, Connection, Job, TokenUsage } from "../../../../backend/agentRun/connectionTypes";
import { JOB_LABEL, JOBS, type Work } from "../../../../backend/team/types";
import { useElapsed } from "../../state/useElapsed";
import { isOpen, type Wish } from "../../state/useFilmTeam";
import { AnswerText } from "../chat/AnswerText";
import { CopyButton } from "../chat/CopyButton";
import { answerCopyText } from "../chat/copyText";
import { PlainErrorBox } from "../chat/PlainErrorBox";
import { plainErrorSummary } from "../chat/plainError";
import { Goldfish, GoldfishMini } from "../Goldfish";
import { Button, cn } from "../ui";
import { LiveActivityFeed } from "./LiveActivityFeed";
import { TakeRecording } from "./TakeRecording";
import { SeatTag } from "./TeamButton";
import { formatTokenUsage, sumTokenUsage } from "./teamModels";
import { formatTimecode } from "../../utils/time";

export interface TeamCardProps {
  filmId: string;
  wish: Wish;
  /** Live thinking and command stream for this film, shown directly inside the open/latest work card. */
  activity?: FilmLiveActivity | null;
  /** False for an older wish, which shows only what came of it. */
  whole: boolean;
  /** True while something of the film is being changed, so nothing can be taken back. */
  busy: boolean;
  /** Work ids whose question or maker hold is already shown on the main Film screen, so they are not repeated here. */
  shownElsewhereWorkIds?: readonly string[];
  /** Official tokens accumulated across the whole film so far (wishes and chat messages), or undefined when none reported. */
  filmUsage?: TokenUsage;
  connections?: readonly Connection[];
  onAnswer: (work: Work, text: string) => void;
  /** Says yes to the film, or to going on after words the owner decided about elsewhere. */
  onAgree: (work: Work) => void;
  onStop: (work: Work) => void;
  onUndo: (work: Work) => void;
  /** Plays the film from where it changed. */
  onWatch: (atSec: number) => void;
  onInstead: (job: Job, agent: AgentId, model?: string) => void;
  /** Re-checks disk room for work paused by low disk space. */
  onCheckAgain?: (work: Work) => void;
  /** Goes on with the wish: with the named jobs that did not work, or with all of it when none is named. */
  onAgain: (missing: string) => void;
  /** Shows the words that wait for a yes. */
  onWords: () => void;
  /** Opens the Storyboard tab when a storyboard is ready to review. */
  onOpenStoryboard?: () => void;
  /** Opens the Voice Booth. */
  onRecord: () => void;
  onExport: () => void;
}

/** What tells most about a job that was given several times: who needs the owner, who works, who waits, else the last one. */
const FIRST: Array<Work["state"]> = ["needs_you", "working", "waiting"];
const newestOf = (works: Work[]): Work | undefined => FIRST.flatMap((state) => works.filter((work) => work.state === state))[0] ?? works[works.length - 1];

// The jobs of a wish that failed and that nobody did afterwards, by name.
function notDone({ jobs }: Wish): string {
  const left = jobs.filter(({ state, job, endedAt }) => state === "failed" && !jobs.some((other) => other.job === job && other.state === "done" && (other.startedAt ?? "") >= (endedAt ?? "")));
  return JOBS.filter((job) => left.some((work) => work.job === job)).map((job) => JOB_LABEL[job]).join(" and ");
}

// What the owner reads about a job.
function wordsOf(work: Work): string {
  if (work.change?.undone) return "Taken back";
  switch (work.state) {
    case "working": return work.now ?? "Thinking";
    case "waiting": return work.now ?? "Starts soon";
    case "needs_you": return "Waits for you";
    case "stopped": return "Stopped";
    case "failed": return plainErrorSummary(work.result);
    default: return (work.state === "done" ? work.change?.title : undefined) ?? work.result?.split("\n")[0] ?? "Done";
  }
}

/** The team on one wish. */
export function TeamCard({ filmId, wish, activity = null, whole, busy, shownElsewhereWorkIds, filmUsage, connections = [], onAnswer, onAgree, onStop, onUndo, onWatch, onInstead, onCheckAgain, onAgain, onWords, onOpenStoryboard, onRecord, onExport }: TeamCardProps) {
  const { lead, jobs } = wish, all = [lead, ...jobs], open = isOpen(lead);
  const wishUsage = sumTokenUsage(all.map((work) => work.usage));
  const totalFilmUsage = filmUsage ?? wishUsage;
  const elapsed = useElapsed(lead.startedAt, open);
  const took = open || !lead.startedAt || !lead.endedAt ? elapsed : (Date.parse(lead.endedAt) - Date.parse(lead.startedAt)) / 1000;
  const taken = lead.change?.undone === true, done = jobs.filter(({ state }) => state === "done").length;
  const shownElsewhere = shownElsewhereWorkIds?.length ? new Set(shownElsewhereWorkIds) : null;
  const allAsks = all.filter(({ state }) => state === "needs_you");
  const asks = allAsks.filter(({ id }) => !shownElsewhere?.has(id));
  const roomWaits = all.filter(({ id, state, needsRoom }) => state === "waiting" && needsRoom && !shownElsewhere?.has(id));
  const stuck = all.filter(({ id, state, alternatives, needsRoom }) => state === "waiting" && alternatives && !needsRoom && !shownElsewhere?.has(id));
  const atWork = [...jobs, lead].find(({ state }) => state === "working");
  const liveStepTitle = open ? activeCommandLabel(activity, lead.id) : null;
  // Only counts once nobody is at work any more: until then the Lead may still give the job again.
  const missing = notDone(wish), short = missing !== "" && (lead.state === "done" || allAsks[0]?.readyToExport === true) && !taken;
  const title = short ? "Not finished" : allAsks.length ? (allAsks[0].readyToExport ? "Your film is ready" : "Your turn")
    : liveStepTitle ?? (atWork ? atWork.now ?? "Thinking"
      : open ? lead.now ?? "Starts soon"
        : taken ? "Taken back" : lead.state === "done" ? "Done" : lead.state === "stopped" ? "Stopped" : "This did not work");
  // The Lead alone has answered a question; there is no team to show. A solo worker that changed or checked the film keeps its card.
  const solo = lead.solo === true && jobs.length === 0;
  const talked = !open && jobs.length === 0 && lead.state === "done" && !(solo && (lead.change || lead.readyToExport || lead.check));
  // When the plain error box renders below the card, it owns the single Go on button so the action is never duplicated.
  const hasErrorBox = !open && lead.state === "failed" && Boolean(lead.result);
  return (
    <>
      {talked ? null : (
        <section data-testid="team-card" data-team-state={lead.state} data-team-mode={solo ? "solo" : "team"} aria-label={solo ? "Your worker" : "Your team"} className="min-w-0 max-w-full overflow-hidden rounded-lg border border-line font-sans text-sm">
          {whole ? (
            <div aria-hidden className={cn("team-water", solo && "team-water-solo")}>
              {solo ? (
                <span className="team-fish" data-job="orchestrator" data-state={lead.state}><Goldfish working={lead.state === "working"} /><Badge state={lead.state} /></span>
              ) : (
                JOBS.map((job) => {
                  const newest = newestOf(all.filter((work) => work.job === job))?.state ?? "waiting", state = short && !open && job === "orchestrator" ? "stopped" : newest;
                  return <span key={job} className="team-fish" data-job={job} data-state={state}><Goldfish working={state === "working"} /><Badge state={state} /></span>;
                })
              )}
            </div>
          ) : null}
          <div className="flex items-center gap-2 py-2.5 pl-4 pr-3">
            <div role="status" className="min-w-0 flex-1">
              <p className="line-clamp-2 break-words font-semibold text-ink [overflow-wrap:anywhere]">{title}</p>
              <p className="text-xs tabular-nums text-ink-soft">{!solo && jobs.length ? `${done} of ${jobs.length} ${jobs.length === 1 ? "job" : "jobs"} done, ` : ""}{formatTimecode(took)}</p>
              {whole ? (
                <p data-testid="film-usage" className="text-xs tabular-nums text-ink-soft">
                  Film tokens: {formatTokenUsage(totalFilmUsage)}
                </p>
              ) : null}
            </div>
            {open && !allAsks[0]?.readyToExport ? <Button size="sm" onClick={() => onStop(lead)}><Square className="h-3 w-3" aria-hidden /> {solo ? "Stop" : "Stop all"}</Button> : null}
            {whole && !hasErrorBox && (short || (!open && lead.state !== "done")) ? <Button size="sm" onClick={() => onAgain(short ? missing : "")} disabled={busy}><RotateCcw className="h-3 w-3" aria-hidden /> Go on</Button> : null}
            {!open ? <Result work={lead} busy={busy} onWatch={onWatch} onUndo={onUndo} /> : null}
          </div>
          {whole ? (
            <ul className="flex flex-col px-2 pb-2">
              {solo ? (
                <Row job="orchestrator" solo works={[lead]} work={lead} busy={busy} connections={connections} onStop={onStop} onUndo={onUndo} onWatch={onWatch} />
              ) : (
                JOBS.map((job) => {
                  const works = all.filter((work) => work.job === job), work = newestOf(works);
                  return work ? <Row key={job} job={job} works={works} work={work} busy={busy} connections={connections} onStop={onStop} onUndo={onUndo} onWatch={onWatch} /> : null;
                })
              )}
            </ul>
          ) : null}
          {whole ? (
            <LiveActivityFeed
              activity={activity}
              wishId={lead.id}
              active={open && allAsks.length === 0}
              showJob={!solo && jobs.length > 0}
            />
          ) : null}
        </section>
      )}
      {roomWaits.map((work) => (
        <Ask key={work.id} job={work.job} warn title="Not enough disk space" text={work.now}>
          {onCheckAgain ? (
            <Button size="sm" tone="primary" data-testid="room-check-again" onClick={() => onCheckAgain(work)}>
              Check again
            </Button>
          ) : null}
        </Ask>
      ))}
      {stuck.map((work) => (
        <Ask key={work.id} job={work.job} warn title={work.solo ? "Waiting to continue" : `${JOB_LABEL[work.job]} has to wait`} text={work.now} copy="Copy the error">
          {work.alternatives!.map((other) => (
            <Button key={`${other.id}:${other.model ?? ""}`} size="sm" tone="primary" className="h-auto min-h-8 max-w-full shrink whitespace-normal break-words py-1.5 text-left leading-snug" onClick={() => onInstead(work.job, other.id, other.model)}>
              {other.label ?? `Let ${other.name} do it`}
            </Button>
          ))}
        </Ask>
      ))}
      {asks.map((work) => {
        if (work.readyToExport) return (
          <Ask key={work.id} job={work.job} warn={short} title="Have a look" text={short ? `${missing} did not work, so this is not all you asked for. Go on, or keep it as it is.` : "Export it when you like it, or say what should change."}>
            <Button size="sm" tone={short ? "default" : "primary"} onClick={onExport}>Export</Button>
            <Button size="sm" onClick={() => onAgree(work)}>Leave it like this</Button>
          </Ask>
        );
        // Words nobody has said yet are read on their own page; new ones for a spoken film stand in the conversation, each with its button.
        if (work.script?.takes) return (
          <Ask key={work.id} job="script" title="Your recording is here" text={work.result ?? work.question}>
            <TakeRecording filmId={filmId} takes={work.script.takes} onRecordAgain={onRecord} onTaken={onWords} />
          </Ask>
        );
        if (work.script?.shortSpoken) return (
          <Ask key={work.id} job="script" title="The wide film waits for your recording" text={work.question}>
            <Button size="sm" tone="primary" onClick={onRecord}>Record it</Button>
            <Button size="sm" tone="ghost" onClick={onWords}>Read the words</Button>
          </Ask>
        );
        // What the Lead last said or asked stands with the words.
        if (work.storyboard) return (
          <Ask key={work.id} job="pictures" title="Your storyboard is ready" text={work.question}>
            <Button size="sm" tone="primary" onClick={onOpenStoryboard ?? onWords}>Open storyboard</Button>
          </Ask>
        );
        if (work.script) return needsReading(work) ? (
          <Ask key={work.id} job="script" title="The words are written" text={work.result ?? "Read them. Nobody draws before you say yes."} copy={work.result ? "Copy the answer" : undefined}>
            <Button size="sm" tone="primary" onClick={onWords}>Read the words</Button>
            {work.choices?.map((choice) => <Button key={choice} size="sm" className="h-auto min-h-8 max-w-full shrink whitespace-normal break-words py-1.5 text-left leading-snug" onClick={() => onAnswer(work, choice)}>{choice}</Button>)}
          </Ask>
        ) : <Ask key={work.id} job="script" title="New words" text={work.question} copy="Copy the answer"><Button size="sm" tone="primary" onClick={() => onAgree(work)}>Go on</Button></Ask>;
        return (
          <Ask key={work.id} job={work.job} title={work.solo ? "Question for you" : `${JOB_LABEL[work.job]} asks`} text={work.question} copy="Copy the answer">
            {work.choices?.map((choice, index) => <Button key={choice} size="sm" tone={index === 0 ? "primary" : "default"} className="h-auto min-h-8 max-w-full shrink whitespace-normal break-words py-1.5 text-left leading-snug" onClick={() => onAnswer(work, choice)}>{choice}</Button>)}
          </Ask>
        );
      })}
      {!open && lead.result ? lead.state === "failed" ? (
        <PlainErrorBox
          raw={lead.result}
          context={{
            kind: "team",
            hasChanges: Boolean(lead.change) || jobs.some((job) => Boolean(job.change)),
            retryLabel: whole ? "Go on" : null,
          }}
          actions={
            whole ? (
              <Button size="xs" tone="primary" onClick={() => onAgain(short ? missing : "")} disabled={busy}>
                <RotateCcw className="h-3 w-3" aria-hidden /> Go on
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="group/copy relative pr-7">
          <AnswerText answer={lead.result} className="text-ink" />
          <CopyButton text={answerCopyText(lead.result)} label="Copy the answer" className="right-0 top-0" />
        </div>
      ) : null}
    </>
  );
}

/** Whether a script waits for the owner on its own page: always, but not when a spoken film is only offered other words. */
export function needsReading({ state, script }: Work): boolean {
  return state === "needs_you" && script !== undefined && !(script.needs === "nothing" && script.spoken);
}

// What stands on a fish: through, asking, or stopped.
function Badge({ state }: { state: Work["state"] }) {
  if (state === "done") return <span className="team-badge bg-pin-done"><Check className="h-2.5 w-2.5" strokeWidth={3.5} /></span>;
  if (state === "needs_you") return <span className="team-badge bg-pin text-xs font-bold leading-none">?</span>;
  if (state === "failed" || state === "stopped") return <span className="team-badge bg-ink-soft"><X className="h-2.5 w-2.5" strokeWidth={3.5} /></span>;
  return null;
}

// See it and Undo of what a piece of work changed. New words are read, not watched.
function Result({ work, busy, onWatch, onUndo }: { work: Work; busy: boolean; onWatch: (atSec: number) => void; onUndo: (work: Work) => void }) {
  const { change } = work;
  if (!change || change.undone) return null;
  return (
    <span className="flex shrink-0">
      {work.job === "script" ? null : <Button tone="ghost" size="sm" iconOnly onClick={() => onWatch(change.fromSec)} title="See it" aria-label={work.solo ? "See what changed" : `See what ${JOB_LABEL[work.job]} changed`}><Play className="h-3.5 w-3.5" aria-hidden /></Button>}
      <Button tone="ghost" size="sm" iconOnly disabled={busy} onClick={() => onUndo(work)} title={work.solo ? "Undo" : work.job === "orchestrator" ? "Undo all of it" : "Undo"} aria-label={work.solo ? "Undo this change" : work.job === "orchestrator" ? "Undo everything the team did" : `Undo ${JOB_LABEL[work.job]}`}><Undo2 className="h-3.5 w-3.5" aria-hidden /></Button>
    </span>
  );
}

// One job, or the single worker doing all jobs: who has it, what it does now or how it ended.
function Row({ job, solo = false, works, work, busy, connections, onStop, onUndo, onWatch }: { job: Job; solo?: boolean; works: Work[]; work: Work; busy: boolean; connections: readonly Connection[]; onStop: (work: Work) => void; onUndo: (work: Work) => void; onWatch: (atSec: number) => void }) {
  const [reading, setReading] = useState(false);
  const running = works.filter(isOpen), words = wordsOf(work), note = !isOpen(work) && job !== "orchestrator" ? work.result : undefined;
  const rowUsage = sumTokenUsage(works.map((one) => one.usage));
  const showUsage = work.state === "working" || Boolean(work.startedAt) || Boolean(rowUsage);
  // The newest change that still stands goes back first.
  const changed = [...works].reverse().find(({ change }) => change && !change.undone);
  const text = <span className={cn("block text-ink-soft", !reading && "line-clamp-2")}>{reading && note ? note.split("\n").map((line, index) => <Fragment key={index}>{line}<br /></Fragment>) : words}</span>;
  return (
    <li data-team-job={job} data-team-solo={solo ? "true" : undefined} data-state={work.state} className={cn("flex items-center gap-2.5 rounded-lg px-2 py-1.5", work.state === "working" && "bg-sunken")}>
      <GoldfishMini job={job} className="h-7 w-7 shrink-0" />
      <div className="min-w-0 flex-1 leading-snug">
        <p><strong className="font-semibold text-ink">{solo ? "All jobs" : JOB_LABEL[job]}</strong> <SeatTag seat={work.seat} connections={connections} /></p>
        {note ? <button type="button" aria-expanded={reading} title={reading ? "Less" : "Read the note"} onClick={() => setReading(!reading)} className="w-full text-left hover:text-ink">{text}</button> : text}
        {showUsage ? <p data-testid="job-usage" className="text-xs tabular-nums text-ink-soft">Tokens: {formatTokenUsage(rowUsage)}</p> : null}
        {work.check?.state === "running" && work.check.percent !== undefined ? <span role="progressbar" aria-label="The check" aria-valuenow={work.check.percent} className="mt-1.5 block h-1 overflow-hidden rounded-full bg-sunken-2"><span className="block h-full rounded-full bg-select transition-[width]" style={{ width: `${work.check.percent}%` }} /></span> : null}
      </div>
      {job === "orchestrator" ? null : running.length ? <Button tone="ghost" size="sm" onClick={() => running.forEach(onStop)} aria-label={`Stop ${JOB_LABEL[job]}`}>Stop</Button> : changed ? <Result work={changed} busy={busy} onWatch={onWatch} onUndo={onUndo} /> : null}
    </li>
  );
}

// What the team needs from the owner.
function Ask({ job, title, text, copy, warn = false, children }: { job: Job; title: string; text?: string; /** The name of the button that copies the text, when it is somebody's own words. */ copy?: string; warn?: boolean; children?: ReactNode }) {
  return (
    <div data-testid="team-asks" className={cn("nb-row flex min-w-0 flex-col gap-2.5 rounded-lg border p-3.5 font-sans text-sm", warn ? "border-warn" : "border-select")}>
      <p className="flex items-center gap-2 font-semibold text-ink"><GoldfishMini job={job} className="h-7 w-7 shrink-0" />{title}</p>
      {/* The copy button stands beside the text and comes after the answers for the keyboard and screen readers. */}
      <div className="group/copy relative flex min-w-0 flex-col gap-2.5 empty:hidden">
        {text ? <p className={cn("whitespace-pre-line break-words text-ink", copy && "pr-7")}>{text}</p> : null}
        <div className="flex min-w-0 flex-wrap gap-1.5 empty:hidden">{children}</div>
        {text && copy ? <CopyButton text={text} label={copy} always={warn} className="-right-1 top-0" /> : null}
      </div>
    </div>
  );
}
