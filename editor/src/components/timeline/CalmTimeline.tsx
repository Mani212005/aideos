/**
 * File Description: The timeline to point at, not to operate: the scenes as pictures, the spoken words, the voice and the music, with the owner's comments above them. A drag marks a part, a click on a scene or a word chooses it, and either asks what should change there. The name of a row opens what belongs to it; the full layer timeline is one press away ("Edit by hand").
 * Inputs and outputs: the film, its comments and its playhead -> marked parts, jumps in the film and the actions of the rows.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { PanelBottomClose, SlidersHorizontal, ZoomIn } from "lucide-react";
import { clipDuration } from "../../../../backend/timeline/layer_engine";
import type { AudioPayload, Clip } from "../../../../src/dl/layeredSchema";
import type { Film } from "../../../../src/dl/schema";
import type { Job } from "../../../../backend/agentRun/connectionTypes";
import type { FilmComments } from "../../state/useFilmComments";
import { useStudioReadOnly } from "../../state/studioAccess";
import { edgesOf, nearestEdge, type FilmPart, type ScenePart, type WordPart } from "../../utils/filmParts";
import { FilmPicture } from "../FilmPicture";
import { GoldfishMini } from "../Goldfish";
import { Button, Range, Waveform, cn } from "../ui";
import { LaneMenu, type LaneAction } from "./LaneMenu";
import { TimelineRuler } from "./TimelineRuler";
import { peaksUrl, slicePeaks, useAudioPeaks } from "./useAudioPeaks";
import { useFilmKeys } from "./useFilmKeys";

/** From this zoom on every word has room to stand alone (px per second). */
const WORDS_APART_PX = 80;
/** How far the pointer moves before a press is a drag (px). */
const DRAG_PX = 5;
/** Half the pointer's reach over a waveform bar: one bar for each of these (px). */
const BAR_PX = 3;
/** The names of the rows (px). */
const NAMES_PX = 84;

export interface CalmTimelineProps {
  film: Film;
  /** The film's clips on the layer model, from which the music and the voice are read. */
  clips: Clip[];
  scenes: ScenePart[];
  words: WordPart[];
  /** The delivered length, with the end card. */
  totalSec: number;
  atSec: number;
  playing: boolean;
  comments: FilmComments | null;
  /** Changes when the pictures of the scenes may have changed. */
  pictureVersion: string;
  /** What the last message changed, to light it up once. */
  changed: (FilmPart & { id: string }) | null;
  /** The scenes somebody of the team works on now. */
  atWork: ReadonlyArray<{ sceneId: string; job: Job }>;
  actions: Record<"scenes" | "words" | "voice" | "music", LaneAction[]>;
  nameOf: (clip: Clip) => string;
  onSeek: (sec: number) => void;
  onTogglePlay: () => void;
  onPause: () => void;
  onByHand: () => void;
  onFold: () => void;
  /** True while Test Swim or Settings covers the film workspace. */
  disabled?: boolean;
}

// The voice as it sounds, in the width it has.
function Voice({ clip, width, pxPerSec }: { clip: Clip; width: number; pxPerSec: number }) {
  const src = (clip.payload as AudioPayload).src;
  const { peaks, durationSec } = useAudioPeaks(peaksUrl(src));
  const shown = useMemo(() => slicePeaks(peaks, durationSec, clip.start, clip.end, Math.max(1, Math.floor(width / BAR_PX))), [peaks, durationSec, clip.start, clip.end, width]);
  return <div className="absolute inset-y-0" style={{ left: clip.position * pxPerSec }}><Waveform peaks={shown} width={width} height={32} /></div>;
}

