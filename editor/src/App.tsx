/**
 * File Description: The Studio. One page for a film: the conversation about it at the left, the film and its timeline at the right; the script, the look and the check open in the place of the film, beside the same conversation. It keeps the project, the undo stack, the timeline and the playback from page to page.
 * Inputs and outputs: application props and state -> the start page with the films, or one film.
 * Used by: editor/src/main.tsx.
 */

import { filmHasTiming } from "../../src/dl/productionControls";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { Film } from "../../src/dl/schema";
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
import { Connect } from "./components/team/Connect";
import { FilmChat } from "./components/chat/FilmChat";
import { formatTimecode } from "./utils/time";
import { ScriptStage } from "./screens/ScriptStage";
import type { PaperScriptUndo } from "./components/paper/usePaperScripts";
import { LookStage } from "./screens/LookStage";
import { EditStage } from "./screens/EditStage";
import { CheckStage } from "./screens/CheckStage";
import { useExportJob } from "./state/useExportJob";
import { useFilmComments } from "./state/useFilmComments";
import { useStudioMakers } from "./state/useStudioMakers";
import { openFrontPage, useStudioView, type View } from "./state/useStudioNavigation";
import { useStudioPlayback } from "./state/useStudioPlayback";
import { useStudioShortcuts } from "./state/useStudioShortcuts";
import { WhoDoesWhat } from "./components/team/WhoDoesWhat";
import { WordsPage } from "./components/team/WordsPage";
import type { ExportJobSnapshot } from "../../backend/exportJobTypes";
import { previewAccent, withAccent } from "../../src/projectTheme";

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
  const openRecord = useCallback(() => setStage("script"), [setStage]);

  // If the Studio loaded with zero films while pointed at a film stage, land cleanly on the empty start page.
  useEffect(() => {
    if (!project.isLoading && project.filmIds.length === 0 && stage !== "films") {
      setStage("films");
    }
  }, [project.isLoading, project.filmIds.length, stage, setStage]);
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
    seekFrame, showScene, lookAt, watchFrom, scene, selection, atSec,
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

  const accent = previewAccent(film);

  /** Change the accent colour on the film itself rather than holding a parallel copy in the shell. */
  const setAccent = useCallback(
    (next: string) => {
      commit(withAccent(film, next), "Change accent colour");
    },
    [commit, film],
  );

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
    agentSheetOpen, setAgentSheetOpen, connecting, setConnecting, setLater, firstStart,
    choosingTeam, setChoosingTeam,
  } = studioMakers;
  const { name, seat, trouble, wish } = maker;
  const undo = useUndo(project, chat, team, readOnly);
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

  /** Opens a film from the Films home: the film itself when it has timing, otherwise its script. */
  const openFilm = useCallback(
    async (id: string) => {
      const opened = await project.selectFilm(id);
      if (opened) setStage(filmHasTiming(opened) ? "cut" : "script");
    },
    [project, setStage],
  );
  const inFilm = stage !== "films";
  const chatShown = Boolean(chatFilmId) && !chatHidden && inFilm;

  return (
    <StudioReadOnly.Provider value={readOnly}>
    <FilmSaveContext.Provider value={project.saveFilm}>
      <span role="status" className="sr-only">{project.isLoading ? "Loading film..." : ""}</span>
      <fieldset disabled={project.isLoading} className="contents">
        <div inert={project.isLoading} className="flex h-screen flex-col overflow-hidden bg-paper text-ink">
          <StudioHeader
            project={project}
            undo={undo}
            scriptUndo={scriptUndo}
            stage={stage}
            readOnly={readOnly}
            format={format}
            hasShape={made && (stage === "cut" || stage === "review")}
            onFormat={selectFormat}
            talk={chatShown ? null : {
              name,
              tone: maker.headerTone,
              title: readOnly ? "Agent" : inFilm ? `Talk to ${name}` : "Who makes your films",
              onOpen: () => {
                if (readOnly) setAgentSheetOpen(true);
                else if (inFilm) showChat(true);
                else setConnecting(true);
              },
            }}
            exportJob={exportJob.job}
            exporting={exportJob.active}
            onOpen={setStage}
            onFrontPage={() => void project.settleBeforeLeaving().then((settled) => settled && openFrontPage())}
          />

          {local === false ? (
            <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-select-tint px-3 py-2 text-xs text-ink">
              <strong>Read-only</strong>
              <LocalStudioGuide purpose="edit" />
            </div>
          ) : null}

          {inFilm && !project.isLoading && (stage !== "cut" || (!made && !wish)) ? (
            <StudioPath stage={stage} made={made} working={Boolean(chat.working)} needsAttention={!project.validation.ok} readOnly={readOnly} onOpen={setStage} />
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {chatShown ? (
              <FilmChat
                chat={chat}
                comments={comments}
                maker={maker}
                connections={makers.connections ?? []}
                onSeat={agent.choose}
                film={{
                  id: film.id,
                  label: `At ${formatTimecode(atSec)}${scene ? `, scene ${scene}` : ""}`,
                  moment: { atSec, format, ...(selection.length ? { selected: selection } : {}) },
                  picture: preview.getContainerNode,
                  onWrite: preview.pause,
                  readyWords,
                  onReadyWordsTaken: () => setReadyWords(null),
                }}
                onSee={lookAt}
                onWatch={watchFrom}
                onUndo={undo.askMessage}
                team={team}
                onTeam={() => setChoosingTeam(true)}
                onUndoWork={undo.askWork}
                onWords={() => setStage("cut")}
                onExport={() => setStage("review")}
                onRecord={openRecord}
                onSettings={() => setConnecting(true)}
                onClose={() => showChat(false)}
              />
            ) : null}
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
                      <ScriptStage
                        film={film}
                        reelFilm={project.reelFilm}
                        shortOnly={shortOnly}
                        bothShapes={bothShapes}
                        initialShape={format}
                        teamWaits={waitingScript !== undefined && waitingScript.needs !== "nothing"}
                        commit={commit}
                        onRefreshFilm={project.refreshFilm}
                        onGoToCut={() => setStage("cut")}
                        onSelectFormat={selectFormat}
                        designer={maker.hasMaker ? name : null}
                        onAskForDesign={(shape) => {
                          setReadyWords(shape === "reel" ? SHORT_DESIGN_REQUEST : DESIGN_REQUEST);
                          showChat(true);
                        }}
                        onNotify={notify}
                        onUndoHandle={setScriptUndo}
                      />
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
                    {stage === "cut" && wish && waitingScript ? (
                      <WordsPage key={film.id} film={film} script={waitingScript} chatOpen={chatShown} onYes={(mark) => team.agree(wish.lead.id, mark)} onRecord={openRecord} />
                    ) : null}
                    {stage === "cut" && !waitingScript && (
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
                        pictureVersion={pictureVersion}
                        comments={chatFilmId ? comments : null}
                      />
                    )}
                    {stage === "films" && (
                      <FilmsHome
                        filmIds={project.filmIds}
                        openId={film === PLACEHOLDER_FILM ? "" : film.id}
                        onOpen={(id) => void openFilm(id)}
                        onSyncFilms={project.syncFilmList}
                        filmListVersion={project.filmListVersion}
                        notify={notify}
                        agent={seat ? name : null}
                        one={seat && { seat, trouble, connections: makers.connections ?? [], onSeat: agent.choose, onConnect: () => setConnecting(true) }}
                        onTeam={() => setChoosingTeam(true)}
                        onStarted={async (newFilm, forTeam) => {
                          if (!(await project.registerFilm(newFilm))) return false;
                          const refused = forTeam === null ? null : await team.start(`Make a film from this:\n\n${forTeam}`, newFilm.id);
                          if (refused) notify("danger", refused);
                          if (forTeam !== null) showChat(true);
                          setStage(forTeam === null || refused ? "script" : "cut");
                          if (forTeam === null) notify("success", `Film started: ${newFilm.id}`);
                          return true;
                        }}
                      />
                    )}
                    {stage === "review" && (
                      <CheckStage
                        film={format === "reel" && hasOwnShort ? project.reelFilm! : film}
                        renderFilm={activeRenderFilm}
                        format={format}
                        formatReady={activeFormatReady}
                        durationInFrames={deliveredFrames}
                        validation={project.validation}
                        hasVisibleVisuals={timelineApi.hasVisibleVisuals}
                        exportJob={exportJob}
                        onGoTo={setStage}
                        onRecord={openRecord}
                      />
                    )}
                  </>
                )}
              </main>
            </div>
          </div>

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

          {choosingTeam && team.team ? (
            <WhoDoesWhat team={team.team} connections={makers.connections ?? []} onSeat={team.seat} onConnect={() => { setChoosingTeam(false); setConnecting(true); }} onClose={() => setChoosingTeam(false)} />
          ) : null}

          <UndoWindow undo={undo} />

          <AgentSheet agent={agent} open={agentSheetOpen} onClose={() => setAgentSheetOpen(false)} />

          <ToastStack toasts={project.toasts} onDismiss={project.dismissToast} />
        </div>
      </fieldset>
    </FilmSaveContext.Provider>
    </StudioReadOnly.Provider>
  );
}
