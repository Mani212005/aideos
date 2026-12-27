/**
 * File Description: The addresses with which the owner approves a film's channel, style and music in the Studio: /api/approvals lists what waits, POST /api/approvals/<film> approves exactly the choices that were shown, PUT changes them. Writing takes a click in the Studio's own page on this machine; there is no tool for it, and an agent's request is refused.
 * Inputs and outputs: HTTP requests -> the films that wait, as JSON, or a plain { error } sentence.
 * Used by: backend/team/routes.ts, backend/filmApproval/approveInStudio.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { userInfo } from "node:os";
import { z } from "zod";
import { MUSIC_CHOICES, STYLE_RECIPE_IDS } from "../../src/styleRecipes";
import { isLocalStudioPage, isOwnerClick } from "../studioApiGuard";
import { proposeFilmApproval, readFilmApproval, stampOwnerApproval } from "./record";
import { waitingApprovals } from "./view";

interface ApprovalRouteDeps {
  readBody: (req: IncomingMessage) => Promise<unknown>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
}

const ROUTE = /^\/api\/approvals(?:\/([a-z0-9-]+))?$/;
const approveBody = z.strictObject({ revision: z.uuid() });
const changeBody = z.strictObject({ revision: z.uuid(), channel: z.string().min(1), style: z.enum(STYLE_RECIPE_IDS).nullable(), music: z.enum(MUSIC_CHOICES) });

/** A request that is refused, with the sentence the owner reads. */
class ApprovalRefusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// The body in its shape, or a refusal.
async function bodyOf<T>(schema: z.ZodType<T>, read: Promise<unknown>): Promise<T> {
  const parsed = schema.safeParse(await read);
  if (!parsed.success) throw new ApprovalRefusal(400, "This approval could not be understood. Load the page again.");
  return parsed.data;
}

// The proposal the owner has on the screen, or a refusal when another one took its place.
function shownProposal(film: string, revision: string) {
  const record = readFilmApproval(film);
  if (record?.revision !== revision) throw new ApprovalRefusal(409, "The proposal changed in the meantime. Look at the new one first.");
  return record;
}

// Carries out one request and answers with what still waits.
async function answer(req: IncomingMessage, film: string | undefined, deps: ApprovalRouteDeps): Promise<unknown> {
  if (!isLocalStudioPage(req)) throw new ApprovalRefusal(403, "Films are approved only in the Studio on your own machine.");
  if (!film) {
    if (req.method !== "GET") throw new ApprovalRefusal(405, "Use GET.");
    return { waiting: waitingApprovals() };
  }
  if (!isOwnerClick(req)) throw new ApprovalRefusal(403, "Only the owner can approve a film, with the button in the Studio.");
  if (req.method === "POST") {
    const { revision } = await bodyOf(approveBody, deps.readBody(req));
    shownProposal(film, revision);
    stampOwnerApproval(film, revision, userInfo().username);
  } else if (req.method === "PUT") {
    const { revision, channel, style, music } = await bodyOf(changeBody, deps.readBody(req));
    const { musicFile } = shownProposal(film, revision);
    proposeFilmApproval(film, channel, style ?? undefined, music, music === "custom-track" ? { musicFile } : {});
  } else throw new ApprovalRefusal(405, "Use POST or PUT.");
  return { waiting: waitingApprovals() };
}

/** Handles the approval addresses; returns false for any other URL so the server keeps routing. */
export function handleApprovalRoute(req: IncomingMessage, res: ServerResponse, url: string, deps: ApprovalRouteDeps): boolean {
  const route = ROUTE.exec(url);
  if (!route) return false;
  void answer(req, route[1], deps).then(
    (body) => deps.sendJson(res, 200, body),
    (error: unknown) => deps.sendJson(res, error instanceof ApprovalRefusal ? error.status : 500, { error: error instanceof Error ? error.message : String(error) }),
  );
  return true;
}
