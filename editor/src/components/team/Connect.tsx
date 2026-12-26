/**
 * File Description: The Connect screen: one row for each maker with its state in plain words, a tick for the ones aideos may use, and what to do about the others. It is also the first thing a new owner sees. Signing in happens on the maker's own page.
 * Inputs and outputs: the makers and the ticked ones -> ticks, sign-ins, installs and checks the owner asks for.
 * Used by: the Studio's agent button and its first start.
 */

import { Check } from "lucide-react";
import { Button, Select, Spinner, cn } from "../ui";
import type { AgentId, Connection } from "./contract";
import { stateWords } from "./teamWords";
import { TeamFrame } from "./TeamFrame";

const TONE: Record<Connection["state"], string> = {
  connected: "text-success",
  sign_in_needed: "text-ink-soft",
  not_installed: "text-ink-soft",
  allowance_empty: "text-warn",
  problem: "text-danger-text",
};

export interface ConnectProps {
  connections: Connection[];
  /** The makers aideos may use. */
  used: AgentId[];
  first?: boolean;
  onUse: (id: AgentId, use: boolean) => void;
  onSignIn: (id: AgentId) => void;
  onStopSignIn: (id: AgentId) => void;
  onInstall: (id: AgentId) => void;
  onCheck: (id: AgentId) => void;
  /** Chooses between the owner's plan and their own key, where the maker knows both. */
  onAuthMode: (id: AgentId, authMode: "plan" | "key") => void;
  onTeam: () => void;
  onDone: () => void;
}

// One maker.
function Row({ connection, ticked, lead, ...on }: { connection: Connection; ticked: boolean; lead: boolean } & Pick<ConnectProps, "onUse" | "onSignIn" | "onStopSignIn" | "onInstall" | "onCheck" | "onAuthMode">) {
  const { id, name, state, signingIn, models, authMode } = connection;
  const usable = state === "connected" || state === "allowance_empty";
  const words = (
    <span className="min-w-0 flex-1">
      <span className="block font-sans text-base font-semibold text-ink">{name}</span>
      <span className="flex min-w-0 font-sans text-sm">
        <span className={cn("truncate", signingIn ? "text-ink-soft" : TONE[state])}>{stateWords(connection)}</span>
        {state === "connected" && models.length > 0 ? <span className="shrink-0 text-ink-soft">, {models.length === 1 ? "1 model" : `${models.length} models`}</span> : null}
      </span>
    </span>
  );
  const shape = "flex h-[72px] w-full items-center gap-4 rounded-lg border px-4 text-left";
  if (usable) {
    return (
      <div className={cn(shape, ticked ? "border-line bg-paper" : "border-line hover:bg-paper")}>
      <button type="button" role="checkbox" aria-checked={ticked} onClick={() => on.onUse(id, !ticked)} className="flex h-full min-w-0 flex-1 items-center gap-4 rounded-lg text-left nb-interactive">
        <span aria-hidden className={cn("flex h-5 w-5 shrink-0 items-center justify-center rounded-md border", ticked ? "border-primary bg-primary text-primary-ink" : "border-ink-mute")}>{ticked ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : null}</span>
        {words}
      </button>
      {authMode ? (
        <Select aria-label={`How ${name} is paid`} value={authMode} onChange={(event) => on.onAuthMode(id, event.target.value === "key" ? "key" : "plan")} className="h-8 w-auto text-xs">
          <option value="plan">Your plan</option>
          <option value="key">Your own key</option>
        </Select>
      ) : null}
      </div>
    );
  }
  const tone = lead ? "primary" : "default";
  return (
    <div className={cn(shape, "border-line")}>
      <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center">{signingIn ? <Spinner /> : null}</span>
      {words}
      {signingIn ? <Button size="md" tone="ghost" onClick={() => on.onStopSignIn(id)}>Cancel</Button>
        : state === "sign_in_needed" ? <Button size="md" tone={tone} onClick={() => on.onSignIn(id)} aria-label={`Sign in to ${name}`}>Sign in</Button>
          : state === "not_installed" ? <Button size="md" tone={tone} onClick={() => on.onInstall(id)} aria-label={`Get ${name}`}>Get it</Button>
            : <Button size="md" onClick={() => on.onCheck(id)} aria-label={`Check ${name} again`}>Check again</Button>}
    </div>
  );
}

/** The makers on this Mac and which of them aideos may use. */
export function Connect({ connections, used, first = false, onTeam, onDone, ...on }: ConnectProps) {
  const ready = connections.filter(({ id, state }) => state === "connected" && used.includes(id));
  // With nobody ready the next step is a row, not the button at the foot.
  const lead = ready.length > 0 || connections.some(({ signingIn }) => signingIn) ? undefined
    : connections.some(({ state }) => state === "connected") ? undefined
      : (connections.find(({ state }) => state === "sign_in_needed") ?? connections.find(({ state }) => state === "not_installed"))?.id;
  return (
    <TeamFrame
      title={first ? "Who makes your films with you?" : "Your subscriptions"}
      about={first ? "Tick what you already have. You sign in at the maker, never here." : "Tick the ones aideos may use on this Mac."}
      onClose={first ? undefined : onDone}
      aside={!first && ready.length > 0 ? <Button size="md" tone="ghost" className="-ml-4" onClick={onTeam}>Who does what</Button> : null}
      next={<Button size="lg" tone={ready.length > 0 ? "primary" : "default"} disabled={ready.length === 0} onClick={onDone}>{!first ? "Done" : ready.length === 1 ? `Start with ${ready[0].name}` : "Start"}</Button>}
    >
      <ul className="flex flex-col gap-3">
        {connections.map((connection) => <li key={connection.id}><Row connection={connection} ticked={used.includes(connection.id)} lead={connection.id === lead} {...on} /></li>)}
      </ul>
    </TeamFrame>
  );
}
