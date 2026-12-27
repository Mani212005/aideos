/**
 * File Description: Watches what one agent run writes into a film, tool call by tool call, so its own changes are told apart from an edit the owner makes meanwhile, and a design file that no passing build used goes back to the last state that belongs to the film, also after the Studio was killed in the middle.
 * Inputs and outputs: a film id and a call before and after every tool call of the run -> what the run changed step by step, whether the owner edited too, and unbuilt design files put back.
 * Used by: backend/studioChat/chat.ts, backend/team/teamRunner.ts.
 */

import fs from "node:fs";
import { z } from "zod";
import { writeJsonAtomic } from "../fsAtomic";
import { isDrawingInFilm } from "../mcp/designTools";
import { showPinnedTakes } from "../pictures/cli";
import { readStoredFilm, type StoredFilm } from "../pipeline/filmStore";
import { buildSvgSources } from "../scene/buildSvgSources";
import { describeChange } from "../studioChat/changes";
import type { ChatChange } from "../studioChat/types";
import { readDesignState, readDrawings, restoreAgentDesignWrites } from "./filmCopy";

/** What the build leaves behind when it passes: once this changed, the design on disk is in the film. */
const LAST_BUILD = "design/unedited-film.json";

/** What a run has written and no build has used yet, as it is kept on disk. Files are in base64; null means there is none. */
const unbuiltSchema = z.object({
  pid: z.number().int(),
  lastBuild: z.string().nullable(),
  take: z.boolean(),
  files: z.record(z.string(), z.object({ wrote: z.string().nullable(), good: z.string().nullable() })),
});

/** What one run writes into one film. */
export class AgentWrites {
  /** True once somebody else changed the film while the run was at it. */
  ownerEdited = false;
  /** What each tool call changed, for when the owner edited the film meanwhile: comparing the whole film would call their edit the agent's. */
  readonly steps: Array<Omit<ChatChange, "afterRev">> = [];
  private readonly filmId: string;
  /** Revision of the film after the agent's last own write; another one means the owner edited meanwhile. */
  private agentRev: string | null;
  /** The film and its drawings when the agent's present tool call began. */
  private present?: { stored: StoredFilm; drawings: Map<string, string>; design: Map<string, Buffer> };
  /** Last design/drawing bytes known to belong to film.json on disk (updated after each good step). */
  private goodDesign: Map<string, Buffer>;
  /** Files modified by design/picture tools since `goodDesign`, mapped to the bytes the agent wrote (null when deleted). */
  private readonly pendingDesign = new Map<string, Buffer | null>();
  /** True while a picture take was stored or chosen that no build has used yet: the image under a picture's own name changes with it. */
  private pendingTake = false;
  /** Where the unbuilt design is noted for a Studio that starts after this one was killed. */
  private readonly keptIn?: string;

  // Plain fields rather than parameter properties: the editor build allows only erasable syntax.
  constructor(filmId: string, keptIn?: string) {
    this.filmId = filmId;
    this.keptIn = keptIn;
    this.agentRev = readStoredFilm(filmId)?.rev ?? null;
    this.goodDesign = readDesignState(filmId);
  }

  /** Before a tool call: whatever is not as the agent left it was changed by the owner. */
  before(): void {
    const stored = readStoredFilm(this.filmId);
    if (stored?.rev !== this.agentRev) this.ownerEdited = true;
    const design = readDesignState(this.filmId);
    // A design file that is not as the agent left it was saved by the owner: that version is the one to go back to.
    for (const rel of new Set([...this.goodDesign.keys(), ...this.pendingDesign.keys(), ...design.keys()])) {
      const known = this.pendingDesign.has(rel) ? this.pendingDesign.get(rel) ?? undefined : this.goodDesign.get(rel), now = design.get(rel);
      if (known === now || (known && now?.equals(known))) continue;
      this.pendingDesign.delete(rel);
      if (now) this.goodDesign.set(rel, now);
      else this.goodDesign.delete(rel);
    }
    this.present = stored ? { stored, drawings: readDrawings(this.filmId), design } : undefined;
    this.agentRev = stored?.rev ?? null;
  }

