/**
 * File Description: The addresses of the team: read and save who does which job in a film, where the team waits for the owner, and the owner's usual team. They answer only the Studio on the owner's own machine.
 * Inputs and outputs: requests to /api/films/:film/team and /api/team/usual -> JSON with the team, or a plain { error } sentence.
 * Used by: editor/vite.config.ts, backend/team/team.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { connectionManager } from "../agentRun/connections";
import { agentRunner } from "../agentRun/runner";
import { stopsSchema, TeamRefusal, teamSchema, TeamStore } from "./teamStore";

/** What the team routes borrow from the Studio server. */
interface TeamRouteDeps {
  readBody: (req: IncomingMessage) => Promise<unknown>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  isLocal: (req: IncomingMessage) => boolean;
  store?: TeamStore;
}

const FILM_TEAM = /^\/api\/films\/([^/]+)\/team$/;
const usualBody = z.strictObject({ team: teamSchema });
// `usual` as the Studio was told it may come back with the team it belongs to; only on its own does it mean "follow the usual team".
const filmBody = z.strictObject({ team: teamSchema.optional(), usual: z.boolean().optional(), stops: stopsSchema.optional() });

let shared: TeamStore | null = null;

/** The Studio server's team store: until the owner chooses, the maker that does the next task does every job. */
function teamStore(): TeamStore {
  shared ??= new TeamStore({
    everyone: () => agentRunner().chatAgent() ?? { agent: "claude" },
    refuseChoice: (seat) => connectionManager().validateChoice(seat.agent, seat.model, seat.effort),
  });
  return shared;
}

/** Handles the team addresses; returns false for any other URL so the server keeps routing. */
export function handleTeamRoute(req: IncomingMessage, res: ServerResponse, url: string, deps: TeamRouteDeps): boolean {
  const film = FILM_TEAM.exec(url)?.[1];
  if (!film && url !== "/api/team/usual") return false;
  void answer(req, film, deps).then(
    ([status, body]) => deps.sendJson(res, status, body),
    (error) => deps.sendJson(res, error instanceof TeamRefusal ? error.status : 500, { error: error instanceof Error ? error.message : String(error) }),
  );
  return true;
}

// Carries out one request; without a film it is about the usual team.
async function answer(req: IncomingMessage, film: string | undefined, deps: TeamRouteDeps): Promise<[number, unknown]> {
  if (!deps.isLocal(req)) return [403, { error: "The team works only in the Studio on your own machine." }];
  const store = deps.store ?? teamStore();
  if (req.method === "GET") return [200, film ? store.read(film) : { team: store.usual() }];
  if (req.method !== "PUT") return [405, { error: "Use GET or PUT." }];
  if (!film) {
    const { team } = understood(usualBody, await deps.readBody(req));
    return [200, { team: await store.saveUsual(team) }];
  }
  const { team, usual, stops } = understood(filmBody, await deps.readBody(req));
  if (!team && !usual && !stops) throw new TeamRefusal(400, "Nothing to save: send the team, the stops or both.");
  return [200, await store.save(film, { ...(team ? { team } : usual ? { usual } : {}), ...(stops ? { stops } : {}) })];
}

// Checks a request body and names the first thing that is wrong with it.
function understood<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw new TeamRefusal(400, `The team could not be saved: ${issue.path.join(".") || "the request"}: ${issue.message}`);
}
