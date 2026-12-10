/**
 * File Description: The Remotion-only side of the design tokens: loads the five font faces from Google Fonts at module
 * scope, so a Remotion render blocks until they are ready (without this, headless Chrome falls back to Helvetica
 * mid-render and every measurement becomes a lie), and the `useLayout` hook that reads the composition's frame size.
 * Each loaded family must be exactly the name src/dl/tokens.ts gives it, or this module throws. It goes when the Remotion
 * render tree does.
 * Inputs and outputs: the Remotion composition's video config and theme context -> loaded faces and the frame's DLLayout.
 * Used by: src/dl/Film.tsx, src/dl/EndCard.tsx, src/dl/devices.tsx, src/dl/primitives.tsx (the Remotion render components).
 */

import { loadFont as loadGeist } from "@remotion/google-fonts/Geist";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";
import { loadFont as loadSerif } from "@remotion/google-fonts/SourceSerif4";
import { loadFont as loadSpaceGrotesk } from "@remotion/google-fonts/SpaceGrotesk";
import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { useVideoConfig } from "remotion";
import { useTheme } from "./theme";
import { INTER, layoutFor, MONO, SANS, SERIF, SPACE_GROTESK, type DLLayout } from "./tokens";

// Fails loudly when a loaded face's family differs from the name the tokens (and so every component) ask for.
function expectFamily(loaded: string, expected: string): void {
  if (loaded !== expected) throw new Error(`Font family mismatch: loaded "${loaded}", but src/dl/tokens.ts names it "${expected}"`);
}

expectFamily(loadGeist("normal", { weights: ["300", "400", "500", "600"], subsets: ["latin"] }).fontFamily, SANS);
expectFamily(loadMono("normal", { weights: ["400", "500", "700"], subsets: ["latin"] }).fontFamily, MONO);
expectFamily(loadSerif("italic", { weights: ["400", "600"], subsets: ["latin"] }).fontFamily, SERIF);
expectFamily(loadSpaceGrotesk("normal", { weights: ["400", "600", "700"], subsets: ["latin"] }).fontFamily, SPACE_GROTESK);
expectFamily(loadInter("normal", { weights: ["400", "500", "600"], subsets: ["latin"] }).fontFamily, INTER);

// The layout of the composition's frame in the rendering theme; 1920 x 1080 outside a composition.
export const useLayout = (): DLLayout => {
  const theme = useTheme();
  let width = 1920;
  let height = 1080;
  try {
    const config = useVideoConfig();
    width = config.width;
    height = config.height;
  } catch {
    // Fallback when rendered outside Remotion composition context
  }
  return layoutFor(width, height, theme);
};
