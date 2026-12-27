/**
 * File Description: A desk for tests of the Studio's film chat: a scratch film, the real runner and MCP endpoint, and a stand-in claude that answers through the real tools.
 * Inputs and outputs: a test and optionally its own scratch film -> the film's folder and ways to write to the agent and read what the panel shows; everything is removed after the test.
 * Used by: backend/studioChat/chat.test.ts, backend/studioChat/chatRebuild.test.ts.
 */

import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type test from "node:test";
import { handleMcpRequest } from "../agentRun/mcpRoute";
import { AgentRunner } from "../agentRun/runner";
import { REPO_ROOT } from "../paths";
import { FILMS_DIR, readStoredFilm } from "../pipeline/filmStore";
import { sendMessage, viewChat } from "../studioChat/chat";
import type { ChatMessage } from "../studioChat/types";
import { getVideosDir } from "../videoPackageLoader";
import { installFakeClaude, onlyFakeClaude } from "./fakeClaude";

/** A film made for one test. */
export interface ScratchFilm { film: string; pkg: string }

let made = 0;

// Puts a copy of hello-scene into the throwaway videos directory.
function helloScene(): ScratchFilm {
  const film = `chat-film-${process.pid}-${made}`;
  const pkg = path.join(getVideosDir(), film);
  fs.cpSync(path.join(REPO_ROOT, "examples/hello-scene"), pkg, { recursive: true });
  const filmFile = path.join(pkg, "film.json");
  fs.writeFileSync(filmFile, fs.readFileSync(filmFile, "utf8").replace(/examples\/hello-scene\//g, `videos/${film}/`).replace('"id": "hello-scene"', `"id": "${film}"`));
  return { film, pkg };
}

/** A scratch film, the runner with the stand-in on its PATH, and the real endpoint its tools reach. */
export async function chatDesk(t: test.TestContext, scratch: () => ScratchFilm = helloScene) {
  made += 1;
  const { film, pkg } = scratch();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-chat-"));
  const calls = installFakeClaude(path.join(root, "bin"));
  // A failed run makes the studio ask every maker how it is doing; those questions must reach the stand-ins, never the owner's own programs.
  const realMakersBack = onlyFakeClaude(path.join(root, "bin"));
  const runner = new AgentRunner(path.join(root, "agent.json"), { env: { PATH: path.join(root, "bin") }, tmpDir: root, chatDefault: "claude" });
  const server = http.createServer((req, res) => void handleMcpRequest(req, res, runner));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  runner.noteStudioAddress(server.address() as AddressInfo);
  t.after(async () => {
    runner.cancel();
    await runner.whenIdle();
    realMakersBack();
    server.close();
    for (const call of calls()) fs.rmSync(call.cwd, { recursive: true, force: true });
    for (const dir of [root, pkg]) fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.join(FILMS_DIR, `${film}.ts`), { force: true });
  });
  const last = (): ChatMessage => viewChat(film, runner).messages.slice(-1)[0];
  let sent = 0;
  // Sends a message and waits until the agent is done with it.
  const say = async (text: string): Promise<ChatMessage> => {
    sendMessage(film, { id: `m-test-${++sent}-${made}`, text, moment: { atSec: 1, format: "long" }, pictures: [] }, runner);
    await runner.whenIdle();
    return last();
  };
  const accent = () => readStoredFilm(film)!.film.accent?.toLowerCase();
  return { film, pkg, bin: path.join(root, "bin"), runner, calls, say, last, accent };
}
