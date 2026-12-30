/**
 * File Description: Runs the real production pipeline and director for repo-owned fixture films. Fixture films are
 * authored by tests and journeys, not by the owner, so they carry no owner approval record; these wrappers mark each
 * run exempt from the approval gate (ProductionRequest.exemptFromOwnerApproval) and change nothing else. The gate
 * itself is tested against the unwrapped runProduction in backend/filmApproval/filmApproval.test.ts. A test that
 * spawns the real CLI (which never exempts a film) seeds the answers and the approval with approveFixtureFilm instead.
 * Inputs and outputs: ProductionRequest or DirectorRequest plus a progress handler -> the real ProductionResult or
 * DirectorResult; a fixture film slug -> its vision, and an approved approval record on a throwaway fixture channel.
 * Used by: pipeline, director, cinema production, reel cut, MCP and screenplay tests, and the journeys.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initChannelProfile, resolveChannelDir } from "../channels/store";
import { environment } from "../env";
import { proposeFilmApproval, stampOwnerApproval, type FilmApproval } from "../filmApproval/record";
import type { FilmDirection } from "../../src/dl/productionControls";
import { runDirector, type DirectorRequest } from "../pipeline/director";
import { runProduction, type ProgressHandler } from "../pipeline/run";
import type { ProductionRequest } from "../pipeline/types";
import { NO_CHANNEL } from "../../src/vision";
import { answersFor } from "./visionAnswers";
import { saveVision } from "../vision/store";

// Runs the real pipeline on a fixture film, exempt from the owner approval gate.
export function runFixtureProduction(request: ProductionRequest, onProgress?: ProgressHandler): ReturnType<typeof runProduction> {
  return runProduction({ ...request, exemptFromOwnerApproval: true }, onProgress);
}

// Runs the real director on a fixture prompt, exempt from the owner approval gate.
export function runFixtureDirector(request: DirectorRequest, onProgress?: ProgressHandler): ReturnType<typeof runDirector> {
  return runDirector({ ...request, exemptFromOwnerApproval: true }, onProgress);
}

// Answers the vision questions for a fixture film, so the run reaches the step after them.
export function answerFixtureVision(slug: string): void {
  saveVision(slug, answersFor(NO_CHANNEL), "an agent");
}

/** The throwaway channel fixture films are approved on. */
const FIXTURE_CHANNEL = "fixture-lab";

// Seeds the vision and an owner-approved record for a fixture film on a throwaway channel, for tests that drive the real CLI.
// A test process with no AIDEOS_CHANNELS_DIR gets its own temporary one, so the owner's ~/.aideos is never touched.
export function approveFixtureFilm(slug: string, direction: FilmDirection = "canvas"): FilmApproval {
  if (!environment.AIDEOS_CHANNELS_DIR) {
    environment.AIDEOS_CHANNELS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-fixture-channels-"));
  }
  if (!fs.existsSync(path.join(resolveChannelDir(FIXTURE_CHANNEL), "channel.json"))) {
    initChannelProfile(FIXTURE_CHANNEL, "multi-style-lab");
  }
  answerFixtureVision(slug);
  const proposed = proposeFilmApproval(slug, FIXTURE_CHANNEL, "engine-score", { direction });
  return stampOwnerApproval(slug, proposed.revision, "fixture-owner");
}
