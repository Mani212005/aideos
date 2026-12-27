/**
 * File Description: The words the team wrote, on a page of their own in the place of the film: the owner reads them, changes any line, says who speaks them, and says yes. Then the scenes and the voice are made and the team goes on. When they have recorded the words already, taking that recording is the yes.
 * Inputs and outputs: the open film and the script that waits for the owner -> the saved words, the spoken film, and the yes with the mark of exactly these words.
 * Used by: editor/src/App.tsx.
 */

import { useEffect, useRef, useState } from "react";
import type { Film } from "../../../../src/dl/schema";
import { scriptToStory, storyToScript, type StorySection } from "../../../../backend/storyScript";
import type { ScriptStop } from "../../../../backend/team/types";
import { useFilmSave } from "../../state/FilmSaveContext";
import { buildScenes, speakScript, storeScript, voiceOf } from "../../state/narration";
import { readResponseJson } from "../../state/readResponseJson";
import { TakeRecording } from "./TakeRecording";
import { Button, SkeletonRows, Spinner, cn } from "../ui";

interface WordsPageProps {
  film: Film;
  script: ScriptStop;
  /** The conversation is open beside the page and offers the owner's recordings already. */
  chatOpen: boolean;
  /** Says yes to the words with this mark; answers with why it did not count. */
  onYes: (mark: string) => Promise<string | null>;
  /** Opens the Voice Booth. */
  onRecord: () => void;
}

// Reads an address of the Studio, or throws the sentence that says why not.
async function read<T>(path: string): Promise<T> {
  const res = await fetch(path), data = (await readResponseJson(res)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? `The Studio did not answer (${res.status}).`);
  return data;
}

