/**
 * File Description: End-to-end test of the YouTube sign-in against a stand-in Google server on this machine: connect, read numbers, and every refusal the owner can meet, each told in one sentence and none leaving a token behind.
 * Inputs and outputs: the real sign-in, vault and readers, with a fetch as the owner's browser -> kept sign-ins, stored numbers and plain messages.
 * Used by: bun run test (the captain asked for success, denied, expired, revoked and limit to be proven against a fake Google server).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { FAKE_CLIENT, FAKE_CLIENT_FILE, startFakeGoogle, type FakeGoogle } from "../testSupport/fakeGoogle";
import { getVideosDir } from "../videoPackageLoader";
import { accountStatus, disconnect, saveClientFile, startSignIn } from "./account";
import { googleAddresses, YoutubeProblem, type ProblemKind } from "./google";
import { summarize } from "./numbers";
import { youtubeConnection } from "./reader";
import { linkFilm, readRecord, refreshNumbers } from "./store";

const FILM = "youtube-sign-in-test";
const secrets = process.env.AIDEOS_SECRETS_DIR ?? "";
const vaultFile = path.join(secrets, "youtube-sign-in.json");
const realNow = Date.now;
let google: FakeGoogle;

// Expects one known reason, and that its message is one short text without anything secret in it.
const reason = (kind: ProblemKind) => (error: unknown) => {
  assert.ok(error instanceof Error);
  assert.equal(error.message, new YoutubeProblem(kind).message);
  return true;
};

// Signs in as the owner would: opens the page and follows Google back. Gives the page the owner ends on.
async function signIn(): Promise<{ channel: string; page: string }> {
  const attempt = await startSignIn();
  const [channel, page] = await Promise.all([attempt.done, fetch(attempt.url).then((response) => response.text())]);
  return { channel, page };
}

before(() => {
  fs.mkdirSync(path.join(getVideosDir(), FILM), { recursive: true });
  fs.writeFileSync(path.join(getVideosDir(), FILM, "film.json"), "{}");
});
beforeEach(async () => {
  assert.ok(secrets.startsWith(getVideosDir()), "the test must never use the owner's own sign-in");
  google = await startFakeGoogle();
  process.env.AIDEOS_YOUTUBE_TEST_SERVER = google.origin;
  linkFilm(FILM, "SampleVid01", "2026-12-01");
  saveClientFile(FAKE_CLIENT_FILE);
});
afterEach(async () => {
  Date.now = realNow;
  await google.close();
  fs.rmSync(vaultFile, { force: true });
  fs.rmSync(path.join(getVideosDir(), FILM, "youtube.json"), { force: true });
  delete process.env.AIDEOS_YOUTUBE_TEST_SERVER;
});
after(() => fs.rmSync(path.join(getVideosDir(), FILM), { recursive: true, force: true }));

test("the owner connects, the film gets its numbers, and disconnecting cancels the sign-in at Google", async () => {
  const { channel, page } = await signIn();
  assert.equal(channel, "Sample Channel é");
  assert.match(page, /YouTube is connected/);
  assert.equal(accountStatus().channel, channel);
  assert.equal(fs.statSync(vaultFile).mode & 0o777, 0o600);
  const scopes = google.asked.find((one) => one.path === "/o/oauth2/v2/auth")?.query.get("scope");
  assert.equal(scopes, "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/yt-analytics.readonly");

  assert.match((await refreshNumbers(FILM)).note ?? "", /48 hours/);
  assert.equal((await refreshNumbers(FILM)).note, undefined);
  const record = readRecord(FILM);
  assert.ok(record);
  const summary = summarize(record);
  assert.equal(summary.views, 12840);
  assert.equal(summary.retention.length, 100);
  assert.ok(Math.abs((summary.clickRate ?? 0) - 0.05) < 1e-9);

  const [token] = google.live;
  assert.ok(!fs.readFileSync(path.join(getVideosDir(), FILM, "youtube.json"), "utf8").includes(token));
  assert.match(await disconnect(), /is disconnected/);
  assert.equal(google.live.size, 0);
  assert.ok(!fs.readFileSync(vaultFile, "utf8").includes(token));
  assert.equal(youtubeConnection(), null);
});

for (const [behaviour, kind] of [["deny", "denied"], ["one-permission", "missing-permission"], ["no-channel", "no-channel"], ["services-off", "services-off"], ["daily-limit", "daily-limit"]] as const) {
  test(`a sign-in that ends in "${kind}" connects nothing and leaves no token at Google`, async () => {
    google.behave(behaviour);
    const attempt = await startSignIn();
    const ended = assert.rejects(attempt.done, reason(kind));
    assert.match(await (await fetch(attempt.url)).text(), /YouTube is not connected/);
    await ended;
    assert.equal(accountStatus().channel, null);
    assert.equal(google.live.size, 0);
  });
}

test("an answer without the right state is refused, and the real one still works", async () => {
  const attempt = await startSignIn();
  const back = new URL(attempt.url).searchParams.get("redirect_uri") ?? "";
  for (const query of ["?code=x", "?code=x&state=wrong", "?error=access_denied&state=wrong"]) assert.equal((await fetch(back + query)).status, 400);
  assert.equal(google.asked.length, 0);
  await fetch(attempt.url);
  assert.equal(await attempt.done, "Sample Channel é");
});

test("an expired and a removed sign-in are told apart, and connecting again works", async () => {
  await signIn();
  google.behave("refuse-refresh");
  await assert.rejects(refreshNumbers(FILM), reason("revoked"));
  assert.equal(accountStatus().ended, new YoutubeProblem("revoked").message);

  google.behave("allow");
  await signIn();
  google.behave("refuse-refresh");
  Date.now = () => realNow() + 8 * 24 * 60 * 60_000;
  await assert.rejects(refreshNumbers(FILM), reason("expired"));
  await assert.rejects(refreshNumbers(FILM), reason("expired"));
  Date.now = realNow;

  google.behave("allow");
  await signIn();
  assert.equal(accountStatus().ended, null);
});

test("the daily limit, a short pause and no internet each keep the sign-in and the earlier numbers", async () => {
  await signIn();
  await refreshNumbers(FILM);
  for (const kind of ["daily-limit", "too-fast"] as const) {
    google.behave(kind);
    await assert.rejects(refreshNumbers(FILM), reason(kind));
  }
  await google.close();
  await assert.rejects(refreshNumbers(FILM), reason("offline"));
  assert.equal(accountStatus().channel, "Sample Channel é");
  assert.equal(readRecord(FILM)?.readings[0].views, 12840);
  assert.match(await disconnect(), /Google could not be told/);
  assert.equal(accountStatus().channel, null);
});

test("only the file of a Desktop app is taken, and a refused file is never repeated", () => {
  for (const file of ["not json", "{}", JSON.stringify({ web: FAKE_CLIENT })]) assert.throws(() => saveClientFile(file), reason("bad-client"));
});

test("a sign-in file others can read is refused", () => {
  fs.chmodSync(vaultFile, 0o644);
  assert.throws(() => accountStatus(), /Other people could read/);
});

// Expects that nothing can be kept, in a file or otherwise, and that the reason is told.
async function keepsNothing(why: RegExp): Promise<void> {
  await assert.rejects(startSignIn(), why);
  assert.throws(() => saveClientFile(FAKE_CLIENT_FILE), why);
  assert.equal(accountStatus().hasClient, false);
  assert.ok(!fs.existsSync(vaultFile));
}

test("a secrets folder without the test server never holds a sign-in", async () => {
  fs.rmSync(vaultFile);
  delete process.env.AIDEOS_YOUTUBE_TEST_SERVER;
  await keepsNothing(/only for tests/);
});

test("Linux and Windows are refused in one plain sentence", async () => {
  fs.rmSync(vaultFile);
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  assert.ok(real);
  delete process.env.AIDEOS_YOUTUBE_TEST_SERVER;
  delete process.env.AIDEOS_SECRETS_DIR;
  try {
    for (const value of ["linux", "win32"]) {
      Object.defineProperty(process, "platform", { ...real, value });
      await keepsNothing(/works on a Mac only/);
    }
  } finally {
    Object.defineProperty(process, "platform", real);
    process.env.AIDEOS_SECRETS_DIR = secrets;
  }
});

test("a test server outside this machine, or one that could meet a real sign-in, is refused", () => {
  process.env.AIDEOS_YOUTUBE_TEST_SERVER = "http://example.com";
  assert.throws(() => googleAddresses(), /127\.0\.0\.1/);
  process.env.AIDEOS_YOUTUBE_TEST_SERVER = google.origin;
  delete process.env.AIDEOS_SECRETS_DIR;
  assert.throws(() => googleAddresses(), /AIDEOS_SECRETS_DIR/);
  process.env.AIDEOS_SECRETS_DIR = secrets;
});
