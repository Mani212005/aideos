/**
 * File Description: ESLint flat configuration. Every linted file gets the ESLint recommended rules, the typescript-eslint recommended rules and the React Hooks rules (the base the Remotion preset supplied until Remotion was removed, without its Remotion-only rules); backend, scripts, bin, root *.mjs/*.config.*, editor/src, editor/vite.config.ts and test_fixtures/stillTalking add Node or browser globals. `npm run lint` runs the CI static job, so it checks exactly what CI checks.
 * Inputs and outputs: @eslint/js, typescript-eslint and eslint-plugin-react-hooks configs -> exported ESLint configuration array for passed repository paths.
 * Used by: ESLint, which loads it by name for npm run lint and npm run ci (static job: src, backend, scripts, editor/src, the editor Vite config and test_fixtures/stillTalking).
 */

import { existsSync, readFileSync } from "node:fs";
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import { builtinModules } from "node:module";
import tseslint from "typescript-eslint";

/** The shared base: ESLint's and typescript-eslint's recommended rules, and the two React Hooks rules. */
const base = [
  { ignores: ["**/build/**", "**/dist/**", "**/out/**", "eslint.config.mjs"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: { "react-hooks": reactHooks },
    languageOptions: { parser: tseslint.parser, parserOptions: { projectService: false } },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "no-console": "off",
      "@typescript-eslint/no-empty-object-type": "off",
    },
  },
];

const nodeBuiltins = builtinModules.map((name) => ({
  name,
  message: "Keep shared and browser film modules usable without Node.",
}));
const nodeBuiltinPattern = { group: ["node:*"], message: "Keep shared and browser film modules usable without Node." };
const browserFilmPatterns = [
  nodeBuiltinPattern,
  { group: ["**/backend/**", "**/scripts/**", "**/test_fixtures/**"], message: "Keep browser film code independent of Node and test layers." },
];

/**
 * Files that still use `any`, kept as a shrink-only ledger (the same convention as KNOWN_DRIFT in
 * backend/design_language_palette.test.ts). Test files stub loosely typed module surfaces; the
 * production files below predate the rule. Fix the `any` and delete the entry when you touch one;
 * never add a file here, type the new code instead.
 */
const LEGACY_ANY = [
  "backend/**/*.test.ts",
  // Existing test-code exemptions follow the D7 moves; no new code is exempted.
  "backend/journeys/characters.journey.ts",
  "backend/live/audio.live.ts",
  "backend/agentBridge/{contextBuilder,dispatcher,taskQueue,traceBus,types}.ts",
  "backend/cli.ts",
  "backend/editPlanner/interpreter.ts",
  "backend/geminiReview/types.ts",
  "backend/ideation/{segmentSync,visualSelector}.ts",
  "backend/mcp/server.ts",
  "backend/timeline/{layer_manager,snap,updates}.ts",
  "editor/src/components/ScriptEditor.tsx",
  // The Studio dev server predates the rule (26 `any` in 2400 lines); type them as its routes move to backend/server/routes.
  "editor/vite.config.ts",
];

/** The one module that may name a package's film.json. */
const FILM_STORE = "backend/pipeline/filmStore.ts";

/**
 * Production files that still build a film.json path of their own, a shrink-only ledger like LEGACY_ANY. Read and write
 * films through readFilm, readStoredFilm, writeFilm and changeFilm instead, and delete the entry when you touch one.
 * A listed file that no longer names film.json stops the lint run until its entry is gone.
 */
const LEGACY_FILM_PATHS = [
  "backend/agentBridge/contextBuilder.ts",
  "backend/agentBridge/dispatcher.ts",
  "backend/allCheck/finish.ts",
  "backend/allCheck/preflight.ts",
  "backend/allCheck/round.ts",
  "backend/assets/cli.ts",
  "backend/assets/package.ts",
  "backend/blocking/render.ts",
  "backend/cli.ts",
  "backend/designCheck/designCheck.ts",
  "backend/designCheck/stills.ts",
  "backend/designSpec/brief.ts",
  "backend/designSpec/build.ts",
  "backend/designSpec/buildRecord.ts",
  "backend/designSpec/designer.ts",
  "backend/filmAcceptance/store.ts",
  "backend/geminiReview/facts.ts",
  "backend/geminiReview/geminiReview.ts",
  "backend/lessons/cli.ts",
  "backend/lessons/verdict.ts",
  "backend/lookPlan/brief.ts",
  "backend/lookPlan/check.ts",
  "backend/lookPlan/render.ts",
  "backend/mcp/designTools.ts",
  "backend/pictures/commands.ts",
  "backend/pipeline/generatedFiles.ts",
  "backend/pipeline/run.ts",
  "backend/reelCut/brief.ts",
  "backend/reelCut/build.ts",
  "backend/reelCut/keptLook.ts",
  "backend/reelCut/store.ts",
  "backend/reelCut/writer.ts",
  "backend/review/review.ts",
  "backend/study/run.ts",
  "backend/videoPackageLoader.ts",
  "backend/youtube/store.ts",
  "editor/vite.config.ts",
  "scripts/ci.ts",
  "scripts/intelligibility/round_trip.ts",
  "scripts/release.ts",
  "scripts/smoke_studio.ts",
];
const settled = LEGACY_FILM_PATHS.filter((file) => !existsSync(new URL(file, import.meta.url)) || !readFileSync(new URL(file, import.meta.url), "utf8").includes("film.json"));
if (settled.length > 0) throw new Error(`eslint.config.mjs: remove from LEGACY_FILM_PATHS, they no longer name film.json: ${settled.join(", ")}`);

