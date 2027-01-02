/**
 * File Description: The Studio. One page for a film: the conversation about it at the left, the film and its timeline at the right, with Script beside it, Test Swim over the film workspace, and Settings behind the header gear. It keeps the project, the undo stack, the timeline and the playback from page to page.
 * Inputs and outputs: application props and state -> the start page with the films, or one film.
 * Used by: editor/src/main.tsx.
 */

import { filmHasTiming } from "../../src/dl/productionControls";
import { whyNotShown } from "../../src/dl/whyNotShown";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, X } from "lucide-react";
import type { Film } from "../../src/dl/schema";
import type { LineToRecord } from "../../backend/ownVoice";
import type { VoiceBoothAttachResult } from "../../backend/audio/voiceBooth/boothTypes";
import { whoWorksLine } from "./components/team/teamModels";
import { PLACEHOLDER_FILM } from "./state/placeholderFilm";
import { useFilmProject } from "./state/useFilmProject";
import { useUndo } from "./state/useUndo";
import { StudioReadOnly, isHostedStudio } from "./state/studioAccess";
import { LocalStudioGuide } from "./components/shell/LocalStudioGuide";
import { FilmSaveContext } from "./state/FilmSaveContext";
import { useLayeredTimeline } from "./state/useLayeredTimeline";
import { Button, Panel, SkeletonRows, ToastStack } from "./components/ui";
import { StudioHeader } from "./components/shell/StudioHeader";
import { UndoWindow } from "./components/shell/UndoWindow";
import { StudioPath } from "./components/shell/StudioPath";
import { FilmsHome } from "./components/shell/FilmsHome";
import { AgentSheet } from "./components/shell/AgentSheet";
import { FishTank } from "./components/team/FishTank";
import { FilmChat } from "./components/chat/FilmChat";
import { sceneAt } from "./components/chat/filmWords";
import { formatTimecode } from "./utils/time";
import { ScriptStage } from "./screens/ScriptStage";
import type { PaperScriptUndo } from "./components/paper/usePaperScripts";
import { EditStage } from "./screens/EditStage";
import { TestSwimOverlay } from "./components/testSwim/TestSwimOverlay";
import { StudioSettings } from "./components/settings/StudioSettings";
import { useExportJob } from "./state/useExportJob";
import { useTestSwim } from "./state/useTestSwim";
import { useFilmComments } from "./state/useFilmComments";
import { useStudioMakers } from "./state/useStudioMakers";
import { openFrontPage, useStudioView, type View } from "./state/useStudioNavigation";
import { useStudioPlayback } from "./state/useStudioPlayback";
import { useStudioShortcuts } from "./state/useStudioShortcuts";
import { ChatEdge } from "./components/chat/ChatEdge";
import { ChatOpener } from "./components/chat/ChatOpener";
import { useShownScript } from "./state/useShownScript";
import { VersionsShelf } from "./components/versions/VersionsShelf";
import { useFilmVersions } from "./state/useFilmVersions";
import { WordsPage } from "./components/team/WordsPage";
import { FilmProcessingScreen } from "./components/film/FilmProcessingScreen";
import { deriveFilmScreen, makeFilmWishPrompt } from "./components/film/filmProcessingState";
import {
  hasNewStoryboardActivity,
  storyboardChangeKey,
  storyboardInitiallySeenKey,
} from "../../src/storyboard/storyboardSlots";
import { StoryboardView } from "./components/storyboard/StoryboardView";
import { useStoryboard } from "./state/useStoryboard";
import type { ExportJobSnapshot } from "../../backend/exportJobTypes";

/**
 * The project list comes from the dev server at runtime. The editor deliberately does not import
 * the generated film modules: doing so makes Vite treat every autosave (which rewrites those
 * modules) as a source change and hot-reloads the whole page out from under the user.
 */
const bundledFilmIds: string[] = [PLACEHOLDER_FILM.id];

/** What the script page puts into the chat once the scenes are built or when Short lines changed. */
const DESIGN_REQUEST = "The scenes are built. Please design them.";
const SHORT_DESIGN_REQUEST = "The Short script and voice were updated. Please design scenes for the Short's changed lines.";

const HostedStudio = lazy(() => import("./screens/HostedStudio.tsx"));

// Hosted /studio/ serves the finished example film without waking the backend; local Studio opens the full editor.
export default function App() {
  if (isHostedStudio()) {
    return (
      <Suspense fallback={<div className="h-screen bg-paper" />}>
        <HostedStudio />
      </Suspense>
    );
  }
  return <LocalApp />;
}

