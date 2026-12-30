/**
 * File Description: Non-blocking toast notification queue for the Aideos editor.
 * Inputs and outputs: none -> active toast list (bounded to the newest four) and notify/update/dismiss callbacks.
 * Used by: editor/src/state/useFilmProject.ts.
 */

import { useCallback, useRef, useState } from "react";
import type { NoteTone, ToastMessage } from "../components/ui";

export type NotifyOptions = Partial<Omit<ToastMessage, "id" | "tone" | "text">>;

export type NotifyFn = (tone: NoteTone, text: string, options?: NotifyOptions) => number;

/** Manages the editor's non-blocking toast message queue. */
export function useToasts() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeq = useRef(1);

  /** Queue a non-blocking status message and return its id so it can be updated later. */
  const notify = useCallback<NotifyFn>((tone, text, options) => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, tone, text, ...options }]);
    return id;
  }, []);

  /** Update a queued message in place, used to drive long-running job progress. */
  const updateToast = useCallback((id: number, patch: Partial<Omit<ToastMessage, "id">>) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  /** Remove a queued message. */
  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return { toasts, notify, updateToast, dismissToast };
}
