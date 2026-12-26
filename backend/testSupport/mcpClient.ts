/**
 * File Description: Shared in-memory MCP client helpers for backend MCP tests: reads a tool call's text payload and runs a callback against a connected in-memory client/server pair with guaranteed teardown.
 * Inputs and outputs: McpServerOptions and a callback -> the callback's result after closing both client and server.
 * Used by: backend/mcp/*.test.ts and backend/blocking/blockingMcp.test.ts.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer, type McpServerOptions } from "../mcp/server";

/** Reads the text payload from one MCP call result. */
export function toolText(result: unknown): string {
  if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)) return "";
  return String((result.content[0] as { text?: string } | undefined)?.text);
}

/** Connects an in-memory MCP client to a fresh server, runs the body, and closes both. */
export async function withMcpClient<T>(options: McpServerOptions, body: (client: Client) => Promise<T>): Promise<T> {
  const server = createMcpServer(options);
  const client = new Client({ name: "aideos-mcp-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return await body(client);
  } finally {
    await client.close();
    await server.close();
  }
}
