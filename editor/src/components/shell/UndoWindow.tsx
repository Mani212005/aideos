/**
 * File Description: The small window that every Undo opens first. It says in plain words what goes back and that this is final.
 * Inputs and outputs: the open question -> the owner's yes or no.
 * Used by: editor/src/App.tsx.
 */

import type { Undo } from "../../state/useUndo";
import { TeamFrame } from "../team/TeamFrame";
import { Button, Spinner } from "../ui";

/** Asks before an Undo, and says so when it could not be done. */
export function UndoWindow({ undo: { question, confirm, close } }: { undo: Undo }) {
  if (!question) return null;
  const { target, working, refusal } = question;
  const { name, scriptOnly } = target;
  const isVersionUndo = "versionUndo" in target;
  if (refusal) return (
    <TeamFrame small title="Nothing was undone" about={refusal} onClose={close} next={<Button data-first size="md" onClick={close}>Close</Button>} />
  );
  return (
    <TeamFrame
      small
      title={name === null ? "Undo the last change?" : `Undo "${name}"?`}
      about={
        isVersionUndo
          ? "The film goes back to how it was before.\nA copy of how it looks right now is kept in Saved versions."
          : `${name === null ? "It was made outside this page, so it has no name here.\n" : ""}The ${scriptOnly ? "script" : "film"} goes back to how it was before.\nThis can't be reverted.`
      }
      onClose={close}
      next={(
        <span className="flex gap-2">
          <Button data-first size="md" onClick={close} disabled={working}>Cancel</Button>
          <Button size="md" tone="primary" onClick={confirm} aria-disabled={working}>{working ? <Spinner /> : null}{working ? "Undoing" : "Undo"}</Button>
        </span>
      )}
    />
  );
}
