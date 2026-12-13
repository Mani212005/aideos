/**
 * File Description: Accessible light and dark Studio appearance switch.
 * Inputs and outputs: current Studio theme -> labelled toggle button.
 * Used by: Signal and the Relay navigation rail.
 */

import { Moon, Sun } from "lucide-react";
import { useStudioTheme } from "../../state/useStudioTheme";
import { Button } from "./Button";

// Keep the accessible name stable while reporting the current setting to assistive technology.
export function ThemeToggle() {
  const { dark, toggle } = useStudioTheme();
  return (
    <Button
      iconOnly
      className="h-10 w-10 rounded-full"
      aria-label="Dark theme"
      aria-pressed={dark}
      title={dark ? "Switch to light theme" : "Switch to dark theme"}
      onClick={toggle}
    >
      {dark ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
    </Button>
  );
}
