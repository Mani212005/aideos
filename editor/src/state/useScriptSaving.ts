/**
 * File Description: Writes the current story for scene building or an explicit Save Script request.
 * Inputs and outputs: Film ID, tagged script and editor state -> save actions and the pending flag.
 * Used by: editor/src/components/ScriptEditor.tsx.
 */
import { useState } from "react";
import { storeScript } from "./narration";
import type { useScriptLoading } from "./useScriptLoading";

type SaveTargets = Pick<ReturnType<typeof useScriptLoading>, "setDirty" | "setDiskChanged" | "setStatusMsg" | "refreshNarration">;

export function useScriptSaving(
  filmId: string,
  script: string,
  { setDirty, setDiskChanged, setStatusMsg, refreshNarration }: SaveTargets,
) {
  const [saving, setSaving] = useState<boolean>(false);

  /** Writes the text on the page into script.md. */
  const saveStory = async () => {
    await storeScript(filmId, script);
    setDirty(false);
  };

  /**
   * Saves the current script text to disk as videos/<projectId>/script.md.
   */
  const handleSaveScript = async () => {
    setSaving(true);
    setStatusMsg({ type: "info", text: "Saving the script..." });
    try {
      await saveStory();
      setDiskChanged(false);
      await refreshNarration(true);
      setStatusMsg({ type: "success", text: "Script saved." });
      setTimeout(() => setStatusMsg(null), 3500);
    } catch (err: any) {
      setStatusMsg({ type: "error", text: `Error: ${err.message}` });
    } finally {
      setSaving(false);
    }
  };

  return { saving, saveStory, handleSaveScript };
}
