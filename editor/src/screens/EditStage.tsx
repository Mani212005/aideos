/**
 * File Description: Cut lens for Aideos Studio.
 * The film is always whole and as large as the space allows, with its controls under it; "Just watch" and full screen
 * give it everything. Below it the layer-model timeline, which can be folded away; the split between them is remembered. Also owns the format switcher, the media bin that feeds drag and drop into the timeline,
 * the Your clips panel (the owner's own clips, their tags and the Gemini previews switch), and the guidance shown before a voiceover exists to lock the timeline to.
 * A selected clip opens its numbers in a panel on the right (the clip inspector), where a caption word is edited.
 * Inputs and outputs: film project, layered timeline, media assets -> multi-track video editing stage.
 * Used by: editor/src/App.tsx.
 */

import { useStudioReadOnly } from "../state/studioAccess";
import { DEFAULT_FPS } from "../../../src/dl/defaults";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, Expand, EyeOff, FileText, GripHorizontal, LayoutGrid, Maximize, MessageSquarePlus, Mic, Minimize, PanelBottomOpen, RefreshCw, Shrink, Sparkles, Subtitles } from "lucide-react";
import type { Film } from "../../../src/dl/schema";
import { filmDirection } from "../../../src/dl/productionControls";
import { buildTimeline } from "../../../src/dl/camera";
import { deliveryTimeline } from "../../../src/dl/delivery";
import type { FilmProject } from "../state/useFilmProject";
import type { LayeredTimelineApi } from "../state/useLayeredTimeline";
import { Button, EmptyState, SegmentedTabs, Toolbar, ToolbarDivider, ToolbarGroup, cn } from "../components/ui";
import { TimelineEditor } from "../components/TimelineEditor";
import { AssetBin, type MediaAsset } from "../components/AssetBin";
import { UserAssetsPanel } from "../components/UserAssetsPanel";
import { SoundtrackPanel } from "../components/SoundtrackPanel";
import { ReelPanel } from "../components/ReelPanel";
import { CinemaShotInspector } from "../components/cinema/CinemaShotInspector";
import { CinemaLookScout } from "../components/cinema/CinemaLookScout";
import { CommentPins } from "../components/comments/CommentPins";
import type { FilmComments } from "../state/useFilmComments";
import { CaptionObject } from "../components/captions/CaptionObject";
import { ClipInspector } from "../components/ClipInspector";
import { editCaptionWord, type CaptionWordEdit } from "../components/captions/captionWordEdit";
import { FORMATS, type Format } from "../formats";
import { FilmPreviewCanvas } from "../preview/FilmPreviewCanvas";
import { useWatching } from "../preview/useWatching";
import { useTimelinePane } from "../state/useTimelinePane";
import { formatTimecode } from "../utils/time";
import type { PreviewController } from "../preview/previewController";

export interface EditStageProps {
  film: Film;
  project: FilmProject;
  api: LayeredTimelineApi;
  format: Format;
  onFormatChange: (format: Format) => void;
  /** The open film's playhead, which the native preview draws. */
  preview: PreviewController;
  currentFrame: number;
  isPlaying: boolean;
  onSeekFrame: (frame: number) => void;
  onTogglePlay: () => void;
  selectedClipIds: string[];
  onSelectionChange: (ids: string[]) => void;
  onReject: (message: string) => void;
  onGoToScript: () => void;
  /** Changes when something the film file does not show changed, such as a drawing, so the picture is drawn again. */
  pictureVersion: string;
  /** Pointing at a spot for the chat: whether the next click chooses one, and the spot already chosen. */
  pointing: PointingState;
  /** The owner's comments on the film, or null where none can be kept. */
  comments: FilmComments | null;
}

/** A spot in the picture, chosen for the chat. */
interface PointingState {
  active: boolean;
  point: { x: number; y: number } | null;
  onPoint: (point: { x: number; y: number }) => void;
}

// Lets the owner choose a spot in the picture, and marks the one they chose.
function PointLayer({ active, point, onPoint }: PointingState) {
  return (
    <>
      {active ? (
        <button
          type="button"
          aria-label="Click the spot you mean"
          className="absolute inset-0 z-40 cursor-crosshair"
          onClick={(event) => {
            event.stopPropagation();
            const box = event.currentTarget.getBoundingClientRect();
            onPoint({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height });
          }}
        >
          <span className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-lg bg-matte px-3 py-1.5 font-sans text-sm text-matte-text">Click the spot you mean</span>
        </button>
      ) : null}
      {point ? <span aria-hidden data-chat-point className="pointer-events-none absolute z-30 h-10 w-10 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-matte-text outline outline-2 outline-matte" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} /> : null}
    </>
  );
}

