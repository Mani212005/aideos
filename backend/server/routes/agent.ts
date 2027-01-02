/**
 * File Description: The Studio's agent routes: which agent runs the studio's tasks, its live status, cancelling a run, the aideos MCP endpoint that agent works through, and the live agent trace stream with its reset.
 * Inputs and outputs: Incoming HTTP requests under /api/agent, /api/agent/cancel, /api/mcp and /api/agent/trace -> JSON replies or an event stream, or false when the request is not one of these.
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { traceBus } from "../../agentBridge/index";
import { isRunAgent } from "../../agentRun/agents";
import { connectionManager } from "../../agentRun/connections";
import { agentRunner } from "../../agentRun/runner";
import { isLocalStudioPage } from "../../studioApiGuard";
import { readBody, sendJson } from "../http";

// Serves the studio-run agent (backend/agentRun/): which agent runs the studio's tasks, its live status, cancelling a run,
// and the aideos MCP endpoint that agent works through.
async function handleAgentRoutes(req: IncomingMessage, res: ServerResponse, url: string): Promise<void> {
  const runner = agentRunner();

  if (url === '/api/mcp') {
    const { handleMcpRequest } = await import('../../agentRun/mcpRoute.js');
    return handleMcpRequest(req, res, runner);
  }
  if (url === '/api/mcp/studio') {
    const { handleControlMcpRequest } = await import('../../agentRun/mcpRoute.js');
    return handleControlMcpRequest(req, res);
  }
  if (url === '/api/mcp/studio/status') {
    const { handleControlStatusRequest } = await import('../../agentRun/mcpRoute.js');
    handleControlStatusRequest(req, res, runner);
    return;
  }
  if (url === '/api/agent' && req.method === 'GET') {
    return sendJson(res, 200, { ...runner.status(), local: isLocalStudioPage(req) });
  }
  if (url === '/api/agent' && req.method === 'PUT') {
    const body = (await readBody(req).catch(() => ({}))) as { agent?: unknown; model?: unknown; effort?: unknown };
    const model = typeof body?.model === 'string' ? body.model.trim() || undefined : undefined;
    const effort = typeof body?.effort === 'string' ? body.effort.trim() || undefined : undefined;
    if (isRunAgent(body?.agent) && (model || effort)) {
      const problem = await connectionManager().validateChoice(body.agent, model, effort);
      if (problem) return sendJson(res, 400, { error: problem });
    }
    try {
      runner.choose(body?.agent, model, effort);
    } catch (err) {
      return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return sendJson(res, 200, { ...runner.status(), local: true });
  }
  if (url === '/api/agent' && req.method === 'DELETE') {
    runner.clear();
    return sendJson(res, 200, { ...runner.status(), local: true });
  }
  if (url === '/api/agent/cancel' && req.method === 'POST') {
    return sendJson(res, 200, { cancelled: runner.cancel() });
  }
  sendJson(res, 404, { error: `${req.method} ${url} is not an agent route` });
}

/** Answers an agent or MCP request and returns true, or returns false when the request is for another handler. */
export function handleAgentRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  if (url === '/api/agent' || url === '/api/agent/cancel' || url === '/api/mcp' || url === '/api/mcp/studio' || url === '/api/mcp/studio/status') {
    void handleAgentRoutes(req, res, url).catch((err) => {
      if (!res.headersSent) sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
    return true;
  }
  return false;
}

/** Answers the agent trace stream or its reset and returns true, or returns false when the request is for another handler. */
export function handleTraceRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  // Handle /api/agent/trace (SSE stream for live Agent Trace telemetry)
  if (url === '/api/agent/trace' && req.method === 'GET') {
    const parsedUrl = new URL(req.url ?? '', 'http://localhost');
    const filmId = parsedUrl.searchParams.get('filmId') || undefined;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
    });

    // End a broken stream so its close handler releases subscriptions and the heartbeat.
    const writeEvent = (text: string) => {
      if (res.destroyed || res.writableEnded) return;
      try {
        res.write(text);
      } catch (error) {
        console.warn('[Studio] Trace stream write failed', error);
        res.destroy();
      }
    };

    // Handshake connected event
    writeEvent(`event: connected\ndata: ${JSON.stringify({ ok: true, timestamp: new Date().toISOString() })}\n\n`);

    // Send recent steps history so the subscriber has recent context immediately
    const history = traceBus.getRecentSteps({ filmId });
    for (const step of history) {
      writeEvent(`event: step\ndata: ${JSON.stringify(step)}\n\n`);
    }

    // Subscribe to live steps on the trace bus
    const unsubscribe = traceBus.subscribe((step) => {
      if (!filmId || !step.filmId || step.filmId === filmId) {
        writeEvent(`event: step\ndata: ${JSON.stringify(step)}\n\n`);
      }
    });

    // Subscribe to live film updates on the trace bus
    const unsubscribeFilm = traceBus.onFilmUpdate((update) => {
      if (!filmId || update.filmId === filmId) {
        writeEvent(`event: film_updated\ndata: ${JSON.stringify(update)}\n\n`);
      }
    });

    // Subscribe to film list changes (delete, restore, deletion request) so every open Studio window stays in sync
    const unsubscribeList = traceBus.onFilmListChange((change) => {
      writeEvent(`event: films_changed\ndata: ${JSON.stringify(change)}\n\n`);
    });

    // Keep connection alive with periodic heartbeat
    const heartbeat = setInterval(() => {
      writeEvent(': heartbeat\n\n');
    }, 15000);

    res.once('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      unsubscribeFilm();
      unsubscribeList();
    });
    return true;
  }

  // Handle DELETE /api/agent/trace (Reset trace history)
  if (url === '/api/agent/trace' && req.method === 'DELETE') {
    traceBus.clear();
    sendJson(res, 200, { ok: true, message: 'Trace history cleared' });
    return true;
  }

  return false;
}
