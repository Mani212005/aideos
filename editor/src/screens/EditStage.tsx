/**
 * File Description: The page of the film itself. The film is always whole and as large as the space allows, with its controls under it; "Just watch" and full screen give it everything. A click on the picture is a comment, a click on the captions selects them. Below it the calm timeline to mark parts and comment on them, or, behind "Edit by hand", the layer timeline with the inspector of a selected clip. What belongs to a row of the timeline (own photos and clips, the Short, the music, the look) opens from the name of that row.
 * Inputs and outputs: film project, layered timeline, comments, media assets -> the film, its timeline and the panels beside it.
 * Used by: editor/src/App.tsx.
 */

import { filmHasTiming } from "../../../src/dl/productionControls";
import { useStudioReadOnly } from "../state/studioAccess";
import { DEFAULT_FPS } from "../../../src/dl/defaults";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, Expand, EyeOff, FileText, GripHorizontal, Maximize, Mic, Minimize, PanelBottomOpen, Shrink, Subtitles, X } from "lucide-react";
import type { Film } from "../../../src/dl/schema";
import { buildTimeline } from "../../../src/dl/camera";
import { whyNotShown } from "../../../src/dl/whyNotShown";
import { deliveryTimeline } from "../../../src/dl/delivery";
import type { FilmProject } from "../state/useFilmProject";
import { useIsCinemaFilm } from "../state/useIsCinemaFilm";
import type { LayeredTimelineApi } from "../state/useLayeredTimeline";
import { Button, cn } from "../components/ui";
import { TimelineEditor, clipLabel } from "../components/TimelineEditor";
import { CalmTimeline, type CalmTimelineProps } from "../components/timeline/CalmTimeline";
import { GoldfishMini } from "../components/Goldfish";
import { AssetBin, type MediaAsset } from "../components/AssetBin";
import { UserAssetsPanel } from "../components/UserAssetsPanel";
import { SoundtrackPanel } from "../components/SoundtrackPanel";
import { ReelPanel } from "../components/ReelPanel";
import { CinemaShotInspector } from "../components/cinema/CinemaShotInspector";
import { CinemaLookScout } from "../components/cinema/CinemaLookScout";
import { CommentCards } from "../components/comments/CommentCards";
import { CommentPins } from "../components/comments/CommentPins";
import type { FilmComments } from "../state/useFilmComments";
import { CaptionObject } from "../components/captions/CaptionObject";
import { ClipInspector } from "../components/ClipInspector";
import { editCaptionWord, type CaptionWordEdit } from "../components/captions/captionWordEdit";
import type { Format } from "../formats";
import { sceneParts, wordParts } from "../utils/filmParts";
import { FilmPreviewCanvas } from "../preview/FilmPreviewCanvas";
import { useWatching } from "../preview/useWatching";
import { useTimelinePane } from "../state/useTimelinePane";
import { formatTimecode } from "../utils/time";
import type { PreviewController } from "../preview/previewController";
import type { FilmVersions } from "../state/useFilmVersions";
import { VersionsShelf } from "../components/versions/VersionsShelf";
import { VersionStageBanner } from "../components/versions/VersionStageBanner";
import { VersionCompareStage } from "../components/versions/VersionCompareStage";

export interface EditStageProps {
  film: Film;
  /** The derived Short manifest when viewing Tall with its own recording/cut, else null. */
  reelFilm?: Film | null;
  /** Whether the currently selected shape (Wide or Tall) has a voice or authored shot clock. */
  formatReady?: boolean;
  /** Whether the other shape has a voice ready to watch. */
  otherFormatReady?: boolean;
  onSelectFormat?: (format: Format) => void;
  project: FilmProject;
  api: LayeredTimelineApi;
  format: Format;
  /** The open film's playhead, which the native preview draws. */
  preview: PreviewController;
  currentFrame: number;
  isPlaying: boolean;
  onSeekFrame: (frame: number) => void;
  onTogglePlay: () => void;
  selectedClipIds: string[];
  onSelectionChange: (ids: string[]) => void;
  onReject: (message: string) => void;
  onGoTo: (stage: "script") => void;
  /** Opens the Voice Booth. */
  onRecord: () => void;
  /** Changes when something the film file does not show changed, such as a drawing, so the picture is drawn again. */
  pictureVersion: string;
  /** What the last message of the chat changed, lit up once on the timeline. */
  changed: CalmTimelineProps["changed"];
  /** The scenes the team works on now. */
  atWork: CalmTimelineProps["atWork"];
  /** True while the team makes a film that cannot be watched yet, so there is nothing for the owner to do here. */
  teamMakes: boolean;
  /** True while a model is actively editing this film, so transient mid-write file errors stay quiet over the last good picture. */
  working?: boolean;
  /** The owner's comments on the film, or null where none can be kept. */
  comments: FilmComments | null;
  /** True while Test Swim or Settings covers the workspace, hiding floating popups and blocking stray clicks/keys. */
  covered?: boolean;
  /** Saved Versions Side Shelf and read-only preview/compare state. */
  versions?: FilmVersions;
}

