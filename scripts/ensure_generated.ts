/**
 * File Description: Bundles the SVG artwork used by the browser, including the examples on a fresh clone.
 * Inputs and outputs: package artwork -> svgSources.generated.ts.
 * Used by: bun run ensure:generated, scripts/postinstall.mjs, package.json pre-hooks and the CI install action.
 */

import { buildSvgSources } from "../backend/scene/buildSvgSources";

/** Runs the rebuild and prints a one-line summary; failures are reported but never block an install. */
function main(): void {
  try {
    console.log(`[generated] ${buildSvgSources()} SVG asset(s) bundled`);
  } catch (err) {
    console.error(`[generated] could not rebuild generated files: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

main();
