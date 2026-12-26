/**
 * File Description: Fails when production modules import each other in a circle at run time. In a circle the module that loads first sees the others half loaded, and no part of it can be tested or moved alone. Type-only imports vanish before the program runs and imports made inside a function load later, so neither counts.
 * Inputs and outputs: git-tracked TypeScript and JavaScript sources -> exit code 0 when no circle exists, 1 with every circle and one path around it.
 * Used by: npm run ci (static job).
 */

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { REPO_ROOT } from "../backend/paths";
import { execFileSyncBounded } from "../backend/proc";

/** What a run-time import may point at when it leaves out the ending. */
const ENDINGS = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx"];
/** Test code loads production code and is loaded by nothing. */
const TEST_CODE = /\.(test|journey|live)\.(ts|tsx|mjs)$|^backend\/testSupport\/|^test_fixtures\//;

/** Lists what a source file imports when it loads. The compiler drops what serves only as a type, exactly as it does for the running program. */
export function runtimeImports(file: string, source: string): string[] {
  const { outputText } = ts.transpileModule(source, { fileName: file, compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } });
  const compiled = ts.createSourceFile(`${file}.js`, outputText, ts.ScriptTarget.ESNext);
  return compiled.statements.flatMap((statement) =>
    (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? [statement.moduleSpecifier.text] : []);
}

/** Builds the map from every file to the files it loads; packages and files outside the list are left out. */
export function importMap(files: ReadonlyMap<string, string>): Map<string, string[]> {
  return new Map([...files].map(([file, source]) => [file, runtimeImports(file, source).flatMap((specifier) => {
    if (!specifier.startsWith(".")) return [];
    const target = path.posix.join(path.posix.dirname(file), specifier.split("?")[0]);
    const found = ENDINGS.map((ending) => target + ending).find((candidate) => files.has(candidate));
    return found ? [found] : [];
  })]));
}

/** Finds every group of files that import each other, the largest first (Tarjan's strongly connected components). */
export function findCircles(imports: ReadonlyMap<string, string[]>): string[][] {
  const order = new Map<string, number>(), low = new Map<string, number>(), open: string[] = [], isOpen = new Set<string>(), circles: string[][] = [];
  // Visits a file and everything it loads, and closes the group that it is the first member of.
  const visit = (file: string): void => {
    order.set(file, order.size);
    low.set(file, order.get(file)!);
    open.push(file);
    isOpen.add(file);
    for (const next of imports.get(file) ?? []) {
      if (!order.has(next)) visit(next);
      if (isOpen.has(next)) low.set(file, Math.min(low.get(file)!, low.get(next)!));
    }
    if (low.get(file) !== order.get(file)) return;
    const group = open.splice(open.indexOf(file));
    for (const member of group) isOpen.delete(member);
    if (group.length > 1 || imports.get(file)?.includes(file)) circles.push(group.sort());
  };
  for (const file of imports.keys()) if (!order.has(file)) visit(file);
  return circles.sort((a, b) => b.length - a.length);
}

/** Returns the shortest way around a circle from its first file back to itself, so the reader sees which imports to cut. */
export function wayAround(circle: readonly string[], imports: ReadonlyMap<string, string[]>): string[] {
  const members = new Set(circle), start = circle[0], cameFrom = new Map<string, string>(), queue = [start];
  for (const file of queue) {
    for (const next of imports.get(file) ?? []) {
      if (next === start) {
        const way = [file, start];
        while (way[0] !== start) way.unshift(cameFrom.get(way[0])!);
        return way;
      }
      if (members.has(next) && !cameFrom.has(next)) {
        cameFrom.set(next, file);
        queue.push(next);
      }
    }
  }
  return [...circle];
}

// Entry point: reads the tracked production sources, looks for circles and reports them.
function main(): void {
  const listed = execFileSyncBounded("git", ["ls-files", "--cached", "--others", "--exclude-standard", "*.ts", "*.tsx", "*.mjs", "*.js"], { cwd: REPO_ROOT, encoding: "utf8" }).split("\n");
  const files = listed.filter((file) => file && !TEST_CODE.test(file) && !file.endsWith(".d.ts") && fs.existsSync(path.join(REPO_ROOT, file)));
  const imports = importMap(new Map(files.map((file) => [file, fs.readFileSync(path.join(REPO_ROOT, file), "utf8")])));
  const circles = findCircles(imports);
  if (circles.length > 0) {
    for (const circle of circles) {
      console.error(`[import-circles] ${circle.length} files import each other in a circle:\n  ${circle.join("\n  ")}\n  one way around: ${wayAround(circle, imports).join(" -> ")}`);
    }
    console.error("[import-circles] move what both sides need into a file below them, or import it with `import type` when it is only a type");
    process.exit(1);
  }
  console.log(`[import-circles] ${files.length} files, no import circle.`);
}

if (typeof require !== "undefined" && require.main === module) main();
