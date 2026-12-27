/**
 * File Description: The words the owner reads about a maker: connected or not, what is left, when an empty allowance is back, and which model with which thinking level works.
 * Inputs and outputs: a connection or a seat -> a short plain text.
 * Used by: editor/src/components/team/{Connect,SeatPicker,WhoDoesWhat}.tsx, editor/src/components/chat/FilmChat.tsx, editor/src/App.tsx.
 */

import { CONNECTION_LABEL, type Connection, type SeatedMaker } from "../../../../backend/agentRun/connectionTypes";
import type { Seat } from "./SeatPicker";

/** The model id some makers list for their own choice; the maker's name alone says that already. */
export const MAKERS_OWN = "default";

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

/** Why a maker cannot work now, or null when it can. */
export function whyNot(connection: SeatedMaker): string | null {
  if (connection.checking) return "Looking...";
  if (connection.state === "connected") return null;
  if (connection.state === "allowance_empty") return `Back ${backAt(connection.refillsAt)}`;
  return connection.state === "problem" ? "Has a problem" : connection.state === "not_installed" ? "Not on this Mac" : "Sign in needed";
}

/** The words as they stand after a comma. */
export function inSentence(words: string): string {
  return words.charAt(0).toLowerCase() + words.slice(1);
}

/** A thinking level as a word. */
export function effortWord(effort: string): string {
  return effort === "xhigh" ? "Extra high" : effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** Who sits in a seat, as short as it stays clear. */
export function seatWords(seat: Seat, connections: Connection[]): { name: string; detail: string } {
  const connection = connections.find(({ id }) => id === seat.agent);
  const name = connection?.name ?? CONNECTION_LABEL[seat.agent];
  const model = connection?.models.find(({ id }) => id === seat.model)?.name ?? seat.model;
  // "Gemini Pro" beside "Gemini" says the maker twice.
  return { name, detail: [model?.startsWith(`${name} `) ? model.slice(name.length + 1) : model, seat.effort && effortWord(seat.effort)].filter(Boolean).join(", ") };
}

/** The models of a maker the owner chooses from: its own ones, without the maker's name before them. */
export function modelsToShow({ id, name, models }: Connection): Array<{ id: string; name: string }> {
  return models
    .filter((model) => model.id !== MAKERS_OWN && (id !== "agy" || model.name.startsWith(`${name} `)))
    .map((model) => ({ id: model.id, name: model.name.startsWith(`${name} `) ? model.name.slice(name.length + 1) : model.name }));
}