/** The four rows with their playhead. */
export function CalmTimeline({ film, clips, scenes, words, totalSec, atSec, playing, comments, pictureVersion, changed, atWork, actions, nameOf, onSeek, onTogglePlay, onPause, onByHand, onFold, disabled = false }: CalmTimelineProps) {
  const readOnly = useStudioReadOnly();
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(800);
  const [zoom, setZoom] = useState(1);
  const [dragged, setDragged] = useState<FilmPart | null>(null);
  const total = Math.max(0.1, totalSec);
  // As far in as a word needs, however long the film is.
  const mostZoom = Math.max(4, (WORDS_APART_PX * 1.6 * total) / room);
  const width = room * Math.min(zoom, mostZoom);
  const pxPerSec = width / total;
  const apart = pxPerSec >= WORDS_APART_PX;
  const edges = useMemo(() => edgesOf(scenes, words), [scenes, words]);
  useFilmKeys({ comments, disabled, atSec, totalSec: total, onSeek, onTogglePlay, onPause });

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const measure = () => setRoom(Math.max(200, node.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // The moment on screen stays in sight: in the middle after a zoom, and ahead of the playhead while the film runs.
  const x = atSec * pxPerSec;
  const at = useRef(x);
  at.current = x;
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node) node.scrollLeft = at.current - node.clientWidth / 2;
  }, [zoom]);
  useEffect(() => {
    const node = scroller.current;
    if (node && playing && (x < node.scrollLeft + 20 || x > node.scrollLeft + node.clientWidth - 40)) node.scrollLeft = x - 60;
  }, [playing, x]);

  /** Where in the film the pointer is. */
  const secondAt = (clientX: number) => {
    const box = inner.current!.getBoundingClientRect();
    return Math.max(0, Math.min(total, (clientX - box.left) / pxPerSec));
  };
  const storySec = scenes[scenes.length - 1]?.toSec ?? total;
  // A press on the rows: it becomes a marked part when the pointer moves, and a choice when it does not.
  const press = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    const from = { x: event.clientX, sec: secondAt(event.clientX) };
    const hit = (event.target as Element).closest<HTMLElement>("[data-from]");
    const touch = event.pointerType === "touch";
    let part: FilmPart | null = null, moved = false;
    const move = (next: PointerEvent) => {
      if (touch || !comments || (!moved && Math.abs(next.clientX - from.x) < DRAG_PX)) return;
      if (!moved) onPause();
      moved = true;
      const [a, b] = [nearestEdge(edges, from.sec), nearestEdge(edges, secondAt(next.clientX))].sort((one, other) => one - other);
      part = b - a > 0.05 ? { fromSec: a, toSec: b } : null;
      setDragged(part);
    };
    const end = (next: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setDragged(null);
      if (next.type === "pointercancel") return;
      if (moved) return void (part && comments?.onPart(part, true));
      onPause();
      if (!hit) return onSeek(from.sec);
      const chosen = { fromSec: Number(hit.dataset.from), toSec: Number(hit.dataset.to) };
      if (comments) comments.onPart(chosen);
      else onSeek(chosen.fromSec);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  // The ruler moves the film.
  const scrub = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    onPause();
    onSeek(secondAt(event.clientX));
    const move = (next: PointerEvent) => onSeek(secondAt(next.clientX));
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  /** A place on the rows as styles. */
  const place = ({ fromSec, toSec }: FilmPart): CSSProperties => ({ left: fromSec * pxPerSec, width: Math.max(2, (toSec - fromSec) * pxPerSec - 2) });
  /** What a scene or a word needs so that a press or Enter chooses it. */
  const choice = (part: FilmPart, label: string) => ({
    type: "button" as const, "data-from": part.fromSec, "data-to": part.toSec, "aria-label": label, style: place(part),
    // The pointer is handled by the rows; only a key arrives here without one.
    onClick: (event: React.MouseEvent) => {
      if (event.detail !== 0) return;
      onPause();
      if (comments) comments.onPart(part, true);
      else onSeek(part.fromSec);
    },
  });
  const audio = clips.filter((clip) => clip.kind === "audio");
  const voices = audio.filter((clip) => clip.payload.channel === "voiceover");
  const music = audio.filter((clip) => clip.payload.channel === "music");
  const part = dragged ?? comments?.part ?? null;
  const marking = comments?.marking ?? false;
  // A phone has room for what can be pointed at; the voice and the music follow on a larger window.
  const rows = "grid grid-rows-[30px_minmax(40px,1fr)_30px_32px_26px] gap-1 max-md:grid-rows-[30px_minmax(40px,1fr)_30px]";
  return (
    <div className="nb-rise flex h-full min-h-0 flex-col bg-paper-2 px-4 pb-3 text-ink" data-testid="calm-timeline">
      <div className="flex min-h-12 shrink-0 items-center gap-2">
        {comments ? (
          <Button size="md" tone={marking ? "danger" : "default"} className={cn("px-3", marking && "border-marking bg-marking text-pin-ink")} aria-keyshortcuts="Shift+Space" title={marking ? "Stop here and write what should change (Space)" : "Play the film and mark a part of it (Shift+Space)"} onClick={marking ? comments.stopMarking : comments.startMarking}>
            <span aria-hidden className={cn("h-2.5 w-2.5", marking ? "rounded-sm bg-pin-ink" : "rounded-full bg-marking")} />
            {marking ? "Stop and comment" : "Mark a part"}
            <kbd className={cn("rounded-md px-1.5 py-0.5 font-sans text-xs font-normal max-lg:hidden", marking ? "bg-pin-ink/20" : "bg-sunken text-ink-soft")}>{marking ? "Space" : "Shift Space"}</kbd>
          </Button>
        ) : <strong className="font-sans text-sm font-semibold">Timeline</strong>}
        <div className="ml-auto flex items-center gap-2">
          {readOnly ? null : <Button size="md" tone="ghost" className="px-3" title="Every layer, to cut and move by hand" onClick={onByHand}><SlidersHorizontal className="h-4 w-4" aria-hidden /> Edit by hand</Button>}
          <label className="flex items-center gap-2 text-ink-soft max-md:hidden" title="Zoom">
            <ZoomIn className="h-4 w-4" aria-hidden />
            <Range aria-label="Zoom the timeline" min={0} max={1} step={0.01} value={Math.log(Math.min(zoom, mostZoom)) / Math.log(mostZoom)} onChange={(event) => setZoom(mostZoom ** Number(event.target.value))} className="w-24" />
          </label>
          <Button size="md" tone="ghost" iconOnly title="Fold the timeline" aria-label="Fold the timeline" onClick={onFold}><PanelBottomClose className="h-4 w-4" aria-hidden /></Button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1" style={{ gridTemplateColumns: `${NAMES_PX}px minmax(0, 1fr)` }}>
        <div className={rows}>
          <span aria-hidden />
          <LaneMenu name="Scenes" actions={actions.scenes} />
          <LaneMenu name="Words" actions={actions.words} />
          <div className="contents max-md:hidden">
            <LaneMenu name="Voice" actions={actions.voice} />
            <LaneMenu name="Music" actions={actions.music} />
          </div>
        </div>
        <div ref={scroller} className="min-h-0 overflow-x-auto overflow-y-hidden [scrollbar-width:thin]">
          <div ref={inner} className={cn("relative h-full select-none", rows)} style={{ width }}>
            <div className="cursor-ew-resize touch-none" onPointerDown={scrub}>
              <TimelineRuler durationSec={total} pxPerSec={pxPerSec} widthPx={width} comments={comments?.all} onComment={comments?.show} />
            </div>
            <div className="contents" onPointerDown={press}>
              <div className={cn("relative", comments && "cursor-text")}>
                {scenes.map((scene) => (
                  <button key={scene.id} {...choice(scene, `Scene ${scene.number}: ${scene.words || "no words"}`)} title={`Scene ${scene.number}`} className="absolute inset-y-0 overflow-hidden rounded-md bg-sunken hover:brightness-110">
                    <FilmPicture filmId={film.id} scene={scene.id} version={pictureVersion} alt="" className="pointer-events-none h-full w-full" fallback={<span className="flex h-full items-center justify-center font-sans text-xs text-ink-soft">{scene.number}</span>} />
                    {atWork.filter(({ sceneId }) => sceneId === scene.id).map(({ job }) => <GoldfishMini key={job} job={job} className="nb-breathe absolute left-1/2 top-1/2 h-9 w-9 -translate-x-1/2 -translate-y-1/2" />)}
                  </button>
                ))}
                {total - storySec > 0.1 ? <span className="absolute inset-y-0 flex items-center justify-center overflow-hidden whitespace-nowrap rounded-md border border-dashed border-line font-sans text-xs text-ink-soft" style={place({ fromSec: storySec, toSec: total })} title="Every film ends with this card">{(total - storySec) * pxPerSec > 60 ? "End card" : null}</span> : null}
              </div>
              <div className={cn("relative", comments && "cursor-text")}>
                {apart
                  ? words.map((word, index) => <button key={index} {...choice(word, word.text)} className="absolute inset-y-0 overflow-hidden text-ellipsis whitespace-nowrap rounded-md bg-select-tint px-0.5 text-center font-sans text-xs text-ink hover:brightness-95">{word.text}</button>)
                  : scenes.map((scene) => scene.words ? <button key={scene.id} {...choice(scene, scene.words)} title={scene.words} className="absolute inset-y-0 overflow-hidden text-ellipsis whitespace-nowrap rounded-md bg-select-tint px-1.5 text-left font-sans text-xs text-ink hover:brightness-95">{scene.words}</button> : null)}
              </div>
              <div className={cn("relative max-md:hidden", comments && "cursor-text")}>
                {voices.map((clip) => <Voice key={clip.id} clip={clip} pxPerSec={pxPerSec} width={Math.max(1, clipDuration(clip) * pxPerSec)} />)}
              </div>
              <div className={cn("relative max-md:hidden", comments && "cursor-text")}>
                {music.length ? music.map((clip) => (
                  <span key={clip.id} title={nameOf(clip)} className="absolute inset-y-0 truncate rounded-md bg-clip-audio px-2 font-sans text-xs leading-[26px] text-music" style={place({ fromSec: clip.position, toSec: Math.min(total, clip.position + clipDuration(clip)) })}>{nameOf(clip)}</span>
                )) : <span className="absolute inset-0 rounded-md border border-dashed border-line px-2 font-sans text-xs leading-6 text-ink-soft">No music</span>}
              </div>
            </div>
            {part ? (
              <span data-film-part className={cn("pointer-events-none absolute bottom-0 top-[30px] z-10 rounded-md border-2", marking ? "border-marking bg-marking/20" : "border-select bg-select/15", "data-[going]:border-danger data-[going]:[background:repeating-linear-gradient(135deg,color-mix(in_srgb,var(--nb-danger)_45%,transparent)_0_6px,transparent_6px_12px)]")} style={{ left: part.fromSec * pxPerSec, width: Math.max(4, (part.toSec - part.fromSec) * pxPerSec) }}>
                <span className={cn("absolute bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded px-1.5 font-sans text-xs font-semibold leading-[18px] tabular-nums", marking ? "bg-marking text-pin-ink" : "bg-select text-select-ink")}>{(part.toSec - part.fromSec).toFixed(1)} s</span>
              </span>
            ) : null}
            {changed ? <span key={changed.id} aria-hidden className="nb-glow pointer-events-none absolute bottom-0 top-[30px] z-10 rounded-md bg-now opacity-0" style={place(changed)} /> : null}
            <span data-film-now aria-hidden className="pointer-events-none absolute inset-y-0 z-20 w-0.5 -translate-x-1/2 bg-now" style={{ left: x }}>
              <span className="absolute left-1/2 top-0 h-2.5 w-3 -translate-x-1/2 bg-now [clip-path:polygon(0_0,100%_0,50%_100%)]" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
