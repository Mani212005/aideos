/**
 * File Description: Tests the Cloudflare Workers (aideos and aideos-www), their Wrangler configs, and the link-preview metadata and OG image.
 * Inputs and outputs: deploy/cloudflare/{www,worker}.ts, deploy/wrangler*.jsonc, editor/{front/,}index.html, public/og.jpg -> assertions on redirects, 404 file handling, custom domains and OG tags.
 * Used by: npm test and bun run ci (unit job).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "../backend/paths";
import siteWorker from "../deploy/cloudflare/worker";
import wwwWorker from "../deploy/cloudflare/www";

/** Strips single-line // comments outside string literals so JSONC config files can be parsed with JSON.parse. */
function parseJsonc(filePath: string): Record<string, unknown> {
  const raw = fs.readFileSync(filePath, "utf8");
  const stripped = raw
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
  return JSON.parse(stripped) as Record<string, unknown>;
}

/** Reads width and height from a JPEG buffer's SOF marker. */
function readJpegDimensions(buf: Buffer): { width: number; height: number } {
  assert.equal(buf[0], 0xff, "JPEG must start with 0xff");
  assert.equal(buf[1], 0xd8, "JPEG must start with SOI 0xd8");
  let offset = 2;
  while (offset + 8 < buf.length) {
    assert.equal(buf[offset], 0xff, `expected JPEG marker at offset ${offset}`);
    const marker = buf[offset + 1];
    offset += 2;
    if (marker === 0xd9 || marker === 0xda) break;
    const segmentLength = buf.readUInt16BE(offset);
    // Baseline, extended sequential, and progressive SOF markers carry dimensions.
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return {
        height: buf.readUInt16BE(offset + 3),
        width: buf.readUInt16BE(offset + 5),
      };
    }
    offset += segmentLength;
  }
  throw new Error("Could not find JPEG SOF marker");
}

/** Reads the content attribute of a meta tag matching name or property. */
function metaContent(html: string, attr: "name" | "property", key: string): string | null {
  const pattern = new RegExp(`<meta\\s+[^>]*${attr}="${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>`, "i");
  const tag = html.match(pattern)?.[0];
  if (!tag) return null;
  return tag.match(/content="([^"]*)"/i)?.[1] ?? null;
}

/** Reads the href of the canonical link tag, if present. */
function canonicalHref(html: string): string | null {
  const tag = html.match(/<link\s+[^>]*rel="canonical"[^>]*>/i)?.[0];
  if (!tag) return null;
  return tag.match(/href="([^"]*)"/i)?.[1] ?? null;
}

test("aideos-www permanently redirects www.aideos.dev to https://aideos.dev keeping path and query", () => {
  const root = wwwWorker.fetch(new Request("https://www.aideos.dev/"));
  assert.equal(root.status, 301);
  assert.equal(root.headers.get("location"), "https://aideos.dev/");

  const deep = wwwWorker.fetch(new Request("https://www.aideos.dev/studio/?film=hello-scene&tab=cut"));
  assert.equal(deep.status, 301);
  assert.equal(deep.headers.get("location"), "https://aideos.dev/studio/?film=hello-scene&tab=cut");

  const encoded = wwwWorker.fetch(new Request("https://www.aideos.dev/studio/a%20b?x=1%262", { method: "HEAD" }));
  assert.equal(encoded.status, 301);
  assert.equal(encoded.headers.get("location"), "https://aideos.dev/studio/a%20b?x=1%262");
});

test("site Worker returns 404 for missing file paths and serves page routes from ASSETS", async () => {
  const fetched: string[] = [];
  const env = {
    ASSETS: {
      async fetch(request: Request): Promise<Response> {
        const pathname = new URL(request.url).pathname;
        fetched.push(pathname);
        return new Response(`asset:${pathname}`, { status: 200 });
      },
    },
  };

  for (const missingFile of ["/og.jpg", "/missing.png", "/favicon.ico", "/robots.txt", "/assets/missing.js", "/studio/missing.css"]) {
    const res = await siteWorker.fetch(new Request(`https://aideos.dev${missingFile}`), env);
    assert.equal(res.status, 404, `expected 404 for missing file ${missingFile}`);
  }
  assert.deepEqual(fetched, []);

  const home = await siteWorker.fetch(new Request("https://aideos.dev/"), env);
  assert.equal(home.status, 200);
  assert.equal(await home.text(), "asset:/");

  const studio = await siteWorker.fetch(new Request("https://aideos.dev/studio"), env);
  assert.equal(studio.status, 200);
  assert.equal(await studio.text(), "asset:/studio/");
});

