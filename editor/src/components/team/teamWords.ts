/**
 * File Description: The words the owner reads about makers, jobs and thinking levels.
 * Inputs and outputs: a connection, a job or a seat -> a short plain text.
 * Used by: editor/src/components/team/*.
 */

import type { Connection, Job, Seat } from "./contract";

export const JOB_WORDS: Record<Job, { name: string; about: string }> = {
  orchestrator: { name: "Lead", about: "Plans the film and hands out the work" },
  script: { name: "Idea and script", about: "What the film says" },
  pictures: { name: "Pictures", about: "Draws every scene" },
  flow: { name: "Flow", about: "Movement, camera and cut" },
  review: { name: "Final review", about: "Watches the film before you do" },
};

/** Says when an allowance is back: the time, and the day when it is not today. */
export function backAt(iso: string | undefined): string {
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

/** Why a maker cannot take a job now, or null when it can. */
export function whyNot(connection: Connection, job: Job | undefined): string | null {
  if (connection.checking) return "Looking...";
  if (connection.state === "allowance_empty") return `Back ${backAt(connection.refillsAt)}`;
  if (connection.state !== "connected") return connection.state === "problem" ? "Has a problem" : stateWords(connection);
  return job && !connection.can.includes(job) ? (job === "pictures" ? "Cannot draw" : "Not for this job") : null;
}

/** A thinking level as a word. */
export function effortWord(effort: string): string {
  return effort === "xhigh" ? "Extra high" : effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** Who sits in a seat, as short as it stays clear. */
export function seatWords(seat: Seat, connections: Connection[]): { name: string; detail: string } {
  const connection = connections.find(({ id }) => id === seat.agent);
  const model = connection?.models.find(({ id }) => id === seat.model);
  const name = connection?.name ?? seat.agent;
  // "Gemini Pro" beside "Gemini" says the maker twice.
  return { name, detail: [model?.name.replace(new RegExp(`^${name} `), ""), seat.effort && effortWord(seat.effort)].filter(Boolean).join(", ") };
}

/** The first maker that can take a job now. */
export function standIn(connections: Connection[], job: Job): Connection | undefined {
  return connections.find((one) => one.enabled && whyNot(one, job) === null);
}
