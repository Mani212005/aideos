/**
 * File Description: The addresses of the team: who does which job in a film, where the team waits for the owner, the owner's usual team, and the work itself: give it, watch it, answer it, stop it, take it back. They answer only the Studio on the owner's own machine.
 * Inputs and outputs: requests to /api/films/:film/team, /api/films/:film/work and /api/team/usual -> JSON with the team or the work, a stream of the work list, or a plain { error } sentence.
 * Used by: backend/server/studioServer.ts, backend/team/team.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { liveActivity } from "../agentBridge/liveActivity";
import { handleApprovalRoute } from "../filmApproval/routes";
import type { StudioRouteDeps } from "../server/http";
import { MAX_CHAT_TEXT } from "../studioChat/types";
import { DISK_FULL_MESSAGE, isDiskFullError } from "./recordedIntent";
import { tryUseRecordedTake, shapeTakeOf } from "./recordedAnswer";
import { teamRunner, teamStore } from "./studioTeam";
import type { TeamRunner } from "./teamRunner";
import { stopsSchema, TeamRefusal, teamSchema, type TeamStore } from "./teamStore";
import { JOBS } from "./types";

/** What the team routes borrow from the Studio server. */
interface TeamRouteDeps extends StudioRouteDeps {
  store?: TeamStore;
  runner?: TeamRunner;
}

type Reply = [status: number, body: unknown];

/** One address of the team, with what each method does there. */
interface Address {
  path: RegExp;
  methods: Partial<Record<string, (request: { film: string; id: string; body: () => Promise<unknown>; store: TeamStore; runner: () => TeamRunner }) => Promise<Reply> | Reply>>;
}

/** How often a quiet stream says that it is still there. */
const HEARTBEAT_MS = 25_000;
const EVENTS = /^\/api\/films\/([^/]+)\/work\/events$/;

const words = z.string().trim().min(1).max(MAX_CHAT_TEXT);
const usualBody = z.strictObject({ team: teamSchema });
// `usual` on its own means "I choose my usual team for this film"; beside a team it says nothing.
const filmBody = z.strictObject({ team: teamSchema.optional(), usual: z.boolean().optional(), stops: stopsSchema.optional() });
const workBody = z.strictObject({ text: words, job: z.enum(JOBS).optional(), scriptAccepted: z.literal(true).optional() });
// A plain yes comes as `done`; after a script it carries the mark of the words the owner read.
const answerBody = z.union([z.strictObject({ text: words }), z.strictObject({ done: z.literal(true), scriptRev: z.string().optional() })]);

