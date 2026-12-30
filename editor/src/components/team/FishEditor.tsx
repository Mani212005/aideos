/**
 * File Description: Single-fish editor step inside the Fish Tank: maker tabs, centered fish growing from its tank slot, 3 featured model bubbles (or all models behind "All N models" plus exact-name input), honest allowance, and the real-level Depth stepper.
 * Inputs and outputs: the selected job, current seat, team seats, connections and change callbacks -> model and thinking-depth updates.
 * Used by: editor/src/components/team/FishTank.tsx.
 */

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  effortsFor,
  OPENCODE_PRIVACY_LINE,
  OPENCODE_PRIVACY_URL,
  type AgentId,
  type Connection,
  type Job,
} from "../../../../backend/agentRun/connectionTypes";
import { JOB_LABEL, JOBS, type Seat, type Team } from "../../../../backend/team/types";
import { Goldfish, GoldfishMini } from "../Goldfish";
import { Button, cn } from "../ui";
import { MakerCard, type MakerActions } from "./MakersGrid";
import { OtherModel } from "./OtherModel";
import {
  activeModelId,
  displaySeat,
  effectiveEffort,
  makerStatus,
  modelChoicesFor,
  seatWithPickedModel,
  stepEffort,
  type ModelChoice,
} from "./teamModels";
import { effortWord, withEffort } from "./teamWords";

export interface FishEditorProps {
  job: Job;
  solo: boolean;
  seat: Seat;
  team: Team | null;
  connections: readonly Connection[];
  originRect: DOMRect | null;
  onSeat: (next: Seat) => Promise<boolean>;
  makerActions: MakerActions;
}

