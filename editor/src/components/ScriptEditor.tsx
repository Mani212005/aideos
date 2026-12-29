/**
 * File Description: Story-first Script & Narration Studio. The script is shown as the plain story, one block per
 * paragraph, with the agent's visual and on-screen notes as collapsible notes beside each paragraph (the
 * [VISUAL]/[NARRATION]/[ON SCREEN] tags stay internal). It also lists every narration change made by the user or
 * the agent, shows which lines still need recording, triggers per-line voiceover synthesis via
 * /api/generate-voiceover and builds scenes via /api/parse-script-scenes.
 * Inputs and outputs: film manifest and update/navigation callbacks -> story editor UI, saved tagged script via /api/scripts/:id, and voiceover playback.
 * Used by: editor/src/screens/ScriptStage.tsx.
 */

import { useState, useRef } from "react";
import {
  FileEdit,
  Mic,
  Save,
  Sparkles,
  Loader2,
  X,
  Volume2,
  Download,
  Film as FilmIcon,
  Play,
  Pause,
  Plus,
  Trash2,
  ChevronDown,
  ChevronRight,
  History,
  StickyNote,
} from "lucide-react";
import type { Film } from "../../../src/dl/schema";
import { Button, Skeleton, SkeletonRows } from "./ui";
import { useStudioReadOnly } from "../state/studioAccess";
import { useScriptLoading } from "../state/useScriptLoading";
import { useScriptSaving } from "../state/useScriptSaving";
import { useScriptVoice } from "../state/useScriptVoice";
import { REBUILD_QUESTION } from "../../../backend/scriptToFilm";
import type { StoryParagraph, StorySection } from "../../../backend/storyScript";
import { formatTimecode } from "../utils/time";
import { editWritten, spokenPairs, stripSpokenMarkup } from "../../../src/dl/spokenMarkup";

interface ScriptEditorProps {
  film: Film;
  onUpdateFilm: (film: Film) => void;
  onNavigateToVideo?: () => void;
  /** Who would design the scenes; null when nobody is connected. */
  designer: string | null;
  /** Opens the chat with the request ready to send. */
  onAskForDesign: () => void;
}

/** True when a section's title is just the opening words of its first paragraph, so it need not be shown twice. */
function isDerivedTitle(section: StorySection): boolean {
  const first = section.paragraphs[0]?.narration.replace(/\s+/g, " ").trim() ?? "";
  return !section.title || first.startsWith(section.title.replace(/[.?!]+$/, ""));
}

/** Splits a notes textarea into its lines as typed (blank ones are dropped when the script is written, not while typing). */
function noteLines(value: string): string[] {
  return value.split("\n");
}

