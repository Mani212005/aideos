/**
 * File Description: The React theme context for components that draw a film: FilmView provides the background theme
 * that is rendering, and `useTokens` resolves the six colour tokens against it. React only (no Remotion), so the scene
 * still rasterizer can render SceneView in plain Node.
 * Inputs and outputs: the BackgroundTheme in ThemeContext -> that theme, or its ThemeTokens.
 * Used by: src/dl/Film.tsx (ThemeContext provider), src/dl/scene/SceneView.tsx, src/dl/CanvasGraph.tsx, src/dl/EndCard.tsx, src/dl/devices.tsx, src/dl/primitives.tsx, src/dl/remotionTokens.ts.
 */

import { createContext, useContext } from "react";
import { BACKGROUND_THEMES, tokensFor, type BackgroundTheme, type ThemeTokens } from "./tokens";

/** Theme Context and Hook for full reactive theme token styling */
export const ThemeContext = createContext<BackgroundTheme>(BACKGROUND_THEMES["paper-white"]);

// Reads the background theme FilmView is rendering, or paper-white outside a film.
export const useTheme = (): BackgroundTheme => useContext(ThemeContext);

/**
 * The palette of the theme currently rendering.
 *
 * The module-level `PALETTE`, `ink` and `rule` constants are all derived from
 * the paper-white theme, so a component that reads them paints archival-paper ink no matter what
 * canvas it is sitting on. On the dark themes every film in this repository actually uses, that
 * put the paper theme's dark slate text on a near-black background and hairlines at an alpha of black on near-black -
 * headlines that were technically drawn and practically invisible. Reading through the theme
 * context instead makes each component correct on whichever canvas it lands.
 */
export const useTokens = (): ThemeTokens => tokensFor(useTheme());
