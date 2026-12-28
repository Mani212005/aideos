/**
 * File Description: The Connect screen: one row for each maker with its state in plain words, a tick box for the ones aideos may use, its models behind a press on its name, and what to do about the others. It is also the first thing a new owner sees. Signing in happens on the maker's own page.
 * Inputs and outputs: the makers and what is wrong, if something is -> ticks, sign-ins, checks and the choice of how Claude is paid.
 * Used by: editor/src/App.tsx.
 */

import { useId, useState, type ReactNode } from "react";
import { Check, ChevronDown, ExternalLink } from "lucide-react";
import { Button, Skeleton, Spinner, cn } from "../ui";
import type { AgentId, Connection } from "../../../../backend/agentRun/connectionTypes";
import { SmallChoice } from "./SmallChoice";
import { modelsToShow, stateWords } from "./teamWords";
import { TeamFrame } from "./TeamFrame";
import { onArrows } from "./usePopover";

const TONE: Record<Connection["state"], string> = {
  connected: "text-success",
  sign_in_needed: "text-ink-soft",
  not_installed: "text-ink-soft",
  allowance_empty: "text-warn",
  problem: "text-danger-text",
};

/** How Claude can be paid. The key names its price, so nobody chooses it by mistake. */
const PAID = [{ value: "plan", label: "Your plan" }, { value: "key", label: "API key, paid per use" }] as const;

interface ConnectProps {
  /** Null until the Studio has looked. */
  connections: Connection[] | null;
  /** What did not work, in one sentence. */
  problem?: string | null;
  first?: boolean;
  onEnable: (id: AgentId, enabled: boolean) => void;
  onAuthMode: (id: AgentId, authMode: "plan" | "key") => void;
  onSignIn: (id: AgentId) => void;
  onStopSignIn: (id: AgentId) => void;
  onCheck: (id: AgentId) => void;
  /** What else can be done from here. */
  aside?: ReactNode;
  onDone: () => void;
}

