/**
 * File Description: The Side Shelf panel on the Film page for Saved Versions (owner's chosen design 1). Shows real disk space taken, a prefilled Save version form, All / Named filtering, version cards with thumbnail, name, time and what changed, inline rename/remove, and plain-English busy or disk-full notices. Adapts into a bottom sheet on phones.
 * Inputs and outputs: active film, Short film, FilmVersions hook state -> side shelf panel.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Film as FilmIcon, History, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import type { Film } from "../../../../src/dl/schema";
import type { FilmVersion } from "../../../../backend/filmVersions/types";
import { needsDeleteConfirm } from "../../state/filmVersionsController";
import type { FilmVersions } from "../../state/useFilmVersions";
import { formatTimecode } from "../../utils/time";
import { Button, SegmentedTabs, Spinner, cn } from "../ui";

export interface VersionsShelfProps {
  film: Film;
  reelFilm: Film | null;
  durationSec: number;
  pictureKey: string;
  versions: FilmVersions;
  onPauseLive: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatVersionTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const hhmm = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return `Today, ${hhmm}`;
  const day = date.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${day}, ${hhmm}`;
}

/** Right-side paper shelf on desktop and bottom sheet on phones for browsing, saving, and restoring film versions. */
export function VersionsShelf({ film, reelFilm, durationSec, pictureKey, versions, onPauseLive }: VersionsShelfProps) {
  const [filter, setFilter] = useState<"all" | "named">("all");
  const [saveFormOpen, setSaveFormOpen] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!saveFormOpen) return;
    const node = inputRef.current;
    if (node) {
      node.focus();
      node.select();
    }
  }, [saveFormOpen]);

  const openSaveForm = () => {
    versions.clearError();
    setDraftName(versions.suggestedName || "Saved version");
    setSaveFormOpen(true);
  };

  const submitSave = async () => {
    const ok = await versions.saveVersion(draftName);
    if (ok) setSaveFormOpen(false);
  };

  const startRename = (v: FilmVersion) => {
    setConfirmDeleteId(null);
    setEditingId(v.id);
    setEditDraft(v.name);
  };

  const requestDelete = (v: FilmVersion) => {
    if (needsDeleteConfirm(v)) {
      setEditingId(null);
      setConfirmDeleteId(v.id);
      return;
    }
    void versions.deleteVersion(v.id);
  };

  const confirmDelete = async (id: string) => {
    const ok = await versions.deleteVersion(id);
    if (ok) setConfirmDeleteId(null);
  };

  const commitRename = async (id: string) => {
    if (!editDraft.trim()) {
      setEditingId(null);
      return;
    }
    const ok = await versions.renameVersion(id, editDraft);
    if (ok) setEditingId(null);
  };

  const shown = filter === "named" ? versions.versions.filter((v) => v.kind === "named") : versions.versions;
  const viewingId = versions.viewing?.version.id ?? null;
  const disk = versions.disk;
  const diskLabel =
    disk && versions.versions.length > 0
      ? `Space used: ${formatBytes(disk.totalRealBytes)}`
      : disk?.freeBytes !== null && disk?.freeBytes !== undefined
        ? `${formatBytes(disk.freeBytes)} free`
        : null;

  const shelf = useRef<HTMLElement>(null);
  const closeCompactShelf = () => {
    const parent = shelf.current?.parentElement;
    if (window.innerWidth < 768 || (parent && getComputedStyle(parent).flexDirection === "column")) {
      versions.setOpen(false);
    }
  };

  return (
    <>
      <div
        aria-hidden
        onClick={() => versions.setOpen(false)}
        className="fixed inset-0 z-50 bg-ink/25 md:hidden"
      />
      <aside
        ref={shelf}
        data-testid="versions-shelf"
        aria-label="Saved versions"
        className="flex w-[340px] shrink-0 flex-col border-l border-line bg-paper-2 text-ink @max-[740px]/film:w-full @max-[740px]/film:border-t @max-[740px]/film:border-l-0 md:@max-[740px]/film:h-[46%] md:@max-[740px]/film:overflow-y-auto max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-[55] max-md:h-[66dvh] max-md:max-h-[540px] max-md:w-full max-md:rounded-t-2xl max-md:border-l-0 max-md:border-t max-md:shadow-float"
      >
      <div className="flex shrink-0 flex-col gap-2.5 border-b border-line px-3.5 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="font-title text-sm font-semibold tracking-tight text-ink">Saved versions</h2>
            {diskLabel ? (
              <p data-testid="versions-disk-usage" className="truncate font-sans text-xs text-ink-soft tabular-nums">
                {diskLabel}
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            {versions.versions.length > 0 ? (
              <SegmentedTabs
                ariaLabel="Filter saved versions"
                value={filter}
                onChange={setFilter}
                items={[
                  { value: "all", label: "All" },
                  { value: "named", label: "Named" },
                ]}
              />
            ) : null}
            <Button
              size="sm"
              tone="ghost"
              iconOnly
              aria-label="Close saved versions"
              onClick={() => versions.setOpen(false)}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {saveFormOpen ? (
          <div data-testid="versions-save-form" className="flex flex-col gap-2 rounded-lg border border-line bg-paper p-2.5">
            <input
              ref={inputRef}
              data-testid="versions-name-input"
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitSave();
                if (e.key === "Escape") setSaveFormOpen(false);
              }}
              placeholder="Name this version"
              aria-label="Version name"
              className="h-9 w-full rounded-lg border border-line bg-paper-2 px-2.5 font-sans text-sm text-ink placeholder:text-ink-soft/70"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="font-sans text-xs text-ink-soft">
                {reelFilm ? "Keeps Full film & Short" : "Keeps Full film"}
              </span>
              <div className="flex items-center gap-1.5">
                <Button size="sm" tone="ghost" disabled={versions.saving} onClick={() => setSaveFormOpen(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  tone="primary"
                  data-testid="versions-confirm-save"
                  disabled={versions.saving}
                  onClick={() => void submitSave()}
                >
                  {versions.saving ? <Spinner /> : <Save className="h-3.5 w-3.5" />}
                  {versions.saving ? "Saving" : "Save"}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <Button
            size="md"
            tone="primary"
            block
            data-testid="versions-open-save"
            disabled={!versions.canSave || versions.saving}
            title={!versions.canSave && versions.busyReason ? versions.busyReason : "Save the film as it is now"}
            onClick={openSaveForm}
          >
            <Plus className="h-4 w-4" />
            Save version now
          </Button>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2.5">
        {versions.error ? (
          <div
            role="alert"
            data-testid="versions-error-alert"
            className="flex items-start gap-2 rounded-lg border border-danger/35 bg-danger/10 p-2.5 font-sans text-xs leading-snug text-danger-text"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1">{versions.error}</div>
            <button
              type="button"
              aria-label="Dismiss alert"
              onClick={versions.clearError}
              className="shrink-0 rounded p-0.5 hover:bg-danger/10"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}

        {versions.busyReason && !versions.error ? (
          <div
            data-testid="versions-busy-note"
            className="flex items-start gap-2 rounded-lg border border-warn/40 bg-warn/10 p-2.5 font-sans text-xs leading-snug text-warn"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{versions.busyReason}</span>
          </div>
        ) : null}

        {versions.versions.length === 0 ? (
          <div
            data-testid="versions-empty-state"
            className="flex flex-1 flex-col items-center justify-center gap-2.5 px-4 py-8 text-center"
          >
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sunken text-ink-soft">
              <History className="h-5 w-5" />
            </div>
            <p className="font-title text-sm font-semibold text-ink">No saved versions yet</p>
            <p className="max-w-[240px] font-sans text-xs leading-relaxed text-ink-soft">
              Save one by name anytime. The Studio also saves one before a new voice or a big rebuild.
            </p>
          </div>
        ) : (
          <>
            {/* Live current film row */}
            <button
              type="button"
              data-testid="versions-now-card"
              onClick={() => versions.stopLooking()}
              className={cn(
                "flex w-full items-start gap-2.5 rounded-xl border p-2 text-left transition-colors",
                viewingId === null
                  ? "border-select bg-select-tint"
                  : "border-line bg-paper hover:bg-paper-2",
              )}
            >
              <div className="relative flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-matte text-matte-text">
                <img
                  key={pictureKey}
                  src={`/api/preview/picture?film=${encodeURIComponent(film.id)}&v=${encodeURIComponent(pictureKey)}`}
                  alt=""
                  className="h-full w-full object-cover"
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                />
                {reelFilm ? (
                  <span className="absolute bottom-0.5 right-0.5 rounded bg-matte/80 px-1 py-px font-sans text-[9px] font-semibold text-matte-text">
                    +Short
                  </span>
                ) : null}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-sans text-xs font-semibold text-ink">Current film</div>
                <div className="mt-0.5 flex items-center gap-1.5 font-sans text-[11px] text-ink-soft tabular-nums">
                  <span className="rounded-full bg-success/15 px-1.5 py-px font-semibold text-success">Now</span>
                  <span>{formatTimecode(durationSec)}</span>
                </div>
                <div className="mt-0.5 truncate font-sans text-[11px] text-ink-soft">
                  {film.shots.length} {film.shots.length === 1 ? "scene" : "scenes"}
                  {reelFilm ? " - Full & Short" : ""}
                </div>
              </div>
            </button>

            {shown.map((v) => {
              const isSelected = viewingId === v.id;
              const isEditing = editingId === v.id;
              const isConfirmingDelete = confirmDeleteId === v.id;
              return (
                <div
                  key={v.id}
                  data-testid={`version-card-${v.id}`}
                  className={cn(
                    "flex flex-col gap-2 rounded-xl border p-2 transition-colors",
                    isSelected
                      ? "border-select bg-select-tint"
                      : "border-line bg-paper hover:bg-paper-2",
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    <button
                      type="button"
                      data-testid={`version-select-${v.id}`}
                      onClick={() => {
                        onPauseLive();
                        void versions.lookAt(v.id);
                        closeCompactShelf();
                      }}
                      className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                    >
                      <div className="relative flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-matte text-matte-text">
                        <FilmIcon className="h-4 w-4 opacity-40" />
                        <img
                          src={`/api/films/${encodeURIComponent(film.id)}/versions/${encodeURIComponent(v.id)}/thumb`}
                          alt=""
                          className="absolute inset-0 h-full w-full object-cover"
                          onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                        />
                        {v.hasShort ? (
                          <span className="absolute bottom-0.5 right-0.5 rounded bg-matte/80 px-1 py-px font-sans text-[9px] font-semibold text-matte-text">
                            +Short
                          </span>
                        ) : null}
                      </div>

                      <div className="min-w-0 flex-1">
                        {!isEditing ? (
                          <div className="truncate font-sans text-xs font-semibold text-ink" title={v.name}>
                            {v.name}
                          </div>
                        ) : null}
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-sans text-[11px] text-ink-soft">
                          <span
                            className={cn(
                              "rounded-full px-1.5 py-px font-semibold",
                              v.kind === "named" ? "bg-select-tint text-select-text" : "bg-sunken text-ink-soft",
                            )}
                          >
                            {v.kind === "named" ? "Named" : "Auto"}
                          </span>
                          <span>{formatVersionTime(v.createdAt)}</span>
                          {isSelected ? (
                            <span className="font-semibold text-select-text">Looking</span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 line-clamp-2 font-sans text-[11px] leading-snug text-ink-soft">
                          {v.changeSummary}
                        </div>
                      </div>
                    </button>

                    {!isEditing && !isConfirmingDelete ? (
                      <div className="flex shrink-0 flex-col gap-0.5">
                        <button
                          type="button"
                          aria-label={`Rename ${v.name}`}
                          title="Rename version"
                          onClick={() => startRename(v)}
                          className="flex h-6 w-6 items-center justify-center rounded text-ink-soft hover:bg-sunken hover:text-ink"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${v.name}`}
                          title="Remove saved version"
                          onClick={() => requestDelete(v)}
                          className="flex h-6 w-6 items-center justify-center rounded text-ink-soft hover:bg-danger/10 hover:text-danger-text"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {isEditing ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void commitRename(v.id);
                          if (e.key === "Escape") setEditingId(null);
                        }}
                        aria-label="New version name"
                        className="h-8 min-w-0 flex-1 rounded-md border border-line bg-paper-2 px-2 font-sans text-xs text-ink"
                      />
                      <Button size="xs" tone="primary" onClick={() => void commitRename(v.id)}>
                        <Check className="h-3 w-3" />
                      </Button>
                      <Button size="xs" tone="ghost" onClick={() => setEditingId(null)}>
                        <X className="h-3 w-3" />
                      </Button>
                    </div>
                  ) : null}

                  {isConfirmingDelete ? (
                    <div
                      data-testid={`version-delete-confirm-${v.id}`}
                      className="flex items-center justify-between gap-2 border-t border-danger/25 pt-2"
                    >
                      <span className="font-sans text-xs text-ink">Remove this named version?</span>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button size="xs" tone="ghost" onClick={() => setConfirmDeleteId(null)}>
                          Cancel
                        </Button>
                        <Button size="xs" tone="danger" onClick={() => void confirmDelete(v.id)}>
                          Remove
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </>
        )}
      </div>
    </aside>
    </>
  );
}
