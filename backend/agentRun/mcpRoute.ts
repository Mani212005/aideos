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
import { createMcpServer } from "../mcp/server";
import { createJobMcpServer, type RunningTeam } from "../team/jobTools";
import { teamRunner } from "../team/studioTeam";
import { hasProxyForwardingHeaders, isLoopbackIp } from "../studioApiGuard";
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

// Reads and parses the JSON request body, refusing one that is too large or not JSON.
function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("the request body is not JSON"));
      }
    });
    req.on("error", reject);
  });
}

/** Serves one MCP request from an agent on this machine. */
export async function handleMcpRequest(req: IncomingMessage, res: ServerResponse, runner: AgentRunner, team: () => RunningTeam = teamRunner): Promise<void> {
  if (!isSameMachineAgentRequest(req)) {
    return refuse(res, 403, "the aideos MCP endpoint serves only coding agents on the studio's own machine");
  }
  if (req.method !== "POST") return refuse(res, 405, "the aideos MCP endpoint is stateless; use POST");
  let body: unknown;
  try {
    body = await readJson(req);
  } catch (err) {
    return refuse(res, 400, err instanceof Error ? err.message : String(err));
  }
  const asked = new URL(req.url ?? "", "http://localhost").searchParams;
  const work = asked.get("work");
  if (work !== null) {
    const tools = createJobMcpServer(work, team());
    return tools ? serve(req, res, body, tools) : refuse(res, 403, "this work is over");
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