test("Wrangler configs match custom domains, workers_dev and preview settings", () => {
  const main = parseJsonc(path.join(REPO_ROOT, "deploy/wrangler.jsonc"));
  assert.equal(main.name, "aideos");
  assert.equal(main.workers_dev, true);
  assert.equal(main.preview_urls, true);
  assert.deepEqual(main.routes, [{ pattern: "aideos.dev", custom_domain: true }]);
  assert.deepEqual(main.previews, {});

  const www = parseJsonc(path.join(REPO_ROOT, "deploy/wrangler.www.jsonc"));
  assert.equal(www.name, "aideos-www");
  assert.equal(www.main, "cloudflare/www.ts");
  assert.equal(www.compatibility_date, "2026-12-01");
  assert.equal(www.workers_dev, false);
  assert.equal(www.preview_urls, false);
  assert.deepEqual(www.routes, [{ pattern: "www.aideos.dev", custom_domain: true }]);
});

test("OG image and link-preview metadata satisfy aideos.dev and /studio requirements", () => {
  const ogPath = path.join(REPO_ROOT, "public/og.jpg");
  const ogBuf = fs.readFileSync(ogPath);
  assert.ok(ogBuf.byteLength > 0 && ogBuf.byteLength < 300 * 1024, `expected public/og.jpg under 300 KB, got ${ogBuf.byteLength} bytes`);
  assert.deepEqual(readJpegDimensions(ogBuf), { width: 1200, height: 630 });

  const frontHtml = fs.readFileSync(path.join(REPO_ROOT, "editor/front/index.html"), "utf8");
  assert.equal(canonicalHref(frontHtml), "https://aideos.dev/");
  assert.equal(metaContent(frontHtml, "property", "og:url"), "https://aideos.dev/");
  assert.equal(metaContent(frontHtml, "property", "og:site_name"), "aideos");
  assert.equal(metaContent(frontHtml, "property", "og:image"), "https://aideos.dev/og.jpg");
  assert.equal(metaContent(frontHtml, "property", "og:image:width"), "1200");
  assert.equal(metaContent(frontHtml, "property", "og:image:height"), "630");
  assert.ok((metaContent(frontHtml, "property", "og:image:alt") ?? "").length > 10);
  assert.equal(metaContent(frontHtml, "name", "twitter:card"), "summary_large_image");
  assert.equal(metaContent(frontHtml, "name", "twitter:image"), "https://aideos.dev/og.jpg");

  const studioHtml = fs.readFileSync(path.join(REPO_ROOT, "editor/index.html"), "utf8");
  assert.equal(canonicalHref(studioHtml), "https://aideos.dev/studio/");
  assert.notEqual(canonicalHref(studioHtml), "https://aideos.dev/");
  assert.equal(metaContent(studioHtml, "property", "og:url"), "https://aideos.dev/studio/");
  assert.equal(metaContent(studioHtml, "property", "og:title"), "Aideos Studio");
  assert.equal(metaContent(studioHtml, "property", "og:site_name"), "aideos");
  assert.equal(metaContent(studioHtml, "property", "og:image"), "https://aideos.dev/og.jpg");
  assert.equal(metaContent(studioHtml, "property", "og:image:width"), "1200");
  assert.equal(metaContent(studioHtml, "property", "og:image:height"), "630");
  assert.ok((metaContent(studioHtml, "property", "og:image:alt") ?? "").length > 10);
  assert.equal(metaContent(studioHtml, "name", "twitter:card"), "summary_large_image");
  assert.equal(metaContent(studioHtml, "name", "twitter:title"), "Aideos Studio");
  assert.equal(metaContent(studioHtml, "name", "twitter:image"), "https://aideos.dev/og.jpg");
});

test("front page Studio links say AI Studio with a decorative arrow", () => {
  const frontHtml = fs.readFileSync(path.join(REPO_ROOT, "editor/front/index.html"), "utf8");
  assert.doesNotMatch(frontHtml, /Explore more/i);
  const studioLinks = [...frontHtml.matchAll(/<a\b[^>]*\bhref="%STUDIO%"[^>]*>([\s\S]*?)<\/a\s*>/g)];
  assert.equal(studioLinks.length, 4, `expected 4 %STUDIO% links, found ${studioLinks.length}`);
  for (const [, inner] of studioLinks) {
    const label = inner.replace(/<[^>]+>/g, "").trim();
    assert.equal(label, "AI Studio");
    assert.match(inner, /<svg\b[^>]*\bviewBox="0 0 24 24"[^>]*\baria-hidden="true"[^>]*>[\s\S]*<path\s+d="M5 12h14M13 6l6 6-6 6"\s*\/>[\s\S]*<\/svg\s*>/);
  }
});
