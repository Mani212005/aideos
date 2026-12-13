/**
 * File Description: Keep the Studio theme in sync with the system until an explicit choice.
 * Inputs and outputs: initial document state, OS changes and button presses -> current editor theme and toggle.
 * Used by: components/ui/ThemeToggle.tsx.
 */

import { useEffect, useState } from "react";

// Follow the OS until a choice is made, even if storage is blocked or the switch remounts.
export function useStudioTheme() {
  const root = document.documentElement;
  const [dark, setDark] = useState(root.dataset.theme === "dark");

  useEffect(() => {
    if (!root.hasAttribute("data-follow-system")) return;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    // Also catch a preference change between the head script and React mounting.
    function sync() {
      if (!root.hasAttribute("data-follow-system")) return;
      root.dataset.theme = system.matches ? "dark" : "light";
      setDark(system.matches);
    }
    sync();
    system.addEventListener("change", sync);
    return () => system.removeEventListener("change", sync);
  }, [root]);

  // Switch the chrome immediately and remember the explicit choice when possible.
  function toggle() {
    const next = dark ? "light" : "dark";
    delete root.dataset.followSystem;
    root.dataset.theme = next;
    setDark(!dark);
    try {
      localStorage.setItem("aideos.relay.theme", next);
    } catch (error) {
      console.warn("[Studio] Theme choice applies to this session only.", error);
    }
  }
  return { dark, toggle };
}
