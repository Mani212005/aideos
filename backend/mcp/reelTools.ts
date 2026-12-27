/**
 * File Description: MCP tools for writing and checking a film's condensed reel cut without a shell or a checkout.
 * The agent reads the reel brief, writes reel/cut.json through aideos_write_reel_cut (validated against reelCutSchema,
 * owner approval stripped, confined to the film's own folder, atomic write) and checks it with aideos_reel_check.
 * Inputs and outputs: MCP tool calls naming filmId (and cut JSON for writes) -> brief text, saved cut.json, or check report.
 * Used by: backend/mcp/server.ts, backend/mcp/reelTools.test.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { writablePackageDir } from "../assets/package";
import { writeJsonAtomic } from "../fsAtomic";
import { FILM_ID, readFilm } from "../pipeline/filmStore";
import { loadReelContext, readReelCut, writeReelBrief } from "../reelCut/brief";
import { checkReelCut, formatReelReport } from "../reelCut/check";
import { reelCutSchema } from "../reelCut/schema";
import { reelBudgetFor } from "../reelCut/store";

// Wraps text in the content shape MCP tool results use.
function text(body: string, isError = false) {
  return { content: [{ type: "text" as const, text: body }], ...(isError ? { isError: true } : {}) };
}

// Validates a film id and resolves its writable package folder.
function writableFilm(filmId: string): { pkg: string; film: NonNullable<ReturnType<typeof readFilm>> } {
  if (!FILM_ID.test(filmId)) throw new Error(`"${filmId}" is not a film id`);
  const pkg = writablePackageDir(filmId);
  const film = readFilm(filmId);
  if (!film) throw new Error(`there is no film "${filmId}"`);
  return { pkg, film };
}

/** Validates, sanitizes (strips approval), writes reel/cut.json atomically, and checks it against the film's reel rules. */
export function writeAndCheckReelCut(filmId: string, rawCut: unknown): {
  ok: boolean;
  written: true;
  path: "reel/cut.json";
  report: string;
  findings: ReturnType<typeof checkReelCut>["findings"];
  estimate: ReturnType<typeof checkReelCut>["estimate"];
} {
  const { pkg, film } = writableFilm(filmId);
  const input = typeof rawCut === "string" ? (JSON.parse(rawCut) as unknown) : rawCut;
  const parsed = reelCutSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`Invalid reel cut: ${first ? `${first.path.join(".") || "cut"}: ${first.message}` : "schema validation failed"}`);
  }
  const sanitized = { ...parsed.data };
  delete sanitized.approved;
  const stamped = { ...sanitized, source: "agent" as const };
  const cutFile = path.join(pkg, "reel/cut.json");
  fs.mkdirSync(path.dirname(cutFile), { recursive: true });
  writeJsonAtomic(cutFile, stamped);
  const report = checkReelCut(stamped, loadReelContext(filmId), reelBudgetFor(film));
  return {
    ok: report.ok,
    written: true,
    path: "reel/cut.json",
    report: formatReelReport(report),
    findings: report.findings,
    estimate: report.estimate,
  };
}

/** Registers the reel cut tools (brief, write cut, check cut) on an MCP server. */
export function registerReelTools(server: McpServer): void {
  server.registerTool(
    "aideos_reel_brief",
    {
      title: "Read the reel cut brief",
      description: "Build and return reel/REEL_BRIEF.md for a film that is too long for a reel: shot locks, hashes, word budgets, and motion rules.",
      inputSchema: {
        filmId: z.string().describe("Film id"),
      },
    },
    async ({ filmId }) => {
      try {
        const { film } = writableFilm(filmId);
        const briefFile = writeReelBrief(filmId, reelBudgetFor(film));
        return text(fs.readFileSync(briefFile, "utf8"));
      } catch (err) {
        return text(err instanceof Error ? err.message : String(err), true);
      }
    },
  );

  server.registerTool(
    "aideos_write_reel_cut",
    {
      title: "Write and check a reel cut",
      description:
        "Validate and save reel/cut.json for a film (owner approval is always stripped; written atomically inside the film's folder only), " +
        "then run the deterministic reel check and return the report.",
      inputSchema: {
        filmId: z.string().describe("Film id"),
        cut: z.string().describe("Complete reel/cut.json object as a JSON string"),
      },
    },
    async ({ filmId, cut }) => {
      try {
        const result = writeAndCheckReelCut(filmId, cut);
        return text(JSON.stringify(result, null, 2), !result.ok);
      } catch (err) {
        return text(err instanceof Error ? err.message : String(err), true);
      }
    },
  );

  server.registerTool(
    "aideos_reel_check",
    {
      title: "Check the saved reel cut",
      description: "Run the deterministic reel cut validity and length check on reel/cut.json without changing any file.",
      inputSchema: {
        filmId: z.string().describe("Film id"),
      },
    },
    async ({ filmId }) => {
      try {
        const { film } = writableFilm(filmId);
        const report = checkReelCut(readReelCut(filmId), loadReelContext(filmId), reelBudgetFor(film));
        return text(formatReelReport(report), !report.ok);
      } catch (err) {
        return text(err instanceof Error ? err.message : String(err), true);
      }
    },
  );
}
