/**
 * File Description: Shares the Studio server's local-page decision and the local Studio guidance with the editor controls.
 * Inputs and outputs: Local access reported by /api/agent and the page address -> read-only UI and the loopback URL or launch command.
 * Used by: App, HostedStudio, the Agent sheet and the Studio lenses.
 */

import { createContext, useContext } from "react";

export const LOCAL_STUDIO_COMMAND = "aideos studio";
export const StudioReadOnly = createContext(true);

// The server remains responsible for enforcing access on every request.
export function useStudioReadOnly(): boolean {
  return useContext(StudioReadOnly);
}

// Returns this Studio's loopback URL when the page names a server port, or null for a hosted page served on the default port.
export function localStudioUrl(port: string = window.location.port): string | null {
  return port ? `http://localhost:${port}/` : null;
}

// True on the hosted website's /studio/ address, where a finished example film is served from static assets without the backend.
export function isHostedStudio(pathname: string = window.location.pathname): boolean {
  return pathname === "/studio" || pathname.startsWith("/studio/");
}
