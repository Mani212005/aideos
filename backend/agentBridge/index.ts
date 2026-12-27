/**
 * File Description: Authoritative entry point and facade for the Aideos Agent Bridge Hub.
 * Inputs and outputs: bridge configuration and task definitions -> initialized agent bridge instance and dispatch queue.
 * Used by: backend/pipeline/run.ts, backend/mcp/server.ts, backend/server/http.ts, backend/server/studioFilms.ts, backend/server/routes/broll.ts, backend/server/routes/scripts.ts, backend/server/routes/agent.ts, backend/server/routes/voiceover.ts, backend/server/routes/projects.ts.
 */

export * from "./types";
export * from "./taskQueue";
export * from "./contextBuilder";
export * from "./dispatcher";
export * from "./traceBus";