  /** After a tool call, at once, before a save of the owner can come in between. True when a failed build took the agent's design files back. */
  after(outcome: { tool?: string; failed?: boolean } = {}): boolean {
    let takenBack = false;
    const stored = readStoredFilm(this.filmId);
    const before = this.present;
    if (stored && before) {
      const now = readDrawings(this.filmId);
      const nowDesign = readDesignState(this.filmId);
      const touchedFiles = [...new Set([...before.design.keys(), ...nowDesign.keys()])].filter((rel) => {
        const a = before.design.get(rel);
        const b = nowDesign.get(rel);
        return a === undefined ? b !== undefined : b === undefined || !a.equals(b);
      });
      if (outcome.tool === "aideos_design_build" && !outcome.failed) {
        // A passing build brings design files and film.json back in step.
        this.pendingDesign.clear();
        this.pendingTake = false;
        this.goodDesign = nowDesign;
      } else if (outcome.tool === "aideos_design_build") {
        takenBack = this.pendingDesign.size > 0 || this.pendingTake;
        // A failed build reverts only files this run wrote since the last good state (including any pin from a failed rebuild).
        for (const rel of touchedFiles) this.pendingDesign.set(rel, nowDesign.get(rel) ?? null);
        this.takeUnbuiltBack();
      } else {
        if (outcome.tool === "aideos_add_picture" || outcome.tool === "aideos_pin_take") this.pendingTake = true;
        // Any drawing already used by the film shows immediately regardless of which tool wrote it; new drawings and design files stay pending until a passing build.
        for (const rel of touchedFiles) {
          if (!outcome.failed && isDrawingInFilm(stored.film, this.filmId, rel)) {
            const bytes = nowDesign.get(rel);
            if (bytes) this.goodDesign.set(rel, bytes);
            else this.goodDesign.delete(rel);
          } else {
            this.pendingDesign.set(rel, nowDesign.get(rel) ?? null);
          }
        }
      }
      const redrawn = [...new Set([...before.drawings.keys(), ...now.keys()])].filter((name) => before.drawings.get(name) !== now.get(name));
      const step = stored.rev === before.stored.rev && redrawn.length === 0 ? null : describeChange(before.stored.film, stored.film, redrawn);
      if (step) this.steps.push(step);
    }
    this.agentRev = stored?.rev ?? null;
    this.keep();
    return takenBack;
  }

  /** Somebody else's build passed: what this run had written by then is in the film now, or belongs beside it. */
  built(): void {
    this.pendingDesign.clear();
    this.pendingTake = false;
    this.goodDesign = readDesignState(this.filmId);
    this.keep();
  }

  /** At the end of the run: an edit made after the last tool call is the owner's too. */
  end(): void {
    if (readStoredFilm(this.filmId)?.rev !== this.agentRev) this.ownerEdited = true;
  }

  /** Puts what the agent wrote and no build used back to the last state that belongs to the film. A painted picture stays as an unused take; the image the film shows is the pinned one again. With `handOver` a new look and new drawings the film does not show yet stay for whoever goes on. True when something went back. */
  takeUnbuiltBack(handOver = false): boolean {
    if (handOver) {
      const film = readStoredFilm(this.filmId)?.film ?? null;
      for (const rel of this.pendingDesign.keys()) if (rel === "design/look.json" || rel === "design/LOOK.md" || (rel.endsWith(".svg") && !isDrawingInFilm(film, this.filmId, rel))) this.pendingDesign.delete(rel);
    }
    const back = this.pendingDesign.size > 0 || this.pendingTake;
    if (this.pendingDesign.size > 0) {
      restoreAgentDesignWrites(this.filmId, this.goodDesign, this.pendingDesign);
      this.pendingDesign.clear();
      buildSvgSources();
    }
    if (this.pendingTake) showPinnedTakes(this.filmId);
    this.pendingTake = false;
    this.keep();
    return back;
  }

  // Notes on disk what no build has used yet, or removes the note when there is nothing.
  private keep(): void {
    if (!this.keptIn) return;
    if (this.pendingDesign.size === 0 && !this.pendingTake) return fs.rmSync(this.keptIn, { force: true });
    const files = [...this.pendingDesign].map(([rel, wrote]) => [rel, { wrote: inText(wrote), good: inText(this.goodDesign.get(rel)) }]);
    writeJsonAtomic(this.keptIn, { pid: process.pid, lastBuild: inText(this.goodDesign.get(LAST_BUILD)), take: this.pendingTake, files: Object.fromEntries(files) } satisfies z.infer<typeof unbuiltSchema>);
  }
}

/** Puts back what a run had written without a build when its Studio was killed. A file somebody saved since stays as it is, and so does a design that a build has used. True when something went back. */
export function takeBackAfterKill(filmId: string, keptIn: string): boolean {
  if (!fs.existsSync(keptIn)) return false;
  const kept = unbuiltSchema.parse(JSON.parse(fs.readFileSync(keptIn, "utf8")));
  // Another Studio on the same films may still be at it.
  if (kept.pid !== process.pid && isRunning(kept.pid)) return false;
  const now = readDesignState(filmId);
  const files = Object.entries(kept.files).filter(([rel, { wrote }]) => inText(now.get(rel)) === wrote);
  const back = inText(now.get(LAST_BUILD)) === kept.lastBuild && (files.length > 0 || kept.take);
  if (back) {
    const good = new Map(files.flatMap(([rel, file]) => (file.good === null ? [] : [[rel, Buffer.from(file.good, "base64")]])));
    restoreAgentDesignWrites(filmId, good, new Map(files.map(([rel, { wrote }]) => [rel, wrote === null ? null : Buffer.from(wrote, "base64")])));
    if (kept.take) showPinnedTakes(filmId);
    buildSvgSources();
  }
  fs.rmSync(keptIn);
  return back;
}

// A file as text for the note on disk.
function inText(contents: Buffer | null | undefined): string | null {
  return contents?.toString("base64") ?? null;
}

// Whether a program with this number runs now.
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
