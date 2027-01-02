/**
 * File Description: The Subscriptions ("Where the fish work") view inside the Fish Tank: shows each maker with its assigned fish, real status, on/off or sign-in action, Claude plan/API-key switch, and "What they did".
 * Inputs and outputs: connections, active seats and connection callbacks -> interactive 2x2 maker grid or same-shape loading skeleton.
 * Used by: editor/src/components/team/{FishTank,FishEditor}.tsx.
 */

import { ExternalLink } from "lucide-react";
import type { AgentId, Connection, Job } from "../../../../backend/agentRun/connectionTypes";
import { JOBS, type Seat, type Team } from "../../../../backend/team/types";
import { GoldfishMini } from "../Goldfish";
import { Button, Skeleton, Spinner, cn } from "../ui";
import { allowanceSubline, makerStatus } from "./teamModels";

export interface MakerActions {
  onEnable: (id: AgentId, enabled: boolean) => void;
  onAuthMode: (id: AgentId, authMode: "plan" | "key") => void;
  onSignIn: (id: AgentId) => void;
  onStopSignIn: (id: AgentId) => void;
  onCheck: (id: AgentId) => void;
}

export interface MakerCardProps {
  connection: Connection;
  jobs: readonly Job[];
  leadAction?: boolean;
  showFish?: boolean;
  actions: MakerActions;
}

/** One maker card, reused on the Subscriptions grid and inline inside FishEditor when a maker needs attention. */
export function MakerCard({ connection, jobs, leadAction = false, showFish = true, actions }: MakerCardProps) {
  const { id, name, state, enabled, authMode, installUrl, checking, signingIn, signIn } = connection;
  const busy = Boolean(checking || signingIn);
  const status = makerStatus(connection, jobs.length > 0);
  const subline = allowanceSubline(connection);
  const toneJob: Job = jobs[0] ?? "orchestrator";
  const stateColor = status.tone === "ok" ? "text-success" : status.tone === "warn" ? "text-select-text" : "text-ink-soft";

  const renderPrimaryAction = () => {
    if (signingIn) {
      return <Button size="sm" tone="ghost" onClick={() => actions.onStopSignIn(id)}>Cancel</Button>;
    }
    if (checking) {
      return <span className="inline-flex h-8 items-center"><Spinner /></span>;
    }
    if (state === "connected" || state === "allowance_empty") {
      return enabled ? (
        <Button size="sm" onClick={() => actions.onEnable(id, false)} aria-label={`Stop using ${name}`}>
          Stop using
        </Button>
      ) : (
        <Button size="sm" tone={leadAction || jobs.length > 0 ? "primary" : "default"} onClick={() => actions.onEnable(id, true)} aria-label={`Use ${name}`}>
          Use
        </Button>
      );
    }
    if (state === "sign_in_needed") {
      if (signIn === false) {
        return <Button size="sm" onClick={() => actions.onCheck(id)} aria-label={`Check ${name} again`}>Check again</Button>;
      }
      return (
        <Button size="sm" tone="primary" onClick={() => actions.onSignIn(id)} aria-label={`Sign in to ${name}`}>
          Sign in
        </Button>
      );
    }
    if (state === "not_installed") {
      return (
        <Button
          size="sm"
          tone={leadAction ? "primary" : "default"}
          onClick={() => window.open(installUrl, "_blank", "noopener")}
          title={`Opens the page of ${name}`}
          aria-label={`Get ${name}`}
        >
          Get it
          <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        </Button>
      );
    }
    return <Button size="sm" onClick={() => actions.onCheck(id)} aria-label={`Check ${name} again`}>Check again</Button>;
  };

  return (
    <div data-maker-card={id} data-job={toneJob} className="ft-maker-card ft-tone">
      {showFish ? (
        <div className="ft-maker-fish" aria-hidden={jobs.length > 0}>
          {jobs.length > 0 ? (
            jobs.map((job) => <GoldfishMini key={job} job={job} className="bg-paper-2" />)
          ) : (
            <span className="font-sans text-xs text-ink-soft">No jobs</span>
          )}
        </div>
      ) : null}
      <span className="ft-maker-name">{name}</span>
      <span className={cn("ft-maker-state line-clamp-2 tabular-nums", stateColor)} title={status.text}>{status.text}</span>
      {subline ? (
        <span data-testid="maker-allowance" className="font-sans text-xs tabular-nums text-ink-soft" title={subline}>
          {subline}
        </span>
      ) : null}
      <div className="ft-maker-actions">
        {renderPrimaryAction()}
        {authMode && !busy && state !== "not_installed" ? (
          <Button
            size="xs"
            tone="ghost"
            aria-label={`How ${name} is paid: ${authMode === "plan" ? "Your plan" : "API key, paid per use"}. Switch`}
            title={authMode === "plan" ? "Switch to API key, paid per use" : "Switch to your plan"}
            onClick={() => actions.onAuthMode(id, authMode === "plan" ? "key" : "plan")}
          >
            {authMode === "plan" ? "Your plan" : "API key \u00b7 paid per use"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export interface MakersGridProps {
  connections: readonly Connection[] | null;
  solo: boolean;
  team: Team | null;
  soloSeat: Seat | null;
  first: boolean;
  actions: MakerActions;
  onActivity?: () => void;
}

/** The 2x2 Subscriptions step inside Fish Tank. */
export function MakersGrid({ connections, solo, team, soloSeat, first, actions, onActivity }: MakersGridProps) {
  const jobsFor = (id: AgentId): Job[] => {
    if (solo) return soloSeat?.agent === id ? ["orchestrator"] : [];
    if (!team) return [];
    return JOBS.filter((job) => team[job].agent === id);
  };

  const list = connections ?? [];
  const hasConnected = list.some((c) => !c.checking && c.state === "connected");
  const leadId = !hasConnected
    ? (list.find((c) => c.state === "sign_in_needed" && c.signIn !== false) ?? list.find((c) => c.state === "not_installed"))?.id
    : undefined;

  return (
    <div className="ft-makers-wrap">
      <h2 className="ft-makers-title">{first ? "Who makes your films with you?" : "Where the fish work"}</h2>
      {first ? (
        <p className="ft-makers-sub">Tick what you already have. You sign in on their own page, never here.</p>
      ) : null}
      {connections ? (
        <div className="ft-makers-grid">
          {connections.map((connection) => (
            <MakerCard
              key={connection.id}
              connection={connection}
              jobs={jobsFor(connection.id)}
              leadAction={connection.id === leadId}
              showFish={!first}
              actions={actions}
            />
          ))}
        </div>
      ) : (
        <div className="ft-makers-grid" aria-busy="true" aria-label="Looking for the programs on this Mac">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="ft-maker-card">
              <Skeleton className="h-11 w-11 rounded-full" />
              <Skeleton className="mt-1 h-7 w-24" />
              <Skeleton className="h-4 w-20" />
              <Skeleton className="mt-1 h-8 w-24" />
            </div>
          ))}
        </div>
      )}
      {!first && onActivity ? (
        <Button tone="ghost" size="sm" onClick={onActivity}>
          What they did
        </Button>
      ) : null}
    </div>
  );
}