/** Preview plus timeline: the stage where the film is actually cut. */
export function EditStage({
  film,
  reelFilm = null,
  formatReady,
  otherFormatReady = false,
  onSelectFormat,
  project,
  api,
  format,
  preview,
  currentFrame,
  isPlaying,
  onSeekFrame,
  onTogglePlay,
  selectedClipIds,
  onSelectionChange,
  onReject,
  onGoTo,
  onRecord,
  pictureVersion,
  changed,
  atWork,
  teamMakes,
  working = false,
  comments,
  covered = false,
  versions,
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
  const [cinemaOpen, setCinemaOpen] = useState(false);
  const [lookScoutOpen, setLookScoutOpen] = useState(false);
  const [mixSection, setMixSection] = useState<{ index: number } | null>(null);
  const activeSourceFilm = format === "reel" && reelFilm ? reelFilm : api.renderFilm;
  const isReady = formatReady ?? filmHasTiming(activeSourceFilm);
  const isCinemaProject = useIsCinemaFilm(film, format);
  // The captions are an object in the preview, not a mode: selected by clicking them or the toolbar Captions button.
  const [captionsSelected, setCaptionsSelected] = useState(false);
  const [captionDraft, setCaptionDraft] = useState<Film | null>(null);
  const [previewHost, setPreviewHost] = useState<HTMLDivElement | null>(null);
  const previewFilm = useMemo(() => captionDraft ? { ...activeSourceFilm, captionPlacement: captionDraft.captionPlacement, shots: activeSourceFilm.shots.map((s) => ({ ...s, captionPlacement: captionDraft.shots.find((draftShot) => draftShot.id === s.id)?.captionPlacement })) } : activeSourceFilm, [captionDraft, activeSourceFilm]);
  const viewingOldFilm = useMemo(() => {
    if (!versions?.viewing) return null;
    if (format === "reel" && versions.viewing.reelFilm) return versions.viewing.reelFilm;
    return versions.viewing.film;
  }, [versions?.viewing, format]);
  const { watching, fullScreen, setWatch, toggleFullScreen } = useWatching(previewHost);

  // A different film or format has a different caption, so nothing stays selected across the switch.
  useEffect(() => setCaptionsSelected(false), [film.id, format]);
  // Covering the workspace with Test Swim or Settings dismisses every floating popup and watch overlay.
  useEffect(() => {
    if (!covered) return;
    setCaptionsSelected(false);
    setLookScoutOpen(false);
    setWatch(false);
  }, [covered, setWatch]);

  // The preview plays exactly what an export would produce, so hidden lanes disappear from it and
  // muted lanes go silent rather than only looking different on the timeline.
  const previewTimeline = useMemo(() => {
    try {
      return buildTimeline(activeSourceFilm, activeSourceFilm.voiceover?.durationSec);
    } catch {
      return null;
    }
  }, [activeSourceFilm]);

  // The timeline marks this format's end card: the delivered length is the story plus the card.
  const previewDelivery = useMemo(
    () => (previewTimeline ? deliveryTimeline(activeSourceFilm, format, { timeline: previewTimeline }) : null),
    [activeSourceFilm, format, previewTimeline],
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
      const targetLaneId = asset.type === "audio" ? "layer-audio-music" : undefined;
      api.importAsset(
        {
          filename: asset.filename,
          src: asset.src,
          type: asset.type,
          duration: asset.duration && asset.duration > 0 ? asset.duration : 5,
          width: asset.width,
          height: asset.height,
        },
        currentFrame / (film.fps || DEFAULT_FPS),
        targetLaneId,
      );
    },
    [api, currentFrame, film.fps],
  );

  /** Edits one caption word of the film as one undo step; returns an error message, or null when it is saved. */
  const editClipCaptionWord = (index: number, edit: CaptionWordEdit): string | null => {
    const result = editCaptionWord(film, index, edit);
    if (!result.ok) return result.error;
    if (result.film !== film) project.commit(result.film, edit.text === undefined ? "Edit caption timing" : "Edit caption word");
    return null;
  };

  const fps = film.fps || DEFAULT_FPS;
  const words = useMemo(() => comments?.words ?? wordParts(film), [comments?.words, film]);
  const scenes = useMemo(() => comments?.scenes ?? sceneParts(film, words), [comments?.scenes, film, words]);

  const currentDurationSec = previewDelivery
    ? previewDelivery.totalFrames / previewDelivery.fps
    : project.durationSec;
  const currentPictureKey = `${pictureVersion}-${project.cleanRev ?? ""}-${film.theme?.background ?? ""}-${film.title ?? ""}-${film.shots.length}`;

  // A voice does not repair this, so it is said before one is made.
  const fault = useMemo(() => (isReady ? null : whyNotShown(film)), [film, isReady]);

  if (!isReady && !viewingOldFilm) {
    const missingShapeTitle = otherFormatReady
      ? format === "long" ? "The wide film has no voice yet" : "The Short has no voice yet"
      : "Your film shows up here";
    const missingShapeBody = teamMakes
      ? "Your team is making it."
      : otherFormatReady
        ? format === "long"
          ? "Your Short is ready in Tall view. Record the full film or make a voice on the Script page to see and export the wide film."
          : "Your full film is ready in Wide view. Record the Short on the Script page to preview and export it."
        : "No voiceover yet. The voice sets the time of the film, so it comes first.";
    return (
      <div className="relative flex min-h-0 flex-1 flex-col bg-sunken xl:flex-row">
        <div data-testid="missing-format-voice" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <GoldfishMini className="h-24 w-24" />
          <h2 className="font-title text-lg font-semibold">{missingShapeTitle}</h2>
          <p className="max-w-sm font-sans text-base text-ink-soft">{missingShapeBody}</p>
          {fault && !teamMakes ? <p role="alert" className="max-w-sm font-sans text-base text-ink">With a voice this film still cannot be shown. {fault}</p> : null}
          {teamMakes ? null : <div className="mt-2 flex flex-wrap justify-center gap-2">
            {otherFormatReady && onSelectFormat ? (
              <Button tone="primary" size="lg" onClick={() => onSelectFormat(format === "long" ? "reel" : "long")}>
                {format === "long" ? "Watch the Short" : "Watch the wide film"}
              </Button>
            ) : (
              <Button tone="primary" size="lg" onClick={() => onGoTo("script")}><FileText className="h-4 w-4" aria-hidden /> Open the script</Button>
            )}
            <Button size="lg" disabled={readOnly} onClick={onRecord}><Mic className="h-4 w-4" aria-hidden /> Record it yourself</Button>
            {otherFormatReady ? (
              <Button size="lg" tone="ghost" onClick={() => onGoTo("script")}><FileText className="h-4 w-4" aria-hidden /> Open the script</Button>
            ) : null}
            <Button size="lg" tone="ghost" active={reelOpen} onClick={() => setReelOpen((open) => !open)}><Clapperboard className="h-4 w-4" aria-hidden /> Scenes for the Short</Button>
          </div>}
        </div>
        {reelOpen ? <ReelPanel key={film.id} filmId={film.id} onClose={() => setReelOpen(false)} onPreviewStart={() => preview.pause()} /> : null}
        {!readOnly && versions?.open ? (
          <VersionsShelf
            film={film}
            reelFilm={reelFilm}
            durationSec={currentDurationSec}
            pictureKey={currentPictureKey}
            versions={versions}
            onPauseLive={preview.pause}
          />
        ) : null}
      </div>
    );
  }

  /** Opens one panel beside the film; the others make room. */
  const openPanel = (panel: "bin" | "clips" | "mix" | "reel" | "cinema") => {
    preview.pause();
    setBinOpen(panel === "bin");
    setClipsOpen(panel === "clips");
    setMixOpen(panel === "mix");
    setMixSection(null);
    setReelOpen(panel === "reel");
    setCinemaOpen(panel === "cinema");
  };
  const mine = !readOnly;
  const actions: CalmTimelineProps["actions"] = {
    scenes: [
      ...(mine ? [
        { label: "Add your own photo or clip", onChoose: () => openPanel("bin") },
        { label: "What your clips show", onChoose: () => openPanel("clips"), testId: "toggle-user-clips" },
      ] : []),
      ...(isCinemaProject ? [
        { label: "Shot by shot", onChoose: () => openPanel("cinema"), testId: "toggle-cinema-inspector" },
        { label: "Compare three looks", onChoose: () => { preview.pause(); setLookScoutOpen(true); }, testId: "open-look-scout" },
      ] : []),
      { label: "Scenes for the Short", onChoose: () => openPanel("reel") },
      { label: "Show what the apps cover", onChoose: () => setHudOverlay((on) => !on), on: hudOverlay, testId: "toggle-hud-overlay" },
    ],
    words: mine ? [
      { label: "Change the script", onChoose: () => onGoTo("script") },
      { label: "Move the captions", onChoose: () => { preview.pause(); setCaptionsSelected(true); } },
    ] : [],
    voice: mine ? [
      { label: "Choose another voice", onChoose: () => onGoTo("script") },
      { label: "Record it yourself", onChoose: onRecord },
    ] : [],
    music: mine ? [{ label: "Music and sound effects", onChoose: () => openPanel("mix") }] : [],
  };
  const seek = (sec: number) => onSeekFrame(Math.round(sec * fps));

  return (
    <div inert={covered} aria-hidden={covered || undefined} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className={cn("relative flex min-h-0 flex-1 overflow-hidden", versions?.open && "@max-[740px]/film:flex-col")}>
        {!readOnly && clipsOpen ? (
          <div className="relative flex w-72 shrink-0 flex-col overflow-hidden border-r border-line bg-paper-2">
            <PanelClose onClose={() => setClipsOpen(false)} />
            <UserAssetsPanel key={film.id} filmId={film.id} />
          </div>
        ) : null}
        {!readOnly && binOpen ? (
          <div className="relative flex w-64 shrink-0 flex-col overflow-y-auto border-r border-line bg-paper-2">
            <PanelClose onClose={() => setBinOpen(false)} />
            <AssetBin onInsertAssetAsShot={insertAsset} />
          </div>
        ) : null}

        <div ref={areaRef} className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {versions?.viewing && versions.compareMode && viewingOldFilm ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden max-md:fixed max-md:inset-0 max-md:z-40 max-md:bg-sunken">
              <VersionStageBanner versions={versions} />
              <VersionCompareStage
                oldFilm={viewingOldFilm}
                currentFilm={previewFilm}
                oldLabel={versions.viewing.version.name}
                format={format}
                initialFrame={currentFrame}
                refreshKey={pictureVersion}
              />
            </div>
          ) : (
          <>
          {versions?.viewing ? <VersionStageBanner versions={versions} /> : null}
          <div
            data-preview-host
            data-film-host
            data-watching={watching}
            ref={setPreviewHost}
            className={cn("flex min-h-0 flex-1 items-center justify-center bg-sunken p-4 pb-2 text-ink", watching ? "fixed inset-0 z-[80]" : "relative")}
          >
            {!api.hasVisibleVisuals && !viewingOldFilm ? (
              <div className="flex max-w-sm flex-col items-center gap-2 p-6 text-center">
                <EyeOff className="h-6 w-6 text-ink-soft" />
                <p className="font-sans text-sm font-semibold text-ink">
                  All visual lanes are hidden
                </p>
                <p className="font-sans text-sm leading-relaxed text-ink-soft">
                  Show a lane with its eye icon.
                </p>
              </div>
            ) : previewTimeline || viewingOldFilm ? (
              <FilmPreviewCanvas
                controller={preview}
                film={viewingOldFilm ?? previewFilm}
                format={format}
                controls
                controlsEnd={
                  <>
                    {watching || viewingOldFilm ? null : (
                      <Button size="sm" tone="ghost" disabled={readOnly} active={captionsSelected} aria-pressed={captionsSelected} className="shrink-0" onClick={() => { preview.pause(); comments?.cancel(); setCaptionsSelected(!captionsSelected); }} title="Move the captions">
                        <Subtitles className="h-4 w-4" />
                        <span className="hidden [@container(min-width:560px)]:inline">Captions</span>
                      </Button>
                    )}
                    <Button size="sm" tone="ghost" className="shrink-0" onClick={() => { setCaptionsSelected(false); if (fullScreen) toggleFullScreen(); setWatch(!watching); }} title={watching ? "Back to editing" : "Just watch"} aria-label={watching ? "Back to editing" : "Just watch"}>
                      {watching ? <Shrink className="h-4 w-4" /> : <Expand className="h-4 w-4" />}
                      <span className="hidden [@container(min-width:460px)]:inline">{watching ? "Back to editing" : "Just watch"}</span>
                    </Button>
                    <Button size="sm" tone="ghost" iconOnly className="shrink-0" onClick={() => { setCaptionsSelected(false); toggleFullScreen(); }} title={fullScreen ? "Leave full screen" : "Full screen"} aria-label={fullScreen ? "Leave full screen" : "Full screen"}>
                      {fullScreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
                    </Button>
                  </>
                }
                clickToPlay={!captionsSelected && (watching || Boolean(viewingOldFilm) || !comments)}
                refreshKey={viewingOldFilm ? `${pictureVersion}-${versions?.viewing?.version.id}` : pictureVersion}
                showHudOverlay={hudOverlay}
                working={working}
                overlay={comments && !watching && !covered && !viewingOldFilm ? <CommentPins comments={comments} moving={isPlaying} /> : null}
              />
            ) : (
              <p className="p-6 text-center font-sans text-sm text-ink-soft">
                The cut did not build. Open Test swim.
              </p>
            )}
          </div>
          </>
          )}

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

          <div style={pane.folded ? undefined : { height: pane.height }} className="relative z-0 isolate min-h-0 shrink-0" data-testid="timeline-pane">
            {!readOnly && !watching && !covered && api.hasVisibleVisuals && previewTimeline ? <CaptionObject key={`${film.id}-${format}`} film={film} previewFilm={previewFilm} previewTimeline={previewTimeline} format={format} frame={currentFrame} preview={preview} host={previewHost} selected={captionsSelected} onSelectedChange={setCaptionsSelected} onDraft={setCaptionDraft} onCommit={project.commit} /> : null}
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
            <div className={pane.folded ? "hidden" : "h-full"}>
            {pane.byHand && !readOnly ? (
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
              onDone={() => { onSelectionChange([]); pane.setByHand(false); }}
              onReject={onReject}
              comments={comments?.all}
              onComment={comments?.show}
              onMusicSection={(index) => { preview.pause(); setReelOpen(false); setMixSection({ index }); setMixOpen(true); }}
            />
            ) : (
              <CalmTimeline
                film={film}
                clips={api.layered.clips}
                scenes={scenes}
                words={words}
                totalSec={previewDelivery ? previewDelivery.totalFrames / previewDelivery.fps : project.durationSec}
                atSec={currentFrame / fps}
                playing={isPlaying}
                comments={watching || covered ? null : comments}
                disabled={covered}
                pictureVersion={`${project.lastSavedAt ?? 0} ${pictureVersion}`}
                changed={changed}
                atWork={atWork}
                actions={actions}
                nameOf={(clip) => clipLabel(film, clip)}
                onSeek={seek}
                onTogglePlay={onTogglePlay}
                onPause={preview.pause}
                onByHand={() => { comments?.cancel(); pane.setByHand(true); }}
                onFold={() => pane.setFolded(true)}
              />
            )}
            </div>
          </div>
          {comments && !watching && !covered ? <CommentCards comments={comments} /> : null}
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
        {!readOnly && mixOpen ? (
          <SoundtrackPanel
            key={film.id}
            film={film}
            format={format}
            selectedSection={mixSection}
            currentTimeSec={currentFrame / fps}
            durationSec={currentDurationSec}
            onSeekFrame={onSeekFrame}
            onCommit={project.commit}
            onClose={() => setMixOpen(false)}
            onPreview={() => preview.pause()}
          />
        ) : null}
        {reelOpen ? <ReelPanel key={film.id} filmId={film.id} onClose={() => setReelOpen(false)} onPreviewStart={() => preview.pause()} /> : null}
        {!readOnly && versions?.open ? (
          <VersionsShelf
            film={film}
            reelFilm={reelFilm}
            durationSec={currentDurationSec}
            pictureKey={currentPictureKey}
            versions={versions}
            onPauseLive={preview.pause}
          />
        ) : null}
      </div>
      <CinemaLookScout
        open={lookScoutOpen && !covered}
        film={film}
        format={format}
        readOnly={readOnly}
        onCommit={project.commit}
        onClose={() => setLookScoutOpen(false)}
      />
    </div>
  );
}

// The way out of a panel that has none of its own.
function PanelClose({ onClose }: { onClose: () => void }) {
  return <Button size="sm" tone="ghost" className="m-1 self-end" onClick={onClose}><X className="h-3.5 w-3.5" aria-hidden /> Close</Button>;
}
