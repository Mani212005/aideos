/**
 * File Description: Resolves the paper-white background theme's colour tokens for SceneView, the scene still rasterizer's view.
 * Plain TypeScript with no Node imports, so the rasterizer can render SceneView in plain Node.
 * Inputs and outputs: none -> paper-white ThemeTokens.
 * Used by: src/dl/scene/SceneView.tsx.
 */

import { BACKGROUND_THEMES, tokensFor, type ThemeTokens } from "./tokens";

/**
 * The palette of the default archival paper theme for SceneView.
 */
export const useTokens = (): ThemeTokens => tokensFor(BACKGROUND_THEMES["paper-white"]);