const ADDRESSES: Address[] = [
  {
    path: /^\/api\/team\/usual$/,
    methods: {
      GET: ({ store }) => [200, { team: store.usual() }],
      PUT: async ({ body, store, runner }) => {
        const team = await store.saveUsual(understood(usualBody, await body()).team);
        runner().reconsider();
        return [200, { team }];
      },
    },
  },
  {
    path: /^\/api\/films\/([^/]+)\/team$/,
    methods: {
      GET: ({ film, store }) => [200, store.read(film)],
      PUT: async ({ film, body, store, runner }) => {
        const { team, usual, stops } = understood(filmBody, await body());
        if (!team && !usual && !stops) throw new TeamRefusal(400, "Nothing to save: send the team, the stops or both.");
        const saved = await store.save(film, { ...(team ? { team } : usual ? { usual } : {}), ...(stops ? { stops } : {}) });
        runner().reconsider(film);
        return [200, saved];
      },
    },
  },
  {
    path: /^\/api\/films\/([^/]+)\/work$/,
    methods: {
      GET: ({ film, runner }) => [200, { work: runner().list(film) }],
      POST: async ({ film, body, runner }) => {
        const { text, job, scriptAccepted } = understood(workBody, await body());
        return [
          200,
          {
            work: await runner().start(film, job ?? "orchestrator", text, undefined, {
              useRecording: tryUseRecordedTake,
              ...(scriptAccepted ? { scriptAccepted: true } : {}),
            }),
          },
        ];
      },
    },
  },
  { path: /^\/api\/films\/([^/]+)\/activity$/, methods: { GET: ({ film }) => [200, liveActivity.snapshot(film)] } },
  { path: /^\/api\/films\/([^/]+)\/work\/stop$/, methods: { POST: ({ film, runner }) => [200, { stopped: runner().stopAll(film) }] } },
  {
    path: /^\/api\/films\/([^/]+)\/work\/([^/]+)\/stop$/,
    // Stopping what is over already is no mistake of the owner: it ended while they reached for the button.
    methods: { POST: ({ film, id, runner }) => [200, { stopped: runner().stop(film, id) ? 1 : 0 }] },
  },
  {
    path: /^\/api\/films\/([^/]+)\/work\/([^/]+)\/answer$/,
    methods: {
      POST: async ({ film, id, body, runner }) => {
        const answer = understood(answerBody, await body());
        return [200, { work: "done" in answer ? runner().agree(film, id, answer.scriptRev) : await runner().answerWithRecording(film, id, answer.text, tryUseRecordedTake, shapeTakeOf) }];
      },
    },
  },
  { path: /^\/api\/films\/([^/]+)\/work\/([^/]+)\/undo$/, methods: { POST: ({ film, id, runner }) => [200, { work: runner().undo(film, id) }] } },
  { path: /^\/api\/films\/([^/]+)\/work\/([^/]+)\/check-again$/, methods: { POST: ({ film, id, runner }) => [200, { work: runner().checkAgain(film, id) }] } },
];

/** Handles the team addresses; returns false for any other URL so the server keeps routing. */
export function handleTeamRoute(req: IncomingMessage, res: ServerResponse, url: string, deps: TeamRouteDeps): boolean {
  // What waits for the owner before a film is made is approved at an address of its own, with a stricter guard.
  if (handleApprovalRoute(req, res, url, deps)) return true;
  const streamed = EVENTS.exec(url)?.[1];
  const address = ADDRESSES.find(({ path }) => path.test(url));
  if (!streamed && !address) return false;
  const runner = () => deps.runner ?? teamRunner();
  // Carries out the request; the stream answers by itself.
  const answer = async (): Promise<Reply | null> => {
    if (!deps.isLocal(req)) return [403, { error: "The team works only in the Studio on your own machine." }];
    if (streamed) return req.method === "GET" ? stream(res, streamed, runner()) : [405, { error: "Use GET." }];
    const method = address!.methods[req.method ?? ""];
    if (!method) return [405, { error: `Use ${Object.keys(address!.methods).join(" or ")}.` }];
    const [, film = "", id = ""] = address!.path.exec(url)!;
    return method({ film, id, body: () => deps.readBody(req), store: deps.store ?? teamStore(), runner });
  };
  void answer().then(
    (reply) => reply && deps.sendJson(res, ...reply),
    (error) => {
      if (isDiskFullError(error)) deps.sendJson(res, 507, { error: DISK_FULL_MESSAGE });
      else deps.sendJson(res, error instanceof TeamRefusal ? error.status : 500, { error: error instanceof Error ? error.message : String(error) });
    },
  );
  return true;
}

// Sends a film's work list now and at every change, until the page goes away.
function stream(res: ServerResponse, film: string, runner: TeamRunner): null {
  const now = runner.list(film);
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
  // Writes one piece, unless the page is gone already.
  const write = (text: string) => void (res.destroyed || res.writableEnded || res.write(text));
  const deaf = runner.listen(film, (work) => write(`data: ${JSON.stringify({ work })}\n\n`));
  const heartbeat = setInterval(() => write(": still here\n\n"), HEARTBEAT_MS);
  res.on("close", () => {
    clearInterval(heartbeat);
    deaf();
  });
  write(`data: ${JSON.stringify({ work: now })}\n\n`);
  return null;
}

// Checks a request body and names the first thing that is wrong with it.
function understood<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  throw new TeamRefusal(400, `This could not be understood: ${issue.path.join(".") || "the request"}: ${issue.message}`);
}
