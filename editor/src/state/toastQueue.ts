/**
 * File Description: Keep important notices until their own dismissal or timeout.
 * Inputs and outputs: queued notices and one new notice -> updated queue.
 * Used by: useToasts.
 */

export function enqueueToast<T extends { tone: string; sticky?: boolean; action?: unknown }>(
  previous: T[],
  next: T,
): T[] {
  return [...previous.filter((item) => item.tone === "danger" || item.sticky || item.action), next];
}
