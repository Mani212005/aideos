/**
 * File Description: The words the owner reads about a maker: connected or not, what is left, and when an empty allowance is back.
 * Inputs and outputs: a connection -> a short plain text.
 * Used by: editor/src/components/team/Connect.tsx.
 */

import type { Connection } from "../../../../backend/agentRun/connectionTypes";

// Says when an allowance is back: the time, and the day when it is not today.
function backAt(iso: string | undefined): string {
  if (!iso) return "later";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "later";
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === new Date().toDateString() ? `at ${time}` : `on ${at.toLocaleDateString("en-GB", { weekday: "long" })} at ${time}`;
}

/** The state of a maker in words. */
export function stateWords(connection: Connection): string {
  if (connection.checking) return "Looking...";
  if (connection.signingIn) return "Finish on the page that opened";
  switch (connection.state) {
    case "connected": {
      const { models, allowance } = connection;
      return ["Connected", models.length > 0 && (models.length === 1 ? "1 model" : `${models.length} models`), allowance && `${allowance.leftPercent}% ${allowance.window === "week" ? "of the week" : "for the next hours"} left`].filter(Boolean).join(", ");
    }
    // Without a sign-in of its own that the Studio can open, the server says what to do.
    case "sign_in_needed": return connection.signIn === false && connection.message ? connection.message : "Sign in needed";
    case "not_installed": return "Not on this Mac";
    case "allowance_empty": return `Allowance empty, back ${backAt(connection.refillsAt)}`;
    case "problem": return connection.message ?? "Has a problem";
  }
}
