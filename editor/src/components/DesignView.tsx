/**
 * File Description: The body of the Look lens: the film's look plan (stage, cast, approval) and the scenes, each with a still of how it really looks (its artwork where no still can be drawn). The cast shows the film's own artwork. A film still on the template design gets one action instead: send it to the connected agent. The playing scene and the accent and background choices are passed in as slots, so this file holds no edit controls of its own.
 * Inputs and outputs: active film, the design overview from the server, the chosen shot -> look plan panel, scene list with pictures and the slot panels.
 * Used by: editor/src/screens/LookStage.tsx.
 */

import { useStudioReadOnly } from "../state/studioAccess";
import { useState, type ReactNode } from "react";
import { Bot, Check, FileText } from "lucide-react";
import type { Film } from "../../../src/dl/schema";
import { Badge, Button, EmptyState, Note, Panel, PanelBody, PanelHeader, Skeleton, SkeletonRows, cn } from "./ui";
import { postDesignAction, useDesignOverview } from "../state/useDesignOverview";
import { formatTimecode } from "../utils/time";
import { FilmPicture } from "./FilmPicture";
import { sceneNumber } from "../utils/sceneName";
import { stripSpokenMarkup } from "../../../src/dl/spokenMarkup";

// A small picture of one piece of the film's artwork.
function Thumb({ src, label, className }: { src: string; label: string; className?: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const frame = cn("aspect-[3/2] rounded-md border border-line bg-paper-3 text-xs text-ink", className);
  if (!src || failedSrc === src) {
    const description = `${label} artwork unavailable`;
    return (
      <span role="img" aria-label={description} title={description} className={cn(frame, "flex items-center justify-center px-1")}>
        <span className="truncate">{label}</span>
      </span>
    );
  }
  return (
    <img
      src={`/${src}`}
      alt={label}
      title={label}
      loading="lazy"
      onError={() => setFailedSrc(src)}
      className={cn(frame, "object-contain")}
    />
  );
}

export interface DesignViewProps {
  film: Film;
  onSelectShot: (id: string) => void;
  /** The scene that plays in the Look lens, marked in the list. */
  selectedShotId?: string;
  /** Shown at the top of the left column (the Look lens puts the playing scene here). */
  topPanel?: ReactNode;
  /** Shown under the look plan in the left column (the Look lens puts the accent and background here). */
  choicesPanel?: ReactNode;
  /** Changes when the saved film or its artwork does. */
  pictureVersion: string;
}

/** The look plan of the film and its shots with their pictures. */
export function DesignView({ film, onSelectShot, selectedShotId, topPanel, choicesPanel, pictureVersion }: DesignViewProps) {
  const readOnly = useStudioReadOnly();
  // What is said and shown comes from the film being edited, so a swap shows at once; the
  // overview adds what only the server knows (artwork, motion, look plan, build status).
  const { overview, error, refresh } = useDesignOverview(film.id, film.design?.source ?? null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [approvalError, setApprovalError] = useState<{ filmId: string; message: string } | null>(null);
  const [localApproval, setLocalApproval] = useState<{ filmId: string; approvedBy: string } | null>(null);

  if (error) {
    return (
      <Note tone="danger" className="m-4" role="alert">
        Look did not load. {error} <Button onClick={refresh}>Retry</Button>
      </Note>
    );
  }
  if (!overview) {
    return (
      <div className="grid min-h-0 gap-3 overflow-hidden p-workspace lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <Panel className="gap-4 p-panel">
          <Skeleton label="Loading look..." className="aspect-video h-auto" />
          <SkeletonRows />
        </Panel>
        <Panel className="p-panel"><SkeletonRows rows={7} /></Panel>
      </div>
    );
  }

  const design = film.design ?? overview.design;
  const serverShots = new Map(overview.shots.map((s) => [s.id, s]));
  const artwork = new Map(overview.artwork.map((a) => [a.id, a.src]));
  let cursor = 0;
  const shots = film.shots.map((shot) => {
    const startSec = cursor;
    cursor += shot.dur;
    const known = serverShots.get(shot.id);
    const planned = overview.look?.plan.shots.find((p) => p.id === shot.id);
    // The pictures of a shot are the artwork its motion moves, each once.
    const pictures = [...new Set((known?.motion ?? []).map((m) => m.asset))].filter((id) => artwork.has(id));
    return {
      id: shot.id,
      startSec,
      endSec: cursor,
      says: stripSpokenMarkup(shot.scriptText ?? ""),
      pictures,
      treatment: planned?.treatment,
      needsFootage: Boolean(shot.needsFootage),
    };
  });
  const currentApproval =
    (localApproval?.filmId === film.id ? localApproval.approvedBy : null) ?? overview.look?.plan.approval?.captain ?? null;
  const bespoke = design && design.source !== "templates" && overview.artwork.length > 0;

  // Sends a template film to the connected agent for a design of its own.
  const designWithAgent = async () => {
    setSending(true);
    try {
      const out = await postDesignAction<{ channels: string[] }>(film.id, { film });
      setSent(out.channels.some((channel) => channel === "agent_run" || channel === "firstmate_inbox")
        ? "The design is being made. The film changes here when it is ready."
        : "Not sent. Nobody is connected who could design it. Connect a subscription, then ask again.");
    } catch (err) {
      setSent(`Not sent. ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(false);
    }
  };

  // Persists the captain's approval in the package look plan.
  const approveLook = async () => {
    setApproving(true);
    setApprovalError(null);
    try {
      const out = await postDesignAction<{ approval: string }>(`${film.id}/approve-look`, {});
      setLocalApproval({ filmId: film.id, approvedBy: out.approval });
    } catch (err) {
      setApprovalError({ filmId: film.id, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setApproving(false);
    }
  };

  return (
    <div className="grid h-full min-h-0 auto-rows-max grid-cols-1 gap-3 overflow-y-auto p-workspace lg:auto-rows-auto lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)] lg:overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-col gap-3 lg:overflow-y-auto [&>*]:shrink-0">
        {topPanel}
        <Panel>
          <PanelHeader title="Look" icon={<FileText className="h-3.5 w-3.5" />}>
            {overview.lookError ? (
              <Badge tone="danger">Invalid plan</Badge>
            ) : (
              <Badge tone={overview.look ? "success" : "quiet"}>{overview.look ? "Ready" : "No plan"}</Badge>
            )}
          </PanelHeader>
          <PanelBody scroll={false} className="flex flex-col gap-3">
            {overview.lookError ? (
              <Note tone="danger">look.json is not valid. {overview.lookError}</Note>
            ) : overview.look ? (
              <>
                <div>
                  <h3 className="mb-1 font-mono text-xs font-semibold text-ink-soft">Stage</h3>
                  <p className="break-words font-sans text-xs leading-snug text-ink">{overview.look.plan.film.stage}</p>
                </div>
                <div>
                  <h3 className="mb-1.5 font-mono text-xs font-semibold text-ink-soft">Cast</h3>
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
                    {overview.look.plan.film.cast.map((member) => {
                      const src = artwork.get(member.id);
                      return (
                        <li key={member.id} className="flex min-w-0 items-center gap-2 rounded-lg border border-line bg-paper-3 p-1.5">
                          {src ? <Thumb src={src} label={member.id} className="w-12 shrink-0" /> : null}
                          <div className="min-w-0">
                            <p className="truncate font-sans text-xs font-semibold text-ink">{member.id}</p>
                            <p className="line-clamp-2 break-words font-sans text-xs leading-snug text-ink-soft" title={member.what}>
                              {member.what}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {currentApproval ? (
                    <Badge tone="success" title={`Approved by ${currentApproval}`}>
                      <Check className="mr-1 inline h-3 w-3" />
                      Approved
                    </Badge>
                  ) : (
                    <Button tone="primary" size="xs" onClick={() => void approveLook()} disabled={readOnly || approving}>
                      <Check className="h-3 w-3" />
                      {approving ? "Approving..." : "Approve"}
                    </Button>
                  )}
                  {approvalError?.filmId === film.id ? <Note tone="danger">Not approved. {approvalError.message}</Note> : null}
                </div>
              </>
            ) : (
              <EmptyState title="No look plan." className="min-h-12 rounded-lg p-3" />
            )}
            {!bespoke ? (
              <div className="flex flex-col gap-2">
                <Button tone="primary" size="sm" onClick={designWithAgent} disabled={readOnly || sending}>
                  <Bot className="h-3.5 w-3.5" />
                  {sending ? "Sending..." : "Design with agent"}
                </Button>
                {sent ? <Note tone={sent.startsWith("Not sent") ? "danger" : "success"}>{sent}</Note> : null}
              </div>
            ) : null}
            {overview.status?.state === "failed" ? (
              <Note tone="warn">Build failed ({overview.status.source}). {overview.status.errors[0] ?? overview.status.findings[0]?.message}</Note>
            ) : null}
          </PanelBody>
        </Panel>
        {choicesPanel}
      </div>

      <Panel className="min-h-[320px] lg:min-h-0">
        <PanelHeader title="Scenes">
          <Badge tone="quiet">{shots.length}</Badge>
        </PanelHeader>
        <PanelBody bare>
          {shots.length === 0 ? (
            <EmptyState title="No scenes." />
          ) : (
            <ol className="divide-y divide-line">
              {shots.map((shot) => (
                <li key={shot.id}>
                  <button
                    type="button"
                    onClick={() => onSelectShot(shot.id)}
                    aria-current={shot.id === selectedShotId ? "true" : undefined}
                    className={cn(
                      "grid w-full grid-cols-[max-content_minmax(0,1fr)] gap-3 px-panel py-3 text-left hover:bg-sunken",
                      shot.id === selectedShotId && "bg-select-tint",
                    )}
                  >
                    <div className="min-w-24 font-mono text-xs leading-tight text-ink-soft">
                      <div className="max-w-24 break-words font-semibold text-ink">{sceneNumber(film, shot.id)}</div>
                      <div className="whitespace-nowrap tabular-nums">
                        {formatTimecode(shot.startSec)}-{formatTimecode(shot.endSec)}
                      </div>
                      {shot.treatment && shot.treatment !== "scene" ? <Badge tone={shot.treatment === "device" ? "warn" : "info"}>{shot.treatment}</Badge> : null}
                      {shot.needsFootage ? <Badge tone="warn">Footage</Badge> : null}
                    </div>
                    <div className="flex min-w-0 flex-col gap-2">
                      <p className="font-sans text-xs leading-snug text-ink">{shot.says || "(no words)"}</p>
                      <FilmPicture
                        filmId={film.id}
                        version={pictureVersion}
                        scene={shot.id}
                        alt={sceneNumber(film, shot.id)}
                        className="aspect-video w-40 rounded-md border border-line"
                        fallback={
                          shot.pictures.length ? (
                            <div className="flex flex-wrap gap-1">
                              {shot.pictures.map((id) => (
                                <Thumb key={id} src={artwork.get(id) ?? ""} label={id} className="w-20" />
                              ))}
                            </div>
                          ) : null
                        }
                      />
                    </div>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </PanelBody>
      </Panel>
    </div>
  );
}
