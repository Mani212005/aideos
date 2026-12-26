/**
 * File Description: Covers that the GPU box engine names what to set, instead of reaching for somebody's machine, when its address or user is missing.
 * Inputs and outputs: an environment without WAN_GPU_HOST or WAN_GPU_USER -> a one-line error.
 * Used by: npm test.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { environment } from "../env";
import { SshWanGPEngine } from "./sshWanGPEngine";

test("a missing GPU address or user is a one-line error that says what to set and where", async (t) => {
  const saved = { host: environment.WAN_GPU_HOST, user: environment.WAN_GPU_USER };
  t.after(() => {
    if (saved.host === undefined) delete environment.WAN_GPU_HOST; else environment.WAN_GPU_HOST = saved.host;
    if (saved.user === undefined) delete environment.WAN_GPU_USER; else environment.WAN_GPU_USER = saved.user;
  });
  delete environment.WAN_GPU_HOST;
  delete environment.WAN_GPU_USER;
  await assert.rejects(new SshWanGPEngine().status("job"), /^Error: WAN_GPU_(HOST|USER) is not set: add WAN_GPU_HOST=.* and WAN_GPU_USER=.* to the \.env file in the aideos folder\.$/);
  environment.WAN_GPU_USER = "someone";
  await assert.rejects(new SshWanGPEngine().status("job"), /^Error: WAN_GPU_HOST is not set/);
});
