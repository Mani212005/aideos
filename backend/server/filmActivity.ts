/**
 * File Description: Checks whether a film is currently busy in the Studio (exporting, recording, cleaning or generating voiceover, or being worked on by the team or an agent) and explains in plain words what to wait for.
 * Inputs and outputs: a film slug -> a plain-English refusal sentence when busy, or null when the film is idle.
 * Used by: backend/server/routes/projects.ts, backend/server/filmActivity.test.ts.
 */

import fs from "node:fs";
import { agentRunner } from "../agentRun/runner";
import { isAttachingTake } from "../audio/voiceBooth/attachTake";
import { cleaningNow } from "../audio/voiceBooth/cleanTake";
import { packageDir } from "../pipeline/filmStore";
import { isRecordingFilm } from "../preview/voiceBoothRoutes";
import { speaking } from "../studioChat/speaking";
import { teamRunner } from "../team/studioTeam";
import { TeamRefusal } from "../team/teamStore";
import { exportingFilmId } from "./routes/export";
import { isGeneratingVoiceover } from "./routes/voiceover";

export interface FilmActivityProbes {
  exportingFilmId?: () => string | null;
  isRecordingFilm?: (slug: string) => boolean;
  isCleaningTake?: (slug: string) => boolean;
  isAttachingTake?: (slug: string) => boolean;
  isGeneratingVoiceover?: (slug: string) => boolean;
  isSpeakingLine?: (slug: string) => boolean;
  teamWorkingOn?: (slug: string) => string | null;
  teamHasQueuedWork?: (slug: string) => boolean;
  agentStatus?: () => { running?: { filmId: string; agentLabel: string }; hasWorkFor: (slug: string) => boolean };
}

/** Returns a plain-English refusal explaining what to wait for when `slug` is busy, or null when idle. */
export function filmBusyReason(slug: string, probes: FilmActivityProbes = {}): string | null {
  return filmBusyReasonForAction(slug, "delete", probes);
}

/**
 * Checks whether `slug` is too busy for `action` ("delete", "restore", or "save") and returns a plain-English sentence.
 * Saving a version is allowed while an export runs (reading/cloning does not touch live files), while restoring and deleting are blocked.
 */
export function filmBusyReasonForAction(
  slug: string,
  action: "delete" | "restore" | "save",
  probes: FilmActivityProbes = {},
): string | null {
  const verb = action === "restore" ? "going back to an older version" : action === "save" ? "saving a version" : "deleting";

  if (action !== "save") {
    const activeExport = (probes.exportingFilmId ?? exportingFilmId)();
    if (activeExport === slug) {
      return `This film is being exported right now. Wait for the export to finish or cancel it before ${verb}.`;
    }
  }

  if ((probes.isRecordingFilm ?? isRecordingFilm)(slug)) {
    return `This film is being recorded right now. Stop recording in the Voice Booth before ${verb}.`;
  }

  if ((probes.isCleaningTake ?? ((id) => cleaningNow.has(id)))(slug) || (probes.isAttachingTake ?? isAttachingTake)(slug)) {
    return `A recording for this film is being processed right now. Wait for it to finish before ${verb}.`;
  }

  if ((probes.isGeneratingVoiceover ?? isGeneratingVoiceover)(slug) || (probes.isSpeakingLine ?? ((id) => speaking.has(id)))(slug)) {
    return `Narration for this film is being generated right now. Wait for it to finish before ${verb}.`;
  }

  const defaultTeamWorkingOn = (id: string): string | null => {
    if (!fs.existsSync(packageDir(id))) return null;
    try {
      return teamRunner().workingOn(id);
    } catch (error) {
      if (error instanceof TeamRefusal) return null;
      throw error;
    }
  };

  const defaultTeamQueued = (id: string): boolean => {
    if (!fs.existsSync(packageDir(id))) return false;
    try {
      return teamRunner().list(id).some((w) => w.state === "working" || w.state === "waiting");
    } catch (error) {
      if (error instanceof TeamRefusal) return false;
      throw error;
    }
  };

  const teamWorking = (probes.teamWorkingOn ?? defaultTeamWorkingOn)(slug);
  if (teamWorking) {
    return `${teamWorking} Wait for the team to finish or stop them before ${verb}.`;
  }

  const teamQueued = (probes.teamHasQueuedWork ?? defaultTeamQueued)(slug);
  if (teamQueued) {
    return `The team is working on this film right now. Wait for them to finish or stop them before ${verb}.`;
  }

  const status = (probes.agentStatus ?? (() => {
    const runner = agentRunner();
    return { running: runner.status().running, hasWorkFor: (id: string) => runner.hasWorkFor(id) };
  }))();
  if (status.running?.filmId === slug) {
    return `${status.running.agentLabel} is working on this film right now. Wait for it to finish or cancel it before ${verb}.`;
  }
  if (status.hasWorkFor(slug)) {
    return `An agent is queued to work on this film right now. Wait for it to finish or cancel it before ${verb}.`;
  }

  return null;
}
