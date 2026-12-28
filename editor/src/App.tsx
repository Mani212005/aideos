/**
 * File Description: The Studio. One page for a film: the conversation about it at the left, the film and its timeline at the right; the script, the look and the check open in the place of the film, beside the same conversation. It keeps the project, the undo stack, the timeline and the playback from page to page.
 * Inputs and outputs: application props and state -> the start page with the films, or one film.
 * Used by: editor/src/main.tsx.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { PLACEHOLDER_FILM } from "./state/placeholderFilm";
import { deliveryTimeline } from "../../src/dl/delivery";
import { useFilmProject } from "./state/useFilmProject";
import { useUndo } from "./state/useUndo";
import { StudioReadOnly } from "./state/studioAccess";
import { LocalStudioGuide } from "./components/shell/LocalStudioGuide";
import { FilmSaveContext } from "./state/FilmSaveContext";
import { useLayeredTimeline } from "./state/useLayeredTimeline";
import { Button, Panel, SkeletonRows, ToastStack } from "./components/ui";
import { StudioHeader } from "./components/shell/StudioHeader";
import { UndoWindow } from "./components/shell/UndoWindow";
import { StudioPath, type Stage } from "./components/shell/StudioPath";
import { FilmsHome } from "./components/shell/FilmsHome";
import { AgentSheet } from "./components/shell/AgentSheet";
import { Connect } from "./components/team/Connect";
import { FilmChat } from "./components/chat/FilmChat";
import { formatTimecode } from "./utils/time";
import { describeSelection, messageName, sceneAt, sceneStart } from "./components/chat/filmWords";
import { VoiceBoothModal } from "./components/VoiceBoothModal";
import { ScriptStage } from "./screens/ScriptStage";
import { LookStage } from "./screens/LookStage";
import { EditStage } from "./screens/EditStage";
import { CheckStage } from "./screens/CheckStage";
import { useExportJob } from "./state/useExportJob";
import { agentName, chatSeat, useAgentStatus } from "./state/useAgentStatus";
import { useConnections } from "./state/useConnections";
import { useFilmComments } from "./state/useFilmComments";
import { useFilmChat } from "./state/useFilmChat";
import { useFilmTeam } from "./state/useFilmTeam";
import { whyNot } from "./components/team/teamWords";
import { needsReading } from "./components/team/TeamCard";
import { WhoDoesWhat } from "./components/team/WhoDoesWhat";
import { WordsPage } from "./components/team/WordsPage";
import type { ExportJobSnapshot } from "../../backend/exportJobTypes";
import type { Format } from "./formats";
import { previewAccent, withAccent } from "../../src/projectTheme";
import { usePreviewController } from "./preview/previewController";

/**
 * The project list comes from the dev server at runtime. The editor deliberately does not import
 * the generated film modules: doing so makes Vite treat every autosave (which rewrites those
 * modules) as a source change and hot-reloads the whole page out from under the user.
 */
const bundledFilmIds: string[] = [PLACEHOLDER_FILM.id];

/** What the script page puts into the chat once the scenes are built. */
const DESIGN_REQUEST = "The scenes are built. Please design them.";
/** Remembers whether the owner hid the chat panel. */
const CHAT_HIDDEN_KEY = "aideos_chat_hidden";
/** How long film updates still count as the agent's after its message ended: they arrive on their own stream (ms). */
const CHAT_EDIT_TAIL_MS = 3000;

/** What the surface shows: one page of the film, or the start page with the films. */
type View = Stage | "films";

/** The pages of a film in the order of the keys 1 to 4. */
const STAGES: Stage[] = ["cut", "script", "look", "review"];

/** Old links that now open the page that took over their work. */
const LEGACY_STAGE_HASH: Record<string, Stage> = { motion: "look", captions: "cut", edit: "cut" };

