/**
 * File Description: Shares the Studio server's local-page decision with the editor controls.
 * Inputs and outputs: Local access reported by /api/agent -> read-only UI until local access is confirmed.
 * Used by: App, the Agent sheet and the Studio lenses.
 */

import { createContext, useContext } from "react";

export const LOCAL_STUDIO_COMMAND = "npm --prefix editor run dev -- --host 127.0.0.1";
export const StudioReadOnly = createContext(true);

// The server remains responsible for enforcing access on every request.
export function useStudioReadOnly(): boolean {
  return useContext(StudioReadOnly);
}
