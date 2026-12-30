/**
 * File Description: The maker answering for this film and the work on the open wish, shared by the Studio header and chat.
 * Inputs and outputs: agent status, connections, film chat, open wish and access -> maker, activity and the state shown on each surface.
 * Used by: editor/src/App.tsx and editor/src/components/chat/FilmChat.tsx.
 */

import { useEffect, useState } from "react";
import { inSentence, whyNot } from "../components/team/teamWords";
import { agentName, chatSeat, type AgentStatus } from "./useAgentStatus";
import type { useConnections } from "./useConnections";
import type { FilmChat } from "./useFilmChat";
import type { Wish } from "./useFilmTeam";

interface Inputs {
  agent: AgentStatus | null;
  makers: ReturnType<typeof useConnections>;
  chat: FilmChat;
  wish: Wish | null;
  readOnly: boolean;
}

export function useMakerAndWish({ agent, makers, chat, wish, readOnly }: Inputs) {
  const { answers, refresh: refreshChat } = chat;
  const { connections, problem, refresh: refreshMakers } = makers;
  // A choice or a tick moves the chat to another maker, and a run may show that a maker is out of allowance.
  // Until the refreshed chat answers return for the new agent choice, do not let a stale film chat override it.
  const agentKey = `${agent?.agent ?? ""}:${agent?.chatAgent ?? ""}`;
  const [syncedKey, setSyncedKey] = useState(agentKey);
  useEffect(() => {
    let live = true;
    void refreshChat().then(() => {
      if (live) setSyncedKey(agentKey);
    });
    return () => {
      live = false;
    };
  }, [agentKey, refreshChat]);
  const freshAnswers = syncedKey === agentKey ? answers : undefined;
  const seated = freshAnswers && `${freshAnswers.id} ${freshAnswers.state}`;
  useEffect(() => {
    if (seated) refreshMakers();
  }, [seated, refreshMakers]);

  // A conversation may belong to another maker than the one that works elsewhere, so in a film its own answer counts.
  const status = agent && freshAnswers !== undefined ? { ...agent, chatAgent: freshAnswers?.id } : agent;
  // Until the server has looked at the makers nobody can say that none is connected.
  const hasMaker = Boolean(status?.chatAgent);
  const looking = !hasMaker && !problem && (connections === null || connections.some(({ checking }) => checking));
  const connecting = !status || looking;
  const missing = !connecting && !hasMaker;
  const trouble = freshAnswers && !freshAnswers.checking ? whyNot(freshAnswers) : null;
  const seat = readOnly ? null : chatSeat(status);
  const name = agentName(readOnly ? null : status);

  const wishWork = wish ? [wish.lead, ...wish.jobs] : [];
  const asking = wishWork.find(({ state }) => state === "needs_you");
  const teamWorks = wishWork.some(({ state }) => state === "working");
  const editing = chat.working ?? chat.messages.find((message) => message.spoken?.state === "speaking");
  const teamEdits = teamWorks ? wish?.lead : undefined;

  // The header follows the runner. In the chat a queued message or a spoken edit also counts as work.
  const makerTone = (busy: boolean) => !seat ? "bg-ink-mute" : busy ? "animate-pulse bg-info" : trouble ? "bg-warn" : "bg-success";
  const headerTone = makerTone(Boolean(status?.running));
  const chatTone = wish ? (asking ? "bg-warn" : teamWorks ? "animate-pulse bg-info" : "bg-ink-mute") : makerTone(chat.busy);
  const word = wish
    ? asking ? "needs you" : teamWorks ? "at work" : "waits"
    : connecting ? "Connecting" : missing ? "Not connected" : chat.busy ? "working" : trouble ? inSentence(trouble) : "ready";

  return {
    name, seat, trouble, hasMaker, connecting, missing,
    headerTone, chatTone, word,
    wish, wishWork, asking, teamWorks, editing, teamEdits,
  };
}

export type MakerAndWish = ReturnType<typeof useMakerAndWish>;
