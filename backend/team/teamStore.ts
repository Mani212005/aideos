/**
 * File Description: Keeps who does which job: the team of one film in its folder (team.json) and the owner's usual team (~/.aideos/team.json), which a film gets only when the owner chooses it for that film. In a film without a team of its own, the model the owner picked does every job. Only the owner's own requests write here; no agent has a tool for it.
 * Inputs and outputs: a film id and the owner's choice -> the checked team of that film, or a plain sentence saying why it was refused.
 * Used by: backend/team/routes.ts, backend/team/team.test.ts.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { environment } from "../env";
import { RUN_AGENTS } from "../agentRun/agents";
import { AGENT_JOBS, CONNECTION_LABEL } from "../agentRun/connectionTypes";
import { writeJsonAtomic } from "../fsAtomic";
import { FILM_ID, packageDir, withFilmLock } from "../pipeline/filmStore";
import { JOBS, type FilmTeam, type Seat, type Stops, type Team } from "./types";

/** The owner asked for something that cannot be done; the message is a sentence for them. */
export class TeamRefusal extends Error {
  readonly status: 400 | 404 | 409 | 507;

  // Keeps the HTTP status beside the sentence.
  constructor(status: 400 | 404 | 409 | 507, message: string) {
    super(message);
    this.name = "TeamRefusal";
    this.status = status;
  }
}

const seatSchema = z.strictObject({
  agent: z.enum(RUN_AGENTS),
  model: z.string().trim().min(1).max(120).optional(),
  effort: z.string().trim().min(1).max(40).optional(),
});

/** A whole team: every job has somebody. */
export const teamSchema = z.strictObject({ orchestrator: seatSchema, script: seatSchema, pictures: seatSchema, flow: seatSchema, review: seatSchema });
export const stopsSchema = z.strictObject({ afterScript: z.boolean(), beforeExport: z.boolean() });
/** What team.json holds. A film whose owner changed only the stops has no team of its own. */
const fileSchema = z.object({ team: teamSchema.optional(), stops: stopsSchema.optional() });

const STOPS_AT_START: Stops = { afterScript: true, beforeExport: true };

/** What the store needs to know about the makers; tests pass stand-ins. */
interface TeamStoreDeps {
  /** The model the owner picked, for a film when one is named: it does everything while they chose no team. */
  everyone: (film?: string) => Seat;
  /** Who looks at the finished film then, when the owner uses more than one maker: another one than made it. */
  checker?: (maker: Seat) => Seat | undefined;
  /** Says why a maker cannot take a model or thinking level, or null when it can. */
  refuseChoice: (seat: Seat) => Promise<string | null>;
  usualFile?: string;
}

/** The teams of the owner's films. */
export class TeamStore {
  private readonly deps: TeamStoreDeps;
  private readonly usualFile: string;

  // Plain fields rather than parameter properties: the editor build allows only erasable syntax.
  constructor(deps: TeamStoreDeps) {
    this.deps = deps;
    const stateDir = environment.AIDEOS_STATE_DIR || path.join(os.homedir(), ".aideos");
    this.usualFile = deps.usualFile ?? path.join(stateDir, "team.json");
  }

  /** The folder of a film the owner has. */
  folder(film: string): string {
    return filmFolder(film);
  }

  /** The team the owner can choose for a film; before they ever chose one, their maker and another one that checks. */
  usual(): Team {
    const saved = readTeamFile(this.usualFile, "your usual team");
    if (saved?.team) return saved.team;
    const maker = this.deps.everyone();
    return { ...oneForEverything(maker), review: this.deps.checker?.(maker) ?? maker };
  }

  /** The team of a film and where it waits for the owner. */
  read(film: string): FilmTeam {
    const saved = readTeamFile(path.join(filmFolder(film), "team.json"), "the team of this film");
    return { team: saved?.team ?? oneForEverything(this.deps.everyone(film)), chosen: Boolean(saved?.team), stops: saved?.stops ?? STOPS_AT_START };
  }

  /** Saves the owner's usual team. */
  async saveUsual(team: Team): Promise<Team> {
    await this.check(team);
    writeJsonAtomic(this.usualFile, { team });
    return this.usual();
  }

  /** Saves what the owner changed for one film: its team, its stops, or that they chose their usual team for it. What is left out stays. */
  async save(film: string, change: { team?: Team; usual?: true; stops?: Stops }): Promise<FilmTeam> {
    const folder = filmFolder(film);
    if (change.team) await this.check(change.team);
    withFilmLock(folder, () => {
      const file = path.join(folder, "team.json");
      let now: z.infer<typeof fileSchema> | null = null;
      try {
        now = readTeamFile(file, "the team of this film");
      } catch (error) {
        // Choosing a team repairs a damaged file; its stops are then as at the start.
        if (!change.team && !change.usual) throw error;
      }
      const team = change.usual ? this.usual() : change.team ?? now?.team;
      const stops = change.stops ?? now?.stops;
      writeJsonAtomic(file, { ...(team ? { team } : {}), ...(stops ? { stops } : {}) });
    });
    return this.read(film);
  }

  // Refuses a team with a seat its maker cannot fill, naming the job.
  private async check(team: Team): Promise<void> {
    for (const job of JOBS) {
      const seat = team[job];
      if (!AGENT_JOBS[seat.agent].includes(job)) throw new TeamRefusal(400, `${CONNECTION_LABEL[seat.agent]} cannot do the job "${job}".`);
      const refused = await this.deps.refuseChoice(seat);
      if (refused) throw new TeamRefusal(400, refused);
    }
  }
}

// Gives every job to the same maker.
function oneForEverything(seat: Seat): Team {
  return { orchestrator: seat, script: seat, pictures: seat, flow: seat, review: seat };
}

// Finds the folder of a film the owner has. A film that is only an idea has a folder and no film.json yet.
function filmFolder(film: string): string {
  if (!FILM_ID.test(film) || !fs.existsSync(packageDir(film))) throw new TeamRefusal(404, `There is no film "${film}".`);
  return packageDir(film);
}

// Reads one team file, or null when there is none. A file that cannot be understood is said, never quietly replaced by another team.
function readTeamFile(file: string, what: string): z.infer<typeof fileSchema> | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return fileSchema.parse(JSON.parse(text));
  } catch {
    throw new Error(`The file with ${what} is damaged (${file}). Choose the team again, or delete the file.`);
  }
}
