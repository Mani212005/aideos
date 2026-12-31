/**
 * File Description: Tells the Studio's page whether there is room on this Mac to finish a film. Only the Studio on the owner's own machine asks.
 * Inputs and outputs: GET /api/room -> { short: one sentence or null }.
 * Used by: backend/server/studioServer.ts.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeStartSentence } from "../../diskRoom";
import { isLocalStudioPage } from "../../studioApiGuard";
import { sendJson } from "../http";

/** Handles the room request; false for any other address. */
export function handleRoomRoute(req: IncomingMessage, res: ServerResponse, url: string): boolean {
  if (url !== "/api/room" || req.method !== "GET") return false;
  sendJson(res, 200, { short: isLocalStudioPage(req) ? beforeStartSentence() : null });
  return true;
}
