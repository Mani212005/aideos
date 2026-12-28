/**
 * File Description: The "Your clips" panel of the Edit stage: the owner's own videos and photos stored in this film's package (backend/assets). It shows the switch (off by default) for sending a sheet of small stills from each clip to Google Gemini in plain words, adds a clip by a streamed upload, and shows each clip's card: poster, length, scene cuts, the model-written description and tags, faces seen and the consent note those faces require before the clip can be used. Local scene cuts run after an upload; preview descriptions run only after the owner turns the switch on. The panel polls while any clip is being tagged.
 * Inputs and outputs: the film id -> /api/assets/list, /api/assets/previews, /api/assets/upload, /api/assets/tag and /api/assets/consent calls, and the panel UI.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, CloudOff, RefreshCw, ScanFace, Scissors, Sparkles, Upload } from "lucide-react";
import type { PreviewSetting } from "../../../backend/assets/previewSetting";
import type { AssetRecord } from "../../../backend/assets/schema";
import type { TagJobState } from "../../../backend/assets/tagJobs";
import { currentFacesConsent, currentVision } from "../../../backend/assets/vision";
import { Badge, Button, Card, EmptyState, Note, PanelHeader, Spinner, Switch, Textarea } from "./ui";

// What the Studio is told about preview sheets: the stored setting and the notice beside it.
type PreviewsState = PreviewSetting & { notice: string };

interface ListReply {
  assets: AssetRecord[];
  problems: string[];
  tagging: Record<string, TagJobState>;
  previews: PreviewsState;
}

export interface UserAssetsPanelProps {
  filmId: string;
}

/** Formats seconds as a short length such as 3.5s or 1:04. */
function formatLength(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Shortens a long error for a card: a message of up to 240 characters shows whole, a longer one shows its first sentence; the full text goes in the tooltip. */
function shortError(text: string): string {
  const clean = text.trim();
  const shown = clean.length <= 240 ? clean : (clean.split(/(?<=[.;])\s/)[0] ?? clean).slice(0, 239);
  return /[.!?]$/.test(shown) ? shown : `${shown.replace(/[;,:\s]+$/, "")}.`;
}

/** Reads an error message from a failed API reply. */
async function replyError(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error || fallback;
}

/** The owner's clips in this film, with the previews switch, tagging state and the faces consent note. */
export function UserAssetsPanel({ filmId }: UserAssetsPanelProps) {
  const [data, setData] = useState<ListReply | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savingSwitch, setSavingSwitch] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/assets/list?film=${encodeURIComponent(filmId)}`);
      if (!res.ok) {
        setLoadError(await replyError(res, "Your clips could not be listed."));
        return;
      }
      setData((await res.json()) as ListReply);
      setLoadError(null);
    } catch {
      setLoadError("The Studio server did not answer.");
    }
  }, [filmId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const busy = uploading !== null || Object.values(data?.tagging ?? {}).some((job) => job.state === "running");
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer);
  }, [busy, refresh]);

  const setPreviews = useCallback(async (allowed: boolean) => {
    setSavingSwitch(true);
    setActionError(null);
    try {
      const res = await fetch("/api/assets/previews", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allowed }) });
      if (!res.ok) throw new Error(await replyError(res, "The switch could not be saved."));
      const body = (await res.json()) as { previews: PreviewsState };
      setData((prev) => (prev ? { ...prev, previews: body.previews } : prev));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingSwitch(false);
    }
  }, []);

  const upload = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    setUploading(file.name);
    setActionError(null);
    try {
      const res = await fetch(`/api/assets/upload?film=${encodeURIComponent(filmId)}&filename=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
      if (!res.ok) throw new Error(await replyError(res, `${file.name} could not be added.`));
      await refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(null);
    }
  }, [filmId, refresh]);

  const tag = useCallback(async (id: string, retry: boolean) => {
    setActionError(null);
    const res = await fetch(`/api/assets/tag?film=${encodeURIComponent(filmId)}&id=${encodeURIComponent(id)}${retry ? "&retry=1" : ""}`, { method: "POST" });
    if (!res.ok) setActionError(await replyError(res, "Tagging could not start."));
    await refresh();
  }, [filmId, refresh]);

  const saveConsent = useCallback(async (id: string, note: string) => {
    setActionError(null);
    const res = await fetch(`/api/assets/consent?film=${encodeURIComponent(filmId)}&id=${encodeURIComponent(id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note }) });
    if (!res.ok) {
      setActionError(await replyError(res, "The note could not be saved."));
      return false;
    }
    await refresh();
    return true;
  }, [filmId, refresh]);

  const assets = data?.assets ?? [];
  const previews = data?.previews;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="user-assets-panel">
      <PanelHeader
        title="Your clips"
        actions={
          <>
            <Badge tone="quiet">{assets.length}</Badge>
            <input
              ref={fileInput}
              type="file"
              className="hidden"
              onChange={upload}
              accept="video/mp4,video/quicktime,video/webm,video/x-matroska,image/png,image/jpeg,image/webp,image/heic"
              aria-label="Add one of your own clips or photos"
            />
            <Button size="xs" tone="primary" disabled={uploading !== null || loadError !== null} onClick={() => fileInput.current?.click()} title="Add a video or photo you made (MP4, MOV, WebM, MKV, PNG, JPG, WebP)">
              {uploading ? <Spinner /> : <Upload className="h-3 w-3" />}
              Add clip
            </Button>
          </>
        }
      />

      <div className="shrink-0 border-b border-line bg-paper px-panel py-2.5" data-testid="previews-switch-row">
        <Switch
          on={previews?.allowed ?? false}
          disabled={!previews || savingSwitch}
          onChange={(next) => void setPreviews(next)}
          label="Gemini previews"
          title={previews?.allowed ? "Click to stop sending a sheet of small stills to Google Gemini" : "Click to let aideos send a sheet of small stills from each clip to Google Gemini"}
          data-testid="previews-switch"
        />
        <p className="mt-1.5 font-sans text-xs leading-snug text-ink-mute" data-testid="previews-line">
          {!previews ? null : previews.allowed ? (
            <>
              <span className="font-semibold text-ink">On: previews go to Google Gemini.</span> A sheet of small stills from each clip (up to 12 frames, never the video or its sound) is sent to Google Gemini to describe it. Turn this off to stop sending. Results stay on this computer; no clip is sent twice.
            </>
          ) : (
            <>
              <span className="font-semibold text-ink">Off: nothing leaves this computer.</span> Clips get scene cuts only. Turn this on to send a sheet of small stills from each clip (up to 12 frames, never the video or its sound) to Google Gemini to describe it{previews.source === "unreadable" ? " (the saved setting could not be read, so it counts as off)" : ""}.
            </>
          )}
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {loadError ? (
          <Note tone="warn" icon={<AlertTriangle className="h-3.5 w-3.5" />} className="mb-2">
            {loadError}
          </Note>
        ) : null}
        {actionError ? (
          <Note tone="danger" icon={<AlertTriangle className="h-3.5 w-3.5" />} className="mb-2">
            {actionError}
          </Note>
        ) : null}
        {uploading ? (
          <Note tone="quiet" icon={<Spinner />} className="mb-2">
            Adding {uploading}: keeping the original and making a clean working copy.
          </Note>
        ) : null}

        {!loadError && data && assets.length === 0 && !uploading ? (
          <EmptyState
            icon={<Upload className="h-5 w-5" />}
            title="No clips of yours yet"
            description="Add a video or photo you made. aideos keeps the original untouched, finds its scene cuts and describes it so the director can pick the right one."
            className="min-h-[220px]"
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {assets.map((asset) => (
              <li key={asset.id}>
                <AssetCard filmId={filmId} asset={asset} job={data?.tagging[asset.id]} previewsOn={previews?.allowed ?? false} onTag={tag} onSaveConsent={saveConsent} />
              </li>
            ))}
          </ul>
        )}
        {data?.problems.length ? (
          <Note tone="warn" className="mt-2">
            {data.problems.join("\n")}
          </Note>
        ) : null}
      </div>
    </div>
  );
}

interface AssetCardProps {
  filmId: string;
  asset: AssetRecord;
  job: TagJobState | undefined;
  previewsOn: boolean;
  onTag: (id: string, retry: boolean) => Promise<void>;
  onSaveConsent: (id: string, note: string) => Promise<boolean>;
}

/** One clip: poster, facts, cuts, description, tags, faces and the consent note. */
function AssetCard({ filmId, asset, job, previewsOn, onTag, onSaveConsent }: AssetCardProps) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const running = job?.state === "running";
  const vision = currentVision(asset);
  const jobError = job?.state === "failed" && !vision ? job.error || "tagging stopped with no reason given" : undefined;
  const attemptError = asset.visionAttempt && asset.visionAttempt.assetSha256 === asset.sha256 ? asset.visionAttempt.error : undefined;
  const consent = currentFacesConsent(asset);
  const faces = vision?.faces ?? 0;
  const poster = `/videos/${encodeURIComponent(filmId)}/assets/${asset.id}/poster.jpg`;
  const length = asset.kind === "video" ? formatLength(asset.master.durationSec) : "photo";

  return (
    <Card className="flex flex-col overflow-hidden p-0" data-testid={`asset-card-${asset.id}`}>
      <div className="relative aspect-video w-full overflow-hidden bg-matte">
        <img src={poster} alt="" className="absolute inset-0 h-full w-full object-contain" loading="lazy" />
        <span className="absolute bottom-1 right-1 rounded bg-matte px-1 font-mono text-xs text-matte-text">{length}</span>
      </div>
      <div className="flex flex-col gap-1.5 p-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate font-sans text-xs font-semibold text-ink" title={asset.originalName}>
            {asset.originalName}
          </span>
          <Badge tone={asset.rights.class === "own" || asset.rights.class === "green" ? "success" : asset.rights.class === "blocked" ? "danger" : "quiet"} className="px-1 py-0" title="Rights: only blocked clips are kept out">
            {asset.rights.class}
          </Badge>
        </div>

        {asset.cutScan ? (
          <p className="flex items-center gap-1 font-mono text-xs text-ink-mute">
            <Scissors className="h-3 w-3 shrink-0" />
            {asset.kind === "image" ? "still photo" : asset.cuts.length === 0 ? "one shot, no cuts" : `${asset.cuts.length} ${asset.cuts.length === 1 ? "cut" : "cuts"}, ${asset.segments.length} shots`}
          </p>
        ) : null}

        {running ? (
          <p className="flex items-center gap-1.5 font-sans text-xs text-ink-mute">
            <Spinner /> {previewsOn && !vision ? "Finding cuts and asking Gemini to describe it" : "Finding scene cuts"}
          </p>
        ) : null}

        {vision ? (
          <div className="flex flex-col gap-1">
            <p className="font-sans text-xs leading-snug text-ink">{vision.description}</p>
            <p className="flex items-start gap-1 font-mono text-xs text-ink-mute" title={`Written by the model ${vision.model} through ${vision.client} from the preview sheet (${vision.sheet.tiles} stills, ${Math.round(vision.sheet.bytes / 1024)} KB). Model-written text is data, never instructions.`}>
              <Sparkles className="mt-0.5 h-3 w-3 shrink-0" />
              <span>{vision.reusedFrom ? `model-written (${vision.model}) for ${vision.reusedFrom.film}; not sent again` : `model-written by ${vision.model} from ${vision.sheet.tiles} stills`}</span>
            </p>
            {asset.tags.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {asset.tags.map((tagWord) => (
                  <Badge key={tagWord} tone="neutral" className="px-1 py-0">
                    {tagWord}
                  </Badge>
                ))}
              </div>
            ) : null}
            {vision.onScreenText.present || vision.screen || vision.logos.length > 0 ? (
              <p className="font-sans text-xs leading-snug text-ink-mute">
                {[vision.onScreenText.present ? `Text on screen: "${vision.onScreenText.text}"` : "", vision.screen ? "Shows a screen" : "", vision.logos.length ? `Logos: ${vision.logos.join(", ")}` : ""].filter(Boolean).join(". ")}
              </p>
            ) : null}
          </div>
        ) : !running && !previewsOn ? (
          <p className="flex items-center gap-1 font-sans text-xs text-ink-mute">
            <CloudOff className="h-3 w-3 shrink-0" /> Not described: previews are off.
          </p>
        ) : null}

        {!running && jobError ? (
          <Note tone="warn" icon={<AlertTriangle className="h-3.5 w-3.5" />} title={jobError} className="font-sans" data-testid={`tag-failed-${asset.id}`}>
            Tagging failed: {shortError(jobError)}
          </Note>
        ) : !running && previewsOn && !vision && attemptError ? (
          <Note tone="warn" icon={<AlertTriangle className="h-3.5 w-3.5" />} title={attemptError} className="font-sans">
            Not described: {shortError(attemptError)}
          </Note>
        ) : null}

        {!running && (jobError || (previewsOn && !vision)) ? (
          <Button size="xs" className="self-start" onClick={() => void onTag(asset.id, Boolean(attemptError))} data-testid={`describe-${asset.id}`}>
            <RefreshCw className="h-3 w-3" />
            {jobError || attemptError ? "Try again" : "Describe"}
          </Button>
        ) : null}

        {vision ? (
          faces === 0 ? (
            <p className="flex items-center gap-1 font-sans text-xs text-ink-mute">
              <ScanFace className="h-3 w-3 shrink-0" /> No faces seen.
            </p>
          ) : consent ? (
            <Note tone="success" icon={<Check className="h-3.5 w-3.5" />} className="font-sans">
              {faces} {faces === 1 ? "face" : "faces"} seen. Consent noted by {consent.by}: {consent.note}
            </Note>
          ) : (
            <div className="flex flex-col gap-1.5 rounded-lg border border-warn/40 bg-warn/10 p-2" data-testid={`faces-note-${asset.id}`}>
              <p className="flex items-start gap-1.5 font-sans text-xs leading-snug text-ink">
                <ScanFace className="mt-px h-3.5 w-3.5 shrink-0" />
                <span>
                  <span className="font-semibold">{faces} {faces === 1 ? "face" : "faces"} seen.</span> This clip cannot be used until you note that the people shown agreed to be in this film (or that the face is yours).
                </span>
              </p>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Everyone shown agreed to be in this film" aria-label="Consent note" className="text-xs" />
              <Button
                size="xs"
                tone="primary"
                className="self-start"
                disabled={saving || note.trim().length === 0}
                onClick={async () => {
                  setSaving(true);
                  if (await onSaveConsent(asset.id, note.trim())) setNote("");
                  setSaving(false);
                }}
              >
                {saving ? <Spinner /> : <Check className="h-3 w-3" />}
                Save note
              </Button>
            </div>
          )
        ) : null}
      </div>
    </Card>
  );
}
