/**
 * File Description: Edits the story draft and saves it on its own or while building scenes.
 * Inputs and outputs: Film, update callback and loaded script -> paragraph actions, narration counts and save controls.
 * Used by: editor/src/components/ScriptEditor.tsx.
 */
import { useMemo, useState } from "react";
import type { Film } from "../../../src/dl/schema";
import { stripSpokenMarkup } from "../../../src/dl/spokenMarkup";
import { isDesigned } from "../../../backend/scriptToFilm";
import { narrationLines, scriptToStory, storyToScript, type StoryParagraph } from "../../../backend/storyScript";
import { useFilmSave } from "./FilmSaveContext";
import { buildScenes, storeScript } from "./narration";
import type { useScriptLoading } from "./useScriptLoading";

export function useScriptSaving(
  film: Film,
  onUpdateFilm: (film: Film) => void,
  { story, setStory, dirty, setDirty, narration, setDiskChanged, setStatusMsg, refreshNarration }: ReturnType<typeof useScriptLoading>,
) {
  const saveFilm = useFilmSave();
  const [pasteText, setPasteText] = useState<string>("");
  const [saving, setSaving] = useState<boolean>(false);
  const [buildingScenes, setBuildingScenes] = useState<boolean>(false);
  const [askToRebuild, setAskToRebuild] = useState<string | null>(null);

  const script = useMemo(() => storyToScript(story), [story]);

  // Narration lines, in order: exactly what the voiceover will speak.
  const spokenBlocks = narrationLines(script);
  const spokenWords = stripSpokenMarkup(spokenBlocks.join(" ")).split(/\s+/).filter(Boolean);
  const paragraphCount = story.reduce((sum, section) => sum + section.paragraphs.length, 0);
  const unrecordedCount = narration ? narration.lines.filter((line) => !line.recorded).length : 0;
  // What the voiceover would actually say for each paragraph (quotes and markup removed), to tell whether it is recorded.
  const spokenByParagraph = useMemo(
    () =>
      new Map(
        story.flatMap((section) =>
          section.paragraphs.map((p): [string, string] => [
            p.id,
            narrationLines(storyToScript([{ id: "p", title: "p", paragraphs: [{ ...p, visual: [], onScreen: [] }] }]))[0] ?? "",
          ]),
        ),
      ),
    [story],
  );
  const silentCount = narration ? narration.lines.filter((line) => !line.recorded && !line.heard).length : 0;
  const recordedLines = new Set(narration ? narration.lines.filter((line) => line.recorded || line.heard).map((line) => line.text) : []);

  /** Replaces the story's edited paragraph and marks the script as having unsaved edits. */
  const updateParagraph = (sectionIdx: number, paraIdx: number, patch: Partial<StoryParagraph>) => {
    setStory((current) =>
      current.map((section, si) =>
        si !== sectionIdx ? section : { ...section, paragraphs: section.paragraphs.map((p, pi) => (pi === paraIdx ? { ...p, ...patch } : p)) },
      ),
    );
    setDirty(true);
  };

  /** Adds an empty paragraph below the given one (or a first section when the story is empty). */
  const addParagraphBelow = (sectionIdx: number, paraIdx: number) => {
    setStory((current) => {
      if (current.length === 0) {
        return [{ id: "part-1", title: "Part 1", paragraphs: [{ id: "part-1-1", narration: "", visual: [], onScreen: [] }] }];
      }
      return current.map((section, si) => {
        if (si !== sectionIdx) return section;
        const next = [...section.paragraphs];
        next.splice(paraIdx + 1, 0, { id: `${section.id}-new-${Date.now()}`, narration: "", visual: [], onScreen: [] });
        return { ...section, paragraphs: next };
      });
    });
    setDirty(true);
  };

  /** Removes a paragraph, and its section when it was the last one in it. */
  const removeParagraph = (sectionIdx: number, paraIdx: number) => {
    setStory((current) =>
      current
        .map((section, si) => (si !== sectionIdx ? section : { ...section, paragraphs: section.paragraphs.filter((_, pi) => pi !== paraIdx) }))
        .filter((section) => section.paragraphs.length > 0),
    );
    setDirty(true);
  };

  /** Turns pasted text (a plain story or an already tagged script) into story paragraphs. */
  const addPastedStory = () => {
    const pasted = scriptToStory(pasteText);
    if (pasted.length === 0) return;
    setStory((current) => [...current, ...pasted]);
    setPasteText("");
    setDirty(true);
  };

  /** Writes the text on the page into script.md. */
  const saveStory = async () => {
    await storeScript(film.id, script);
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
    } catch (err) {
      setStatusMsg({ type: "error", text: `Error: ${(err as Error).message}` });
    } finally {
      setSaving(false);
    }
  };

  /**
   * Parses director timestamps, on-screen text, and visual directions into film shots. They take the place of a design, so a
   * designed film is asked about first.
   */
  const designed = isDesigned(film);
  const handleAutoBuildScenes = async (removeDesign = false) => {
    setAskToRebuild(designed && !removeDesign ? film.id : null);
    if (designed && !removeDesign) return;
    if (!script.trim()) {
      setStatusMsg({
        type: "error",
        text: "Please enter a script before building scenes.",
      });
      return;
    }
    setBuildingScenes(true);
    setStatusMsg({
      type: "info",
      text: "Parsing screenplay into video scenes, visual metaphors, and canvas nodes...",
    });
    try {
      const { film: updatedFilm, scenes } = await buildScenes(film, script);

      // Undo brings a design back, but not a script: a designed film keeps its file as it was unless its words were changed here.
      if (dirty || !designed) await saveStory();

      onUpdateFilm(updatedFilm);

      const saved = await saveFilm(updatedFilm, "Update script");
      if (!saved.ok) throw new Error(saved.reason);

      setStatusMsg({
        type: "success",
        text: `The scenes are built (${scenes}).`,
        design: true,
      });
    } catch (err) {
      setStatusMsg({
        type: "error",
        text: `The scenes were not built. ${(err as Error).message}`,
      });
    } finally {
      setBuildingScenes(false);
    }
  };

  return {
    script, spokenWords, paragraphCount, unrecordedCount, silentCount, spokenByParagraph, recordedLines,
    pasteText, setPasteText, addPastedStory, updateParagraph, addParagraphBelow, removeParagraph,
    saving, handleSaveScript, designed, buildingScenes, askToRebuild, setAskToRebuild, handleAutoBuildScenes,
  };
}
