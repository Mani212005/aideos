/**
 * File Description: The owner's team of agents as the page holds it: who has which job, and the work in the open film as the Studio server tells it, with the requests that start, answer, stop and take back work and that give a job to somebody else.
 * Inputs and outputs: a film id (or null for none) -> the team, the wishes with their jobs, and those requests; each request resolves to null or to the sentence that says why it did not work.
 * Used by: editor/src/App.tsx, editor/src/components/chat/FilmChat.tsx, editor/src/components/team/TeamCard.tsx.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { AgentId, Job } from "../../../backend/agentRun/connectionTypes";
import type { Seat, Team, Work } from "../../../backend/team/types";
import { readResponseJson } from "./readResponseJson";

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
  /** Gives the Lead a wish. `film` names one that was only just made. */
  start: (text: string, film?: string) => Promise<string | null>;
  /** Answers what a piece of work asks. */
  answer: (id: string, text: string) => Promise<string | null>;
  /** Says yes to the film as it is, or to the words with this mark. */
  agree: (id: string, scriptRev?: string) => Promise<string | null>;
  /** Stops a piece of work, and with a Lead the jobs it gave. */
  stop: (id: string) => Promise<string | null>;
  undo: (id: string) => Promise<string | null>;
  /** Puts somebody into a seat of the owner's team, for this film and every other. */
  seat: (job: Job, seat: Seat) => Promise<string | null>;
  /** Gives a job to another maker in this film only. */
  instead: (job: Job, agent: AgentId) => Promise<string | null>;
}

/** Whether a piece of work still has something to come. */
export const isOpen = ({ state }: Work): boolean => state === "waiting" || state === "working" || state === "needs_you";

/** Sends one request; answers with what came back, or throws the sentence that says why not. */
async function ask<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  } catch {
    throw new Error("The Studio is not running.");
  }
  const answer = (await readResponseJson(res)) as (T & { error?: string }) | null;
  if (!res.ok || !answer) throw new Error(answer?.error ?? `The Studio did not answer (${res.status}).`);
  return answer;
}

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
  const place = film ? `/api/films/${film}` : null;

  const readTeam = useCallback(async () => {
    const { team: now } = await ask<{ team: Team }>(place ? `${place}/team` : "/api/team/usual");
    setTeam(now);
  }, [place]);
  // Until the owner chooses, the ticked makers decide who is in the team.
  useEffect(() => {
    if (local) void refusalOf(readTeam());
  }, [local, readTeam, makers]);

  // The browser connects again by itself after the Studio was closed.
  useEffect(() => {
    if (!film || !place) return;
    const stream = new EventSource(`${place}/work/events`);
    stream.onmessage = ({ data }) => setHeld({ film, work: (JSON.parse(data) as { work: Work[] }).work });
    return () => stream.close();
  }, [film, place]);

  const wishes = useMemo<Wish[]>(() => {
    const work = held && held.film === film ? held.work : [];
    return work.filter(({ by }) => !by).map((lead) => ({ lead, jobs: work.filter(({ by }) => by === lead.id) }));
  }, [held, film]);
  const open = wishes.find(({ lead }) => isOpen(lead)) ?? null;

  return useMemo(() => {
    const post = (path: string, body: unknown = {}) => refusalOf(ask(`${place}/work${path}`, "POST", body));
    return {
      team, wishes, open,
      start: (text, made) => refusalOf(ask(`/api/films/${made ?? film}/work`, "POST", { text })),
      answer: (id, text) => post(`/${id}/answer`, { text }),
      agree: (id, scriptRev) => post(`/${id}/answer`, { done: true, ...(scriptRev ? { scriptRev } : {}) }),
      stop: (id) => post(`/${id}/stop`),
      undo: (id) => post(`/${id}/undo`),
      seat: (job, seat) => refusalOf((async () => {
        await ask("/api/team/usual", "PUT", { team: { ...team, [job]: seat } });
        if (place) await ask(`${place}/team`, "PUT", { usual: true });
        await readTeam();
      })()),
      instead: (job, agent) => refusalOf((async () => {
        await ask(`${place}/team`, "PUT", { team: { ...team, [job]: { agent } } });
        await readTeam();
      })()),
    };
  }, [team, wishes, open, film, place, readTeam]);
}
