/**
 * File Description: Relay workspace. Studio retains the project, undo stack,
 * timeline and playback across navigation. Each lens receives the shared editing actions.
 * Inputs and outputs: application props and state -> rendered single-page studio application with navigation.
 * Used by: editor/src/main.tsx.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CircleCheck,
  Download,
  FileText,
  Loader2,
  Mic,
  Palette,
  Redo2,
  Save,
  Scissors,
  Undo2,
} from "lucide-react";
import { PLACEHOLDER_FILM } from "./state/placeholderFilm";
import { deliveryTimeline } from "../../src/dl/delivery";
import { useFilmProject } from "./state/useFilmProject";
import { StudioReadOnly } from "./state/studioAccess";
import { LocalStudioGuide } from "./components/shell/LocalStudioGuide";
import { FilmSaveContext } from "./state/FilmSaveContext";
import { useLayeredTimeline } from "./state/useLayeredTimeline";
import { Button, Panel, SkeletonRows, Spinner, ToastStack, cn } from "./components/ui";
import { Brand } from "./components/shell/Brand";
import { LensBar } from "./components/shell/LensBar";
import { FilmsHome } from "./components/shell/FilmsHome";
import { AgentSheet } from "./components/shell/AgentSheet";
import { Connect } from "./components/team/Connect";
import { FilmChat } from "./components/chat/FilmChat";
import { clock } from "./components/chat/filmWords";
import { describeSelection, sceneAt, sceneStart } from "./components/chat/filmWords";
import { VoiceBoothModal } from "./components/VoiceBoothModal";
import { ScriptStage } from "./screens/ScriptStage";
import { LookStage } from "./screens/LookStage";
import { EditStage } from "./screens/EditStage";
import { CheckStage } from "./screens/CheckStage";
import { useExportJob } from "./state/useExportJob";
import { agentName, useAgentStatus } from "./state/useAgentStatus";
import { useConnections } from "./state/useConnections";
import { useFilmComments } from "./state/useFilmComments";
import { useFilmChat } from "./state/useFilmChat";
import { whyNot } from "./components/team/teamWords";
import type { ExportJobSnapshot } from "../../backend/exportJobTypes";
import type { Format } from "./formats";
import { previewAccent } from "../../src/projectTheme";
import { usePreviewController } from "./preview/previewController";

/**
 * The project list comes from the dev server at runtime. The editor deliberately does not import
 * the generated film modules: doing so makes Vite treat every autosave (which rewrites those
 * modules) as a source change and hot-reloads the whole page out from under the user.
 */
const bundledFilmIds: string[] = [PLACEHOLDER_FILM.id];

/** What the Words page puts into the chat once the scenes are built. */
const DESIGN_REQUEST = "The scenes are built. Please design them.";
/** Remembers whether the owner hid the chat panel. */
const CHAT_HIDDEN_KEY = "aideos_chat_hidden";
/** How long film updates still count as the agent's after its message ended: they arrive on their own stream (ms). */
const CHAT_EDIT_TAIL_MS = 3000;

type Stage = "script" | "look" | "cut" | "review";

/** What the surface shows: one lens, or the Films home. */
type View = Stage | "films";

const STAGES: Array<{ id: Stage; label: string; icon: typeof FileText; title: string }> = [
  { id: "script", label: "Words", icon: FileText, title: "Edit the words. Record the voice." },
  { id: "look", label: "Look", icon: Palette, title: "Set how the film looks. Ask the agent for a change." },
  { id: "cut", label: "Cut", icon: Scissors, title: "Set time and order. Edit caption words." },
  { id: "review", label: "Check", icon: CircleCheck, title: "Test the film quality." },
];

/** Old links that now open the lens that took over their work: Edit became Cut. */
const LEGACY_STAGE_HASH: Record<string, Stage> = { motion: "look", captions: "cut", edit: "cut" };

// Read current and legacy deep links. The bare address has no view: editor/index.html sends it to the front page.
function readView(): View | null {
  const hash = window.location.hash.slice(1);
  if (!hash) return new URLSearchParams(window.location.search).has("film") ? "films" : null;
  if (hash === "films") return hash;
  return STAGES.find((stage) => stage.id === (LEGACY_STAGE_HASH[hash] ?? hash))?.id ?? "script";
}

