/**
 * File Description: Maker connections, chat, team wishes, open maker sheets and the agent/team activity derivations shared across Studio surfaces.
 * Inputs and outputs: open film, view, access state and undo chat-edit callback -> maker/chat/team state, sheet toggles, waiting script, picture version and timeline highlights.
 * Used by: editor/src/App.tsx.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Film } from "../../../src/dl/schema";
import { JOBS } from "../../../backend/team/types";
import type { Stage } from "../components/shell/StudioPath";
import { messageName } from "../components/chat/filmWords";
import type { FishTankStep } from "../components/team/FishTank";
import { needsReading } from "../components/team/TeamCard";
import type { Who } from "../components/team/TeamButton";
import { attentionSummary } from "../components/team/teamModels";
import { useAgentStatus } from "./useAgentStatus";
import { useConnections } from "./useConnections";
import { useFilmChat } from "./useFilmChat";
import { useFilmTeam } from "./useFilmTeam";
import { useMakerAndWish } from "./useMakerAndWish";

/** Remembers whether the owner hid the chat panel. */
const CHAT_HIDDEN_KEY = "aideos_chat_hidden";
/** How long film updates still count as the agent's after its message ended: they arrive on their own stream (ms). */
const CHAT_EDIT_TAIL_MS = 3000;

/** How the Fish Tank window was opened. */
export interface TankOpenRequest {
  step?: FishTankStep;
  mode?: Who;
  canSwitchMode?: boolean;
  onMode?: (who: Who) => void;
}

interface TankOpenState {
  step: FishTankStep;
  mode?: Who;
  canSwitchMode: boolean;
  onMode?: (who: Who) => void;
}

interface UseStudioMakersInput {
  film: Film;
  stage: Stage | "films";
  readOnly: boolean;
  isLoading: boolean;
  placeholderFilm: Film;
  updateAccess: (confirmed: boolean | null) => void;
  setChatEdit: (edit: { messageId: string; label: string } | null) => void;
}

export function useStudioMakers({
  film,
  stage,
  readOnly,
  isLoading,
  placeholderFilm,
  updateAccess,
  setChatEdit,
}: UseStudioMakersInput) {
  const [agentSheetOpen, setAgentSheetOpen] = useState(false);
  const agent = useAgentStatus(agentSheetOpen, updateAccess);
  const [tank, setTank] = useState<TankOpenState | null>(null);
  // What the owner picked for a new film. Until they pick the team, the model of the model button does every job.
  const [picked, setStartWho] = useState<Who | null>(null);
  const startWho: Who = picked ?? "team";
  const startMode: Who = picked ?? "alone";
  const makers = useConnections(!readOnly, tank !== null, () => void agent.refresh());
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
  const chatFilmId = readOnly || isLoading || film === placeholderFilm ? null : film.id;
  const chat = useFilmChat(chatFilmId);
  const team = useFilmTeam(
    stage === "films" ? null : chatFilmId,
    !readOnly,
    // A film without a team of its own has the picked model in every seat, so a new pick is a new team.
    [...(makers.connections ?? []).map(({ id, enabled }) => `${id} ${enabled}`), agent.status?.chatAgent, agent.status?.model, agent.status?.effort].join(),
  );
  const maker = useMakerAndWish({ agent: agent.status, makers, chat, wish: team.open, readOnly });
  const { wish, wishWork, editing, teamEdits } = maker;
  const waitingScript = wish?.lead && needsReading(wish.lead) ? wish.lead.script : undefined;
  // Words another page of the Studio puts into the chat's field; the owner still sends them.
  const [readyWords, setReadyWords] = useState<string | null>(null);

  /** Opens the one Fish Tank window on the step that fits (team, or makers when one needs attention). */
  const openTank = useCallback((request: TankOpenRequest = {}) => {
    const mode = request.mode ?? startMode;
    const solo = mode === "alone";
    const activeSeats = solo
      ? (maker.seat ? [maker.seat] : [])
      : (team.team ? JOBS.map((job) => team.team![job]) : []);
    const attention = attentionSummary(makers.connections, activeSeats, solo);
    const defaultStep: FishTankStep = !attention.loading && (attention.count > 0 || !attention.hasReady) ? "makers" : "team";
    setTank({
      step: request.step ?? defaultStep,
      ...(request.mode ? { mode: request.mode } : {}),
      canSwitchMode: request.canSwitchMode ?? true,
      // Choosing the team in a window opened from anywhere is a pick too.
      onMode: request.onMode ?? setStartWho,
    });
  }, [makers.connections, maker.seat, startMode, team.team]);

  const closeTank = useCallback(() => setTank(null), []);
  const setTankMode = useCallback((next: Who) => {
    setTank((current) => {
      if (!current) return current;
      if (current.onMode) current.onMode(next);
      else setStartWho(next);
      return current.mode !== undefined ? { ...current, mode: next } : current;
    });
  }, []);

  // Everything the agent writes for one message, or the team for one wish, is one step in Undo, and so is the new line it speaks when the owner says so.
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
  const settled = JSON.stringify(
    [...chat.messages, ...team.wishes.flatMap(({ lead, jobs }) => [lead, ...jobs])].flatMap(({ id, change }) => (change ? [id, change] : [])),
  );
  const pictureVersion = String([...settled].reduce((sum, sign) => (sum * 31 + sign.charCodeAt(0)) | 0, 0));
  // What the newest answer changed, lit up on the timeline as soon as it is there.
  const newest = chat.messages[chat.messages.length - 1];
  const changed = useMemo(
    () => (newest?.change && !newest.change.undone && chat.filmId === film.id ? { id: newest.id, fromSec: newest.change.fromSec, toSec: newest.change.toSec } : null),
    [newest, chat.filmId, film.id],
  );
  const atWork = wishWork.flatMap(({ state, sceneId, job }) => (state === "working" && sceneId ? [{ sceneId, job }] : []));

  return {
    agent,
    makers,
    chat,
    team,
    maker,
    chatFilmId,
    chatHidden,
    showChat,
    waitingScript,
    atWork,
    pictureVersion,
    changed,
    readyWords,
    setReadyWords,
    agentSheetOpen,
    setAgentSheetOpen,
    tank,
    openTank,
    closeTank,
    setTankMode,
    startWho,
    startMode,
    teamPicked: picked === "team",
    setStartWho,
    setLater,
    firstStart,
  };
}
