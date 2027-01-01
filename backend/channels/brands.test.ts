/**
 * File Description: Exercise brand edits and Studio film creation over HTTP.
 * Inputs and outputs: Isolated channels and fixture films to saved settings and Render IR.
 * Used by: unit tests.
 */
import "../testSupport/fixtureVideosDir";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import sharp from "sharp";
import { brandVoiceKey } from "../server/studioVoice";
import { once } from "node:events";
import test from "node:test";
import { handleProjectsRoute } from "../server/routes/projects";
import { handleBrandRoute } from "./routes";
import { initChannelProfile, resolveChannelProfilePath } from "./store";
import { readFilm } from "../pipeline/filmStore";
import { emitRenderIr } from "../renderIr/emit";
import { fakeMeasurer } from "../testSupport/nativeSceneFilm";
import { readExternalEmitInputs } from "../nativeRenderer";

test("local brand revisions, safe logos and frozen film defaults", async t => {
  const server = createServer((req, res) => {
    const url = req.url ?? "";
    if (!handleBrandRoute(req, res, url) && !handleProjectsRoute(req, res, url)) res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const call = (method: string, body?: unknown, url = "/api/brands", headers = {}) => fetch(origin + url, {
    method, headers: { origin, "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  assert.equal((await call("GET", undefined, undefined, { "x-forwarded-for": "127.0.0.1" })).status, 403);
  assert.equal((await call("POST", {}, undefined, { "sec-fetch-site": "none" })).status, 403);
  const old = initChannelProfile("old", "multi-style-lab");
  const raw = { ...old.profile, future: 7, visual: { ...old.profile.visual, future: true } };
  fs.writeFileSync(old.profilePath, JSON.stringify(raw));
  const legacy = await (await call("GET", undefined, "/api/brands/old")).json();
  assert.equal((await call("PUT", { slug: "old", revision: legacy.revision, displayName: "New" })).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(old.profilePath, "utf8")), { ...raw, displayName: "New", brand: {} });
  const first = await (await call("POST", { displayName: "Ink" })).json();
  const tab = { slug: "ink", revision: first.revision };
  const brand = { colours: { accent: "#eeeeee", ink: "#ffffff" }, endCard: { headline: "First", spokenLine: "Bye" }, voice: { provider: "kokoro", id: "af_heart" } };
  const saved = await (await call("PUT", { ...tab, brand })).json();
  assert.equal(saved.warning, "Hard to read on this colour");
  assert.equal((await call("PUT", { ...tab, displayName: "Stale" })).status, 409);
  t.diagnostic(`PUT /api/brands: ${saved.warning}. A stale tab received 409.`);
  const logo = "/api/brands/ink/logo";
  const upload = (svg: string, contentType = "image/svg+xml") => call("POST", svg, logo, { "content-type": contentType, "if-match": saved.revision });
  for (const bad of ["<script/>", '<image href="https://example.org"/>', '<path onload="bad()"/>']) {
    assert.equal((await upload("<svg>" + bad + "</svg>")).status, 400);
  }
  let uploaded = await (await upload('<svg width="8" height="8"><circle r="4"/></svg>', "image/svg+xml; charset=utf-8")).json();
  assert.equal((await call("GET", undefined, logo)).headers.get("content-type"), "image/png");
  assert.equal((await upload("x".repeat(2 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await call("PUT", { ...tab, slug: "../ink" })).status, 400);
  for (const type of ["png", "webp"] as const) {
    const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).toFormat(type).toBuffer();
    const response = await fetch(origin + logo, {
      method: "POST", body: new Uint8Array(bytes),
      headers: { origin, "sec-fetch-site": "same-origin", "content-type": "image/" + type, "if-match": uploaded.revision },
    });
    assert.equal(response.status, 200);
    uploaded = await response.json();
  }
  t.diagnostic("Logo uploads accepted PNG, WebP and SVG. Active SVG and oversized files were rejected.");
  const vision = { channel: "ink", voice: "other-voice", feeling: "calm", audience: "all", music: "none", style: "free", shape: "wide", extra: "none" };
  async function make(title: string) {
    const result = await call("POST", { title, vision }, "/api/projects/new");
    assert.equal(result.status, 200, await result.text());
    return readFilm(title)!;
  }
  const before = await make("first-brand-film");
  assert.equal(brandVoiceKey(before), "kokoro-af_heart");
  assert.equal(before.accent, "#eeeeee");
  assert.deepEqual(before.production?.brand?.voice, brand.voice);
  function ir() {
    const film = readFilm(before.id)!;
    return emitRenderIr({ film, ...readExternalEmitInputs(film), format: "long", svgSources: {}, measure: fakeMeasurer(), resolvePath: p => "/repo/" + p }).ir;
  }
  const original = ir();
  assert.match(JSON.stringify(original), /"headline":"First"/);
  assert.equal((await call("PUT", { slug: "ink", revision: uploaded.revision, brand: { endCard: { headline: "Second" } } })).status, 200);
  const after = await make("second-brand-film");
  assert.equal(after.production?.brand?.endCard?.headline, "Second");
  t.diagnostic(`POST /api/projects/new: ${before.id} has "${before.production?.brand?.endCard?.headline}", ${brandVoiceKey(before)}, ${before.accent}`);
  t.diagnostic(`After editing Ink: ${after.id} has "${after.production?.brand?.endCard?.headline}"`);
  assert.deepEqual(ir(), original);
  t.diagnostic("Reloaded the first film. Its entire long-format Render IR still matches.");
  fs.writeFileSync(resolveChannelProfilePath("old"), "{");
  assert.deepEqual((await (await call("GET")).json()).broken, ["old"]);
  assert.equal((await call("PUT", { slug: "old", revision: legacy.revision })).status, 400);
  assert.equal(fs.readFileSync(old.profilePath, "utf8"), "{");
});