/** Test code: it controls process state and package files directly. */
const TEST_CODE = ["**/*.test.ts", "**/*.journey.ts", "**/*.live.ts", "backend/testSupport/**", "backend/journeys/**"];

/** Runtime environment and caller directory access belong to their shared Node modules. */
const ENVIRONMENT_RULES = [
  { selector: "MemberExpression[object.name='process'][property.name='env']", message: "Use environment from backend/env.ts." },
  { selector: "MemberExpression[object.name='process'][property.value='env']", message: "Use environment from backend/env.ts." },
  { selector: "CallExpression[callee.object.name='process'][callee.property.name='cwd']", message: "Use callerWorkingDirectory from backend/paths.ts." },
  { selector: "CallExpression[callee.object.name='process'][callee.property.value='cwd']", message: "Use callerWorkingDirectory from backend/paths.ts." },
];

/** One door for a film: a path that ends in film.json (\u002f is a slash, which a selector pattern cannot hold). */
const FILM_PATH_RULES = ["Literal[value=/(^|\\u002f)film\\.json$/]", "TemplateElement[value.raw=/(^|\\u002f)film\\.json$/]"].map((selector) => ({
  selector,
  message: "Only backend/pipeline/filmStore.ts names a package's film.json. Use readFilm, readStoredFilm, writeFilm or changeFilm.",
}));

export default [
  ...base,
  {
    ignores: ["editor/dist/**", ".frames/**", "videos/**", "public/**", "src/dl/films/**", "scripts/local/**"],
  },
  {
    // Require explicit handling even when a cleanup or background operation is best effort.
    rules: { "no-empty": ["error", { allowEmptyCatch: false }] },
  },
  {
    // A leading underscore marks a deliberately unused binding, the same convention tsc's noUnusedLocals honours.
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["backend/**", "scripts/**", "bin/**", "*.mjs", "*.config.*", "editor/vite.config.ts", "test_fixtures/stillTalking/**"],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ["editor/src/**"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // Standalone .mjs entry points run without a TypeScript loader, so they are left out.
    files: ["backend/**/*.{ts,tsx}", "scripts/**/*.{ts,tsx}", "src/**/*.{ts,tsx}", "editor/**/*.{ts,tsx}"],
    ignores: ["backend/env.ts", "backend/paths.ts", ...TEST_CODE],
    rules: { "no-restricted-syntax": ["error", ...ENVIRONMENT_RULES, ...FILM_PATH_RULES] },
  },
  {
    files: [FILM_STORE, ...LEGACY_FILM_PATHS],
    rules: { "no-restricted-syntax": ["error", ...ENVIRONMENT_RULES] },
  },
  {
    // Browser film code cannot depend on Node tools or test-only sources.
    files: ["src/**/*.{ts,tsx}"],
    rules: { "no-restricted-imports": ["error", { paths: nodeBuiltins, patterns: browserFilmPatterns }] },
  },
  {
    // Production backend modules cannot depend on scripts or fixture data.
    files: ["backend/**/*.{ts,tsx}"],
    ignores: TEST_CODE,
    rules: { "no-restricted-imports": ["error", { patterns: [{ group: ["**/scripts/**", "**/test_fixtures/**"], message: "Keep production backend code independent of scripts and fixtures." }] }] },
  },
  {
    // The editor browser bundle loads these same data-only modules.
    files: [
      "backend/scriptIntake.ts",
      "backend/editContext/**/*.ts",
      "backend/editPlanner/interpreter.ts",
      "backend/timeline/{drag_machine,voiceover_engine}.ts",
    ],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: nodeBuiltins,
        patterns: [
          nodeBuiltinPattern,
          { group: ["**/scripts/**", "**/test_fixtures/**"], message: "Keep production backend code independent of scripts and fixtures." },
        ],
      }],
    },
  },
  {
    files: ["editor/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          regex: "(?:^|/)src/dl/(?:films(?:/|$)|activeFilm(?:\\.ts)?$)",
          message: "Load the film through the Studio project instead of importing a generated film shadow.",
        }],
      }],
    },
  },
  {
    files: LEGACY_ANY,
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
];