// Follow the view in the address and keep Studio mounted from view to view.
function LocalApp() {
  const { stage, setStage } = useStudioView();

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
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const onActiveFilmRemoved = useCallback(
    (_deletedId: string, replacement: Film | null) => {
      if (stageRef.current === "films") return;
      if (replacement) {
        setStage(filmHasTiming(replacement) ? "cut" : "script");
      } else {
        setStage("films");
      }
    },
    [setStage],
  );
  const project = useFilmProject(PLACEHOLDER_FILM, bundledFilmIds, readOnly, onActiveFilmRemoved);
  const { film, commit, notify } = project;
  const [scriptUndo, setScriptUndo] = useState<PaperScriptUndo | null>(null);
  const [filmsView, setFilmsView] = useState<"list" | "calendar">("list");
  const [filmsResetSeq, setFilmsResetSeq] = useState(0);
  const openRecord = useCallback(() => setStage("script"), [setStage]);

  // If the Studio loaded with zero films while pointed at a film stage, land cleanly on the empty start page.
  useEffect(() => {
    if (!project.isLoading && project.filmIds.length === 0 && stage !== "films") {
      setStage("films");
    }
  }, [project.isLoading, project.filmIds.length, stage, setStage]);
  // A finished render is announced, never downloaded: the user presses Download in the export dialog.
  const exportJob = useExportJob(
    film === PLACEHOLDER_FILM ? null : film.id,
    useCallback(
      (job: ExportJobSnapshot) => {
        if (job.status === "done") notify("success", `Export ready: ${job.filename}`);
        else if (job.status === "failed") notify("danger", "Export failed. Open Export.");
      },
      [notify],
    ),
  );

  /** Surface a rejected timeline edit as a readable, non-blocking message. */
  const handleReject = useCallback((message: string) => notify("warn", message), [notify]);

  const timelineApi = useLayeredTimeline({ film, commit, onReject: handleReject });
  const filmShortOnly = film.production?.formats?.length === 1
    ? film.production.formats[0] === "reel"
    : film.soundtrack?.defaultScore?.format === "reel";
  const longReady = filmHasTiming(film);
  const hasOwnShort = Boolean(project.reelFilm && filmHasTiming(project.reelFilm));
  const shortReady = filmShortOnly
    ? (longReady || hasOwnShort)
    : hasOwnShort
      ? true
      : longReady && !project.longOwnVoice;
  const {
    shortOnly, format, selectFormat, selectedClipIds, setSelectedClipIds,
    currentFrame, isPlaying, preview, deliveredFrames,
    seekFrame, lookAt, watchFrom, scene, selection,
  } = useStudioPlayback({
    film,
    reelFilm: hasOwnShort ? project.reelFilm : null,
    longReady,
    shortReady,
    durationFrames: project.durationFrames,
    clips: timelineApi.layered.clips,
    stage,
    setStage,
  });
  const activeFormatReady = format === "long" ? longReady : shortReady;
  const otherFormatReady = format === "long" ? shortReady : longReady;
  const activeRenderFilm = format === "reel" && hasOwnShort ? project.reelFilm! : timelineApi.renderFilm;

  const studioMakers = useStudioMakers({
    film,
    stage,
    readOnly,
    isLoading: project.isLoading,
    placeholderFilm: PLACEHOLDER_FILM,
    updateAccess,
    setChatEdit: project.setChatEdit,
  });
  const {
    agent, makers, chat, team, maker, chatFilmId, chatHidden, showChat,
    waitingScript, atWork, pictureVersion, changed, readyWords, setReadyWords,
    agentSheetOpen, setAgentSheetOpen, tank, openTank, closeTank, setTankMode, startWho, startMode, teamPicked, setStartWho,
    setLater, firstStart,
  } = studioMakers;
  const { name, seat, trouble, wish } = maker;
  const script = useShownScript(film.id, chat.messages, stage === "script");
  const latestWish = team.wishes.at(-1) ?? null;
  const [readyDismissedForWishId, setReadyDismissedForWishId] = useState<string | null>(null);
  const [roughDraftFor, setRoughDraftFor] = useState<{ filmId: string; format: "long" | "reel" } | null>(null);
  const [versionPictureBump, setVersionPictureBump] = useState(0);
  const versions = useFilmVersions(
    film === PLACEHOLDER_FILM ? "" : film.id,
    project,
    readOnly,
    project.versionsVersion,
    useCallback(() => {
      setVersionPictureBump((n) => n + 1);
      setRoughDraftFor(null);
      setReadyDismissedForWishId(latestWish?.lead.id ?? null);
    }, [latestWish]),
  );
  const undo = useUndo(project, chat, team, readOnly, versions.versionUndo);
  useStudioShortcuts({
    isLoading: project.isLoading,
    readOnly,
    stage,
    setStage,
    save: project.save,
    askUndo: undo.ask,
  });

  const comments = useFilmComments({
    film, chat, frame: currentFrame, playing: isPlaying, lastFrame: deliveredFrames - 1, format, preview,
    look: useCallback(() => lookAt(), [lookAt]),
    goTo: (second, shown) => { selectFormat(shown); lookAt(second); },
    onSend: () => showChat(true),
  });

  const made = longReady || shortReady;
  const bothShapes = !shortOnly && film.production?.formats?.length !== 1;
  const [linesToRecord, setLinesToRecord] = useState<LineToRecord[]>([]);
  const [seenWorkingWishId, setSeenWorkingWishId] = useState<string | null>(null);
  const [attachNotice, setAttachNotice] = useState<{ filmId: string; result: VoiceBoothAttachResult } | null>(null);
  const [teamRefused, setTeamRefused] = useState<{ filmId: string; message: string } | null>(null);
  const [startingTeam, setStartingTeam] = useState(false);
  const [seenStoryboard, setSeenStoryboard] = useState<{ scope: string; key: string | null } | null>(null);

  // Track active production wishes seen working in this session so completion transitions cleanly to "Your film is ready".
  useEffect(() => {
    if (wish && (wish.lead.state === "working" || wish.lead.state === "waiting")) {
      setSeenWorkingWishId(wish.lead.id);
      setTeamRefused(null);
    }
  }, [wish]);

  // Reset per-film transient overlays when switching films.
  useEffect(() => {
    setRoughDraftFor(null);
    setReadyDismissedForWishId(null);
    setSeenWorkingWishId(null);
    setAttachNotice((prev) => (prev?.filmId === film.id ? prev : null));
    setTeamRefused((prev) => (prev?.filmId === film.id ? prev : null));
  }, [film.id]);

  // Keep lines still missing the owner's voice in sync for the Film processing screen.
  useEffect(() => {
    if (film === PLACEHOLDER_FILM || stage !== "cut") return;
    let alive = true;
    void fetch(`/api/voice-booth/lines?filmId=${encodeURIComponent(film.id)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ linesToRecord?: LineToRecord[] }>) : null))
      .then((data) => {
        if (!alive) return;
        setLinesToRecord(Array.isArray(data?.linesToRecord) ? data.linesToRecord : []);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [film, stage, project.lastSavedAt, pictureVersion, attachNotice]);

  const activeFormatLinesMissing = useMemo(
    () =>
      format === "reel"
        ? linesToRecord.filter((line) => line.short === true).length
        : linesToRecord.filter((line) => !line.short).length,
    [format, linesToRecord],
  );
  const showWordsPage = Boolean(
    stage === "cut" &&
      wish &&
      waitingScript &&
      // A film without a voice needs nothing before the yes, and is read on the same page.
      (waitingScript.needs === "nothing" ? !waitingScript.spoken : !(activeFormatReady && activeFormatLinesMissing === 0)),
  );
  const missingVoiceFault = useMemo(
    () => (activeFormatReady ? null : whyNotShown(activeRenderFilm)),
    [activeFormatReady, activeRenderFilm],
  );
  const watchingRoughDraft = roughDraftFor?.filmId === film.id && roughDraftFor.format === format;
  const activeTeamRefused = teamRefused?.filmId === film.id ? teamRefused.message : null;
  const filmScreen = useMemo(
    () =>
      deriveFilmScreen({
        film,
        reelFilm: hasOwnShort ? project.reelFilm : null,
        format,
        shortOnly,
        formatReady: activeFormatReady,
        otherFormatReady,
        linesToRecordCount: activeFormatLinesMissing,
        openWish: wish,
        latestWish,
        hasMaker: maker.hasMaker,
        makerMissing: maker.missing,
        makerConnecting: maker.connecting,
        makerTrouble: trouble,
        teamRefused: activeTeamRefused,
        fault: missingVoiceFault,
        watchingRoughDraft,
        readyDismissedForWishId,
        seenWorkingWishId,
      }),
    [
      film,
      hasOwnShort,
      project.reelFilm,
      format,
      shortOnly,
      activeFormatReady,
      otherFormatReady,
      activeFormatLinesMissing,
      wish,
      latestWish,
      maker.hasMaker,
      maker.missing,
      maker.connecting,
      trouble,
      activeTeamRefused,
      missingVoiceFault,
      watchingRoughDraft,
      readyDismissedForWishId,
      seenWorkingWishId,
    ],
  );
  const teamStamp = team.wishes.map(({ lead, jobs }) => [lead, ...jobs].map((w) => `${w.id}:${w.state}`).join(",")).join("|");
  const chatStamp = chat.messages.map((m) => `${m.id}:${m.state}`).join("|");
  const storyboard = useStoryboard(
    film === PLACEHOLDER_FILM ? null : film.id,
    format,
    readOnly,
    `${project.lastSavedAt ?? 0}:${pictureVersion}:${teamStamp}:${chatStamp}`,
  );
  const storyboardPending = Boolean(
    storyboard.stop?.required &&
      storyboard.stop.needs !== "ready" &&
      (storyboard.stop.state === "review" ||
        storyboard.stop.state === "drawing" ||
        storyboard.stop.state === "revising" ||
        storyboard.stop.state === "failed" ||
        (storyboard.stop.state === "idle" &&
          activeFormatReady &&
          activeFormatLinesMissing === 0 &&
          Boolean(
            wish &&
              (wish.lead.state === "working" || wish.lead.state === "waiting" || wish.lead.state === "needs_you") &&
              !wish.lead.readyToExport &&
              !wish.lead.script,
          ))),
  );
  const storyboardScope = `${film.id}:${format}`;
  useEffect(() => {
    if (!storyboard.stop) return;
    if (stage === "storyboard") {
      const currentKey = storyboardChangeKey(storyboard.stop);
      setSeenStoryboard((prev) =>
        prev?.scope === storyboardScope && prev.key === currentKey ? prev : { scope: storyboardScope, key: currentKey },
      );
      return;
    }
    setSeenStoryboard((prev) =>
      prev?.scope === storyboardScope ? prev : { scope: storyboardScope, key: storyboardInitiallySeenKey(storyboard.stop) },
    );
  }, [stage, storyboard.stop, storyboardScope]);

  const seenStoryboardKey = seenStoryboard?.scope === storyboardScope ? seenStoryboard.key : storyboardInitiallySeenKey(storyboard.stop);
  const storyboardHasNew = hasNewStoryboardActivity(storyboard.stop, seenStoryboardKey, stage === "storyboard");

  // Storyboard lives on its own tab (#storyboard) and never jumps over Script or Film by itself.
  const showStoryboard = stage === "storyboard";
  const showProcessingScreen = stage === "cut" && !showWordsPage && filmScreen.mode === "processing" && !versions.viewing;
  const activeAttachNotice =
    attachNotice &&
    attachNotice.filmId === film.id &&
    (Boolean(attachNotice.result.keptPreviousPath) ||
      attachNotice.result.captions.status === "out-of-date" ||
      attachNotice.result.captions.status === "saved" ||
      attachNotice.result.needsScenes === true)
      ? attachNotice.result
      : null;

  const handleStartTeamFromFilm = useCallback(async () => {
    if (startingTeam || readOnly) return;
    setStartingTeam(true);
    try {
      const refused = await team.start(makeFilmWishPrompt(format, shortOnly, film.production?.voice === "off"), film.id, undefined, { scriptAccepted: true });
      if (refused) {
        setTeamRefused({ filmId: film.id, message: refused });
      } else {
        setTeamRefused(null);
        setRoughDraftFor(null);
        setReadyDismissedForWishId(null);
      }
    } finally {
      setStartingTeam(false);
    }
  }, [film.id, film.production?.voice, format, readOnly, shortOnly, startingTeam, team]);

  const handleWatchFinished = useCallback(() => {
    const readyId = filmScreen.mode === "processing" ? filmScreen.view.wish?.lead.id ?? null : null;
    if (readyId) setReadyDismissedForWishId(readyId);
    if (wish?.lead.state === "needs_you" && wish.lead.readyToExport) {
      void team.agree(wish.lead.id);
    }
  }, [filmScreen, team, wish]);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [swimOpenReq, setSwimOpenReq] = useState<{ exportFirst: boolean; seq: number }>({ exportFirst: false, seq: 0 });
  const [savedFrameBeforeSwim, setSavedFrameBeforeSwim] = useState<{ filmId: string; frame: number } | null>(null);
  const swimJumpedRef = useRef(false);
  const wasSwimOpenRef = useRef(false);
  const latestFrameRef = useRef(currentFrame);
  useEffect(() => {
    latestFrameRef.current = currentFrame;
  }, [currentFrame]);
  const swimChangeStamp = `${project.lastSavedAt ?? 0}:${pictureVersion}:${teamStamp}:${chatStamp}`;
  const testSwim = useTestSwim(film === PLACEHOLDER_FILM ? "" : film.id, format, readOnly, swimChangeStamp);
  const swimOverlayOpen = stage === "cut" && !showWordsPage && testSwim.open && !testSwim.minimized;
  const workspaceCovered = settingsOpen || swimOverlayOpen;

  // Opening Settings or Test Swim closes every floating workspace popup (timeline comments, marks, captions, scouts).
  const dismissComments = comments.dismiss;
  useEffect(() => {
    if (workspaceCovered) dismissComments();
  }, [workspaceCovered, dismissComments]);

  // Keep the chat moment frozen while Test Swim moves the preview, and restore the playhead on close unless "Go to m:ss" was used.
  useEffect(() => {
    const wasOpen = wasSwimOpenRef.current;
    wasSwimOpenRef.current = swimOverlayOpen;
    if (swimOverlayOpen && !wasOpen) {
      swimJumpedRef.current = false;
      setSavedFrameBeforeSwim((prev) => (prev && prev.filmId === film.id ? prev : { filmId: film.id, frame: latestFrameRef.current }));
    } else if (!swimOverlayOpen && wasOpen) {
      const toRestore = savedFrameBeforeSwim;
      setSavedFrameBeforeSwim(null);
      if (!swimJumpedRef.current && toRestore && toRestore.filmId === film.id) {
        seekFrame(toRestore.frame);
      }
      swimJumpedRef.current = false;
    }
  }, [swimOverlayOpen, savedFrameBeforeSwim, film.id, seekFrame]);

  const openTestSwim = useCallback((exportFirst = false) => {
    setSettingsOpen(false);
    dismissComments();
    if (!swimOverlayOpen && film !== PLACEHOLDER_FILM) {
      swimJumpedRef.current = false;
      setSavedFrameBeforeSwim({ filmId: film.id, frame: latestFrameRef.current });
    }
    setSwimOpenReq((prev) => ({ exportFirst, seq: prev.seq + 1 }));
    if (stage !== "cut") setStage("cut");
    testSwim.setMinimized(false);
    testSwim.setOpen(true);
  }, [stage, setStage, testSwim, dismissComments, swimOverlayOpen, film]);

  const handleRunCheckFromProcessing = useCallback(() => {
    const readyId = filmScreen.mode === "processing" ? filmScreen.view.wish?.lead.id ?? null : null;
    if (readyId) setReadyDismissedForWishId(readyId);
    openTestSwim(false);
  }, [filmScreen, openTestSwim]);

  const handleExportFromProcessing = useCallback(() => {
    const readyId = filmScreen.mode === "processing" ? filmScreen.view.wish?.lead.id ?? null : null;
    if (readyId) setReadyDismissedForWishId(readyId);
    if (wish?.lead.state === "needs_you" && wish.lead.readyToExport) {
      void team.agree(wish.lead.id);
    }
    openTestSwim(true);
  }, [filmScreen, openTestSwim, team, wish]);

  /** Opens a film from the Films home: the film itself when it has timing, otherwise its script. */
  const openFilm = useCallback(
    async (id: string) => {
      setSettingsOpen(false);
      testSwim.setOpen(false);
      const opened = await project.selectFilm(id);
      if (opened) setStage(filmHasTiming(opened) ? "cut" : "script");
    },
    [project, setStage, testSwim],
  );
  const inFilm = stage !== "films";
  const chatShown = Boolean(chatFilmId) && !chatHidden && inFilm;
  const chatFrame = swimOverlayOpen && savedFrameBeforeSwim?.filmId === film.id ? savedFrameBeforeSwim.frame : currentFrame;
  const chatAtSec = chatFrame / film.fps;
  const chatScene = swimOverlayOpen && savedFrameBeforeSwim?.filmId === film.id ? sceneAt(film, chatFrame) : scene;

  return (
    <StudioReadOnly.Provider value={readOnly}>
    <FilmSaveContext.Provider value={project.saveFilm}>
      <span role="status" className="sr-only">{project.isLoading ? "Loading film..." : ""}</span>
      <fieldset disabled={project.isLoading} className="contents">
        <div inert={project.isLoading} className="flex h-screen flex-col overflow-hidden bg-paper text-ink">
          <StudioHeader
            chatAside={Boolean(chatFilmId) && inFilm}
            project={project}
            undo={undo}
            scriptUndo={scriptUndo}
            stage={stage}
            readOnly={readOnly}
            format={format}
            made={made}
            hasShape={(made && stage === "cut") || stage === "storyboard"}
            storyboardHasNew={storyboardHasNew}
            onFormat={selectFormat}
            talk={chatShown ? null : {
              name,
              tone: maker.headerTone,
              title: readOnly ? "Agent" : inFilm ? `Talk to ${name}` : "Who makes your films",
              onOpen: () => {
                if (readOnly) setAgentSheetOpen(true);
                else if (inFilm) showChat(true);
                else openTank();
              },
            }}
            swimSnapshot={testSwim.snapshot}
            swimActive={testSwim.active}
            swimOpen={testSwim.open && !testSwim.minimized}
            onTestSwim={() => openTestSwim(false)}
            settingsOpen={settingsOpen}
            onSettings={() => setSettingsOpen((prev) => {
              if (!prev) dismissComments();
              return !prev;
            })}
            versionsOpen={versions.open}
            versionsCount={versions.versions.length}
            onVersions={() => {
              setSettingsOpen(false);
              if (stage !== "cut") setStage("cut");
              versions.toggleOpen();
            }}
            exportJob={exportJob.job}
            exporting={exportJob.active}
            exportDisabledReason={
              !made
                ? "Record the film's voice before exporting"
                : showWordsPage
                  ? "Approve the script before exporting"
                  : storyboardPending
                    ? "Approve the storyboard before exporting"
                    : null
            }
            onExport={() => openTestSwim(true)}
            onOpen={(next) => {
              setSettingsOpen(false);
              if (next !== "cut") testSwim.setOpen(false);
              if (next === "films") setFilmsResetSeq((n) => n + 1);
              setStage(next);
            }}
            onFrontPage={() => void project.settleBeforeLeaving().then((settled) => settled && openFrontPage())}
          />

          {local === false ? (
            <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-select-tint px-3 py-2 text-xs text-ink">
              <strong>Read-only</strong>
              <LocalStudioGuide purpose="edit" />
            </div>
          ) : null}

          {inFilm && !project.isLoading && !made && !showProcessingScreen && !showStoryboard && (stage !== "cut" || !wish) ? (
            <StudioPath stage={stage} made={made} working={Boolean(chat.working)} readOnly={readOnly} onOpen={setStage} />
          ) : null}

          <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
            {chatFilmId && inFilm && chatHidden ? <ChatOpener name={name} state={maker.word} tone={maker.chatTone} onOpen={() => showChat(true)} /> : null}
            {chatShown ? (
              <div inert={settingsOpen} aria-hidden={settingsOpen || undefined} className="contents">
                <FilmChat
                  chat={chat}
                  comments={comments}
                  maker={maker}
                  connections={makers.connections ?? []}
                  onSeat={agent.choose}
                  film={{
                    id: film.id,
                    label: `At ${formatTimecode(chatAtSec)}${chatScene ? `, scene ${chatScene}` : ""}`,
                    moment: { atSec: chatAtSec, format, ...(selection.length ? { selected: selection } : {}), ...(stage === "script" ? { script: script.tab === "reel" ? "short" as const : "full" as const } : {}) },
                    picture: preview.getContainerNode,
                    onWrite: preview.pause,
                    readyWords,
                    onReadyWordsTaken: () => setReadyWords(null),
                  }}
                  onSee={lookAt}
                  onWatch={watchFrom}
                  onOpenScript={(shape) => { setStage("script"); script.show(shape); }}
                  onUndo={undo.askMessage}
                  team={team}
                  shownElsewhereWorkIds={
                    showProcessingScreen && filmScreen.mode === "processing"
                      ? [filmScreen.view.asking?.work.id, filmScreen.view.stuck?.work.id, filmScreen.view.needsRoom?.work.id].filter((id): id is string => Boolean(id))
                      : undefined
                  }
                  onOpenTank={openTank}
                  onUndoWork={undo.askWork}
                  onWords={() => setStage("cut")}
                  onOpenStoryboard={() => setStage("storyboard")}
                  onExport={() => openTestSwim(true)}
                  onRecord={openRecord}
                  onClose={() => showChat(false)}
                />
                <ChatEdge />
              </div>
            ) : null}
            <div inert={settingsOpen} aria-hidden={settingsOpen || undefined} className="flex min-h-0 min-w-0 flex-1 flex-col">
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

              <main key={stage} className="nb-enter @container/film relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-paper">
                {project.isLoading ? (
                  <Panel className="m-workspace flex-1 p-panel">
                    <SkeletonRows rows={6} />
                  </Panel>
                ) : (
                  <>
                    {stage === "script" && (
                      <ScriptStage
                        film={film}
                        reelFilm={project.reelFilm}
                        shortOnly={shortOnly}
                        bothShapes={bothShapes}
                        initialShape={format}
                        teamWaits={waitingScript !== undefined && waitingScript.needs !== "nothing"}
                        commit={commit}
                        onRefreshFilm={project.refreshFilm}
                        onGoToCut={() => {
                          setRoughDraftFor(null);
                          setStage("cut");
                        }}
                        onBeforeAttach={() => project.markOwnUpdate(10_000)}
                        onAttachNotice={(result) => {
                          project.markOwnUpdate(10_000);
                          setAttachNotice({ filmId: film.id, result });
                          if (result.teamRefused) {
                            setTeamRefused({ filmId: film.id, message: result.teamRefused });
                          } else if (result.teamStarted || result.teamGoesOn) {
                            setTeamRefused(null);
                          }
                        }}
                        onSelectFormat={selectFormat}
                        designer={maker.hasMaker ? name : null}
                        onAskForDesign={(shape) => {
                          setReadyWords(shape === "reel" ? SHORT_DESIGN_REQUEST : DESIGN_REQUEST);
                          showChat(true);
                        }}
                        onNotify={notify}
                        onUndoHandle={setScriptUndo}
                        onShape={script.setTab}
                        wanted={script.wanted}
                        onShown={script.shown}
                      />
                    )}
                    {showWordsPage && wish && waitingScript ? (
                      <WordsPage key={film.id} film={film} script={waitingScript} chatOpen={chatShown} onYes={(mark) => team.agree(wish.lead.id, mark)} onRecord={openRecord} />
                    ) : null}
                    {stage === "cut" && !showWordsPage && activeAttachNotice ? (
                      <div
                        role="status"
                        data-testid="vb-attached"
                        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-paper-2 px-4 py-2 font-sans text-xs text-ink"
                      >
                        <span className="min-w-0 flex-1">
                          {activeAttachNotice.keptPreviousPath ? "Earlier narration kept. " : ""}
                          {activeAttachNotice.captions.message}
                        </span>
                        <Button
                          size="xs"
                          tone="ghost"
                          iconOnly
                          aria-label="Dismiss notice"
                          onClick={() => setAttachNotice(null)}
                        >
                          <X className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      </div>
                    ) : null}
                    {stage === "cut" && !showWordsPage && !showStoryboard && storyboard.stop?.stale?.changed ? (
                      <div
                        role="status"
                        data-testid="storyboard-stale-notice"
                        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-warn/10 px-4 py-2 font-sans text-xs text-ink"
                      >
                        <span className="min-w-0 flex-1 font-medium">
                          {storyboard.stop.stale.message}
                        </span>
                        {storyboard.stop.frames.length > 0 ? (
                          <Button
                            size="xs"
                            tone="default"
                            onClick={() => setStage("storyboard")}
                            data-testid="open-stale-storyboard"
                          >
                            View storyboard
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                    {showStoryboard ? (
                      storyboard.stop ? (
                        <StoryboardView
                          stop={storyboard.stop}
                          wish={wish}
                          chatWorking={Boolean(chat.working)}
                          busy={storyboard.busy}
                          error={storyboard.error}
                          imageUrl={storyboard.imageUrl}
                          onSaveComment={storyboard.saveComment}
                          onRevise={async () => {
                            await storyboard.revise();
                          }}
                          onApprove={async () => {
                            await storyboard.approve();
                            setStage("cut");
                          }}
                          onSkip={async () => {
                            await storyboard.skip();
                            setStage("cut");
                          }}
                          onRetry={storyboard.retry}
                          onStopTeam={(lead) => void team.stop(lead.id)}
                          onInstead={(job, chosenAgent, model) => void team.instead(job, chosenAgent, model)}
                          onConnectMaker={() => openTank({ step: "makers" })}
                        />
                      ) : (
                        <Panel className="m-workspace flex-1 p-panel">
                          <SkeletonRows rows={4} />
                        </Panel>
                      )
                    ) : null}
                    {showProcessingScreen && filmScreen.mode === "processing" ? (
                      <div className="flex min-h-0 min-w-0 flex-1 @max-[740px]/film:flex-col">
                        <FilmProcessingScreen
                          ownClip={film.voiceover?.voice === "own-clip"}
                          filmId={film.id}
                          view={filmScreen.view}
                          onGoToScript={openRecord}
                          onOpenStoryboard={() => setStage("storyboard")}
                          onSelectFormat={selectFormat}
                          onWatchRoughDraft={() => setRoughDraftFor({ filmId: film.id, format })}
                          onWatchFinished={handleWatchFinished}
                          onRunCheck={handleRunCheckFromProcessing}
                          onExport={handleExportFromProcessing}
                          onStartTeam={() => void handleStartTeamFromFilm()}
                          onStopTeam={(lead) => void team.stop(lead.id)}
                          onAnswer={(work, text) => void team.answer(work.id, text)}
                          onInstead={(job, chosenAgent, model) => void team.instead(job, chosenAgent, model)}
                          onCheckAgain={(work) => void team.checkAgain(work.id)}
                          onConnectMaker={() => {
                            setTeamRefused(null);
                            openTank({ step: "makers" });
                          }}
                          startingTeam={startingTeam}
                          crew={team.team && seat ? whoWorksLine(team.team, makers.connections ?? []) : null}
                        />
                        {!readOnly && versions.open ? (
                          <VersionsShelf
                            film={film}
                            reelFilm={hasOwnShort ? project.reelFilm : null}
                            durationSec={project.durationSec}
                            pictureKey={`${pictureVersion}-${versionPictureBump}-${project.cleanRev}`}
                            versions={versions}
                            onPauseLive={preview.pause}
                          />
                        ) : null}
                      </div>
                    ) : null}
                    {stage === "cut" && !showWordsPage && !showStoryboard && (filmScreen.mode === "editor" || versions.viewing) && (
                      <>
                        {filmScreen.mode === "editor" && filmScreen.roughDraftBanner ? (
                          <div
                            role="status"
                            data-testid="rough-draft-banner"
                            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-select-tint px-4 py-2 font-sans text-xs text-ink"
                          >
                            <span className="min-w-0 flex-1 font-medium">
                              {filmScreen.roughDraftBanner.status}
                            </span>
                            <Button
                              size="xs"
                              tone="default"
                              onClick={() => setRoughDraftFor(null)}
                              data-testid="back-to-progress"
                            >
                              <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
                              Back to progress
                            </Button>
                          </div>
                        ) : null}
                        <EditStage
                          film={film}
                          reelFilm={hasOwnShort ? project.reelFilm : null}
                          formatReady={activeFormatReady}
                          otherFormatReady={otherFormatReady}
                          onSelectFormat={selectFormat}
                          project={project}
                          api={timelineApi}
                          format={format}
                          preview={preview}
                          currentFrame={currentFrame}
                          isPlaying={isPlaying}
                          onSeekFrame={seekFrame}
                          onTogglePlay={preview.toggle}
                          selectedClipIds={selectedClipIds}
                          onSelectionChange={setSelectedClipIds}
                          onReject={handleReject}
                          onGoTo={setStage}
                          onRecord={openRecord}
                          changed={changed}
                          atWork={atWork}
                          teamMakes={wish !== null}
                          working={Boolean(maker.teamWorks || maker.editing)}
                          pictureVersion={`${pictureVersion}-${versionPictureBump}`}
                          versions={versions}
                          comments={chatFilmId && !workspaceCovered ? comments : null}
                          covered={workspaceCovered}
                        />
                      </>
                    )}
                    {stage === "films" && (
                      <FilmsHome
                        view={filmsView}
                        onView={setFilmsView}
                        filmIds={project.filmIds}
                        openId={film === PLACEHOLDER_FILM ? "" : film.id}
                        onOpen={(id) => void openFilm(id)}
                        onSyncFilms={project.syncFilmList}
                        filmListVersion={project.filmListVersion}
                        resetSeq={filmsResetSeq}
                        notify={notify}
                        agent={seat ? name : null}
                        who={startWho}
                        teamPicked={teamPicked}
                        seat={seat}
                        team={team.team}
                        trouble={trouble}
                        connections={makers.connections ?? []}
                        onOpenTeam={() => openTank({ step: "team", mode: startMode, onMode: setStartWho })}
                        onStarted={async (newFilm, forTeam, source, options) => {
                          if (!(await project.registerFilm(newFilm))) return false;
                          // A team of several models works on a film only when the owner picked the team for it.
                          const unpicked = forTeam === null || !teamPicked ? null : await team.adopt(newFilm.id);
                          const refused =
                            forTeam === null
                              ? null
                              : unpicked ??
                                (await team.start(
                                  `Make a film from this:\n\n${forTeam}`,
                                  newFilm.id,
                                  undefined,
                                  options?.scriptAccepted ? { scriptAccepted: true } : undefined,
                                ));
                          if (refused) notify("danger", refused);
                          if (forTeam !== null) showChat(true);
                          setStage(forTeam === null || refused ? "script" : "cut");
                          if (forTeam === null && source === "story") notify("success", `Film started: ${newFilm.id}`);
                          return true;
                        }}
                      />
                    )}
                    {stage === "cut" && !showWordsPage && (
                      <TestSwimOverlay
                        onCalendar={() => { setFilmsView("calendar"); setStage("films"); }}
                        film={format === "reel" && hasOwnShort ? project.reelFilm! : film}
                        renderFilm={activeRenderFilm}
                        format={format}
                        durationInFrames={deliveredFrames}
                        validation={project.validation}
                        hasVisibleVisuals={timelineApi.hasVisibleVisuals}
                        preview={preview}
                        exportJob={exportJob}
                        testSwim={testSwim}
                        exportFirst={swimOpenReq.exportFirst}
                        exportRequestSeq={swimOpenReq.seq}
                        onSeekToSec={(sec) => {
                          swimJumpedRef.current = true;
                          setSavedFrameBeforeSwim(null);
                          lookAt(sec);
                        }}
                        onSendFixToTeam={(problem, prompt) => {
                          showChat(true);
                          void team.start(prompt, film.id, problem.fixJob).then((refused) => {
                            if (refused) notify("danger", refused);
                          });
                        }}
                        onAsk={(text) => {
                          testSwim.setOpen(false);
                          showChat(true);
                          void chat.send({ text, pictures: [] }).then((refused) => { if (refused) notify("danger", refused); });
                        }}
                        onOpenSettings={() => {
                          testSwim.setOpen(false);
                          setSettingsOpen(true);
                        }}
                        onOpenScript={openRecord}
                      />
                    )}
                  </>
                )}
              </main>
            </div>

            <StudioSettings
              open={settingsOpen}
              filmTitle={stage === "films" ? "films" : (film.title || film.id)}
              onClose={() => setSettingsOpen(false)}
              onOpenTeam={() => openTank({ step: "team", mode: startMode, onMode: setStartWho })}
              onOpenConnections={() => openTank({ step: "makers", mode: startMode, onMode: setStartWho })}
            />
          </div>

          {tank || firstStart ? (
            <FishTank
              key={firstStart && !tank ? "first" : tank?.step ?? "team"}
              initialStep={tank?.step ?? "makers"}
              first={firstStart && !tank}
              mode={tank?.mode ?? startMode}
              canSwitchMode={tank?.canSwitchMode ?? true}
              onMode={setTankMode}
              team={team.team}
              soloSeat={seat}
              connections={makers.connections}
              connectionProblem={makers.problem}
              onTeamSeat={team.seat}
              onSoloSeat={agent.choose}
              makerActions={{
                onEnable: (id, enabled) => void makers.enable(id, enabled),
                onAuthMode: (id, authMode) => void makers.payWith(id, authMode),
                onSignIn: (id) => void makers.signIn(id),
                onStopSignIn: (id) => void makers.stopSignIn(id),
                onCheck: (id) => void makers.check(id),
              }}
              onFirstStart={makers.start}
              onLater={() => setLater(true)}
              onActivity={() => setAgentSheetOpen(true)}
              onClose={closeTank}
            />
          ) : null}

          <UndoWindow undo={undo} />

          <AgentSheet agent={agent} open={agentSheetOpen} onClose={() => setAgentSheetOpen(false)} />
        </div>
      </fieldset>
      <ToastStack toasts={project.toasts} onDismiss={project.dismissToast} />
    </FilmSaveContext.Provider>
    </StudioReadOnly.Provider>
  );
}
