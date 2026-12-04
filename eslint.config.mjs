/**
 * File Description: ESLint flat configuration. Every linted file gets the ESLint recommended rules, the typescript-eslint recommended rules and the React Hooks rules (the base the Remotion preset supplied until Remotion was removed, without its Remotion-only rules); backend, scripts, bin, root *.mjs/*.config.*, editor/src, editor/vite.config.ts and test_fixtures/stillTalking add Node or browser globals. `npm run lint` runs the CI static job, so it checks exactly what CI checks.
 * Inputs and outputs: @eslint/js, typescript-eslint and eslint-plugin-react-hooks configs -> exported ESLint configuration array for passed repository paths.
 * Used by: ESLint, which loads it by name for npm run lint and npm run ci (static job: src, backend, scripts, editor/src, the editor Vite config and test_fixtures/stillTalking).
 */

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
    // Runtime environment and caller directory access belong to their shared Node modules.
    // Standalone .mjs entry points run without a TypeScript loader; tests control process state directly.
    files: ["backend/**/*.{ts,tsx}", "scripts/**/*.{ts,tsx}", "src/**/*.{ts,tsx}", "editor/**/*.{ts,tsx}"],
    ignores: ["backend/env.ts", "backend/paths.ts", "**/*.test.ts", "**/*.journey.ts", "**/*.live.ts", "backend/testSupport/**", "backend/journeys/**"],
    rules: {
      "no-restricted-syntax": ["error",
        { selector: "MemberExpression[object.name='process'][property.name='env']", message: "Use environment from backend/env.ts." },
        { selector: "MemberExpression[object.name='process'][property.value='env']", message: "Use environment from backend/env.ts." },
        { selector: "CallExpression[callee.object.name='process'][callee.property.name='cwd']", message: "Use callerWorkingDirectory from backend/paths.ts." },
        { selector: "CallExpression[callee.object.name='process'][callee.property.value='cwd']", message: "Use callerWorkingDirectory from backend/paths.ts." },
      ],
    },
  },
  {
    // Browser film code cannot depend on Node tools or test-only sources.
    files: ["src/**/*.{ts,tsx}"],
    rules: { "no-restricted-imports": ["error", { paths: nodeBuiltins, patterns: browserFilmPatterns }] },
  },
  {
    files: ["src/dl/fullScreenHeroLayout.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [...nodeBuiltins, { name: "remotion", message: "Keep shared frame geometry independent of Remotion." }],
        patterns: [...browserFilmPatterns, { group: ["@remotion/*"], message: "Keep shared frame geometry independent of Remotion." }],
      }],
    },
  },
  {
    // Production backend modules cannot depend on scripts or fixture data.
    files: ["backend/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts", "**/*.journey.ts", "**/*.live.ts", "backend/testSupport/**", "backend/journeys/**"],
    rules: { "no-restricted-imports": ["error", { patterns: [{ group: ["**/scripts/**", "**/test_fixtures/**"], message: "Keep production backend code independent of scripts and fixtures." }] }] },
  },
  {
    // The editor and Remotion load these same data-only modules.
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
          message: "Load the film through the Studio project instead of importing a generated Remotion shadow.",
        }],
      }],
    },
  },
  {
    files: LEGACY_ANY,
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
];