/** Preview plus timeline: the stage where the film is actually cut. */
export function EditStage({
  film,
  project,
  api,
  format,
  onFormatChange,
  preview,
  currentFrame,
  isPlaying,
  onSeekFrame,
  onTogglePlay,
  selectedClipIds,
  onSelectionChange,
  onReject,
  onGoToScript,
  pictureVersion,
  pointing,
  comments,
}: EditStageProps) {
  const readOnly = useStudioReadOnly();
  const areaRef = useRef<HTMLDivElement>(null);
  const pane = useTimelinePane(format, areaRef);
  // The media bin takes room from the film, so it opens only when it is asked for.
  const [binOpen, setBinOpen] = useState(false);
  const [clipsOpen, setClipsOpen] = useState(false);
  const [mixOpen, setMixOpen] = useState(false);
  const [reelOpen, setReelOpen] = useState(false);
  const [hudOverlay, setHudOverlay] = useState(false);
  const [cinemaAvailable, setCinemaAvailable] = useState(false);
  const [cinemaOpen, setCinemaOpen] = useState(false);
  const [lookScoutOpen, setLookScoutOpen] = useState(false);
  const [mixSection, setMixSection] = useState<{ index: number } | null>(null);
  const [previewKey, setPreviewKey] = useState(0);
  const isCinemaProject = cinemaAvailable || filmDirection(film) === "cinema" || Boolean(film.cinema?.manifest || film.cinema?.reelManifest);

  // Probes whether this film/format has a Cinema manifest on disk so Cinema controls appear automatically.
  useEffect(() => {
    const abort = new AbortController();
    fetch(`/api/cinema/project?slug=${encodeURIComponent(film.id)}&format=${format}`, { signal: abort.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { available?: boolean } | null) => {
        if (!abort.signal.aborted) setCinemaAvailable(Boolean(data?.available));
      })
      .catch(() => {
        if (!abort.signal.aborted) setCinemaAvailable(false);
      });
    return () => abort.abort();
  }, [film.id, format]);
  // The captions are an object in the preview, not a mode: selected by clicking them or the toolbar Captions button.
  const [captionsSelected, setCaptionsSelected] = useState(false);
  const [captionDraft, setCaptionDraft] = useState<Film | null>(null);
  const [previewHost, setPreviewHost] = useState<HTMLDivElement | null>(null);
  const previewFilm = useMemo(() => captionDraft ? { ...api.renderFilm, captionPlacement: captionDraft.captionPlacement, shots: api.renderFilm.shots.map((s) => ({ ...s, captionPlacement: captionDraft.shots.find((draftShot) => draftShot.id === s.id)?.captionPlacement })) } : api.renderFilm, [captionDraft, api.renderFilm]);
  const { watching, fullScreen, setWatch, toggleFullScreen } = useWatching(previewHost);

  // A different film or format has a different caption, so nothing stays selected across the switch.
  useEffect(() => setCaptionsSelected(false), [film.id, format]);

  // The preview plays exactly what an export would produce, so hidden lanes disappear from it and
  // muted lanes go silent rather than only looking different on the timeline.
  const previewTimeline = useMemo(() => {
    try {
      return buildTimeline(api.renderFilm, api.renderFilm.voiceover?.durationSec);
    } catch {
      return null;
    }
  }, [api.renderFilm]);

  // The timeline marks this format's end card: the delivered length is the story plus the card.
  const previewDelivery = useMemo(
    () => (previewTimeline ? deliveryTimeline(api.renderFilm, format, { timeline: previewTimeline }) : null),
    [api.renderFilm, format, previewTimeline],
  );
  const endCardSpan = useMemo(
    () =>
      previewDelivery?.card
        ? { startSec: previewDelivery.card.from / previewDelivery.fps, endSec: previewDelivery.card.to / previewDelivery.fps }
        : null,
    [previewDelivery],
  );

  /** Add a media asset from the bin at the playhead on its natural lane. */
  const insertAsset = useCallback(
    (asset: MediaAsset) => {
      const kind: "video" | "audio" | "image" =
        asset.type === "audio" ? "audio" : asset.type === "image" ? "image" : "video";
      const targetLaneId =
        kind === "audio"
          ? film.layers?.find((l) => l.id === "layer-audio-music")?.id ?? "layer-audio-music"
          : undefined;
      api.importAsset(
        {
          filename: asset.filename,
          src: asset.src,
          type: kind,
          duration: asset.duration && asset.duration > 0 ? asset.duration : 5,
          width: asset.width,
          height: asset.height,
        },
        currentFrame / (film.fps || DEFAULT_FPS),
        targetLaneId,
      );
    },
    [api, currentFrame, film.fps, film.layers],
  );

  /** Edits one caption word of the film as one undo step; returns an error message, or null when it is saved. */
  const editClipCaptionWord = (index: number, edit: CaptionWordEdit): string | null => {
    const result = editCaptionWord(film, index, edit);
    if (!result.ok) return result.error;
    if (result.film !== film) project.commit(result.film, edit.text === undefined ? "Edit caption timing" : "Edit caption word");
    return null;
  };

  if (!film.voiceover?.src) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col xl:flex-row">
        <EmptyState
          icon={<Mic className="h-6 w-6" />}
          title="No voiceover yet"
          description="Cut needs the voice to set the time."
          steps={["Open Words.", "Record the voice.", "Return here."]}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button tone="primary" size="md" onClick={onGoToScript}>
                <FileText className="h-4 w-4" />
                Open Words
              </Button>
              <Button size="md" active={reelOpen} onClick={() => setReelOpen((open) => !open)}>
                <Clapperboard className="h-4 w-4" />Reel controls
              </Button>
            </div>
          }
        />
        {reelOpen ? <ReelPanel key={film.id} filmId={film.id} onClose={() => setReelOpen(false)} onPreviewStart={() => preview.pause()} /> : null}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <Toolbar seam="bottom">
        <ToolbarGroup>
          <SegmentedTabs
            size="sm"
            ariaLabel="Output format"
            value={format}
            onChange={onFormatChange}
            items={(Object.keys(FORMATS) as Format[]).map((f) => ({
              value: f,
              label: f === "long" ? "Wide" : "Reel",
              suffix: FORMATS[f].label,
              title: `${FORMATS[f].width} by ${FORMATS[f].height}`,
            }))}
          />
        </ToolbarGroup>

        <ToolbarDivider />

        <ToolbarGroup>
          {comments ? (
            <Button
              size="sm"
              tone={comments.placing ? "select" : "default"}
              active={comments.placing}
              aria-pressed={comments.placing}
              data-testid="comment-button"
              onClick={() => { setCaptionsSelected(false); comments.setPlacing(!comments.placing); }}
              title="Click a spot in the film and write what should be different there"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              Comment
            </Button>
          ) : null}
          <Button
            size="sm"
            disabled={readOnly}
            tone={captionsSelected ? "select" : "default"}
            active={captionsSelected}
            aria-pressed={captionsSelected}
            onClick={() => { preview.pause(); setCaptionsSelected(!captionsSelected); }}
            title="Drag captions to move them."
          >
            <Subtitles className="h-3.5 w-3.5" />
            Captions
          </Button>
          <Button
            size="sm"
            tone={hudOverlay ? "select" : "default"}
            active={hudOverlay}
            aria-pressed={hudOverlay}
            data-testid="toggle-hud-overlay"
            onClick={() => setHudOverlay((on) => !on)}
            title="Overlay YouTube Shorts / Reels HUD safe zones on the live preview"
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            Safe zones
          </Button>
          <Button
            size="sm"
            iconOnly
            onClick={() => setPreviewKey((k) => k + 1)}
            title="Refresh preview"
            aria-label="Refresh preview"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </ToolbarGroup>

        <div className="ml-auto flex gap-2">
          {isCinemaProject ? (
            <>
              <Button
                size="sm"
                tone={cinemaOpen ? "select" : "default"}
                active={cinemaOpen}
                data-testid="toggle-cinema-inspector"
                onClick={() => {
                  preview.pause();
                  setMixOpen(false);
                  setReelOpen(false);
                  setCinemaOpen((open) => !open);
                }}
                title="Cue-bound Cinema shot list and minute tweaks"
              >
                <Clapperboard className="h-3.5 w-3.5" />
                Cinema Shots
              </Button>
              <Button
                size="sm"
                data-testid="open-look-scout"
                onClick={() => {
                  preview.pause();
                  setLookScoutOpen(true);
                }}
                title="Compare 3 Cinema visual directions side-by-side (5s Style Scout)"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Style Scout
              </Button>
            </>
          ) : null}
          <Button size="sm" active={reelOpen} onClick={() => { preview.pause(); setMixOpen(false); setCinemaOpen(false); setReelOpen((open) => !open); }} title="Reel cut, checks and vertical preview"><Clapperboard className="h-3.5 w-3.5" />Reel cut</Button>
          <Button size="sm" disabled={readOnly} active={mixOpen} onClick={() => { preview.pause(); setReelOpen(false); setCinemaOpen(false); setMixOpen((open) => !open); setMixSection(null); }} title="Music sections, sound effects and credits">Mix</Button>
          <Button size="sm" disabled={readOnly} active={clipsOpen} onClick={() => setClipsOpen((p) => !p)} title="Your own clips and photos: scene cuts, descriptions and the Gemini previews switch" data-testid="toggle-user-clips">
            Your clips
          </Button>
          <Button size="sm" disabled={readOnly} active={binOpen} onClick={() => setBinOpen((p) => !p)} title="Show or hide the media bin">
            Media bin
          </Button>
        </div>
      </Toolbar>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {!readOnly && clipsOpen ? (
          <div className="w-72 shrink-0 overflow-hidden border-r border-line bg-paper-2">
            <UserAssetsPanel key={film.id} filmId={film.id} />
          </div>
        ) : null}
        {!readOnly && binOpen ? (
          <div className="w-56 shrink-0 overflow-y-auto border-r border-line bg-paper-2">
            <AssetBin onInsertAssetAsShot={insertAsset} />
          </div>
        ) : null}

        <div ref={areaRef} className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div
            data-preview-host
            data-film-host
            data-watching={watching}
            ref={setPreviewHost}
            className={cn("flex min-h-0 flex-1 items-center justify-center bg-paper p-4 pb-2 text-ink", watching ? "fixed inset-0 z-[80]" : "relative")}
          >
            {!api.hasVisibleVisuals ? (
              <div className="flex max-w-sm flex-col items-center gap-2 p-6 text-center">
                <EyeOff className="h-6 w-6 text-ink-soft" />
                <p className="font-sans text-sm font-semibold text-ink">
                  All visual lanes are hidden
                </p>
                <p className="font-sans text-sm leading-relaxed text-ink-soft">
                  Show a lane with its eye icon.
                </p>
              </div>
            ) : previewTimeline ? (
              <>
                <FilmPreviewCanvas
                  controller={preview}
                  film={previewFilm}
                  format={format}
                  controls
                  controlsEnd={
                    <>
                      <Button size="sm" tone="ghost" className="shrink-0" onClick={() => { setCaptionsSelected(false); if (fullScreen) toggleFullScreen(); setWatch(!watching); }} title={watching ? "Back to editing" : "Just watch"} aria-label={watching ? "Back to editing" : "Just watch"}>
                        {watching ? <Shrink className="h-4 w-4" /> : <Expand className="h-4 w-4" />}
                        <span className="hidden [@container(min-width:460px)]:inline">{watching ? "Back to editing" : "Just watch"}</span>
                      </Button>
                      <Button size="sm" tone="ghost" iconOnly className="shrink-0" onClick={() => { setCaptionsSelected(false); toggleFullScreen(); }} title={fullScreen ? "Leave full screen" : "Full screen"} aria-label={fullScreen ? "Leave full screen" : "Full screen"}>
                        {fullScreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
                      </Button>
                    </>
                  }
                  clickToPlay={!captionsSelected && !pointing.active && !comments?.placing && !comments?.draft && !comments?.opened}
                  refreshKey={`${previewKey}-${pictureVersion}`}
                  showHudOverlay={hudOverlay}
                  overlay={<><PointLayer {...pointing} />{comments && !watching && !isPlaying ? <CommentPins comments={comments} /> : null}</>}
                />
              </>
            ) : (
              <p className="p-6 text-center font-sans text-sm text-ink-soft">
                The cut did not build. Open Check.
              </p>
            )}
          </div>

          {pane.folded ? null : (
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize the timeline"
              tabIndex={0}
              onPointerDown={pane.onGrab}
              onKeyDown={pane.onKeyDown}
              className={cn("flex h-3 shrink-0 cursor-row-resize touch-none items-center justify-center border-y border-line bg-paper", pane.resizing ? "bg-select" : "hover:bg-select")}
            >
              <GripHorizontal className="h-3 w-3 text-ink" />
            </div>
          )}

          <div style={pane.folded ? undefined : { height: pane.height }} className="relative min-h-0 shrink-0" data-testid="timeline-pane">
            {!readOnly && !pointing.active && !comments?.placing && !watching && api.hasVisibleVisuals && previewTimeline ? <CaptionObject key={`${film.id}-${format}`} film={film} previewFilm={previewFilm} previewTimeline={previewTimeline} format={format} frame={currentFrame} preview={preview} host={previewHost} selected={captionsSelected} onSelectedChange={setCaptionsSelected} onDraft={setCaptionDraft} onCommit={project.commit} /> : null}
            {pane.folded ? (
              <div className="flex h-12 items-center gap-3 border-t border-line bg-paper-2 px-4 font-sans text-sm">
                <strong className="font-semibold">Timeline</strong>
                <span className="min-w-0 flex-1 truncate text-ink-soft">{film.shots.length} {film.shots.length === 1 ? "scene" : "scenes"}, {formatTimecode(project.durationSec)}</span>
                <Button size="sm" onClick={() => pane.setFolded(false)} title="Open the timeline">
                  <PanelBottomOpen className="h-3.5 w-3.5" /> Open
                </Button>
              </div>
            ) : null}
            {/* Folded, it stays on the page unseen: it owns the keys for play and for moving through the film. */}
            <div className={pane.folded ? "hidden" : "h-full overflow-hidden"}>
            <TimelineEditor
              film={film}
              api={api}
              durationSec={project.durationSec}
              endCard={endCardSpan}
              currentFrame={currentFrame}
              isPlaying={isPlaying}
              selectedClipIds={selectedClipIds}
              onSelectionChange={onSelectionChange}
              onSeekFrame={onSeekFrame}
              onTogglePlay={onTogglePlay}
              onFold={() => pane.setFolded(true)}
              onReject={onReject}
              comments={comments?.all}
              onComment={comments?.show}
              onMusicSection={(index) => { preview.pause(); setReelOpen(false); setMixSection({ index }); setMixOpen(true); }}
            />
          </div>
          </div>
        </div>
        {!readOnly && selectedClipIds.length > 0 && !mixOpen && !reelOpen && !cinemaOpen ? (
          <aside className="w-[300px] shrink-0 overflow-y-auto border-l border-line bg-paper" aria-label="Clip">
            <ClipInspector
              film={film}
              api={api}
              clipId={selectedClipIds[0]}
              fps={film.fps || DEFAULT_FPS}
              onSeekFrame={onSeekFrame}
              onClose={() => onSelectionChange([])}
              onEditCaptionWord={editClipCaptionWord}
            />
          </aside>
        ) : null}
        {cinemaOpen ? (
          <CinemaShotInspector
            film={film}
            format={format}
            currentFrame={currentFrame}
            readOnly={readOnly}
            onSeekFrame={onSeekFrame}
            onCommit={project.commit}
            onOpenLookScout={() => setLookScoutOpen(true)}
            onClose={() => setCinemaOpen(false)}
          />
        ) : null}
        {!readOnly && mixOpen ? <SoundtrackPanel key={film.id} film={film} selectedSection={mixSection} onCommit={project.commit} onClose={() => setMixOpen(false)} onPreview={() => preview.pause()} /> : null}
        {reelOpen ? <ReelPanel key={film.id} filmId={film.id} onClose={() => setReelOpen(false)} onPreviewStart={() => preview.pause()} /> : null}
      </div>
      <CinemaLookScout
        open={lookScoutOpen}
        film={film}
        format={format}
        readOnly={readOnly}
        onCommit={project.commit}
        onClose={() => setLookScoutOpen(false)}
      />
    </div>
  );
}