function linkedBoothFilm(): string | null {
  return window.location.hash === "#voice-booth" ? new URLSearchParams(window.location.search).get("film") : null;
}

// Opens the front page: the bare address leads there.
function openFrontPage(): void {
  window.location.assign(window.location.pathname);
}

// Follow the view in the address and keep Studio mounted from view to view.
export default function App() {
  const [stage, setView] = useState(readView);

  // A reload after an agent build must reopen the same lens.
  const setStage = useCallback((next: View) => {
    setView(next);
    window.history.replaceState(null, "", `#${next}`);
  }, []);

  useEffect(() => {
    // Follow same-document links without rewriting the incoming hash.
    const followLink = () => {
      const next = readView();
      if (next) setView(next);
      else openFrontPage();
    };
    window.addEventListener("hashchange", followLink);
    return () => window.removeEventListener("hashchange", followLink);
  }, []);

  return stage && <Studio stage={stage} setStage={setStage} />;
}

// Keep the project, playback and shortcut owners together for the entire editing session.
function Studio({ stage, setStage }: { stage: View; setStage: (view: View) => void }) {
  const [local, setLocal] = useState<boolean | null>(null);
  // A failed status poll must not unmount a local editor and discard unsaved input.
  const updateAccess = useCallback((confirmed: boolean | null) => {
    setLocal((previous) => confirmed ?? previous ?? false);
  }, []);
  const readOnly = local !== true;
  const project = useFilmProject(PLACEHOLDER_FILM, bundledFilmIds, readOnly);
  const { film, commit, notify } = project;

  const shortOnly = film.production?.formats?.length === 1
    ? film.production.formats[0] === "reel"
    : film.soundtrack?.defaultScore?.format === "reel";
  const [choice, setChoice] = useState<{ id: string; format: Format }>();
  const format = choice?.id === film.id ? choice.format : shortOnly ? "reel" : "long";
  const [boothFilm, setBoothFilm] = useState(linkedBoothFilm);
  useEffect(() => {
    const followBooth = () => setBoothFilm(linkedBoothFilm());
    window.addEventListener("hashchange", followBooth);
    return () => window.removeEventListener("hashchange", followBooth);
  }, []);
  const openBooth = () => {
    const url = new URL(window.location.href);
    url.searchParams.set("film", film.id);
    url.hash = "voice-booth";
    window.history.replaceState(null, "", url);
    setBoothFilm(film.id);
  };
  // A finished render is announced, never downloaded: the user presses Download in the export dialog.
  const exportJob = useExportJob(
    useCallback(
      (job: ExportJobSnapshot) => {
        if (job.status === "done") notify("success", `Export ready: ${job.filename}`);
        else if (job.status === "failed") notify("danger", "Export failed. Open Check.");
      },
      [notify],
    ),
  );
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  // The one playhead of the open film: the native preview draws it, the timeline and the shortcuts drive it.
  const preview = usePreviewController();

  /** Surface a rejected timeline edit as a readable, non-blocking message. */
  const handleReject = useCallback((message: string) => notify("warn", message), [notify]);

  const timelineApi = useLayeredTimeline({ film, commit, onReject: handleReject });

  const accent = previewAccent(film);

  /** Change the accent colour on the film itself rather than holding a parallel copy in the shell. */
  const setAccent = useCallback(
    (next: string) => {
      commit({ ...film, accent: next, theme: { ...(film.theme ?? {}), accent: next } }, "Change accent colour");
    },
    [commit, film],
  );

  // The delivered length of the format on screen: the story plus its compulsory end card (src/dl/delivery.ts).
  const deliveredFrames = useMemo(() => {
    try {
      return deliveryTimeline(film, format).totalFrames;
    } catch {
      return project.durationFrames;
    }
  }, [film, format, project.durationFrames]);

  /** Seek the preview and keep the timeline playhead in step. */
  const seekFrame = useCallback(
    (frame: number) => {
      const clamped = Math.max(0, Math.min(deliveredFrames - 1, Math.round(frame)));
      setCurrentFrame(clamped);
      preview.seekToFrame(clamped);
    },
    [deliveredFrames, preview],
  );

  /** Moves the playhead to the start of a scene. */
  const showScene = useCallback(
    (shotId: string) => {
      const start = sceneStart(film, shotId);
      if (start !== null) seekFrame(start);
      // What was chosen on the timeline is not what is spoken about any more.
      setSelectedClipIds([]);
    },
    [film, seekFrame],
  );

  // Keep the shell's frame and playing state in step with the preview's playhead.
  useEffect(() => {
    const offs = [
      preview.onFrameUpdate((frame) => setCurrentFrame(frame)),
      preview.onPlay(() => setIsPlaying(true)),
      preview.onPause(() => setIsPlaying(false)),
      preview.onEnded(() => setIsPlaying(false)),
    ];
    return () => offs.forEach((off) => off());
  }, [preview]);

  // Global shortcuts that are not timeline-specific.
  useEffect(() => {
    if (boothFilm === film.id) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (project.isLoading) return;
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!readOnly) void project.save();
        return;
      }
      if (typing) return;

      // The one owner of undo and redo; no lens registers its own handler for these keys.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (readOnly) return;
        if (e.shiftKey) project.redo();
        else project.undo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        if (!readOnly) project.redo();
        return;
      }
      if (e.key === "]" || e.key === "[") {
        e.preventDefault();
        const idx = STAGES.findIndex((s) => s.id === stage);
        const next = e.key === "]" ? Math.min(STAGES.length - 1, idx + 1) : Math.max(0, idx - 1);
        setStage(STAGES[Math.max(0, next)].id);
        return;
      }
      if (/^[1-4]$/.test(e.key)) {
        e.preventDefault();
        setStage(STAGES[Number(e.key) - 1].id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [project, stage, setStage, readOnly, boothFilm, film.id]);

  const [agentSheetOpen, setAgentSheetOpen] = useState(false);
  const agent = useAgentStatus(agentSheetOpen, updateAccess);
  const [connecting, setConnecting] = useState(false);
  const makers = useConnections(!readOnly, connecting, () => void agent.refresh());
  // A new owner meets the makers once, on the page where films begin; later says no without choosing.
  const [later, setLater] = useState(false);
  const firstStart = makers.first && !later && stage === "films" && !readOnly;
  const [chatHidden, setChatHidden] = useState(() => localStorage.getItem(CHAT_HIDDEN_KEY) === "1");
  /** Shows or hides the chat panel, and keeps it so. */
  const showChat = useCallback((shown: boolean) => {
    setChatHidden(!shown);
    localStorage.setItem(CHAT_HIDDEN_KEY, shown ? "0" : "1");
  }, []);
  // The temporary film shown before one is loaded has no chat.
  const chatFilmId = readOnly || project.isLoading || film === PLACEHOLDER_FILM ? null : film.id;
  const chat = useFilmChat(chatFilmId);
  const { answers, refresh: refreshChat } = chat;
  // A conversation may belong to another maker than the one that works elsewhere, so in a film its own answer counts.
  const status = agent.status && answers !== undefined ? { ...agent.status, chatAgent: answers?.id } : agent.status;
  // Until the server has looked at the makers nobody can say that none is connected.
  const looking = !status?.chatAgent && !makers.problem && (makers.connections === null || makers.connections.some(({ checking }) => checking));
  const trouble = answers && !answers.checking ? whyNot(answers) : null;
  // A choice or a tick moves the chat to another maker, and a run may show that a maker is out of allowance.
  const { refresh: refreshMakers } = makers;
  useEffect(() => refreshChat(), [agent.status?.agent, agent.status?.chatAgent, refreshChat]);
  const seated = answers && `${answers.id} ${answers.state}`;
  useEffect(() => {
    if (seated) refreshMakers();
  }, [seated, refreshMakers]);
  const [pointing, setPointing] = useState(false);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const clearPoint = useCallback(() => setPoint(null), []);
  // Words another page of the Studio puts into the chat's field; the owner still sends them.
  const [readyWords, setReadyWords] = useState<string | null>(null);
  // A spot belongs to the picture it was chosen in.
  useEffect(() => clearPoint(), [currentFrame, format, film.id, clearPoint]);
  useEffect(() => {
    if (!pointing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPointing(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pointing]);
  /** Starts choosing a spot: the film stands still and is on screen. */
  const startPointing = useCallback((on: boolean) => {
    if (on) {
      preview.pause();
      if (stage !== "cut") setStage("cut");
    }
    setPointing(on);
  }, [preview, setStage, stage]);

  /** Puts a moment of the film on screen, standing still. */
  const lookAt = useCallback((second?: number) => {
    preview.pause();
    if (stage !== "cut") setStage("cut");
    if (second !== undefined) seekFrame(second * film.fps);
  }, [preview, stage, setStage, seekFrame, film.fps]);
  const comments = useFilmComments({
    filmId: film.id, chat, atSec: currentFrame / film.fps, format, picture: preview.getContainerNode,
    look: useCallback(() => { setPointing(false); lookAt(); }, [lookAt]),
    goTo: (second, shown) => { setChoice({ id: film.id, format: shown }); lookAt(second); },
    onSend: () => showChat(true),
  });

  // Everything the agent writes for one message is one step in Undo, and so is the new line it speaks when the owner says so.
  const { setChatEdit } = project;
  const editing = chat.working ?? chat.messages.find((message) => message.spoken?.state === "speaking");
  const workingId = editing?.id;
  const workingText = editing?.text;
  useEffect(() => {
    if (!workingId || !workingText) return;
    setChatEdit({ messageId: workingId, label: `"${workingText.slice(0, 40)}"` });
    return () => {
      window.setTimeout(() => setChatEdit(null), CHAT_EDIT_TAIL_MS);
    };
  }, [workingId, workingText, setChatEdit]);
  // A changed drawing is not in film.json, so every settled change asks for the picture again.
  const pictureVersion = chat.messages.filter((message) => message.change).map((message) => `${message.id}${message.change?.undone ? "u" : ""}`).slice(-2).join();

  const scene = useMemo(() => sceneAt(film, currentFrame), [film, currentFrame]);
  const selection = useMemo(() => describeSelection(film, timelineApi.layered.clips, selectedClipIds), [film, timelineApi.layered.clips, selectedClipIds]);
  const atSec = currentFrame / film.fps;
  const name = agentName(readOnly ? null : status);

  /** Opens the Check lens, where Export, Start, Cancel and Download live. Nothing renders until the user presses Start there. */
  const handleExport = useCallback(() => setStage("review"), [setStage]);

  const hasVoiceover = Boolean(film.voiceover?.src);

  const stageFlags = useMemo<Partial<Record<Stage, "warn" | "success">>>(
    () => ({
      script: hasVoiceover ? "success" : "warn",
      ...(hasVoiceover ? {} : { cut: "warn" as const }),
      ...(project.validation.ok ? {} : { review: "warn" as const }),
    }),
    [hasVoiceover, project.validation.ok],
  );

  /** Opens a film from the Films home: the film itself when it has a voice, else its words, where the voice is made. */
  const openFilm = useCallback(
    async (id: string) => {
      const opened = await project.selectFilm(id);
      if (opened) setStage(opened.voiceover?.src ? "cut" : "script");
    },
    [project, setStage],
  );


  return (
    <StudioReadOnly.Provider value={readOnly}>
    <FilmSaveContext.Provider value={project.saveFilm}>
      <span role="status" className="sr-only">{project.isLoading ? "Loading film..." : ""}</span>
      <fieldset disabled={project.isLoading} className="contents">
        <div inert={project.isLoading} className="flex h-screen flex-col overflow-hidden bg-paper text-ink">
          <header className="flex min-h-[68px] shrink-0 flex-wrap items-center justify-between gap-2 py-2 sm:flex-nowrap border-b border-line bg-paper-2 px-3 sm:px-panel">
            <div className="flex min-w-0 items-center">
              <Button tone="ghost" aria-label="Front page" title="Front page" className="h-10 px-0 text-ink hover:bg-transparent" onClick={() => void project.settleBeforeLeaving().then((settled) => settled && openFrontPage())}>
                <Brand />
              </Button>
              <span className="ml-4 hidden min-w-0 truncate border-l border-line pl-4 text-base font-semibold sm:inline" title={film.id}>
                {film.title || film.id}
              </span>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 sm:flex-nowrap sm:gap-2">
              <Button tone="ghost" size="md" iconOnly onClick={project.undo} disabled={readOnly || !project.canUndo} title={project.undoLabel ? `Undo ${project.undoLabel}` : "Undo"} aria-label="Undo">
                <Undo2 className="h-4 w-4" />
              </Button>
              <Button tone="ghost" size="md" iconOnly onClick={project.redo} disabled={readOnly || !project.canRedo} title={project.redoLabel ? `Redo ${project.redoLabel}` : "Redo"} aria-label="Redo">
                <Redo2 className="h-4 w-4" />
              </Button>

              <Button
                size="sm"
                active={!readOnly && !chatHidden && stage !== "films"}
                aria-expanded={readOnly ? agentSheetOpen : !chatHidden}
                onClick={() => {
                  if (readOnly) setAgentSheetOpen(true);
                  else showChat(chatHidden);
                }}
                title={readOnly ? "Agent" : chatHidden ? `Talk to ${name}` : `Hide ${name}`}
              >
                <span aria-hidden className={cn("h-2 w-2 rounded-full", readOnly || !status?.chatAgent ? "bg-ink-mute" : status.running ? "animate-pulse bg-info" : trouble ? "bg-warn" : "bg-success")} />
                <span>{name}</span>
              </Button>

              <Button
                size="md"
                tone="ghost"
                className="max-sm:px-2"
                onClick={openBooth}
                disabled={readOnly || project.isLoading}
                title={readOnly ? "Voice Booth requires local Studio" : "Open Voice Booth for this film"}
              >
                <Mic className="h-4 w-4" />
                <span className="hidden sm:inline">Voice Booth</span>
              </Button>

              <Button
                size="md"
                tone="ghost"
                className="max-sm:px-2"
                onClick={() => void project.save()}
                disabled={readOnly || project.saving}
                title={readOnly ? "Editing requires local Studio" : "Save the project to disk (Cmd+S)"}
              >
                {project.saving ? <Spinner /> : <Save className={project.isDirty ? "h-4 w-4" : "h-4 w-4 text-success"} />}
                <span className="hidden sm:inline">{project.saving ? "Saving" : project.isDirty ? "Save" : "Saved"}</span>
              </Button>

              {!readOnly && exportJob.job && stage !== "review" ? (
                <Button
                  size="sm"
                  tone={exportJob.job.status === "done" ? "success" : exportJob.job.status === "failed" ? "danger" : "select"}
                  onClick={handleExport}
                  title="Export"
                  aria-label="Export"
                >
                  {exportJob.active ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                  <span className="font-mono tabular-nums">
                    {exportJob.active
                      ? `Exporting ${Math.round(exportJob.job.progress * 100)}%`
                      : exportJob.job.status === "done"
                        ? "Export ready"
                        : exportJob.job.status === "failed"
                          ? "Export failed"
                          : "Export cancelled"}
                  </span>
                </Button>
              ) : null}

              <Button size="md" tone="primary" className="max-sm:px-2" disabled={readOnly} onClick={handleExport} title="Export">
                <Download className="h-4 w-4" />
                <span className="hidden sm:inline">Export</span>
              </Button>
            </div>
          </header>

          {local === false ? (
            <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-select-tint px-3 py-2 text-xs text-ink">
              <strong>Read-only</strong>
              <LocalStudioGuide purpose="edit" />
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <LensBar
              lenses={STAGES.map((s) => ({ id: s.id, label: s.label, icon: <s.icon size={21} aria-hidden />, title: s.title }))}
              active={stage}
              flags={stageFlags}
              onSelect={setStage}
            />

            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {project.conflict ? (
                <div
                  role="alert"
                  className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-warn/10 px-3 py-1.5"
                >
                  <p className="min-w-0 font-sans text-xs font-semibold text-ink">
                    Film changed elsewhere. Your edits stay open.
                  </p>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button size="sm" onClick={project.keepMine} title="Keep your version. It replaces the other on next save.">
                      Keep mine
                    </Button>
                    <Button size="sm" onClick={project.takeTheirs} title="Open the other version. Yours stays in Undo.">
                      Use theirs
                    </Button>
                  </div>
                </div>
              ) : null}

              <main key={stage} className="nb-enter flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-paper">
                {project.isLoading ? (
                  <Panel className="m-workspace flex-1 p-panel">
                    <SkeletonRows rows={6} />
                  </Panel>
                ) : (
                  <>
                    {stage === "script" && (
                      <ScriptStage film={film} commit={commit} notify={notify} onGoToCut={() => setStage("cut")}
                        designer={status?.chatAgent ? name : null}
                        onAskForDesign={() => { setReadyWords(DESIGN_REQUEST); showChat(true); }} />
                    )}
                    {stage === "look" && (
                      <LookStage
                        film={film}
                        commit={commit}
                        accent={accent}
                        onAccentChange={setAccent}
                        firstScene={scene}
                        onShowScene={showScene}
                        pictureVersion={`${project.lastSavedAt ?? 0} ${pictureVersion}`}
                      />
                    )}
                    {stage === "cut" && (
                      <EditStage
                        film={film}
                        project={project}
                        api={timelineApi}
                        format={format}
                        onFormatChange={(format) => setChoice({ id: film.id, format })}
                        preview={preview}
                        currentFrame={currentFrame}
                        isPlaying={isPlaying}
                        onSeekFrame={seekFrame}
                        onTogglePlay={preview.toggle}
                        selectedClipIds={selectedClipIds}
                        onSelectionChange={setSelectedClipIds}
                        onReject={handleReject}
                        onGoToScript={() => setStage("script")}
                        pictureVersion={pictureVersion}
                        comments={chatFilmId ? comments : null}
                        pointing={{
                          active: pointing,
                          point,
                          onPoint: (spot) => {
                            setPoint(spot);
                            setPointing(false);
                          },
                        }}
                      />
                    )}
                    {stage === "films" && (
                      <FilmsHome
                        filmIds={project.filmIds}
                        openId={film.id}
                        onOpen={(id) => void openFilm(id)}
                        onStarted={async (newFilm) => {
                          if (!(await project.registerFilm(newFilm))) return false;
                          setStage("script");
                          notify("success", `Film started: ${newFilm.id}`);
                          return true;
                        }}
                      />
                    )}
                    {stage === "review" && (
                      <CheckStage
                        film={film}
                        renderFilm={timelineApi.renderFilm}
                        format={format}
                        durationInFrames={deliveredFrames}
                        validation={project.validation}
                        hasVisibleVisuals={timelineApi.hasVisibleVisuals}
                        exportJob={exportJob}
                        onGoTo={setStage}
                      />
                    )}
                  </>
                )}
              </main>
            </div>
            {chatFilmId && !chatHidden && stage !== "films" ? (
              <FilmChat
                chat={chat}
                comments={comments}
                status={looking ? null : status}
                connections={makers.connections ?? []}
                onSeat={agent.choose}
                film={{
                  id: film.id,
                  label: `At ${clock(atSec)}${scene ? `, scene ${scene}` : ""}`,
                  moment: { atSec, format, ...(selection.length ? { selected: selection } : {}), ...(point ? { point } : {}) },
                  picture: preview.getContainerNode,
                  onWrite: preview.pause,
                  pointing,
                  onPointingChange: startPointing,
                  onPointClear: clearPoint,
                  readyWords,
                  onReadyWordsTaken: () => setReadyWords(null),
                }}
                onSee={lookAt}
                onRecord={openBooth}
                onSettings={() => setConnecting(true)}
                onClose={() => showChat(false)}
              />
            ) : null}
          </div>

          <VoiceBoothModal
            key={film.id}
            open={boothFilm === film.id && !project.isLoading && !readOnly}
            shortOnly={shortOnly}
            filmId={film.id}
            filmTitle={film.title}
            initialScript=""
            readOnly={readOnly}
            onClose={() => { setBoothFilm(null); setStage(stage); chat.refresh(); }}
            onNotify={notify}
          />

          {connecting || firstStart ? (
            <Connect
              connections={makers.connections}
              problem={makers.problem}
              first={firstStart && !connecting}
              onEnable={(id, enabled) => void makers.enable(id, enabled)}
              onAuthMode={(id, authMode) => void makers.payWith(id, authMode)}
              onSignIn={(id) => void makers.signIn(id)}
              onStopSignIn={(id) => void makers.stopSignIn(id)}
              onCheck={(id) => void makers.check(id)}
              aside={connecting
                ? <Button tone="ghost" size="md" className="-ml-4" onClick={() => { setConnecting(false); setAgentSheetOpen(true); }}>What they did</Button>
                : <Button tone="ghost" size="md" className="-ml-4" onClick={() => setLater(true)}>Later</Button>}
              onDone={() => { if (connecting) setConnecting(false); else void makers.start(); }}
            />
          ) : null}

          <AgentSheet agent={agent} open={agentSheetOpen} onClose={() => setAgentSheetOpen(false)} />

          <ToastStack toasts={project.toasts} onDismiss={project.dismissToast} />
        </div>
      </fieldset>
    </FilmSaveContext.Provider>
    </StudioReadOnly.Provider>
  );
}
