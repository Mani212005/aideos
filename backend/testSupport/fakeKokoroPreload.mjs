/**
 * File Description: Node preload that makes "kokoro-js" resolve to the deterministic fake model in every process that loads it, including the Kokoro worker the Studio dev server spawns (it inherits NODE_OPTIONS). A test passes it with --import so no real model is downloaded or run.
 * Inputs and outputs: none -> registers the fakeKokoroModel.mjs resolve hook in the process that loads it.
 * Used by: backend/voiceOfChoice.test.ts (through NODE_OPTIONS of the spawned Studio dev server).
 */

import { register } from "node:module";

register("./fakeKokoroModel.mjs", import.meta.url);
