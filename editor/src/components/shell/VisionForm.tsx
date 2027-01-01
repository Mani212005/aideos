/**
 * File Description: The few questions the owner answers under the story before a film starts. The channel and the voice must be
 * picked for every film; every other answer left empty means "You decide". The questions come from src/vision.ts, the same
 * ones the command line and the agents ask.
 * Inputs and outputs: the answers so far and a change callback -> two pick lists and six short fields.
 * Used by: editor/src/components/shell/StartBox.tsx.
 */

import { useEffect, useState } from "react";
import {
  MAX_ANSWER_CHARS, NO_CHANNEL, VISION_QUESTIONS, VISION_QUESTION_IDS, VOICE_ANSWERS, YOU_DECIDE, visionAnswersSchema, type VisionAnswers, type VisionQuestionId,
} from "../../../../src/vision";
import { Field, Input, Note, Select } from "../ui";

/** The answers as typed. An empty or missing one is not answered yet. */
export type VisionDraft = Partial<Record<VisionQuestionId, string>>;

/** Turns the draft into full answers, or null while the channel or the voice is not picked. */
export function finishedVision(draft: VisionDraft): VisionAnswers | null {
  const answers = Object.fromEntries(VISION_QUESTION_IDS.map((id) => [id, draft[id]?.trim() || ("ownerOnly" in VISION_QUESTIONS[id] ? "" : YOU_DECIDE)]));
  return visionAnswersSchema.safeParse(answers).data ?? null;
}

interface Channel {
  slug: string;
  displayName: string;
}

export interface VisionFormProps {
  draft: VisionDraft;
  onChange: (draft: VisionDraft) => void;
  disabled: boolean;
}

/** The vision questions as a short form. */
export function VisionForm({ draft, onChange, disabled }: VisionFormProps) {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let request: AbortController;
    function refresh() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      fetch("/api/vision/channels", { signal: controller.signal })
        .then(async (res) => {
          const data = (await res.json()) as { channels?: Channel[]; error?: string };
          if (!data.channels) throw new Error(data.error);
          setChannels(data.channels);
          setError(null);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError("Your channels did not load. Reload the page to try again.");
        });
    }
    refresh();
    window.addEventListener("studio-brands-changed", refresh);
    return () => {
      request.abort();
      window.removeEventListener("studio-brands-changed", refresh);
    };
  }, []);

  const picks: Partial<Record<VisionQuestionId, Array<[string, string]>>> = {
    channel: [...channels.map(({ slug, displayName }): [string, string] => [slug, displayName]), [NO_CHANNEL, "No channel"]],
    voice: Object.entries(VOICE_ANSWERS),
  };

  return (
    <div className="grid gap-x-4 gap-y-3 border-t border-line pt-4 sm:grid-cols-2">
      {VISION_QUESTION_IDS.map((id) => {
        const { ask, hint } = VISION_QUESTIONS[id];
        const options = picks[id];
        const control = { id: `vision-${id}`, value: draft[id] ?? "", disabled };
        return (
          <Field key={id} label={ask} htmlFor={control.id}>
            {options ? (
              <Select {...control} required onChange={(e) => onChange({ ...draft, [id]: e.target.value })}>
                <option value="" disabled>Choose one</option>
                {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
            ) : (
              <Input {...control} onChange={(e) => onChange({ ...draft, [id]: e.target.value })} placeholder={`${YOU_DECIDE}, or: ${hint}`} maxLength={MAX_ANSWER_CHARS} />
            )}
          </Field>
        );
      })}
      {error ? <Note tone="danger" role="alert" className="sm:col-span-2">{error}</Note> : null}
    </div>
  );
}
