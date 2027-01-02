/**
 * File Description: Studio music swaps, real recorded sound effects picker and controls, cached previews, cutting on the beat, mix levels and soundtrack credits.
 * Inputs and outputs: Open film, playhead time, and owner commit -> checked soundtrack and sound-effect edits in a compact mix panel.
 * Used by: editor/src/screens/EditStage.tsx.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, Plus, Trash2, X } from "lucide-react";
import { z } from "zod";
import { FOLEY_GROUP_LABEL, realSoundEffects, soundEffectTitle, type FoleyGroup } from "../../../src/dl/audio/foleyLibrary";
import library from "../../../src/dl/audio/library.json";
import { DEFAULT_FPS } from "../../../src/dl/defaults";
import { filmDirection } from "../../../src/dl/productionControls";
import { filmSchema, type Film } from "../../../src/dl/schema";
import type { SoundtrackEdit } from "../../../backend/designSpec/soundtrackStudio";
import { Button, Range, cn } from "./ui";
import { changeSoundtrack, previewTrack } from "../state/panelRequests";
import { formatTimecode } from "../utils/time";

interface SoundtrackPanelProps {
  film: Film;
  format?: "long" | "reel";
  selectedSection: { index: number } | null;
  currentTimeSec: number;
  durationSec: number;
  onSeekFrame: (frame: number) => void;
  onCommit: (film: Film, label: string) => void;
  onClose: () => void;
  onPreview: () => void;
}

const SLIDER_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);
const FOLEY_GROUPS: readonly FoleyGroup[] = ["cuts", "paper", "hits"];

// Exposes per-item volumes as a channel level (max across entries so proportional scaling keeps relative balance).
function channelLevel(entries: Array<{ volume?: number }>): number {
  if (!entries.length) return 1;
  const peak = entries.reduce((max, entry) => Math.max(max, entry.volume ?? 1), 0);
  return Math.min(1, Math.max(0, peak));
}

// Names an edit for the owner's undo history.
function editLabel(edit: SoundtrackEdit): string {
  if (edit.kind === "swap") return "Swap music track";
  if (edit.kind === "beat") return `Cut on the beat ${edit.on ? "on" : "off"}`;
  if (edit.kind === "add_sfx") return "Add sound effect";
  if (edit.kind === "move_sfx") return "Move sound effect";
  if (edit.kind === "set_sfx_volume") return "Set sound effect volume";
  if (edit.kind === "remove_sfx") return "Remove sound effect";
  return `Set ${edit.channel === "music" ? "music bed" : "effects"} level`;
}

// Formats a sound effect event label into plain words.
function eventLabel(event?: string): string {
  if (!event || event === "visual-event") return "Moment";
  const words = event.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// Parses a non-negative seconds input, clamped to the film's length when known; empty input is rejected.
function parseSecondsInput(raw: string, durationSec: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  const maxSec = durationSec > 0 ? durationSec : parsed;
  return Number(Math.min(maxSec, Math.max(0, parsed)).toFixed(2));
}

// Says in one or two sentences what cutting on the beat did to this film, or what it would do.
function beatNote(film: Film): string {
  if (film.production?.cutOnBeat !== "on") return "Off: scenes change exactly where your script puts them.";
  if (!film.beatTiming) return "On, but the cuts have not moved: this film has no music with a steady beat to cut on.";
  const cuts = film.beatTiming.cuts, noBeat = cuts.filter((cut) => cut.why === "no-beat").length;
  const landed = cuts.filter((cut) => cut.why === undefined).length, voice = cuts.length - landed - noBeat;
  return [
    `${landed} of ${cuts.length} cuts are on the beat.`,
    ...(voice ? [voice === 1 ? "One stays where the voice needs it." : `${voice} stay where the voice needs them.`] : []),
    ...(noBeat ? [`${noBeat === 1 ? "One falls" : `${noBeat} fall`} where the music plays no steady beat.`] : []),
    ...(landed === cuts.length ? ["The voice and captions did not move."] : []),
  ].join(" ");
}

// Shows the soundtrack and applies one checked rebuild per owner gesture.
export function SoundtrackPanel({
  film,
  format = "long",
  selectedSection,
  currentTimeSec,
  durationSec,
  onSeekFrame,
  onCommit,
  onClose,
  onPreview,
}: SoundtrackPanelProps) {
  const [swapping, setSwapping] = useState<number | null>(selectedSection?.index ?? null);
  const [addingSfx, setAddingSfx] = useState(false);
  const [addTimeInput, setAddTimeInput] = useState(() => currentTimeSec.toFixed(2));
  const [timeDrafts, setTimeDrafts] = useState<Record<number, string>>({});
  const [draftSfxVolumes, setDraftSfxVolumes] = useState<Record<number, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState<string | null>(null);
  const [draftMusic, setDraftMusic] = useState<number | null>(null);
  const [draftEffects, setDraftEffects] = useState<number | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const previewRequest = useRef(0);
  const mounted = useRef(true);
  const currentFilm = useRef(film);
  currentFilm.current = film;
  const fps = film.fps || DEFAULT_FPS;
  const soundtrack = film.soundtrack;
  const sections = soundtrack?.sections ?? [];
  const effects = soundtrack?.sfx ?? [];
  const isCinema = filmDirection(film) === "cinema" || Boolean(film.cinema?.manifest || film.cinema?.reelManifest);
  const music = channelLevel(sections);
  const beatOn = film.production?.cutOnBeat === "on";
  const sfx = channelLevel(effects);
  const foleyCatalog = useMemo(() => realSoundEffects(library.items), []);

  // Opens the section chosen by double-clicking its Music lane clip.
  useEffect(() => { setSwapping(selectedSection?.index ?? null); }, [selectedSection]);
  // Stops audition audio and ignores late requests when the panel or project closes.
  useEffect(() => {
    mounted.current = true;
    const request = previewRequest;
    return () => { mounted.current = false; request.current++; audio.current?.pause(); };
  }, []);

  // Builds a proposal without touching disk, then commits it through the owner's undo history.
  async function apply(edit: SoundtrackEdit): Promise<void> {
    setBusy(true);
    setError("");
    const base = film;
    try {
      const payload = await changeSoundtrack(film.id, isCinema ? { film, edit, format } : { film, edit });
      const next = z.object({ film: filmSchema }).parse(payload).film;
      if (!mounted.current) return;
      if (currentFilm.current !== base) throw new Error("The film changed during the rebuild. Try this edit again.");
      onCommit(next, editLabel(edit));
      setSwapping(null);
      if (edit.kind === "add_sfx") setAddingSfx(false);
      previewRequest.current++;
      audio.current?.pause();
      setPreviewing(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
      setDraftMusic(null);
      setDraftEffects(null);
      setDraftSfxVolumes({});
      setTimeDrafts({});
    }
  }

  // Auditions one verified asset from the same cache URL the shared render mixer uses.
  async function preview(item: string): Promise<void> {
    onPreview();
    const request = ++previewRequest.current;
    audio.current?.pause();
    if (previewing === item) { setPreviewing(null); setPreviewLoading(null); return; }
    setPreviewing(null);
    setPreviewLoading(item);
    setError("");
    try {
      const payload = await previewTrack(item);
      const { src } = z.object({ src: z.string() }).parse(payload);
      if (request !== previewRequest.current) return;
      const player = new Audio(src);
      audio.current = player;
      player.volume = 0.35;
      // Resets the audition control when a track finishes naturally.
      player.onended = () => { if (request === previewRequest.current) setPreviewing(null); };
      // Makes cache or decode errors visible instead of leaving a stuck pause button.
      player.onerror = () => { if (request === previewRequest.current) { setPreviewing(null); setError("This track could not be played from the audio cache."); } };
      await player.play();
      if (request === previewRequest.current) setPreviewing(item);
      else player.pause();
    } catch (reason) {
      if (request === previewRequest.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === previewRequest.current) setPreviewLoading(null);
    }
  }

  // Commits a channel slider on release or keyboard completion, preserving one undo step per gesture.
  function finishLevel(channel: "music" | "sfx", value: number): void {
    const previous = channel === "music" ? music : sfx;
    if (value !== previous) void apply({ kind: "level", channel, volume: value });
  }

  // Commits one sound effect's volume on release or keyboard completion.
  function finishEffectVolume(index: number, value: number): void {
    const previous = Math.min(1, Math.max(0, effects[index]?.volume ?? 1));
    if (Math.abs(value - previous) > 0.001) {
      void apply({ kind: "set_sfx_volume", index, volume: value });
    } else {
      setDraftSfxVolumes((prev) => {
        const next = { ...prev };
        delete next[index];
        return next;
      });
    }
  }

  // Moves one sound effect to the typed time in seconds.
  function commitEffectTime(index: number): void {
    const raw = timeDrafts[index];
    if (raw === undefined) return;
    const parsed = parseSecondsInput(raw, durationSec);
    setTimeDrafts((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
    if (parsed === null) {
      setError("Enter a time in seconds at or after 0.");
      return;
    }
    const previous = effects[index]?.timeSec;
    if (previous !== undefined && Math.abs(parsed - previous) > 0.005) {
      void apply({ kind: "move_sfx", index, timeSec: parsed });
    }
  }

  // Opens or closes the sound effects library picker, defaulting the target moment to the current playhead.
  function toggleAddSfx(): void {
    if (!addingSfx) setAddTimeInput(currentTimeSec.toFixed(2));
    setAddingSfx((open) => !open);
  }

  // Places the chosen library sound effect at the selected moment.
  function placeSfx(itemId: string): void {
    const timeSec = parseSecondsInput(addTimeInput, durationSec);
    if (timeSec === null) {
      setError("Enter a time in seconds at or after 0.");
      return;
    }
    void apply({ kind: "add_sfx", item: itemId, timeSec });
  }

  const credits = soundtrack?.credits ?? [];
  const creditsText = Array.isArray(credits) ? credits.join("\n") : credits;
  const isReelLocked = format !== "long";
  return (
    <aside aria-label="Soundtrack mix" className="absolute inset-y-0 right-0 z-[80] flex w-80 shrink-0 flex-col border-l border-line bg-paper text-ink xl:static">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <h2 className="font-sans text-xs font-semibold">Mix</h2>
        <Button size="sm" aria-label="Close mix panel" onClick={onClose}><X className="h-3.5 w-3.5" /></Button>
      </div>
      <div className="space-y-5 overflow-y-auto p-3">
        <p className="text-xs leading-relaxed text-ink-mute">Music and effects stay under the narration. Changes save with your film.</p>
        {error ? <p role="alert" className="whitespace-pre-wrap border border-line bg-paper-2 p-2 text-xs leading-relaxed">{error}</p> : null}
        {(["music", "sfx"] as const).map((channel) => {
          const value = channel === "music" ? draftMusic ?? music : draftEffects ?? sfx;
          const label = channel === "music" ? "Music bed level" : "Effects level";
          const disabled = busy || isReelLocked || (channel === "music" ? !sections.length : !effects.length);
          return <label key={channel} className="block space-y-2 text-xs font-semibold">
            <span className="flex justify-between gap-2"><span>{label}</span><output className="font-mono tabular-nums">{Math.round(value * 100)}%</output></span>
            <Range className="w-full" name={channel === "music" ? "music-bed-level" : "effects-level"} aria-label={label} min={0} max={1} step={0.01} value={value} disabled={disabled}
              onChange={(event) => channel === "music" ? setDraftMusic(Number(event.target.value)) : setDraftEffects(Number(event.target.value))}
              onPointerUp={(event) => finishLevel(channel, Number(event.currentTarget.value))}
              onKeyUp={(event) => { if (SLIDER_KEYS.has(event.key)) finishLevel(channel, Number(event.currentTarget.value)); }} />
          </label>;
        })}
        <section aria-label="Music sections" className="space-y-2">
          <h3 className="text-xs font-semibold">Music</h3>
          {sections.length || isCinema ? <div className="border border-line bg-paper-2 p-2">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold">
              <span id="cut-on-beat-label">Cut on the beat</span>
              <button type="button" role="switch" aria-checked={beatOn} aria-labelledby="cut-on-beat-label" disabled={busy} onClick={() => void apply({ kind: "beat", on: !beatOn })}
                className={cn("relative h-5 w-9 shrink-0 rounded-full border transition-colors duration-nb ease-nb disabled:opacity-50", beatOn ? "border-select bg-select" : "border-ink-mute bg-paper-3")}>
                <span className={cn("absolute top-0.5 h-3.5 w-3.5 rounded-full transition-[left] duration-nb ease-nb", beatOn ? "left-[1.125rem] bg-select-ink" : "left-0.5 bg-ink-mute")} />
              </button>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-ink-mute">{beatNote(film)}</p>
          </div> : null}
          {!sections.length ? <p className="text-xs text-ink-mute">{isCinema ? "Cinema music comes from the film's manifest and audio library." : "No music sections. Ask your agent to add a soundtrack."}</p> : sections.map((section, index) => {
            const title = library.items.find((item) => item.id === section.item)?.title ?? section.item;
            const musicItems = library.items.filter((item) => item.kind === "music" && item.licence.attribution === null);
            const fitting = musicItems.filter((item) => item.roles.includes(section.role));
            const others = musicItems.filter((item) => !item.roles.includes(section.role));
            const renderChoice = (item: (typeof musicItems)[number]) => <div key={item.id} className="flex items-start gap-1">
              <Button size="sm" disabled={busy || previewLoading !== null} aria-label={`${previewing === item.id ? "Stop" : "Preview"} ${item.title}`} onClick={() => void preview(item.id)}>
                {previewing === item.id ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              </Button>
              <button type="button" disabled={busy || isReelLocked || item.id === section.item} onClick={() => void apply({ kind: "swap", section: index, item: item.id })}
                className="min-w-0 flex-1 break-words border border-transparent px-1 py-1 text-left text-xs leading-relaxed hover:border-line hover:bg-paper disabled:opacity-50">
                {item.title}<span className="mt-0.5 block font-mono text-xs text-ink-mute">{previewLoading === item.id ? "Loading preview..." : item.id === section.item ? "Current track" : `${formatTimecode(item.durationSec)} / ${item.artist}`}</span>
              </button>
            </div>;
            return <div key={`${index}-${section.item}`} className="border border-line bg-paper-2 p-2">
              <div className="flex justify-between gap-2 font-mono text-xs"><span>{section.role}</span><span className="shrink-0">{formatTimecode(section.from)} - {formatTimecode(section.to)}</span></div>
              <p className="my-1 break-words text-xs font-semibold leading-relaxed" title={title}>{title}</p>
              <Button size="sm" disabled={busy || isReelLocked} aria-expanded={swapping === index} onClick={() => setSwapping(swapping === index ? null : index)}>Swap track</Button>
              {swapping === index ? <div className="mt-2 space-y-2 border-t border-line pt-2">
                {!musicItems.length ? <p className="text-xs text-ink-mute">No library music tracks available.</p> : <>
                  {fitting.map(renderChoice)}
                  {others.length ? <>
                    {fitting.length ? <p className="border-t border-line pt-1.5 text-xs text-ink-mute">Other tracks</p> : null}
                    {others.map(renderChoice)}
                  </> : null}
                </>}
              </div> : null}
            </div>;
          })}
        </section>
        <section aria-label="Sound effect events" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold">Sound effects</h3>
            <Button
              size="sm"
              disabled={busy || isReelLocked}
              aria-expanded={addingSfx}
              onClick={toggleAddSfx}
            >
              <Plus className="h-3 w-3" aria-hidden /> Add effect
            </Button>
          </div>
          {isReelLocked ? (
            <p className="text-xs text-ink-mute">Sound effects follow the Wide film. Switch to Wide to edit them.</p>
          ) : null}
          {addingSfx && !isReelLocked ? (
            <div className="space-y-2 border border-line bg-paper-2 p-2" data-testid="sfx-library-picker">
              <div className="flex items-center gap-1.5 text-xs">
                <label htmlFor="add-sfx-time" className="shrink-0 font-semibold">At (s)</label>
                <input
                  id="add-sfx-time"
                  type="number"
                  min={0}
                  max={durationSec > 0 ? Number(durationSec.toFixed(2)) : undefined}
                  step={0.1}
                  value={addTimeInput}
                  onChange={(event) => setAddTimeInput(event.target.value)}
                  className="w-20 rounded-md border border-line bg-paper px-2 py-0.5 font-mono text-xs tabular-nums text-ink"
                />
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => setAddTimeInput(currentTimeSec.toFixed(2))}
                  title="Use the current playhead time"
                >
                  Playhead
                </Button>
              </div>
              <p className="text-xs leading-relaxed text-ink-mute">Real recordings only, kept quiet under the voice. Click play to hear, or click a name to place it.</p>
              {!foleyCatalog.length ? (
                <p className="text-xs text-ink-mute">No sound effects available in the library.</p>
              ) : (
                <div className="max-h-60 space-y-2 overflow-y-auto pr-0.5">
                  {FOLEY_GROUPS.map((group) => {
                    const groupItems = foleyCatalog.filter((item) => item.group === group);
                    if (!groupItems.length) return null;
                    return (
                      <div key={group} className="space-y-1">
                        <p className="border-t border-line pt-1.5 text-xs font-semibold text-ink-mute first:border-t-0 first:pt-0">
                          {FOLEY_GROUP_LABEL[group]}
                        </p>
                        {groupItems.map((item) => (
                          <div key={item.id} className="flex items-center gap-1">
                            <Button
                              size="sm"
                              disabled={busy || previewLoading !== null}
                              aria-label={`${previewing === item.id ? "Stop" : "Preview"} ${item.title}`}
                              onClick={() => void preview(item.id)}
                            >
                              {previewing === item.id ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                            </Button>
                            <button
                              type="button"
                              disabled={busy}
                              data-sfx-pick={item.id}
                              onClick={() => placeSfx(item.id)}
                              className="min-w-0 flex-1 break-words border border-transparent px-1.5 py-1 text-left text-xs leading-snug hover:border-line hover:bg-paper disabled:opacity-50"
                            >
                              <span className="block font-medium text-ink">{item.title}</span>
                              <span className="block font-mono text-xs text-ink-mute">
                                {previewLoading === item.id ? "Loading preview..." : `${item.durationSec.toFixed(1)} s`}
                              </span>
                            </button>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : null}
          {!effects.length ? (
            <p className="text-xs text-ink-mute">No sound effects yet. Click Add effect to place one.</p>
          ) : (
            <div className="space-y-2">
              {effects.map((effect, index) => {
                const title = soundEffectTitle(effect.item, library.items);
                const effectVolume = draftSfxVolumes[index] ?? Math.min(1, Math.max(0, effect.volume ?? 1));
                const timeValue = timeDrafts[index] ?? effect.timeSec.toFixed(2);
                const atPlayhead = Math.abs(effect.timeSec - currentTimeSec) <= 0.01;
                return (
                  <div
                    key={`${index}-${effect.item}-${effect.timeSec}`}
                    data-testid={`sfx-row-${index}`}
                    className="space-y-2 border border-line bg-paper-2 p-2 text-xs"
                  >
                    <div className="flex items-start gap-1.5">
                      <Button
                        size="sm"
                        disabled={busy || previewLoading !== null}
                        aria-label={`${previewing === effect.item ? "Stop" : "Preview"} ${title}`}
                        onClick={() => void preview(effect.item)}
                      >
                        {previewing === effect.item ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                      </Button>
                      <div className="min-w-0 flex-1">
                        <p className="break-words font-semibold leading-snug text-ink" title={effect.item}>{title}</p>
                        <button
                          type="button"
                          onClick={() => onSeekFrame(Math.round(effect.timeSec * fps))}
                          className="font-mono text-xs text-ink-mute hover:text-ink"
                          title="Jump playhead to this sound effect"
                        >
                          {eventLabel(effect.event)} - {formatTimecode(effect.timeSec)}
                        </button>
                      </div>
                      <Button
                        size="sm"
                        tone="ghost"
                        disabled={busy || isReelLocked}
                        aria-label={`Remove ${title} at ${formatTimecode(effect.timeSec)}`}
                        onClick={() => void apply({ kind: "remove_sfx", index })}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <label htmlFor={`sfx-time-${index}`} className="shrink-0 text-ink-mute">At (s)</label>
                      <input
                        id={`sfx-time-${index}`}
                        type="number"
                        min={0}
                        max={durationSec > 0 ? Number(durationSec.toFixed(2)) : undefined}
                        step={0.1}
                        disabled={busy || isReelLocked}
                        aria-label={`Moment in seconds for ${title}`}
                        value={timeValue}
                        onChange={(event) => setTimeDrafts((prev) => ({ ...prev, [index]: event.target.value }))}
                        onBlur={() => commitEffectTime(index)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            commitEffectTime(index);
                          } else if (event.key === "Escape") {
                            setTimeDrafts((prev) => {
                              const next = { ...prev };
                              delete next[index];
                              return next;
                            });
                          }
                        }}
                        className="w-20 rounded-md border border-line bg-paper px-2 py-0.5 font-mono text-xs tabular-nums text-ink disabled:opacity-50"
                      />
                      <Button
                        size="sm"
                        disabled={busy || isReelLocked || atPlayhead}
                        aria-label={`Move ${title} to playhead`}
                        onClick={() => void apply({ kind: "move_sfx", index, timeSec: Number(currentTimeSec.toFixed(2)) })}
                      >
                        Here
                      </Button>
                    </div>
                    <label className="block space-y-1">
                      <span className="flex justify-between gap-2 text-ink-mute">
                        <span>Volume</span>
                        <output className="font-mono tabular-nums text-ink">{Math.round(effectVolume * 100)}%</output>
                      </span>
                      <Range
                        className="w-full"
                        name={`sfx-volume-${index}`}
                        aria-label={`Volume for ${title}`}
                        min={0}
                        max={1}
                        step={0.01}
                        value={effectVolume}
                        disabled={busy || isReelLocked}
                        onChange={(event) => setDraftSfxVolumes((prev) => ({ ...prev, [index]: Number(event.target.value) }))}
                        onPointerUp={(event) => finishEffectVolume(index, Number(event.currentTarget.value))}
                        onKeyUp={(event) => { if (SLIDER_KEYS.has(event.key)) finishEffectVolume(index, Number(event.currentTarget.value)); }}
                      />
                    </label>
                  </div>
                );
              })}
            </div>
          )}
        </section>
        <label className="block space-y-2 text-xs font-semibold">Credits
          <textarea name="soundtrack-credits" aria-label="Credits text" readOnly rows={3} value={creditsText} placeholder="No credits required" className="block w-full resize-none border border-line bg-paper-2 p-2 font-sans text-xs font-normal normal-case leading-relaxed tracking-normal placeholder:text-ink-mute" />
        </label>
        {busy ? <p role="status" className="text-xs text-ink-mute">Checking and rebuilding soundtrack...</p> : null}
      </div>
    </aside>
  );
}
