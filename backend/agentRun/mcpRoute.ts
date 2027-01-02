/**
 * File Description: The studio's aideos MCP endpoint (POST /api/mcp) for coding agents on the studio's own machine. It
 * serves the confined toolset statelessly, one server and transport per request, and needs no token: it answers only a
 * process on this machine (a loopback peer, or the studio's own address when it binds a network interface) that sends no
 * browser Origin and no proxy forwarding headers. That is the trust boundary the local studio's other writes already have,
 * and its URL never changes, so an agent's MCP config never goes stale. A hosted deployment refuses it. With ?film=<id> it
 * is the endpoint of that film's chat: the chat's tools, and no call that names another film. With ?work=<id> it is the
 * endpoint of one job of a film's team, as long as that work runs.
 * Inputs and outputs: an HTTP request with an MCP JSON-RPC body -> the MCP response, and one activity line per tool call
 * for the running task.
 * Used by: backend/server/routes/agent.ts, backend/agentRun/agentRun.test.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createChatMcpServer, FILM_ARGUMENTS } from "../mcp/chatTools";
import {
  type ControlAuthStore,
  hasValidControlSecret,
  isControlClientRequest,
  resolveControlEndpointUrl,
  studioControlAuth,
} from "../mcp/controlAuth";
import { createMcpServer } from "../mcp/server";
import { createStudioControlMcpServer, type StudioControlServerDeps } from "../mcp/studioControlServer";
import { createJobMcpServer, createSwimReviewMcpServer, type RunningTeam } from "../team/jobTools";
import { teamRunner } from "../team/studioTeam";
import { testSwimRunner } from "../filmCheck/testSwimRunner";
import { hasProxyForwardingHeaders, isLocalStudioPage, isLoopbackIp } from "../studioApiGuard";
import { readJsonBody } from "../studioRequest";
import type { AgentRunner } from "./runner";

const MAX_BODY_BYTES = 8 * 1024 * 1024;

/** True when the request comes from a program on the studio's own machine rather than a browser page or a proxy. */
export function isSameMachineAgentRequest(req: IncomingMessage): boolean {
  if (req.headers.origin !== undefined) return false;
  if (hasProxyForwardingHeaders(req)) return false;
  const remote = req.socket?.remoteAddress;
  if (!remote) return false;
  return isLoopbackIp(remote) || remote === req.socket?.localAddress;
}

/** Summarises an MCP tools/call request as one activity line (tool name and the film or file it touches), or null. */
export function describeToolCall(body: unknown): string | null {
  const b = body as { method?: string; params?: { name?: string; arguments?: Record<string, unknown> } } | null;
  if (b?.method !== "tools/call" || !b.params?.name) return null;
  const args = b.params.arguments ?? {};
  const target = [args.path, args.filmId, args.film, args.slug, args.title].find((v) => typeof v === "string");
  return `${b.params.name.replace(/^aideos_/, "")}${target ? ` ${String(target).slice(0, 120)}` : ""}`;
}

// The film a tool call names when it is not the one its chat is about, or null.
function otherFilm(body: unknown, film: string): string | null {
  const call = body as { method?: string; params?: { arguments?: Record<string, unknown> } } | null;
  if (call?.method !== "tools/call") return null;
  const args = call.params?.arguments ?? {};
  // Every one of them, also those the tool does not know: a tool reads the one it wants.
  const named = FILM_ARGUMENTS.filter((name) => args[name] !== undefined).map((name) => args[name]);
  if (named.length === 0) return "no film";
  const other = named.find((one) => one !== film);
  return other === undefined ? null : String(other);
}

// Writes a JSON error reply.
function refuse(res: ServerResponse, status: number, error: string): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ error }));
}

