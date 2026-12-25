/**
 * File Description: Checks that every relative link in docs/DIRECTOR_GUIDE.md resolves. The guide is the director
 * model's runtime system prompt (backend/pipeline/director.ts), so a link to a moved or deleted file, or to a heading
 * that no longer exists, points the model at nothing. A link resolves when its file exists and, when it names an
 * anchor in a Markdown file, that file has a heading with that GitHub anchor.
 * Inputs and outputs: docs/DIRECTOR_GUIDE.md and the files it links -> test assertions.
 * Used by: bun run ci (unit job), npm test.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { REPO_ROOT } from "../paths";

const GUIDE = path.join(REPO_ROOT, "docs", "DIRECTOR_GUIDE.md");

/** Drops fenced code blocks and inline code spans, whose brackets are not links. */
function withoutCode(markdown: string): string {
  return markdown.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "").replace(/`[^`\n]*`/g, "");
}

/** The GitHub anchor of a heading: lower case, punctuation dropped, spaces turned into hyphens, repeats numbered. */
function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  for (const match of markdown.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "").matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = match[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

/** Every relative link of a Markdown file that does not resolve, as "target: reason". */
function brokenLinks(markdown: string, fromFile: string): string[] {
  const broken: string[] = [];
  for (const match of withoutCode(markdown).matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    const [rawFile, anchor] = target.split("#", 2) as [string, string | undefined];
    const file = rawFile === "" ? fromFile : path.resolve(path.dirname(fromFile), decodeURIComponent(rawFile));
    if (!fs.existsSync(file)) {
      broken.push(`${target}: ${path.relative(REPO_ROOT, file)} does not exist`);
      continue;
    }
    if (anchor === undefined || anchor === "" || !file.endsWith(".md") || fs.statSync(file).isDirectory()) continue;
    if (!headingAnchors(fs.readFileSync(file, "utf8")).has(anchor.toLowerCase())) {
      broken.push(`${target}: ${path.relative(REPO_ROOT, file)} has no heading #${anchor}`);
    }
  }
  return broken;
}

test("director guide: every relative link resolves to an existing file and heading", () => {
  const broken = brokenLinks(fs.readFileSync(GUIDE, "utf8"), GUIDE);
  assert.deepEqual(broken, [], `docs/DIRECTOR_GUIDE.md has links that resolve to nothing:\n${broken.join("\n")}`);
});

test("director guide link check: reports a missing file and a missing heading, and accepts good links", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aideos-guide-links-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const guide = path.join(dir, "GUIDE.md");
  fs.writeFileSync(path.join(dir, "OTHER.md"), "# Other\n\n## House pace\n");
  const markdown = [
    "# Guide",
    "## Reel hook",
    "[ok](OTHER.md#house-pace) [ok](#reel-hook) [ok](https://example.com/x) `[code](GONE.md)`",
    "[gone](GONE.md) [bad anchor](OTHER.md#story-algorithm) [bad here](#missing)",
    "```",
    "[fenced](ALSO_GONE.md)",
    "```",
  ].join("\n");
  fs.writeFileSync(guide, markdown);
  assert.deepEqual(brokenLinks(markdown, guide), [
    `GONE.md: ${path.relative(REPO_ROOT, path.join(dir, "GONE.md"))} does not exist`,
    `OTHER.md#story-algorithm: ${path.relative(REPO_ROOT, path.join(dir, "OTHER.md"))} has no heading #story-algorithm`,
    `#missing: ${path.relative(REPO_ROOT, guide)} has no heading #missing`,
  ]);
});
