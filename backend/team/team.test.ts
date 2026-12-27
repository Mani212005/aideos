/**
 * File Description: Tests for a film's team: what the Studio reads and saves over its own addresses, what is refused, and what is on disk afterwards.
 * Inputs and outputs: requests to the team addresses on a scratch copy of a fixture film -> assertions on the answers and files.
 * Used by: npm test (backend/**\/*.test.ts glob).
 */

import { TEST_VIDEOS_DIR } from "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { readBody, sendJson } from "../server/http";
import { handleTeamRoute } from "./routes";
import { TeamStore } from "./teamStore";
import type { FilmTeam, Seat, Team } from "./types";

const AT_START = { afterScript: true, beforeExport: true };
// The same maker in every seat.
const all = (seat: Seat): Team => ({ orchestrator: seat, script: seat, pictures: seat, flow: seat, review: seat });

// A Studio server with only the team addresses, and an empty film folder of its own.
async function studio(t: test.TestContext, film: string) {
  const folder = path.join(TEST_VIDEOS_DIR, film);
  const usualFile = path.join(TEST_VIDEOS_DIR, `${film}-home`, "team.json");
  fs.mkdirSync(folder);
  const owner = { local: true, everyone: { agent: "codex", model: "big" } as Seat };
  const store = new TeamStore({ usualFile, everyone: () => owner.everyone, refuseChoice: async (seat) => (seat.effort === "enormous" ? "ChatGPT does not offer that." : null) });
  const server = http.createServer((req, res) => {
    if (!handleTeamRoute(req, res, req.url!, { readBody, sendJson, isLocal: () => owner.local, store })) sendJson(res, 418, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
    fs.rmSync(path.dirname(usualFile), { recursive: true, force: true });
  });
  // Sends one request; with a body it saves.
  const ask = async (address: string, body?: unknown) => {
    const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${address}`, body === undefined ? {} : { method: "PUT", body: JSON.stringify(body) });
    return { status: answer.status, body: (await answer.json()) as FilmTeam & { error: string } };
  };
  return { ask, owner, file: path.join(folder, "team.json") };
}

test("Team: a film starts with one maker for everything, follows the usual team, and keeps its own once the owner chose one", async (t) => {
  const { ask, file } = await studio(t, "team-own");
  assert.deepEqual((await ask("films/team-own/team")).body, { team: all({ agent: "codex", model: "big" }), usual: true, stops: AT_START });
  assert.ok(!fs.existsSync(file), "reading writes nothing");

  const usual = { ...all({ agent: "claude" }), pictures: { agent: "agy" } satisfies Seat };
  assert.deepEqual((await ask("team/usual", { team: usual })).body, { team: usual });
  assert.deepEqual((await ask("films/team-own/team")).body.team, usual);

  // Only the stops change: the film goes on following the usual team.
  const stops = { afterScript: false, beforeExport: true };
  assert.deepEqual((await ask("films/team-own/team", { stops })).body, { team: usual, usual: true, stops });
  await ask("team/usual", { team: all({ agent: "agy" }) });
  assert.deepEqual((await ask("films/team-own/team")).body.team, all({ agent: "agy" }));

  const own = { ...all({ agent: "claude" }), review: { agent: "codex", model: "big", effort: "high" } satisfies Seat };
  assert.deepEqual((await ask("films/team-own/team", { team: own, usual: false })).body, { team: own, usual: false, stops }, "the stops stay");
  await ask("team/usual", { team: all({ agent: "opencode" }) });
  assert.deepEqual((await ask("films/team-own/team")).body.team, own, "a team of its own does not follow the usual one");

  assert.deepEqual((await ask("films/team-own/team", { usual: true })).body, { team: all({ agent: "opencode" }), usual: true, stops });
});

test("Team: what cannot be saved is refused in a sentence and changes nothing", async (t) => {
  const { ask, owner, file } = await studio(t, "team-refused");
  const good = all({ agent: "claude" });
  await ask("films/team-refused/team", { team: good });
  const saved = fs.readFileSync(file, "utf8");
  const { review: _gone, ...four } = good;
  for (const [what, body, says] of [
    ["an unknown maker", { team: { ...good, flow: { agent: "somebody" } } }, /team\.flow\.agent/],
    ["a job without anybody", { team: four }, /team\.review/],
    ["a job that does not exist", { team: { ...good, catering: { agent: "claude" } } }, /catering/],
    ["a thinking level the maker does not have", { team: { ...good, flow: { agent: "codex", effort: "enormous" } } }, /does not offer that/],
    ["nothing", {}, /Nothing to save/],
  ] as const) {
    const answer = await ask("films/team-refused/team", body);
    assert.equal(answer.status, 400, what);
    assert.match(answer.body.error, says, what);
  }
  assert.equal((await ask("films/no-such-film/team")).status, 404);
  assert.equal((await ask("films/..%2fteam-refused/team", { team: good })).status, 404);
  owner.local = false;
  assert.equal((await ask("films/team-refused/team", { team: all({ agent: "agy" }) })).status, 403, "only the owner's own machine");
  assert.equal(fs.readFileSync(file, "utf8"), saved);
});

test("Team: a damaged team.json is said and not replaced by another team, and choosing again repairs it", async (t) => {
  const { ask, file } = await studio(t, "team-damaged");
  fs.writeFileSync(file, '{"team": {"orchestr');
  const answer = await ask("films/team-damaged/team");
  assert.equal(answer.status, 500);
  assert.match(answer.body.error, /damaged.*Choose the team again/);
  assert.equal((await ask("films/team-damaged/team", { team: all({ agent: "agy" }) })).status, 200);
  assert.deepEqual((await ask("films/team-damaged/team")).body, { team: all({ agent: "agy" }), usual: false, stops: AT_START });
});