/** The page with the words. */
export function WordsPage({ film, script, chatOpen, onYes, onRecord }: WordsPageProps) {
  const saveFilm = useFilmSave();
  const [story, setStory] = useState<StorySection[] | null>(null);
  /** The words the Studio has, with their mark; on the page there may be newer ones. */
  const saved = useRef<{ text: string; mark: string } | null>(null);
  /** The save that is on its way. The next one waits for it, so an older text never comes last. */
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const [mine, setMine] = useState(false);
  const [doing, setDoing] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Other words of the team have another mark, and then they are read again.
  useEffect(() => {
    let here = true;
    setStory(null);
    read<{ script: string; mark: string }>(`/api/scripts/${film.id}`)
      .then((now) => {
        if (!here) return;
        const read = scriptToStory(now.script);
        saved.current = { text: storyToScript(read), mark: now.mark };
        setStory(read);
      })
      .catch((error: Error) => { if (here) setProblem(error.message); });
    return () => { here = false; };
  }, [film.id, script.rev]);

  if (!story) return <div className="flex-1 bg-sunken p-8">{problem ? <p role="alert" className="font-sans text-sm text-danger-text">{problem}</p> : <SkeletonRows rows={6} />}</div>;

  const text = storyToScript(story);
  const lines = story.flatMap((section, at) => section.paragraphs.map((paragraph) => ({ at, paragraph })));
  /** Changes what one line says. */
  const write = (id: string, narration: string) => setStory(story.map((section) => ({ ...section, paragraphs: section.paragraphs.map((one) => (one.id === id ? { ...one, narration } : one)) })));
  /** Saves the words on the page, when that is still to do, and returns their mark. */
  const save = (): Promise<string> => {
    const next = saving.current.catch(() => {}).then(async () => {
      if (saved.current?.text !== text) saved.current = { text, mark: await storeScript(film.id, text) };
      return saved.current.mark;
    });
    saving.current = next;
    return next;
  };
  /** Saves a film, or throws why not. */
  const keep = async (...film: Parameters<typeof saveFilm>) => {
    const kept = await saveFilm(...film);
    if (!kept.ok) throw new Error(kept.reason);
  };
  /** Makes what is missing between the words and the yes. */
  const goOn = async () => {
    setProblem(null);
    setDoing("Saving the words");
    try {
      const said = await save();
      const { needs, hasDesign } = script;
      // The scenes follow the words before the voice gives them their times. A design is never replaced.
      if (!hasDesign && (needs !== "nothing" || !film.voiceover?.src)) {
        setDoing("Building the scenes");
        await keep((await buildScenes(film, text)).film, "Build the scenes");
      }
      if (needs === "recording" || (needs === "voice" && mine)) return onRecord();
      if (needs === "voice") {
        setDoing("Making the voice");
        const { projectVoice } = await read<{ projectVoice?: string | null }>(`/api/narration/${film.id}`);
        const { ok, data } = await speakScript(film.id, text, film.voiceover?.voice ?? projectVoice ?? voiceOf(film));
        if (!ok) throw new Error([data.error ?? "The voice could not be made.", data.detail].filter(Boolean).join(" "));
        if (data.film) await keep(data.film, "Record voiceover", { savedAs: { rev: data.rev, order: data.order ?? 0 } });
      }
      setDoing("The team goes on");
      setProblem(await onYes(said));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setDoing(null);
    }
  };
  const records = script.needs === "recording" || (script.needs === "voice" && mine);
  return (
    <div data-testid="words-page" className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden bg-sunken p-4">
      <section aria-label="The words of your film" className="nb-enter flex max-h-full w-full max-w-[640px] flex-col rounded-lg border border-line bg-paper-2 shadow-float">
        <h2 className="shrink-0 px-7 pb-2 pt-6 font-brand text-xl max-sm:px-5 max-sm:pt-4">{film.title}</h2>
        <ol className="min-h-0 flex-1 overflow-y-auto px-4 py-1 max-sm:px-2">
          {lines.map(({ paragraph: { id, narration } }, index) => (
            <li key={id} className="grid grid-cols-[28px_minmax(0,1fr)] rounded-lg px-3 py-1 focus-within:bg-sunken">
              <span className="pt-2.5 font-sans text-xs tabular-nums text-ink-soft">{index + 1}</span>
              <textarea rows={1} aria-label={`Line ${index + 1}`} value={narration} readOnly={doing !== null} onChange={(event) => write(id, event.target.value)} onBlur={() => void save().catch((error: Error) => setProblem(error.message))}
                className="min-h-10 w-full resize-none bg-transparent px-1 py-1.5 font-brand text-lg leading-snug text-ink outline-none [field-sizing:content]" />
            </li>
          ))}
        </ol>
        {problem ? <p role="alert" className="shrink-0 px-7 pt-2 font-sans text-sm text-danger-text">{problem}</p> : null}
        {script.takes ? (
          <div className="shrink-0 border-t border-line p-4">
            {chatOpen ? <p className="font-sans text-sm text-ink-soft">You have recorded these words. Take your recording in the conversation, and the team goes on.</p> : <TakeRecording filmId={film.id} takes={script.takes} onRecordAgain={onRecord} />}
          </div>
        ) : <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line p-4">
          {script.needs === "voice" ? (
            <span role="radiogroup" aria-label="Who says it" className="flex rounded-lg bg-sunken p-1">
              {[false, true].map((own) => <button key={String(own)} type="button" role="radio" aria-checked={mine === own} disabled={doing !== null} onClick={() => setMine(own)} className={cn("h-8 rounded-md px-3 font-sans text-sm", mine === own ? "bg-paper-2 font-semibold text-ink shadow-frame" : "text-ink-soft hover:text-ink")}>{own ? "I say it myself" : voiceOf(film).startsWith("vcd-") ? "My cloned voice" : "Computer voice"}</button>)}
            </span>
          ) : script.needs === "recording" ? <span className="font-sans text-sm text-ink-soft">Your own voice speaks this film.</span> : null}
          <Button size="md" tone="primary" className="ml-auto max-sm:flex-1" disabled={doing !== null || !text.trim()} onClick={() => void goOn()}>
            {doing ? <Spinner /> : null}<span role="status">{doing ?? (records ? "Yes, record it" : "Yes, go on")}</span>
          </Button>
        </div>}
      </section>
    </div>
  );
}