/** Serves one MCP request from an agent on this machine. */
export async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  runner: AgentRunner,
  team: () => RunningTeam = teamRunner,
  isSwimReviewing: (filmId: string) => boolean = (filmId) => testSwimRunner().isAgentReviewing(filmId),
): Promise<void> {
  if (!isSameMachineAgentRequest(req)) {
    return refuse(res, 403, "the aideos MCP endpoint serves only coding agents on the studio's own machine");
  }
  if (req.method !== "POST") return refuse(res, 405, "the aideos MCP endpoint is stateless; use POST");
  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_BODY_BYTES);
  } catch (err) {
    return refuse(res, 400, err instanceof Error ? err.message : String(err));
  }
  const asked = new URL(req.url ?? "", "http://localhost").searchParams;
  const work = asked.get("work");
  if (work !== null) {
    const tools = createJobMcpServer(work, team());
    return tools ? serve(req, res, body, tools) : refuse(res, 403, "this work is over");
  }
  const swim = asked.get("swim");
  if (swim !== null) {
    return isSwimReviewing(swim) ? serve(req, res, body, createSwimReviewMcpServer(swim)) : refuse(res, 403, "this test swim review is over");
  }
  const call = describeToolCall(body);
  if (call) runner.recordToolCall(call);
  const film = asked.get("film");
  // Several calls in one request would hide the later ones from the check below.
  if (film && Array.isArray(body)) return refuse(res, 400, "send one call per request");
  const other = film ? otherFilm(body, film) : null;
  if (other) return refuse(res, 403, `this chat is about the film "${film}" and may not touch "${other}"`);
  const handoverDir = runner.handoverDir();
  const handoverDirs = handoverDir ? [handoverDir] : [];
  return serve(req, res, body, film ? createChatMcpServer(film, { handoverDirs }) : createMcpServer({ remote: true, handoverDirs }));
}

// Reads clientInfo.name from an MCP initialize request when present.
function clientNameOf(body: unknown): string | undefined {
  const b = body as { method?: string; params?: { clientInfo?: { name?: unknown } } } | null;
  if (b?.method !== "initialize") return undefined;
  const name = b.params?.clientInfo?.name;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}

/** Optional overrides for testing the external Studio Control MCP endpoint. */
export interface ControlMcpDeps {
  auth?: ControlAuthStore;
  serverDeps?: StudioControlServerDeps;
}

/**
 * Serves one external Studio Control MCP request (POST /api/mcp/studio) from Claude Code or another local app.
 * Requires loopback-only non-browser access and a valid Mac-local Bearer secret.
 */
export async function handleControlMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ControlMcpDeps = {},
): Promise<void> {
  if (!isControlClientRequest(req)) {
    return refuse(res, 403, "the Studio MCP endpoint answers only local non-browser apps on this Mac");
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return refuse(res, 405, "the Studio MCP endpoint is stateless; use POST");
  }
  const auth = deps.auth ?? studioControlAuth();
  if (!hasValidControlSecret(req.headers.authorization, auth.getOrCreateSecret())) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="aideos"');
    return refuse(res, 401, "missing or invalid Studio MCP key");
  }
  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_BODY_BYTES);
  } catch (err) {
    return refuse(res, 400, err instanceof Error ? err.message : String(err));
  }
  auth.recordRequest(clientNameOf(body));
  const endpointUrl = resolveControlEndpointUrl(req, null);
  const studioOrigin = endpointUrl.replace(/\/api\/mcp\/studio$/, "");
  return serve(req, res, body, createStudioControlMcpServer({ studioOrigin, ...deps.serverDeps }));
}

/** Serves the local Settings view of the external Studio Control MCP endpoint (GET /api/mcp/studio/status). */
export function handleControlStatusRequest(
  req: IncomingMessage,
  res: ServerResponse,
  runner: Pick<AgentRunner, "mcpUrl">,
  auth: ControlAuthStore = studioControlAuth(),
): void {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return refuse(res, 405, "Use GET.");
  }
  const fetchSite = typeof req.headers["sec-fetch-site"] === "string" ? req.headers["sec-fetch-site"].trim().toLowerCase() : "";
  if (!isLocalStudioPage(req) || (fetchSite && fetchSite !== "same-origin")) {
    return refuse(res, 403, "Studio MCP settings are only available in the Studio on your own Mac.");
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "private, no-store");
  res.end(JSON.stringify(auth.status(resolveControlEndpointUrl(req, runner.mcpUrl()))));
}

// Answers one request with a server of its own.
async function serve(req: IncomingMessage, res: ServerResponse, body: unknown, server: McpServer): Promise<void> {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
