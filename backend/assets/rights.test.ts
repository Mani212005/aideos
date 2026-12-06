/**
 * File Description: The executable contract of slice 2 of the user-assets feature (the rights record and gate): the append-only log chains every change and finds an edit in the middle, only own and green declarations render, declarations that lack what their class needs are refused, the render job refuses a film that uses an asset that is not cleared before any renderer starts and leaves a rights manifest beside the output of one that is, hook-rights.json is derived from the same rights (hand-written entries stay), and `aideos assets add --rights` works as a user runs it. The design check cases are in backend/designCheck/designCheck.test.ts. Media is synthetic.
 * Inputs and outputs: generated packages under the test videos directory, the real CLI -> assertions on log lines, refusals, sidecar files and exit codes.
 * Used by: npm test (found by glob), the CI unit job.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSyncBounded } from "../proc";
import { createRenderJob, type Renderer, type RenderServices } from "../renderJob";
import type { Film } from "../../src/dl/schema";
import { addFakeAsset, filmUsingAssets, GREEN_SOURCE, makeRightsPackage } from "../testSupport/rightsFixtures";
import { makeClip } from "../testSupport/assetFixtures";
import { forAll, pick, randInt } from "../testSupport/propertyTest";
import { AssetRefusal } from "./limits";
import { declareRights, headEntry, readRightsLog, rightsLogPath, RIGHTS_CLASSES, type RightsDeclaration } from "./rights";
import { assessFilmRights } from "./rightsGate";
import { buildRightsManifest, deriveHookRights, rightsManifestPath } from "./rightsOutputs";
import { readAsset, retireAsset } from "./store";

const ROOT = path.resolve(__dirname, "../..");

// Runs a function that must throw an AssetRefusal and returns it.
function refusal(run: () => unknown): AssetRefusal {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof AssetRefusal, `expected an AssetRefusal, got ${String(error)}`);
    return error;
  }
  throw new Error("expected a refusal but the call succeeded");
}

// A declaration of each class that satisfies what the class needs.
const DECLARATIONS: Record<(typeof RIGHTS_CLASSES)[number], RightsDeclaration> = {
  own: { class: "own", reason: "I filmed it", by: "owner-name" },
  green: { class: "green", source: GREEN_SOURCE, by: "owner-name" },
  unknown: { class: "unknown", by: "owner-name" },
  blocked: { class: "blocked", reason: "a clip from a TV show", by: "owner-name" },
};

// Captain's decision, user-assets slice 2: the rights log is append-only and tamper-evident; the latest line for an asset is its state and the first state is unknown.
test("the rights log chains each change, the head line is the state, and an edit in the middle is found", () => {
  forAll(
    "rights log chain",
    (rand) => ({
      steps: Array.from({ length: randInt(rand, 2, 8) }, () => pick(rand, RIGHTS_CLASSES)),
      cut: randInt(rand, 0, 100),
      how: pick(rand, ["edit", "delete", "swap"] as const),
    }),
    ({ steps, cut, how }) => {
      const pkg = makeRightsPackage("rights-log-property");
      const asset = addFakeAsset(pkg, "clip");
      for (const [index, state] of steps.entries()) {
        // A different reason on each line, so no two consecutive declarations are the same and each one is appended.
        const last: RightsDeclaration = state === "green" ? { ...DECLARATIONS.green, source: { ...GREEN_SOURCE, credit: `Jane ${index}` } } : { ...DECLARATIONS[state], reason: `step ${index} ${state}` };
        declareRights(pkg, asset.id, last);
      }
      const log = readRightsLog(pkg);
      assert.equal(log.problem, null);
      assert.equal(log.entries.length, steps.length);
      assert.equal(headEntry(log.entries, asset.id)?.class, steps[steps.length - 1]);
      assert.equal(readAsset(pkg, asset.id)?.rights.class, steps[steps.length - 1], "asset.json carries a copy of the head");

      // Cutting the last line cannot be told from a log that never had it, so the damage is made before the last line.
      const lines = fs.readFileSync(rightsLogPath(pkg), "utf8").slice(0, -1).split("\n");
      const at = cut % (lines.length - 1);
      if (how === "edit") lines[at] = lines[at].replace(/"reason":"[^"]*"/, '"reason":"changed later"');
      else if (how === "delete") lines.splice(at, 1);
      else [lines[at], lines[at + 1]] = [lines[at + 1], lines[at]];
      fs.writeFileSync(rightsLogPath(pkg), `${lines.join("\n")}\n`);
      assert.notEqual(readRightsLog(pkg).problem, null, `${how} of line ${at + 1} must be found`);
    },
    { cases: 60 },
  );
});

// Captain's decision, user-assets slice 2: green needs its source record, amber is never an asset state, and a bad declaration leaves nothing in the log.
test("declarations that lack what their class needs are refused and write nothing", () => {
  const pkg = makeRightsPackage("rights-refusals");
  const asset = addFakeAsset(pkg, "clip");
  const cases: Array<[RightsDeclaration, RegExp]> = [
    [{ class: "green" }, /green needs the source record/],
    [{ class: "green", source: { ...GREEN_SOURCE, license: undefined } }, /license: an open-license source needs the licence name/],
    [{ class: "green", source: { ...GREEN_SOURCE, url: "ftp://example.com/x" } }, /green needs the source record/],
    [{ class: "own", source: GREEN_SOURCE }, /a source record belongs only to green material, not to own/],
    [{ class: "amber" as never }, /"amber" is not a rights class for user assets: amber material needs the owner's yes each time and is never allowed in version 1/],
    [{ class: "public" as never }, /"public" is not a rights class\. Use one of: own, green, unknown, blocked/],
    [{ class: "own", reason: "two\nlines" }, /the reason must be one line/],
  ];
  for (const [declaration, message] of cases) {
    const refused = refusal(() => declareRights(pkg, asset.id, declaration));
    assert.equal(refused.code, "bad-rights");
    assert.match(refused.message, message);
  }
  assert.equal(refusal(() => declareRights(pkg, "a-000000000000", DECLARATIONS.own)).code, "unknown-asset");
  assert.equal(fs.existsSync(rightsLogPath(pkg)), false, "no refusal wrote a line");
  assert.equal(readAsset(pkg, asset.id)?.rights.class, "unknown");
});

// Captain's decision, user-assets slice 2: every change is one line (who, when, why, source); declaring what is already declared adds none; nothing is appended to a damaged log.
test("a repeated declaration adds no line, a change adds one, and a damaged log takes no more", () => {
  const pkg = makeRightsPackage("rights-repeat");
  const asset = addFakeAsset(pkg, "clip");
  const first = declareRights(pkg, asset.id, DECLARATIONS.own, () => new Date("2026-12-06T09:00:00Z"));
  assert.equal(first.changed, true);
  assert.deepEqual({ by: first.entry.by, at: first.entry.at, reason: first.entry.reason, via: first.entry.via, seq: first.entry.seq }, { by: "owner-name", at: "2026-12-06T09:00:00.000Z", reason: "I filmed it", via: "cli", seq: 1 });
  assert.equal(declareRights(pkg, asset.id, DECLARATIONS.own).changed, false);
  assert.equal(declareRights(pkg, asset.id, DECLARATIONS.green).changed, true);
  assert.equal(readRightsLog(pkg).entries.length, 2);
  fs.appendFileSync(rightsLogPath(pkg), "not json\n");
  const damaged = refusal(() => declareRights(pkg, asset.id, DECLARATIONS.blocked));
  assert.equal(damaged.code, "rights-log-damaged");
  assert.match(damaged.message, /line 3 is not a valid rights entry/);
});

// Builds a renderer and services that record what ran, so a test can see whether any renderer started.
function stubs(): { calls: string[]; renderer: Renderer; services: Partial<RenderServices> } {
  const calls: string[] = [];
  return {
    calls,
    renderer: {
      checkDiskBudget: async () => {},
      render: async (request) => {
        calls.push("render");
        fs.writeFileSync(request.outPath, "encoded");
      },
    },
    services: {
      checkDeliverable: () => {},
      checkBroll: () => {},
      retimeAudio: () => {},
      master: () => ({ status: "skipped", reason: "synthetic audio" }),
      probe: (format, file) => ({ format, path: file, width: 16, height: 16, fps: 30, durationSec: 0.1, sizeBytes: fs.statSync(file).size }),
    },
  };
}

// Captain's decision, user-assets slice 2: anything that is not own or green never renders, a refused film starts no renderer, a cleared one leaves a rights manifest beside the output and hook-rights.json derived from the same rights.
test("the render job refuses a film with an uncleared asset before any renderer starts, and writes the manifest for a cleared one", async () => {
  const pkg = makeRightsPackage("rights-render");
  const assets = [addFakeAsset(pkg, "own-clip"), addFakeAsset(pkg, "green-clip")];
  const film = filmUsingAssets("rights-render", assets) as unknown as Film;
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "aideos-rights-render-")), "film.mp4");
  try {
    const refused = stubs();
    await assert.rejects(
      createRenderJob({ film, format: "long", outPath: out, profile: "draft" }, refused.renderer, { services: refused.services }).run(),
      (error: Error) => {
        assert.match(error.message, /^Cannot render video: 2 user assets are not cleared for use/);
        assert.match(error.message, new RegExp(`Asset ${assets[0].id} \\("own-clip.mp4"\\) is used in shot [a-z0-9-]+ \\(shots\\[0\\]\\.blocks\\[\\d+\\]\\.src\\); videoClips\\[0\\]\\.src but its rights are unknown`));
        return true;
      },
    );
    assert.deepEqual(refused.calls, [], "no renderer ran");
    assert.equal(fs.existsSync(out), false);

    declareRights(pkg, assets[0].id, DECLARATIONS.own);
    declareRights(pkg, assets[1].id, DECLARATIONS.green);
    const cleared = stubs();
    await createRenderJob({ film, format: "long", outPath: out, profile: "draft" }, cleared.renderer, { services: cleared.services }).run();
    assert.deepEqual(cleared.calls, ["render"]);
    const manifest = JSON.parse(fs.readFileSync(rightsManifestPath(out), "utf8"));
    assert.equal(manifest.schema, "aideos.rights-manifest/1");
    assert.equal(manifest.filmId, "rights-render");
    assert.deepEqual(manifest.assets.map((a: { id: string; rights: string }) => [a.id, a.rights]).sort(), [[assets[0].id, "own"], [assets[1].id, "green"]].sort());
    const green = manifest.assets.find((a: { id: string }) => a.id === assets[1].id);
    assert.equal(green.credit, "Jane Doe");
    assert.equal(green.sha256, assets[1].sha256);
    assert.equal(green.masterSha256, assets[1].master.sha256);
    assert.deepEqual(green.uses.map((u: { in: number | null; out: number | null }) => [u.in, u.out]), [[0.5, 3.5]]);

    const rights = JSON.parse(fs.readFileSync(path.join(pkg, "evidence", "hook-rights.json"), "utf8")).pictures;
    const key = `videos/rights-render/assets/${assets[0].id}/master.mp4`;
    assert.equal(rights[key].rights, "green");
    assert.match(rights[key].note, /^own: I filmed it/);
    assert.equal(rights[`videos/rights-render/assets/${assets[1].id}/master.mp4`].rights, "green");

    // A later render of a film with no user asset leaves no manifest from the render before it.
    const plain = stubs();
    const bare = filmUsingAssets("rights-render", []) as unknown as Film;
    await createRenderJob({ film: bare, format: "long", outPath: out, profile: "draft" }, plain.renderer, { services: plain.services }).run();
    assert.equal(fs.existsSync(rightsManifestPath(out)), false);
  } finally {
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
});

// Captain's decision, user-assets slice 2: hook-rights.json is derived for criterion 15; entries written by hand for exhibits stay, and a blocked asset is red, an unknown one has no entry.
test("hook-rights.json keeps hand-written entries and follows the asset rights", () => {
  const pkg = makeRightsPackage("rights-hook");
  const assets = [addFakeAsset(pkg, "a"), addFakeAsset(pkg, "b")];
  fs.mkdirSync(path.join(pkg, "evidence"));
  const hand = { rights: "green", note: "public-release-chart: our capture" };
  fs.writeFileSync(path.join(pkg, "evidence", "hook-rights.json"), JSON.stringify({ pictures: { "videos/rights-hook/evidence/x/image.png": hand } }));
  const film = filmUsingAssets("rights-hook", assets);
  declareRights(pkg, assets[0].id, DECLARATIONS.blocked);
  const read = () => JSON.parse(fs.readFileSync(path.join(pkg, "evidence", "hook-rights.json"), "utf8")).pictures;
  assert.equal(deriveHookRights(film).written, true);
  const key = (id: string) => `videos/rights-hook/assets/${id}/master.mp4`;
  assert.deepEqual(read()["videos/rights-hook/evidence/x/image.png"], hand);
  assert.equal(read()[key(assets[0].id)].rights, "red");
  assert.equal(key(assets[1].id) in read(), false, "an unknown asset has no entry, so criterion 15 reads rights unclear");
  declareRights(pkg, assets[0].id, DECLARATIONS.own);
  deriveHookRights(film);
  assert.equal(read()[key(assets[0].id)].rights, "green", "the derived entry follows the new state");
  fs.writeFileSync(path.join(pkg, "evidence", "hook-rights.json"), "{ not json");
  assert.match(deriveHookRights(film).problem ?? "", /not valid JSON/);
  assert.equal(fs.readFileSync(path.join(pkg, "evidence", "hook-rights.json"), "utf8"), "{ not json", "a file that cannot be read is left as it is");
});

// Review of slice 2: a declare never writes a stale copy of asset.json over a retire that landed after it first read the record.
test("declaring rights keeps an asset retired when the retire lands after the declare began", () => {
  const pkg = makeRightsPackage("rights-retire-race");
  const asset = addFakeAsset(pkg, "race");
  const result = declareRights(pkg, asset.id, DECLARATIONS.own, () => {
    retireAsset(pkg, asset.id);
    return new Date("2026-12-06T09:00:00Z");
  });
  assert.equal(result.changed, true);
  assert.equal(result.record.retired, true);
  assert.equal(readAsset(pkg, asset.id)?.retired, true);
  assert.equal(readAsset(pkg, asset.id)?.rights.class, "own");
});

// Review of slice 2: a film may name an asset of another film by `videos/<slug>/assets/...` (with or without a leading slash or a public/ prefix) and the right is read from that film's package.
test("a path that names another film's asset is assessed against that film", () => {
  const home = makeRightsPackage("rights-home");
  makeRightsPackage("rights-guest");
  const asset = addFakeAsset(home, "shared");
  declareRights(home, asset.id, DECLARATIONS.own);
  const master = `assets/${asset.id}/master.mp4`;
  for (const src of [`videos/rights-home/${master}`, `/videos/rights-home/${master}`, `public/videos/rights-home/${master}`]) {
    const film = { id: "rights-guest", shots: [{ id: "s1", blocks: [{ src }] }] };
    const assessment = assessFilmRights(film);
    assert.deepEqual(assessment.refusals, [], src);
    assert.equal(assessment.assets[0].slug, "rights-home", src);
    assert.equal(assessment.assets[0].state, "own", src);
  }
  const own = assessFilmRights({ id: "rights-guest", shots: [{ id: "s1", blocks: [{ src: master }] }] });
  assert.equal(own.assets[0].slug, "rights-guest");
  assert.equal(own.assets[0].refusal?.kind, "missing");
});

// Review of slice 2: criterion 15 never reads green for an asset the gate refuses, and entries of assets a film no longer uses are dropped.
test("hook-rights.json skips refused assets and drops derived entries when the film stops using assets", () => {
  const pkg = makeRightsPackage("rights-hook-clean");
  const assets = [addFakeAsset(pkg, "a"), addFakeAsset(pkg, "b")];
  declareRights(pkg, assets[0].id, DECLARATIONS.own);
  declareRights(pkg, assets[1].id, DECLARATIONS.own);
  retireAsset(pkg, assets[1].id);
  const film = filmUsingAssets("rights-hook-clean", assets);
  const file = path.join(pkg, "evidence", "hook-rights.json");
  const read = () => JSON.parse(fs.readFileSync(file, "utf8")).pictures;
  const key = (id: string) => `videos/rights-hook-clean/assets/${id}/master.mp4`;
  deriveHookRights(film);
  assert.equal(read()[key(assets[0].id)].rights, "green");
  assert.equal(key(assets[1].id) in read(), false, "a retired asset has no green entry");
  const without = filmUsingAssets("rights-hook-clean", []);
  assert.equal(deriveHookRights(without).written, true);
  assert.deepEqual(read(), {});
  const text = fs.readFileSync(file, "utf8");
  assert.equal(deriveHookRights(without).written, false);
  assert.equal(fs.readFileSync(file, "utf8"), text);
});

// Captain's decision, user-assets slice 2: a film without user assets is unaffected, and the gate reads nothing from disk for it.
test("a film that uses no user asset has nothing assessed and no manifest", () => {
  const film = filmUsingAssets("rights-none", []);
  const assessment = assessFilmRights(film);
  assert.deepEqual(assessment, { assets: [], refusals: [] });
  assert.equal(buildRightsManifest("rights-none", assessment), null);
  assert.deepEqual(assessFilmRights({ id: "not a slug!", shots: [{ blocks: [{ src: "assets/a-0123456789ab/master.mp4" }] }] }), { assets: [], refusals: [] });
});

// Captain's decision, user-assets slice 2: `aideos assets add --rights <class>` as a user runs it: the default is unknown, a bad flag adds nothing, `assets rights` changes it and shows its history.
test("aideos assets add --rights and aideos assets rights work end to end", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-rights-cli-"));
  try {
    fs.mkdirSync(path.join(work, "videos", "demo"), { recursive: true });
    fs.writeFileSync(path.join(work, "videos", "demo", "film.json"), "{}");
    const clip = makeClip(work, "mine", { size: [160, 90], seconds: 1 });
    const cli = (args: string[]) => {
      const result = spawnSyncBounded("npx", ["tsx", path.join(ROOT, "backend/cli.ts"), ...args], {
        cwd: work, encoding: "utf8", timeout: 5 * 60_000,
        env: { ...process.env, AIDEOS_VIDEOS_DIR: path.join(work, "videos"), AIDEOS_CALLER_CWD: work },
      });
      return { status: result.status, stdout: String(result.stdout), stderr: String(result.stderr) };
    };
    const amber = cli(["assets-add", "demo", clip, "--rights", "amber"]);
    assert.equal(amber.status, 1);
    assert.match(amber.stderr, /refused: "amber" is not a rights class/);
    assert.equal(fs.existsSync(path.join(work, "videos", "demo", "assets")), false, "a refused flag adds nothing");

    const added = cli(["assets-add", "demo", clip]);
    assert.equal(added.status, 0);
    assert.match(added.stdout, /rights unknown/);
    const id = /a-[0-9a-f]{12}/.exec(added.stdout)?.[0] as string;
    assert.equal(fs.existsSync(path.join(work, "videos", "demo", "assets", "rights-log.jsonl")), false, "adding without --rights declares nothing");

    const own = cli(["assets-add", "demo", clip, "--rights", "own", "--why", "my own recording", "--by", "the owner"]);
    assert.equal(own.status, 0);
    assert.match(own.stdout, /^already there\s+a-[0-9a-f]{12}.*rights own/m);
    const history = cli(["assets-rights", "demo", id]);
    assert.match(history.stdout, /#1\s+own\s+by the owner on \d{4}-\d{2}-\d{2}T.*"my own recording"/);

    const green = cli(["assets-rights", "demo", id, "--rights", "green", "--basis", "open-license", "--credit", "Jane Doe", "--url", "https://example.com/c"]);
    assert.equal(green.status, 1);
    assert.match(green.stderr, /green needs the source record.*license: an open-license source needs the licence name/);
    const stray = cli(["assets-rights", "demo", id, "--rights", "own", "--credit", "Jane"]);
    assert.match(stray.stderr, /belong only to --rights green, not to own/);
    const blocked = cli(["assets-rights", "demo", id, "--rights", "blocked", "--why", "film clip"]);
    assert.match(blocked.stdout, /rights set.*rights blocked/s);
    assert.equal(readRightsLog(path.join(work, "videos", "demo")).entries.length, 2);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});
