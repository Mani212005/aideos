/**
 * File Description: The owner's team of agents as the page holds it: who has which job, and the work in the open film as the Studio server tells it, with the requests that start, answer, stop and take back work and that give a job to somebody else.
 * Inputs and outputs: a film id (or null for none) -> the team, the wishes with their jobs, and those requests; each request resolves to null or to the sentence that says why it did not work.
 * Used by: editor/src/App.tsx, editor/src/components/chat/FilmChat.tsx, editor/src/components/team/TeamCard.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentId, Job } from "../../../backend/agentRun/connectionTypes";
import type { Seat, Team, Work } from "../../../backend/team/types";
import { ask } from "./ask";
import { subscribeLiveEvent } from "./liveEvents";

/** One wish of the owner: the Lead's work, and the jobs it gave, oldest first. */
export interface Wish {
  lead: Work;
  jobs: Work[];
}

export interface FilmTeam {
  /** Who does what: in the open film, or in every new one while none is open. Null until the first answer. */
  team: Team | null;
  wishes: Wish[];
  /** The wish the team is at now, or that waits for the owner. */
  open: Wish | null;
  /** Gives the Lead a wish, or addresses one team role directly via `job`. `film` names one that was only just made. */
  start: (text: string, film?: string, job?: Job, options?: { scriptAccepted?: true }) => Promise<string | null>;
  /** Answers what a piece of work asks. */
  answer: (id: string, text: string) => Promise<string | null>;
  /** Says yes to the film as it is, or to the words with this mark. */
  agree: (id: string, scriptRev?: string) => Promise<string | null>;
  /** Stops a piece of work, and with a Lead the jobs it gave. */
  stop: (id: string) => Promise<string | null>;
  undo: (id: string) => Promise<string | null>;
  /** Re-checks disk room for work paused by low disk space, spending no model time while space is still short. */
  checkAgain: (id: string) => Promise<string | null>;
  /** Chooses the owner's usual team for a film that was just made. */
  adopt: (film: string) => Promise<string | null>;
  /** Puts somebody into a seat of the owner's team, for this film and every other. */
  seat: (job: Job, seat: Seat) => Promise<string | null>;
  /** Gives a job to another maker (or another model on that maker) in this film only. */
  instead: (job: Job, agent: AgentId, model?: string) => Promise<string | null>;
}

/** Whether a piece of work still has something to come. */
export const isOpen = ({ state }: Work): boolean => state === "waiting" || state === "working" || state === "needs_you";

/** Waits for requests and turns a refusal into its sentence. */
async function refusalOf(requests: Promise<unknown>): Promise<string | null> {
  try {
    await requests;
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Keeps the team of a film. `local` is true once the page is known to be the owner's own Studio; `makers` changes when the makers do. */
export function useFilmTeam(film: string | null, local: boolean, makers: string): FilmTeam {
  const [team, setTeam] = useState<Team | null>(null);
  const [held, setHeld] = useState<{ film: string; work: Work[] } | null>(null);
  const teamRef = useRef<Team | null>(null);
  const readSeq = useRef(0);
  const writeSeq = useRef(0);
  const writing = useRef(0);
  const place = film ? `/api/films/${film}` : null;

  const readTeam = useCallback(async () => {
    if (writing.current > 0) return;
    const seenWrite = writeSeq.current;
    const turn = ++readSeq.current;
    const { team: now } = await ask<{ team: Team }>(place ? `${place}/team` : "/api/team/usual");
    if (writing.current > 0 || seenWrite !== writeSeq.current || turn !== readSeq.current) return;
    teamRef.current = now;
    setTeam(now);
  }, [place]);
  // Until the owner chooses, the ticked makers decide who is in the team.
  useEffect(() => {
    if (local) void refusalOf(readTeam());
  }, [local, readTeam, makers]);

  // Reads this film's current work list and receives live updates over the shared /api/events stream.
  useEffect(() => {
    if (!local || !film || !place) return;
    let live = true;
    let workSeq = 0;
    const readWork = () => {
      const mySeq = ++workSeq;
      void ask<{ work: Work[] }>(`${place}/work`)
        .then(({ work }) => {
          if (live && mySeq === workSeq) setHeld({ film, work });
        })
        .catch(() => {
          // Transient offline state while Studio restarts; reconnected event refreshes once it returns.
        });
    };
    const offWork = subscribeLiveEvent("team_work", (raw) => {
      if (!live) return;
      try {
        const data = JSON.parse(raw) as { filmId?: string; work?: Work[] };
        if (data.filmId === film && Array.isArray(data.work)) {
          workSeq += 1;
          setHeld({ film, work: data.work });
        }
      } catch {
        // Ignore malformed frame.
      }
    });
    const offReconnect = subscribeLiveEvent("reconnected", () => {
      if (live) readWork();
    });
    readWork();
    return () => {
      live = false;
      offWork();
      offReconnect();
    };
  }, [local, film, place]);

  const wishes = useMemo<Wish[]>(() => {
    const work = held && held.film === film ? held.work : [];
    return work.filter(({ by }) => !by).map((lead) => ({ lead, jobs: work.filter(({ by }) => by === lead.id) }));
  }, [held, film]);
  const open = wishes.find(({ lead }) => isOpen(lead)) ?? null;

  const post = (path: string, body: unknown = {}) => refusalOf(ask(`${place}/work${path}`, "POST", body));
  return {
    team, wishes, open,
    start: (text, made, job, options) =>
      refusalOf(
        ask(`/api/films/${made ?? film}/work`, "POST", {
          text,
          ...(job ? { job } : {}),
          ...(options?.scriptAccepted ? { scriptAccepted: true } : {}),
        }),
      ),
    answer: (id, text) => post(`/${id}/answer`, { text }),
    adopt: (made) => refusalOf(ask(`/api/films/${made}/team`, "PUT", { usual: true })),
    agree: (id, scriptRev) => post(`/${id}/answer`, { done: true, ...(scriptRev ? { scriptRev } : {}) }),
    stop: (id) => post(`/${id}/stop`),
    undo: (id) => post(`/${id}/undo`),
    checkAgain: (id) => post(`/${id}/check-again`),
    seat: (job, seat) => refusalOf((async () => {
      const myWrite = ++writeSeq.current;
      writing.current += 1;
      try {
        const nextTeam = { ...(teamRef.current ?? team), [job]: seat };
        // In a film this is the team of this film; it is also kept as the team to choose for the next one.
        const { team: saved } = await ask<{ team: Team }>("/api/team/usual", "PUT", { team: nextTeam });
        if (place) await ask(`${place}/team`, "PUT", { team: nextTeam });
        if (myWrite === writeSeq.current) {
          teamRef.current = saved;
          setTeam(saved);
        }
      } finally {
        writing.current -= 1;
      }
    })()),
    instead: (job, agent, model) => refusalOf((async () => {
      const myWrite = ++writeSeq.current;
      writing.current += 1;
      try {
        const nextTeam = { ...(teamRef.current ?? team), [job]: model ? { agent, model } : { agent } };
        const { team: saved } = await ask<{ team: Team }>(`${place}/team`, "PUT", { team: nextTeam });
        if (myWrite === writeSeq.current) {
          teamRef.current = saved;
          setTeam(saved);
        }
      } finally {
        writing.current -= 1;
      }
    })()),
  };
}