// Read current and legacy deep links. The bare address has no view: editor/index.html sends it to the front page.
function readView(): View | null {
  const hash = window.location.hash.slice(1);
  if (!hash) return new URLSearchParams(window.location.search).has("film") ? "films" : null;
  if (hash === "films") return hash;
  return STAGES.find((stage) => stage === (LEGACY_STAGE_HASH[hash] ?? hash)) ?? "script";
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

  // A reload after an agent build must reopen the same page.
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
      commit(withAccent(film, next), "Change accent colour");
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
  const [choosingTeam, setChoosingTeam] = useState(false);
  const team = useFilmTeam(stage === "films" ? null : chatFilmId, !readOnly, (makers.connections ?? []).map(({ id, enabled }) => `${id} ${enabled}`).join());
  const wish = team.open, wishWork = wish ? [wish.lead, ...wish.jobs] : [];
  const waitingScript = wish?.lead && needsReading(wish.lead) ? wish.lead.script : undefined;
  const undo = useUndo(project, chat, team, readOnly);
  const { ask: askUndo } = undo;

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
      const undoes = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z";
      // A field takes back its own words. A slider has none, so there the film is meant.
      if (typing && !(undoes && target instanceof HTMLInputElement && target.type === "range")) return;

      // The one owner of undo; no lens registers its own handler for these keys.
      if (undoes) {
        e.preventDefault();
        // A held key asks once, and with Shift it asks nothing: there is no way forward again.
        if (!e.shiftKey && !e.repeat) askUndo();
        return;
      }
      // An open window has the other keys for itself.
      if (target?.closest?.('[role="dialog"]')) return;
      if (e.key === "]" || e.key === "[") {
        e.preventDefault();
        const idx = STAGES.findIndex((s) => s === stage);
        const next = e.key === "]" ? Math.min(STAGES.length - 1, idx + 1) : Math.max(0, idx - 1);
        setStage(STAGES[Math.max(0, next)]);
        return;
      }
      if (/^[1-4]$/.test(e.key)) {
        e.preventDefault();
        setStage(STAGES[Number(e.key) - 1]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [project, stage, setStage, readOnly, boothFilm, film.id, askUndo]);

  // A conversation may belong to another maker than the one that works elsewhere, so in a film its own answer counts.
  const status = agent.status && answers !== undefined ? { ...agent.status, chatAgent: answers?.id } : agent.status;
  // Until the server has looked at the makers nobody can say that none is connected.
  const looking = !status?.chatAgent && !makers.problem && (makers.connections === null || makers.connections.some(({ checking }) => checking));
  const trouble = answers && !answers.checking ? whyNot(answers) : null;
  const seat = readOnly ? null : chatSeat(status);
  // A choice or a tick moves the chat to another maker, and a run may show that a maker is out of allowance.
  const { refresh: refreshMakers } = makers;
  useEffect(() => refreshChat(), [agent.status?.agent, agent.status?.chatAgent, refreshChat]);
  const seated = answers && `${answers.id} ${answers.state}`;
  useEffect(() => {
    if (seated) refreshMakers();
  }, [seated, refreshMakers]);
  // Words another page of the Studio puts into the chat's field; the owner still sends them.
  const [readyWords, setReadyWords] = useState<string | null>(null);
  /** Puts a moment of the film on screen, standing still. */
  const lookAt = useCallback((second?: number) => {
    preview.pause();
    if (stage !== "cut") setStage("cut");
    if (second !== undefined) seekFrame(second * film.fps);
  }, [preview, stage, setStage, seekFrame, film.fps]);
  /** Plays the film from just before a moment, to see what changed there. */
  const watchFrom = useCallback((second: number) => {
    lookAt(Math.max(0, second - 0.5));
    preview.play();
  }, [lookAt, preview]);
  const comments = useFilmComments({
    film, chat, frame: currentFrame, playing: isPlaying, lastFrame: deliveredFrames - 1, format, preview,
    look: useCallback(() => lookAt(), [lookAt]),
    goTo: (second, shown) => { setChoice({ id: film.id, format: shown }); lookAt(second); },
    onSend: () => showChat(true),
  });

  // Everything the agent writes for one message, or the team for one wish, is one step in Undo, and so is the new line it speaks when the owner says so.
  const { setChatEdit } = project;
  const editing = chat.working ?? chat.messages.find((message) => message.spoken?.state === "speaking");
  const teamEdits = wishWork.some(({ state }) => state === "working") ? wish?.lead : undefined;
  const workingId = editing?.id ?? teamEdits?.id;
  const workingName = editing ? messageName(editing) : teamEdits && messageName({ text: teamEdits.what });
  useEffect(() => {
    if (!workingId || !workingName) return;
    setChatEdit({ messageId: workingId, label: workingName });
    return () => {
      window.setTimeout(() => setChatEdit(null), CHAT_EDIT_TAIL_MS);
    };
  }, [workingId, workingName, setChatEdit]);
  // A changed drawing is not in film.json, so every settled change of the agent or the team asks for the picture again. The preview takes only a short key.
  const settled = JSON.stringify([...chat.messages, ...team.wishes.flatMap(({ lead, jobs }) => [lead, ...jobs])].flatMap(({ id, change }) => (change ? [id, change] : [])));
  const pictureVersion = String([...settled].reduce((sum, sign) => (sum * 31 + sign.charCodeAt(0)) | 0, 0));
  // What the newest answer changed, lit up on the timeline as soon as it is there.
  const newest = chat.messages[chat.messages.length - 1];
  const changed = useMemo(() => (newest?.change && !newest.change.undone && chat.filmId === film.id ? { id: newest.id, fromSec: newest.change.fromSec, toSec: newest.change.toSec } : null), [newest, chat.filmId, film.id]);

  const scene = useMemo(() => sceneAt(film, currentFrame), [film, currentFrame]);
  const selection = useMemo(() => describeSelection(film, timelineApi.layered.clips, selectedClipIds), [film, timelineApi.layered.clips, selectedClipIds]);
  const atSec = currentFrame / film.fps;
  const name = agentName(readOnly ? null : status);

  const made = Boolean(film.voiceover?.src);

  /** Opens a film from the Films home: the film itself when it has a voice, else its words, where the voice is made. */
  const openFilm = useCallback(
    async (id: string) => {
      const opened = await project.selectFilm(id);
      if (opened) setStage(opened.voiceover?.src ? "cut" : "script");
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
            stage={stage}
            readOnly={readOnly}
            format={format}
            hasShape={made && (stage === "cut" || stage === "review")}
            onFormat={(next) => setChoice({ id: film.id, format: next })}
            talk={chatShown ? null : {
              name,
              tone: readOnly || !status?.chatAgent ? "bg-ink-mute" : status.running ? "animate-pulse bg-info" : trouble ? "bg-warn" : "bg-success",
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
            <StudioPath stage={stage} made={made} working={Boolean(chat.working)} needsAttention={!project.validation.ok} readOnly={readOnly} onOpen={setStage} onVoice={openBooth} />
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {chatShown ? (
              <FilmChat
                chat={chat}
                comments={comments}
                status={looking ? null : status}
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
                onRecord={openBooth}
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
                      <ScriptStage film={film} commit={commit} onGoToCut={() => setStage("cut")}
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
                    {stage === "cut" && wish && waitingScript ? (
                      <WordsPage key={film.id} film={film} script={waitingScript} chatOpen={chatShown} onYes={(mark) => team.agree(wish.lead.id, mark)} onRecord={openBooth} />
                    ) : null}
                    {stage === "cut" && !waitingScript && (
                      <EditStage
                        film={film}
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
                        onRecord={openBooth}
                        changed={changed}
                        atWork={wishWork.flatMap(({ state, sceneId, job }) => (state === "working" && sceneId ? [{ sceneId, job }] : []))}
                        teamMakes={wish !== null}
                        pictureVersion={pictureVersion}
                        comments={chatFilmId ? comments : null}
                      />
                    )}
                    {stage === "films" && (
                      <FilmsHome
                        filmIds={project.filmIds}
                        openId={film.id}
                        onOpen={(id) => void openFilm(id)}
                        agent={readOnly || !status?.chatAgent ? null : name}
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
          </div>

          <VoiceBoothModal
            key={film.id}
            open={boothFilm === film.id && !project.isLoading && !readOnly}
            shortOnly={shortOnly}
            withShort={made && !shortOnly && film.production?.formats?.length !== 1}
            filmId={film.id}
            filmTitle={film.title}
            initialScript=""
            readOnly={readOnly}
            teamWaits={waitingScript !== undefined && waitingScript.needs !== "nothing"}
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