/** Edits the maker, model and thinking depth of one fish (or the solo agent). */
export function FishEditor({ job, solo, seat, team, connections, originRect, onSeat, makerActions }: FishEditorProps) {
  const [selectedMakerId, setSelectedMakerId] = useState<AgentId>(seat.agent);
  const [showAll, setShowAll] = useState(false);
  const [pendingSeat, setPendingSeat] = useState<Seat | null>(null);
  const pendingRef = useRef<Seat | null>(null);
  const saveSeqRef = useRef(0);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const heroArtRef = useRef<HTMLDivElement>(null);

  const activeSeat = pendingSeat ?? seat;

  // Applies a seat change optimistically and serializes saves so rapid model + depth clicks never drop, reorder, or read stale props before React commits.
  const applySeat = (next: Seat) => {
    const seq = ++saveSeqRef.current;
    pendingRef.current = next;
    setPendingSeat(next);
    saveQueueRef.current = saveQueueRef.current.then(async () => {
      const ok = await onSeat(next);
      if (!ok && saveSeqRef.current === seq) {
        pendingRef.current = null;
        setPendingSeat(null);
      }
    });
  };

  // FLIP grow animation from the clicked fish's slot to the centered hero; skipped when reduced motion is requested.
  useLayoutEffect(() => {
    const node = heroArtRef.current;
    if (!node || !originRect) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const target = node.getBoundingClientRect();
    if (target.width <= 0 || target.height <= 0) return;
    const dx = originRect.left + originRect.width / 2 - (target.left + target.width / 2);
    const dy = originRect.top + originRect.height / 2 - (target.top + target.height / 2);
    const scale = Math.max(0.45, Math.min(1.5, originRect.width / target.width));
    node.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
        { transform: "translate(0, 0) scale(1)" },
      ],
      { duration: 220, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
  }, [originRect]);

  const currentMaker = connections.find((c) => c.id === activeSeat.agent);
  const viewedMaker = connections.find((c) => c.id === selectedMakerId) ?? currentMaker ?? connections[0];
  const onCurrentMaker = viewedMaker?.id === activeSeat.agent;
  const activeId = onCurrentMaker ? activeModelId(activeSeat, viewedMaker) : undefined;
  const { featured, all, hasMore } = viewedMaker
    ? modelChoicesFor(viewedMaker, onCurrentMaker ? activeId : undefined)
    : { featured: [], all: [], hasMore: false };

  const displayed = displaySeat(activeSeat, connections);
  const role = solo ? "All jobs" : JOB_LABEL[job];
  const viewedStatus = viewedMaker ? makerStatus(viewedMaker, onCurrentMaker) : null;
  const viewedUsable = Boolean(viewedMaker && !viewedMaker.checking && viewedMaker.enabled && viewedMaker.state === "connected");

  const efforts = currentMaker ? effortsFor(currentMaker.models, activeSeat.model) : [];
  const currentEffort = currentMaker ? effectiveEffort(currentMaker.models, activeSeat) : activeSeat.effort;
  const effortIndex = currentEffort ? efforts.indexOf(currentEffort) : -1;

  // Depth gently shifts the fish vertically when a real level is active; stays centered when unset.
  const depthOffsetTop = effortIndex >= 0 ? effortIndex * 2 : 0;
  const depthOffsetBottom = effortIndex >= 0 ? Math.max(0, efforts.length - 1 - effortIndex) * 2 : 0;

  // Other fish in the team that already use this maker + model.
  const otherUsers = (makerId: AgentId, modelId: string): Job[] => {
    if (solo || !team) return [];
    const maker = connections.find((c) => c.id === makerId);
    return JOBS.filter((other) => other !== job && team[other].agent === makerId && activeModelId(team[other], maker) === modelId);
  };

  const pickModel = (modelId: string) => {
    if (!viewedMaker) return;
    const base = pendingRef.current ?? seat;
    const baseMaker = connections.find((c) => c.id === base.agent);
    applySeat(seatWithPickedModel(base, baseMaker, viewedMaker, modelId));
  };

  const stepDepth = (delta: -1 | 1) => {
    const base = pendingRef.current ?? seat;
    const baseMaker = connections.find((c) => c.id === base.agent);
    const baseEfforts = baseMaker ? effortsFor(baseMaker.models, base.model) : [];
    const baseCurrent = baseMaker ? effectiveEffort(baseMaker.models, base) : base.effort;
    const next = stepEffort(baseEfforts, baseCurrent, delta);
    if (!next || next === baseCurrent) return;
    applySeat(withEffort(base, next));
  };

  const onTabsKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    const next = tabs[(at + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    next?.focus();
    next?.click();
  };

  const onDepthKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      stepDepth(-1);
    } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      stepDepth(1);
    }
  };

  const bubbleLabel = (choice: ModelChoice) => (choice.free ? choice.shortName.replace(/\s+free$/i, "") : choice.shortName);

  const renderHint = (choice: ModelChoice, isChosen: boolean) => {
    if (!viewedMaker) return null;
    const others = otherUsers(viewedMaker.id, choice.id);
    const freeTag = choice.free ? <span className="ft-free-tag">Free</span> : null;
    if (choice.noTools) {
      return (
        <span className="ft-bubble-hint">
          {freeTag}
          <span className="text-warn">No tools</span>
        </span>
      );
    }
    if (others.length > 0) {
      return (
        <span className="ft-bubble-hint">
          {freeTag}
          {others.slice(0, 2).map((otherJob) => (
            <GoldfishMini key={otherJob} job={otherJob} />
          ))}
          <span>{others.map((otherJob) => JOB_LABEL[otherJob]).join(" + ")}</span>
        </span>
      );
    }
    if (isChosen) {
      return (
        <span className="ft-bubble-hint">
          {freeTag}
          <span>Current model</span>
        </span>
      );
    }
    if (choice.free) return <span className="ft-bubble-hint">{freeTag}</span>;
    if (choice.older) return <span className="ft-bubble-hint">Older</span>;
    return <span className="ft-bubble-hint">{viewedMaker.name}</span>;
  };

  const viewedHasFree = Boolean(viewedMaker?.id === "opencode" && all.some((choice) => choice.free));
  const selectedChoice = onCurrentMaker && activeId ? all.find((choice) => choice.id === activeId) : undefined;
  const privacyLine = viewedHasFree ? (selectedChoice?.privacyNote ?? OPENCODE_PRIVACY_LINE) : null;

  const allowanceNote =
    viewedMaker && viewedUsable && viewedMaker.allowance
      ? `${viewedMaker.allowance.leftPercent}% ${viewedMaker.allowance.window === "week" ? "of week " : ""}left`
      : "";

  const assignedToViewed: Job[] = !viewedMaker
    ? []
    : solo
      ? activeSeat.agent === viewedMaker.id
        ? ["orchestrator"]
        : []
      : team
        ? JOBS.filter((one) => team[one].agent === viewedMaker.id)
        : [];

  return (
    <div data-job={job} className="ft-editor ft-tone">
      <div role="tablist" aria-label="Subscriptions" className="ft-sources" onKeyDown={onTabsKeyDown}>
        {connections.map((conn) => {
          const active = conn.id === viewedMaker?.id;
          const warn = makerStatus(conn, conn.id === activeSeat.agent).needsAttention;
          return (
            <button
              key={conn.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-first={active ? true : undefined}
              onClick={() => {
                setSelectedMakerId(conn.id);
                setShowAll(false);
              }}
              className="ft-source-btn nb-interactive"
            >
              {conn.name}
              {warn ? <span aria-hidden className="ml-1 text-select-text">{"\u00b7 !"}</span> : null}
            </button>
          );
        })}
      </div>

      <div className="ft-hero" style={{ paddingTop: depthOffsetTop, paddingBottom: depthOffsetBottom }}>
        <div ref={heroArtRef} className="ft-hero-art">
          <Goldfish job={job} />
        </div>
        <h3 className="ft-hero-title" title={displayed.fullModel || displayed.makerName}>
          {role}
          {displayed.shortModel ? ` \u00b7 ${displayed.shortModel}` : ""}
        </h3>
      </div>

      {viewedMaker && !viewedUsable ? (
        <div className="ft-fix">
          <MakerCard connection={viewedMaker} jobs={assignedToViewed} showFish={false} actions={makerActions} />
        </div>
      ) : viewedMaker ? (
        <>
          {showAll ? (
            <div className="ft-all-grid" role="listbox" aria-label={`All models of ${viewedMaker.name}`}>
              {all.map((choice) => {
                const isChosen = onCurrentMaker && choice.id === activeId;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    role="option"
                    aria-selected={isChosen}
                    aria-label={`${choice.fullName}${choice.free ? ", Free" : ""}${choice.noTools ? ", cannot use tools" : ""}`}
                    title={choice.noTools ? `${choice.fullName} - cannot use the aideos tools` : choice.fullName}
                    onClick={() => pickModel(choice.id)}
                    className={cn("ft-all-item nb-interactive", isChosen && "ft-bubble-chosen")}
                  >
                    <span className="ft-bubble-name">
                      {isChosen ? "\u2713 " : ""}
                      {bubbleLabel(choice)}
                    </span>
                    {renderHint(choice, isChosen)}
                  </button>
                );
              })}
              {viewedMaker.anyModel ? (
                <div className="col-span-full flex justify-center pt-1">
                  <OtherModel key={viewedMaker.id} onChoose={pickModel} />
                </div>
              ) : null}
            </div>
          ) : featured.length > 0 ? (
            <div className="ft-bubbles" role="listbox" aria-label={`Models of ${viewedMaker.name}`}>
              {featured.map((choice) => {
                const isChosen = onCurrentMaker && choice.id === activeId;
                const label = bubbleLabel(choice);
                const wide = label.length > 13;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    role="option"
                    aria-selected={isChosen}
                    aria-label={`${choice.fullName}${choice.free ? ", Free" : ""}${choice.noTools ? ", cannot use tools" : ""}`}
                    title={choice.noTools ? `${choice.fullName} - cannot use the aideos tools` : choice.fullName}
                    data-tip={label !== choice.fullName || choice.fullName.length > 12 ? choice.fullName : undefined}
                    onClick={() => pickModel(choice.id)}
                    className={cn("ft-bubble nb-interactive", wide && "ft-bubble-wide", isChosen && "ft-bubble-chosen")}
                  >
                    {isChosen ? <span aria-hidden className="ft-bubble-check">{"\u2713"}</span> : null}
                    <span className="ft-bubble-name">{label}</span>
                    {renderHint(choice, isChosen)}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="font-sans text-sm text-ink-soft">
              {viewedStatus?.text || `${viewedMaker.name} did not list any models.`}
            </p>
          )}

          <div className="ft-meta">
            <span className="font-sans text-xs text-ink-soft">{allowanceNote}</span>
            <span className="flex items-center gap-2">
              {!showAll && !hasMore && viewedMaker.anyModel ? (
                <OtherModel key={viewedMaker.id} onChoose={pickModel} />
              ) : null}
              {hasMore ? (
                <Button tone="ghost" size="xs" onClick={() => setShowAll((open) => !open)}>
                  {showAll ? "Fewer models" : `All ${all.length} models`}
                </Button>
              ) : null}
            </span>
          </div>

          {privacyLine ? (
            <p className="ft-privacy-note" data-testid="opencode-privacy-note">
              {privacyLine}{" "}
              <a
                href={OPENCODE_PRIVACY_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="ft-privacy-link"
              >
                OpenCode privacy
              </a>
            </p>
          ) : null}
        </>
      ) : null}

      {onCurrentMaker && viewedUsable && efforts.length > 0 ? (
        <div role="group" aria-label="Thinking depth" className="ft-depth" onKeyDown={onDepthKeyDown}>
          <span className="ft-depth-label">Depth</span>
          <button
            type="button"
            className="ft-depth-btn nb-interactive"
            aria-label="Think less"
            disabled={effortIndex === 0}
            onClick={() => stepDepth(-1)}
          >
            {"\u2212"}
          </button>
          <span className="ft-depth-readout" role="status" aria-live="polite">
            <span className="ft-depth-word">
              {currentEffort ? effortWord(currentEffort) : <span className="sr-only">not set</span>}
            </span>
            <span aria-hidden className="ft-ticks">
              {efforts.map((level, idx) => (
                <i key={level} className={cn("ft-tick", effortIndex >= 0 && idx <= effortIndex && "ft-tick-lit")} />
              ))}
            </span>
          </span>
          <button
            type="button"
            className="ft-depth-btn nb-interactive"
            aria-label="Think more"
            disabled={effortIndex >= 0 && effortIndex === efforts.length - 1}
            onClick={() => stepDepth(1)}
          >
            +
          </button>
        </div>
      ) : null}
    </div>
  );
}