/** One narration paragraph with its collapsible visual and on-screen notes beside it. */
function StoryParagraphRow({
  paragraph,
  needsRecording,
  onChange,
  onAddBelow,
  onRemove,
}: {
  paragraph: StoryParagraph;
  needsRecording: boolean;
  onChange: (patch: Partial<StoryParagraph>) => void;
  onAddBelow: () => void;
  onRemove: () => void;
}) {
  const readOnly = useStudioReadOnly();
  const noteCount = [...paragraph.visual, ...paragraph.onScreen].filter((note) => note.trim()).length;
  const [open, setOpen] = useState<boolean>(noteCount > 0);
  const written = stripSpokenMarkup(paragraph.narration);
  const words = written.split(/\s+/).filter(Boolean).length;
  const pairs = [...new Map(spokenPairs(paragraph.narration).map((pair) => [`${pair.written}|${pair.spoken}`, pair])).values()];

  return (
    <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,260px)] gap-3 items-start" data-testid="story-paragraph">
      <div className="flex flex-col gap-1">
        <textarea
          readOnly={readOnly}
          value={written}
          onChange={(e) => onChange({ narration: editWritten(paragraph.narration, e.target.value.replace(/\s*\n+\s*/g, " ")) })}
          placeholder="Write what the narrator says..."
          aria-label="Narration paragraph"
          rows={Math.max(2, Math.ceil(written.length / 90))}
          className="w-full bg-paper border border-line p-3 text-sm leading-relaxed text-ink outline-none resize-none focus:border-select placeholder:text-ink-mute font-sans"
        />
        <div className="flex flex-wrap items-center gap-3 text-xs text-ink-soft">
          <span className="font-mono">{words} words</span>
          {needsRecording && paragraph.narration.trim() && (
            <span className="font-mono font-semibold text-ink bg-warn/10 border border-warn/40 px-2">needs recording</span>
          )}
          {pairs.length > 0 && (
            <span>The voice says {pairs.map((pair) => `"${pair.spoken}" for ${pair.written}`).join(", ")}</span>
          )}
          <button disabled={readOnly} onClick={onAddBelow} className="disabled:opacity-40 inline-flex items-center gap-1 hover:text-ink" title="Add a paragraph below">
            <Plus size={11} /> paragraph
          </button>
          <button disabled={readOnly} onClick={onRemove} className="disabled:opacity-40 inline-flex items-center gap-1 hover:text-ink" title="Remove this paragraph">
            <Trash2 size={11} /> remove
          </button>
        </div>
      </div>

      <div className="border border-line bg-paper-3">
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-ink"
        >
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <StickyNote size={12} /> Notes
          <span className="ml-auto font-mono font-normal text-ink-soft">{noteCount === 0 ? "empty" : `${noteCount}`}</span>
        </button>
        {open && (
          <div className="flex flex-col gap-2 px-2.5 pb-2.5">
            <label className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
              Visual
              <textarea
                readOnly={readOnly}
                value={paragraph.visual.join("\n")}
                onChange={(e) => onChange({ visual: noteLines(e.target.value) })}
                placeholder="Your agent fills this in"
                rows={2}
                className="w-full bg-paper border border-line p-1.5 text-xs font-normal normal-case tracking-normal text-ink outline-none resize-none placeholder:text-ink-mute"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-ink-soft">
              On screen
              <textarea
                readOnly={readOnly}
                value={paragraph.onScreen.join("\n")}
                onChange={(e) => onChange({ onScreen: noteLines(e.target.value) })}
                placeholder="Your agent fills this in"
                rows={2}
                className="w-full bg-paper border border-line p-1.5 text-xs font-normal normal-case tracking-normal text-ink outline-none resize-none placeholder:text-ink-mute"
              />
            </label>
          </div>
        )}
      </div>
    </div>
  );
}

