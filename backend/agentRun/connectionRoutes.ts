/**
 * File Description: HTTP routes for Studio agent connections: list all four makers, re-check one (read-only), update Claude's
 * open authMode choice ("plan" or "key"), and start or stop the maker's own sign-in flow. Restricted to the Studio on the
 * owner's own machine.
 * Inputs and outputs: /api/connections requests -> JSON { connections } or { connection }, or a plain { error } refusal.
 * Used by: backend/server/studioServer.ts, backend/agentRun/connections.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { isRunAgent } from "./agents";
import { connectionManager, type ConnectionManager } from "./connections";

/** What the connection routes borrow from the Studio server. */
export interface ConnectionRouteDeps {
  readBody: (req: IncomingMessage) => Promise<unknown>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  isLocal: (req: IncomingMessage) => boolean;
  manager?: ConnectionManager;
}

const updateBody = z
  .object({
    authMode: z.enum(["plan", "key"]).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((v) => v.authMode !== undefined || v.enabled !== undefined, {
    message: 'Provide "enabled" and/or "authMode".',
  });
const ITEM_ROUTE = /^\/api\/connections\/([^/]+)(?:\/(check|sign-in))?$/;

/** Handles /api/connections requests; returns false for any other URL so the server keeps routing. */
export function handleConnectionRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: ConnectionRouteDeps,
): boolean {
  if (url !== "/api/connections" && !url.startsWith("/api/connections/")) return false;
  void answer(req, res, url, deps).catch((err) => {
    deps.sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  });
  return true;
}

async function answer(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: ConnectionRouteDeps,
): Promise<void> {
  if (!deps.isLocal(req)) {
    deps.sendJson(res, 403, { error: "Connections work only in the Studio on your own machine." });
    return;
  }

  const manager = deps.manager ?? connectionManager();

  if (url === "/api/connections") {
    if (req.method !== "GET") {
      deps.sendJson(res, 405, { error: "Use GET." });
      return;
    }
    const connections = manager.snapshot();
    deps.sendJson(res, 200, { connections, ...(manager.isFirstStart() ? { first: true } : {}) });
    return;
  }

  const match = ITEM_ROUTE.exec(url);
  if (!match) {
    deps.sendJson(res, 404, { error: "There is no such connection address." });
    return;
  }

  const [, rawId, action] = match;
  if (!isRunAgent(rawId)) {
    deps.sendJson(res, 404, { error: `Unknown connection "${rawId}".` });
    return;
  }

  if (!action) {
    if (req.method !== "PUT") {
      deps.sendJson(res, 405, { error: "Use PUT." });
      return;
    }
    const parsed = updateBody.safeParse(await deps.readBody(req));
    if (!parsed.success) {
      deps.sendJson(res, 400, { error: 'Body must include "enabled" (boolean) and/or "authMode" ("plan" | "key").' });
      return;
    }
    if (parsed.data.authMode !== undefined && rawId !== "claude") {
      deps.sendJson(res, 400, { error: "Only Claude supports authMode." });
      return;
    }
    let connection;
    if (parsed.data.enabled !== undefined) {
      connection = await manager.setEnabled(rawId, parsed.data.enabled);
    }
    if (parsed.data.authMode !== undefined) {
      connection = await manager.setClaudeAuthMode(parsed.data.authMode);
    }
    deps.sendJson(res, 200, { connection });
    return;
  }

  if (action === "check") {
    if (req.method !== "POST") {
      deps.sendJson(res, 405, { error: "Use POST." });
      return;
    }
    const connection = await manager.check(rawId);
    deps.sendJson(res, 200, { connection });
    return;
  }

  if (action === "sign-in") {
    if (req.method === "POST") {
      const connection = await manager.startSignIn(rawId);
      deps.sendJson(res, 200, { connection });
      return;
    }
    if (req.method === "DELETE") {
      const connection = manager.stopSignIn(rawId);
      deps.sendJson(res, 200, { connection });
      return;
    }
    deps.sendJson(res, 405, { error: "Use POST or DELETE." });
    return;
  }
}