// One maker.
function Row({ connection, lead, ...on }: { connection: Connection; lead: boolean } & Pick<ConnectProps, "onEnable" | "onAuthMode" | "onSignIn" | "onStopSignIn" | "onCheck">) {
  const { id, name, state, enabled, authMode, installUrl, checking } = connection;
  // Busy with the maker: nothing can be ticked or pressed until it has answered.
  const signingIn = connection.signingIn && !checking, busy = signingIn || checking;
  const usable = !checking && (state === "connected" || state === "allowance_empty");
  const [word, ...rest] = [...stateWords(connection).split(", "), ...(usable && !enabled ? ["not used"] : [])];
  const [open, setOpen] = useState(false), list = useId(), models = usable ? modelsToShow(connection) : [];
  const words = (
    <span className="min-w-0 flex-1">
      <span className="block font-sans text-base font-semibold text-ink">{name}</span>
      <span className="line-clamp-2 font-sans text-sm text-ink-soft">
        {state === "connected" && !busy ? <><span className={enabled ? TONE.connected : undefined}>{word}</span>{rest.map((part) => `, ${part}`)}</> : <span className={busy ? undefined : TONE[state]}>{[word, ...rest].join(", ")}</span>}
      </span>
    </span>
  );
  const tone = lead ? "primary" : "default";
  return (
    <div className={cn("rounded-lg border border-line px-4", usable && enabled && "bg-paper")}>
      <div className="flex min-h-[72px] items-center gap-3">
        {usable ? (
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <button type="button" role="checkbox" aria-checked={enabled} aria-label={`Use ${name}`} title={enabled ? `Stop using ${name}` : `Use ${name}`} onClick={() => on.onEnable(id, !enabled)} className="-ml-3 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg nb-interactive hover:bg-sunken">
              <span aria-hidden className={cn("flex h-5 w-5 items-center justify-center rounded-md border", enabled ? "border-primary bg-primary text-primary-ink" : "border-ink-mute")}>{enabled ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : null}</span>
            </button>
            {models.length > 0 ? (
              <button type="button" aria-expanded={open} aria-controls={open ? list : undefined} title={open ? "Hide the models" : "Show the models"} onClick={() => setOpen(!open)} className="flex min-h-[56px] min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left nb-interactive hover:bg-sunken">
                {words}
                <ChevronDown aria-hidden className={cn("h-4 w-4 shrink-0 text-ink-soft", open && "rotate-180")} />
              </button>
            ) : <div className="flex min-h-[56px] min-w-0 flex-1 items-center px-1">{words}</div>}
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-4 py-2">
            <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center">{busy ? <Spinner /> : null}</span>
            {words}
          </div>
        )}
        {authMode && !busy && state !== "not_installed" ? <SmallChoice label={`How ${name} is paid`} value={authMode} choices={PAID} onChange={(next) => on.onAuthMode(id, next)} /> : null}
        {signingIn ? <Button size="md" tone="ghost" onClick={() => on.onStopSignIn(id)}>Cancel</Button>
          : checking || (state === "sign_in_needed" && connection.signIn === false) ? null
          : state === "sign_in_needed" ? <Button size="md" tone={tone} onClick={() => on.onSignIn(id)} aria-label={`Sign in to ${name}`}>Sign in</Button>
            : state === "not_installed" ? <Button size="md" tone={tone} onClick={() => window.open(installUrl, "_blank", "noopener")} title={`Opens the page of ${name}`} aria-label={`Get ${name}`}>Get it<ExternalLink className="h-3.5 w-3.5" aria-hidden /></Button>
              : state === "problem" ? <Button size="md" onClick={() => on.onCheck(id)} aria-label={`Check ${name} again`}>Check again</Button> : null}
      </div>
      {open && models.length > 0 ? <ul id={list} aria-label={`The models of ${name}`} className="flex flex-wrap gap-x-4 gap-y-1 pb-4 pl-10 font-sans text-sm text-ink-soft">{models.map((model) => <li key={model.id}>{model.name}</li>)}</ul> : null}
    </div>
  );
}

/** The makers on this Mac and which of them aideos may use. */
export function Connect({ connections, problem, first = false, aside, onDone, ...on }: ConnectProps) {
  const all = connections ?? [];
  const ready = all.filter(({ enabled, state, checking }) => enabled && !checking && state === "connected");
  // With nobody to tick and nobody signing in, the next step is a row and not the button at the foot.
  const stuck = !all.some(({ state, signingIn, checking }) => state === "connected" || signingIn || checking);
  const lead = stuck ? (all.find(({ state, signIn }) => state === "sign_in_needed" && signIn !== false) ?? all.find(({ state }) => state === "not_installed"))?.id : undefined;
  return (
    <TeamFrame
      title={first ? "Who makes your films with you?" : "Your subscriptions"}
      about={first ? "Tick what you already have. You sign in on their own page, never here." : "Tick the ones aideos may use on this Mac."}
      onClose={first ? undefined : onDone}
      aside={aside}
      next={<Button size="lg" tone={ready.length > 0 ? "primary" : "default"} disabled={first && ready.length === 0} onClick={onDone}>{!first ? "Done" : ready.length === 1 ? `Start with ${ready[0].name}` : "Start"}</Button>}
    >
      {problem ? <p role="alert" className="mb-3 font-sans text-sm text-danger-text">{problem}</p> : null}
      {connections ? (
        <div onKeyDown={onArrows}>
          <ul data-column className="flex flex-col gap-3">
            {all.map((connection) => <li key={connection.id}><Row connection={connection} lead={connection.id === lead} {...on} /></li>)}
          </ul>
        </div>
      ) : <div className="flex flex-col gap-3">{["Looking for the programs on this Mac", "", "", ""].map((label, index) => <Skeleton key={index} label={label || undefined} className="h-[72px]" />)}</div>}
    </TeamFrame>
  );
}