export function ScriptEditor({
  film,
  onUpdateFilm,
  onNavigateToVideo,
  designer,
  onAskForDesign,
}: ScriptEditorProps) {
  const readOnly = useStudioReadOnly();
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  // Audio player state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const voiceSec = duration || film.voiceover?.durationSec || 0;
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);

  const player = { audioRef, setAudioUrl, setDuration };
  const loaded = useScriptLoading(film, player);
  const draft = useScriptSaving(film, onUpdateFilm, loaded);
  const {
    story, dirty, narration, diskChanged, loadError, loading, statusMsg, setStatusMsg, reloadFromDisk,
  } = loaded;
  const {
    script, spokenWords, paragraphCount, silentCount, spokenByParagraph, recordedLines,
    pasteText, setPasteText, addPastedStory, updateParagraph, addParagraphBelow, removeParagraph,
    saving, handleSaveScript, designed, buildingScenes, askToRebuild, setAskToRebuild, handleAutoBuildScenes,
  } = draft;
  const {
    voiceList, voiceGroups, savedVoiceOnly, selectedVoice, selectedVoiceLabel, pickVoice, chooseVoice,
    voiceProblem, voiceReady, tryingVoice, tryVoiceAgain, generating, askToReplace, setAskToReplace, handleGenerateVoiceover,
  } = useScriptVoice(film, loaded, draft, player);

  const togglePlayAudio = () => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      audioRef.current.play().catch((error) => {
        if (error?.name !== "AbortError") setStatusMsg({ type: "error", text: "Could not play the voiceover." });
      });
    }
  };

  if (loadError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 p-6 text-sm text-ink">
        <p>{loadError}</p>
        <Button onClick={reloadFromDisk} disabled={loading}>Retry</Button>
      </div>
    );
  }

  return (
    <div className="w-full h-full bg-paper text-ink flex flex-col p-workspace overflow-y-auto font-sans">
      {/* Top Header & Project Metadata */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-line">
        <div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <FileEdit size={18} className="text-select-text" />
            <h2 className="whitespace-nowrap text-lg font-semibold">
              Script & Voiceover Studio
            </h2>
            <span className="text-xs bg-paper-3 text-ink-soft border border-line px-2.5 py-0.5 font-mono">
              {film.id}
            </span>
          </div>
          <p className="text-xs text-ink-soft mt-1">
            Write your story as paragraphs. Your agent adds the visuals and
            on-screen text beside them; the voiceover is recorded line by line.
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            onClick={handleSaveScript}
            disabled={readOnly || saving || loading}
          >
            {saving ? (
              "Saving..."
            ) : (
              <>
                <Save size={13} /> Save Script
              </>
            )}
          </Button>

          <Button
            onClick={() => void handleAutoBuildScenes()}
            disabled={readOnly || buildingScenes || loading || !script.trim()}
            tone={designed ? "default" : "select"}
            title="Turn the script into the scenes of the film"
          >
            {buildingScenes ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Sparkles size={13} />
            )}
            <span>
              {buildingScenes
                ? "Building..."
                : "Auto-Build Scenes from Script"}
            </span>
          </Button>

          <Button
            onClick={() => void handleGenerateVoiceover()}
            disabled={readOnly || generating || loading || !script.trim()}
            tone="primary"
          >
            <Mic size={13} className={generating ? "animate-pulse" : ""} />
            <span>
              {generating
                ? "Synthesizing Audio..."
                : "Generate Voiceover (.wav)"}
            </span>
          </Button>
        </div>
      </div>

      {/* Status banner */}
      {askToReplace && (
        <div role="alert" data-testid="ask-replace-recording" className="mt-4 flex flex-wrap items-center gap-3 border border-line bg-info/25 p-3 text-xs font-medium text-ink">
          <span className="min-w-0 flex-1 basis-64">{askToReplace}</span>
          <Button size="sm" tone="primary" onClick={() => setAskToReplace(null)}>
            Keep my recording
          </Button>
          <Button size="sm" tone="ghost" onClick={() => void handleGenerateVoiceover(true)}>
            Replace it with {selectedVoiceLabel}
          </Button>
        </div>
      )}

      {askToRebuild === film.id && designed && (
        <div role="alert" data-testid="ask-rebuild-scenes" className="mt-4 flex flex-wrap items-center gap-3 border border-line bg-info/25 p-3 text-xs font-medium text-ink">
          <span className="min-w-0 flex-1 basis-64">{REBUILD_QUESTION}</span>
          <Button size="sm" tone="primary" onClick={() => setAskToRebuild(null)}>
            Keep
          </Button>
          <Button size="sm" tone="ghost" onClick={() => void handleAutoBuildScenes(true)}>
            Build again
          </Button>
        </div>
      )}

      {statusMsg && (
        <div
          className={`mt-4 p-3 border text-xs font-medium flex items-center justify-between transition-all ${
            statusMsg.type === "success"
              ? "bg-success/25 border border-line text-ink"
              : statusMsg.type === "error"
                ? "bg-danger/25 border border-line text-ink"
                : "bg-info/25 border border-line text-ink"
          }`}
        >
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {statusMsg.text}
            {statusMsg.design ? <Button size="sm" onClick={onAskForDesign}>{designer ? `Ask ${designer} to design them` : "Ask for a design"}</Button> : null}
          </span>
          <button
            onClick={() => setStatusMsg(null)}
            className="text-ink-soft hover:text-ink px-2"
          >
            <X size={14} className="hover:text-ink" />
          </button>
        </div>
      )}

      {/* Main Grid: Script Editor + Settings */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 mt-6 flex-1 min-h-0">
        {/* LEFT 3 COLS: Big Screenplay Editor */}
        <div className="lg:col-span-3 flex flex-col gap-3 min-h-[420px]">
          {/* Story header bar */}
          <div className="flex items-center justify-between bg-paper-3 border border-line px-4 py-2 flex-wrap gap-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-soft">
              {loading ? <Skeleton className="w-48" /> : (
                <>
                  <span className="whitespace-nowrap">
                    <strong>Paragraphs:</strong>{" "}
                    <span className="text-ink font-mono font-semibold">{paragraphCount}</span>
                  </span>
                  <span className="whitespace-nowrap">
                    <strong>Spoken:</strong>{" "}
                    <span className="text-ink font-mono font-semibold">{spokenWords.length} words</span>
                  </span>
                  <span className="whitespace-nowrap">
                    <strong>Duration:</strong>{" "}
                    {voiceSec > 0 ? (
                      <span className="text-ink font-mono font-semibold">{formatTimecode(voiceSec)}</span>
                    ) : (
                      <span className="text-ink-soft">no voice yet</span>
                    )}
                  </span>
                </>
              )}
              {dirty && (
                <span className="text-xs bg-warn/40 text-ink px-2 py-0.5 border border-line font-medium">
                  Unsaved edits
                </span>
              )}
            </div>
          </div>

          {diskChanged && (
            <div className="px-3.5 py-2.5 bg-info/25 border border-line text-xs flex items-center justify-between gap-3" role="status">
              <span>Your agent changed the script while you had unsaved edits here. Save to keep yours, or reload to see the agent's version.</span>
              <button onClick={reloadFromDisk} className="border border-line px-2.5 py-1 font-semibold text-xs bg-paper-3">
                Reload
              </button>
            </div>
          )}

          {/* The story: one block per paragraph, notes beside it */}
          <div className="flex-1 relative bg-paper-3 border-x border-b border-line overflow-hidden flex flex-col">
            <div className="w-full h-full min-h-[380px] p-4 bg-paper overflow-y-auto flex flex-col gap-5" data-testid="story-editor">
              {loading && <SkeletonRows label="Loading the story..." rows={5} />}

              {!loading && readOnly && story.length === 0 && <p>This project has no script yet.</p>}
              {!loading && !readOnly && story.length === 0 && (
                <div className="flex flex-col gap-3" data-testid="story-empty">
                  <p className="text-sm text-ink">
                    This project has no script yet. Write or paste your story below (paragraphs, and markers like
                    <code className="mx-1 text-ink">#Start</code> or <code className="mx-1 text-ink">#Conclusion</code> if you like),
                    or ask your agent to write it for you.
                  </p>
                  <textarea
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    placeholder={"#Start\nOne idea per paragraph...\n\n#Conclusion\nHow it ends."}
                    aria-label="Paste your story"
                    rows={8}
                    className="w-full bg-paper-3 border border-line p-3 text-sm text-ink outline-none focus:border-select resize-y placeholder:text-ink-mute"
                  />
                  <div className="flex gap-2">
                    <button
                      onClick={addPastedStory}
                      disabled={!pasteText.trim()}
                      className="inline-flex h-8 items-center gap-2 rounded-lg border border-line px-3 text-xs font-semibold bg-primary text-primary-ink disabled:opacity-40"
                    >
                      <Plus size={13} /> Add to story
                    </button>
                    <button
                      onClick={() => addParagraphBelow(0, 0)}
                      className="inline-flex h-8 items-center gap-2 rounded-lg border border-line px-3 text-xs font-semibold bg-paper-3 text-ink"
                    >
                      Start with a blank paragraph
                    </button>
                  </div>
                </div>
              )}

              {story.map((section, si) => (
                <section key={section.id} className="flex flex-col gap-3" data-testid="story-section">
                  {(!isDerivedTitle(section) || section.timeStart) && (
                    <div className="flex items-center gap-2 border-b border-line pb-1">
                      {!isDerivedTitle(section) && <h3 className="text-sm font-semibold tracking-tight text-ink">{section.title}</h3>}
                      {section.timeStart && section.timeEnd && (
                        <span className="text-xs bg-paper-3 text-ink-soft border border-line px-2 py-0.5 font-mono">
                          {section.timeStart}-{section.timeEnd}
                        </span>
                      )}
                    </div>
                  )}
                  {section.paragraphs.map((paragraph, pi) => (
                    <StoryParagraphRow
                      key={paragraph.id}
                      paragraph={paragraph}
                      needsRecording={narration !== null && Boolean(spokenByParagraph.get(paragraph.id)) && !recordedLines.has(spokenByParagraph.get(paragraph.id) ?? "")}
                      onChange={(patch) => updateParagraph(si, pi, patch)}
                      onAddBelow={() => addParagraphBelow(si, pi)}
                      onRemove={() => removeParagraph(si, pi)}
                    />
                  ))}
                </section>
              ))}
            </div>
          </div>

          {/* AUDIO PLAYER EMBEDDED BELOW SCRIPT */}
          {audioUrl && (
            <div className="mt-2 bg-paper-3 border border-line p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 bg-select/20 text-select-text flex items-center justify-center font-semibold text-sm">
                    <Volume2 size={16} className="text-select-text" />
                  </div>
                  <div>
                    <h4 className="text-sm font-semibold text-ink">
                      Voiceover
                    </h4>
                    <p className="text-xs text-ink-soft">
                      {formatTimecode(duration)} ·{" "}
                      {spokenWords.length} spoken words
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <a
                    href={audioUrl}
                    download={`voiceover_${film.id}.wav`}
                    className="text-xs px-3 py-1.5 bg-paper-3 hover:bg-sunken border border-line text-ink hover:text-ink font-medium flex items-center gap-1.5"
                  >
                    <Download size={13} /> Download .wav
                  </a>
                  {onNavigateToVideo && (
                    <button
                      onClick={() => {
                        if (audioRef.current) {
                          audioRef.current.pause();
                          setIsPlaying(false);
                        }
                        onNavigateToVideo();
                      }}
                      className="text-xs px-3 py-1.5 bg-success hover:bg-success text-select-ink font-semibold flex items-center gap-1.5"
                    >
                      <FilmIcon size={13} /> View in Video Player
                    </button>
                  )}
                </div>
              </div>

              {/* Hidden Native Audio Element */}
              <audio
                ref={audioRef}
                src={audioUrl}
                onTimeUpdate={() => {
                  if (audioRef.current)
                    setCurrentTime(audioRef.current.currentTime);
                }}
                onLoadedMetadata={() => {
                  if (audioRef.current) setDuration(audioRef.current.duration);
                }}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => {
                  setIsPlaying(false);
                  setCurrentTime(0);
                }}
              />

              {/* Custom High-Fidelity Audio Controls */}
              <div className="flex items-center gap-4 bg-paper border border-line p-3">
                <button
                  onClick={togglePlayAudio}
                  className="w-10 h-10 bg-select hover:bg-select text-select-ink flex items-center justify-center font-semibold text-sm nb-interactive shrink-0"
                  title={isPlaying ? "Pause audio" : "Play voiceover"}
                >
                  {isPlaying ? (
                    <Pause size={14} className="fill-current" />
                  ) : (
                    <Play size={14} className="fill-current" />
                  )}
                </button>

                <span className="text-xs font-mono text-ink-soft w-12 text-right">
                  {formatTimecode(currentTime)}
                </span>

                <input
                  type="range"
                  min={0}
                  max={duration || 100}
                  step={0.1}
                  value={currentTime}
                  onChange={(e) => {
                    const newTime = parseFloat(e.target.value);
                    setCurrentTime(newTime);
                    if (audioRef.current)
                      audioRef.current.currentTime = newTime;
                  }}
                  aria-label="Voiceover playback position"
                  className="flex-1 accent-select cursor-pointer h-1.5 bg-sunken"
                />

                <span className="text-xs font-mono text-ink w-12">
                  {formatTimecode(duration)}
                </span>

                <div className="flex items-center gap-1 bg-paper-3 p-0.5 border border-line">
                  {[1.0, 1.25, 1.5].map((speed) => (
                    <button
                      key={speed}
                      onClick={() => {
                        setPlaybackRate(speed);
                        if (audioRef.current)
                          audioRef.current.playbackRate = speed;
                      }}
                      className={`text-xs px-2 py-0.5 font-mono ${
                        playbackRate === speed
                          ? "bg-select text-select-ink font-semibold"
                          : "text-ink-soft hover:text-ink"
                      }`}
                    >
                      {speed}x
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT 1 COL: Voice Settings & Workflow Guide */}
        <div className="flex flex-col gap-4">
          {/* Voice Model Selector Card */}
          <div className="bg-paper-3 border border-line p-4 flex flex-col gap-3">
            <h3 className="text-sm font-semibold text-ink flex items-center gap-1.5">
              <Mic size={15} className="text-select-text" /> Voice
            </h3>
            <p className="text-xs text-ink-soft">
              Who speaks the film: your own voice, or one of the others in the list.
            </p>

            <select
              ref={voiceList}
              disabled={readOnly}
              value={selectedVoice}
              onChange={(e) => pickVoice(e.target.value)}
              aria-label="Narration voice"
              data-testid="voice-selector"
              className="w-full bg-paper-3 border border-line p-2.5 text-xs text-ink outline-none focus:border-select font-medium"
            >
              {voiceGroups.map(({ label, provider, voices }) => (
                <optgroup key={provider} label={label}>
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </optgroup>
              ))}
              {savedVoiceOnly && (
                <optgroup label="Saved Project Voice">
                  <option value={selectedVoice}>{selectedVoice}</option>
                </optgroup>
              )}
            </select>

            {voiceProblem && (
              <div className="flex flex-col gap-2 p-2.5 bg-warn/10 border border-warn/40 text-xs text-ink" role="status" data-testid="vcd-unavailable-notice">
                <div className="font-semibold">My voice cannot speak now</div>
                <p className="text-ink-soft leading-relaxed">{voiceProblem}</p>
                <div className="flex flex-wrap gap-1.5">
                  <Button size="xs" onClick={() => void tryVoiceAgain()} disabled={tryingVoice}>{tryingVoice ? "Trying..." : "Try again"}</Button>
                  <Button size="xs" disabled={readOnly} onClick={chooseVoice}>Another voice</Button>
                </div>
              </div>
            )}

            {voiceReady && (
              <div className="px-2.5 py-1.5 bg-success/20 border border-line text-xs text-ink" data-testid="vcd-ready-notice">
                My voice is ready.
              </div>
            )}

            <div className="p-2.5 bg-paper-3 border border-line text-xs text-ink-soft space-y-1">
              <div>
                {loading ? <Skeleton className="w-2/3" /> : (
                  <>• <strong>Spoken Narration:</strong> {spokenWords.length} spoken dialogue words</>
                )}
              </div>
            </div>
          </div>

          {/* Narration change list */}
          <div className="bg-paper-3 border border-line p-4 flex flex-col gap-3" data-testid="narration-changes">
            <h3 className="text-sm font-semibold text-ink flex items-center gap-1.5">
              <History size={15} className="text-select-text" /> Narration changes
            </h3>
            <p className="text-xs text-ink-soft">
              {narration
                ? silentCount === 0
                  ? "Every narration line has a recording."
                  : `${silentCount} of ${narration.lines.length} line${narration.lines.length === 1 ? "" : "s"} need recording.`
                : "Loading..."}
            </p>
            {narration && narration.entries.length === 0 && (
              <p className="text-xs text-ink-soft border-t border-line pt-2">
                No changes yet. Edits you or your agent make to the narration are listed here.
              </p>
            )}
            {narration && narration.entries.length > 0 && (
              <ul className="flex flex-col gap-2 border-t border-line pt-2 max-h-72 overflow-y-auto">
                {narration.entries.map((entry) => (
                  <li key={entry.id} className="text-xs text-ink flex flex-col gap-0.5" data-testid="narration-change">
                    <div className="flex items-center gap-1.5">
                      <span className={`font-mono font-semibold px-1.5 border border-line ${entry.source === "agent" ? "bg-info/40" : "bg-success/30"}`}>
                        {entry.source === "agent" ? "Agent" : "You"}
                      </span>
                      <span className="font-semibold">{entry.kind}</span>
                      <span className="ml-auto font-mono text-ink-soft">{new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                    </div>
                    {entry.before !== undefined && <div className="text-ink-soft line-through break-words">{stripSpokenMarkup(entry.before)}</div>}
                    {entry.after !== undefined && <div className="break-words">{stripSpokenMarkup(entry.after)}</div>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
