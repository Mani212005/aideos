/**
 * File Description: The shape of an MCP tool answer: one text block (or text and pictures) with an error flag, and the wrapper that turns a throw into such an answer. It imports nothing, so the stdio server can use it without loading the preview engines.
 * Inputs and outputs: text or content blocks, or a tool body -> the content object an MCP tool returns.
 * Used by: backend/mcp/*.ts tool modules and backend/team/jobTools.ts.
 */

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** Wraps text or pictures in the shape MCP results use. */
export function reply(content: string | Content[], isError = false) {
  return { content: typeof content === "string" ? [{ type: "text" as const, text: content }] : content, ...(isError ? { isError: true } : {}) };
}

/** Runs a tool body and turns a throw into an answer the agent can act on. */
export async function guarded(body: () => Promise<ReturnType<typeof reply>> | ReturnType<typeof reply>) {
  try {
    return await body();
  } catch (error) {
    return reply(error instanceof Error ? error.message : String(error), true);
  }
}
