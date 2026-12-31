/**
 * File Description: Where the owner writes to the agent: a field that grows with the text, the comments that wait to go out, the moment of the film that goes along when there are none, and reference pictures by button, paste or drop. The text is kept per film until the Studio has taken it, so an error or a reload never loses it.
 * Inputs and outputs: the film's moment, selection and comments, typed text and added pictures -> one message.
 * Used by: editor/src/components/chat/FilmChat.tsx.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, ImagePlus, X } from "lucide-react";
import { MAX_CHAT_PICTURES, MAX_CHAT_TEXT, MAX_COMMENTS_SENT, type ChatMoment } from "../../../../backend/studioChat/types";
import type { DraftMessage } from "../../state/useFilmChat";
import type { FilmComments } from "../../state/useFilmComments";
import { CommentTray } from "../comments/CommentTray";
import { Button, Spinner, cn } from "../ui";
import { filmPicture, referencePicture } from "./pictures";
import { Problem } from "./Problem";

/** The tallest the field grows before it scrolls (px). */
const FIELD_MAX_PX = 260;

/** The film as the composer needs it. */
export interface FilmInView {
  id: string;
  /** Where the playhead is, in words: "0:03, scene 1". */
  label: string;
  moment: ChatMoment;
  /** The element that holds the film picture; null when no picture is on screen. */
  picture: () => HTMLElement | null;
  /** Called when the owner starts to write, so the film waits at the moment they write about. */
  onWrite: () => void;
  /** Words to put into the field for the owner to read and send. */
  readyWords: string | null;
  onReadyWordsTaken: () => void;
}

interface ComposerProps {
  film: FilmInView;
  agentName: string;
  disabled: boolean;
  /** True while a message is being worked on; comments wait until then. */
  busy: boolean;
  comments: FilmComments;
  /** What the field says for the team, which gets the words alone, without a moment or pictures; null when one agent gets them. */
  forTeam: string | null;
  /** Who works on the message, and the way to change it. */
  picker: React.ReactNode;
  onSend: (draft: DraftMessage) => Promise<string | null>;
}

const draftKey = (filmId: string) => `aideos_chat_draft_${filmId}`;

/** Reads the text the owner had not sent yet. */
function storedDraft(filmId: string): string {
  try {
    return localStorage.getItem(draftKey(filmId)) ?? "";
  } catch {
    return "";
  }
}

// One thing that goes along with the message, with a button that leaves it out.
function Chip({ children, onRemove, removeLabel }: { children: React.ReactNode; onRemove: () => void; removeLabel: string }) {
  return (
    <span className="inline-flex h-6 max-w-full items-center gap-1 rounded-lg bg-sunken pl-2 font-sans text-xs text-ink-soft">
      <span className="truncate">{children}</span>
      <button type="button" onClick={onRemove} aria-label={removeLabel} title={removeLabel} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg hover:text-ink">
        <X className="h-3 w-3" aria-hidden />
      </button>
    </span>
  );
}

/** The message field with everything that goes along. */
export function Composer({ film, agentName, disabled, busy, comments, forTeam, picker, onSend }: ComposerProps) {
  const [text, setText] = useState(() => storedDraft(film.id));
  const [references, setReferences] = useState<string[]>([]);
  const [withMoment, setWithMoment] = useState(true);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);

  /** Changes the text and keeps it for a reload. */
  const write = useCallback((next: string) => {
    setText(next);
    try {
      if (next) localStorage.setItem(draftKey(film.id), next);
      else localStorage.removeItem(draftKey(film.id));
    } catch {
      // Without storage the text still lives in the page.
    }
  }, [film.id]);

  // Ready words go after what the owner had already written.
  const { id: filmId, readyWords, onReadyWordsTaken } = film;
  useEffect(() => {
    if (!readyWords) return;
    const held = storedDraft(filmId);
    if (!held.endsWith(readyWords)) write(held ? `${held}\n${readyWords}` : readyWords);
    field.current?.focus();
    onReadyWordsTaken();
  }, [filmId, readyWords, onReadyWordsTaken, write]);

  // The field grows with the text.
  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(FIELD_MAX_PX, node.scrollHeight)}px`;
  }, [text]);

  /** Adds pictures the owner chose, pasted or dropped. */
  const addPictures = async (list: Iterable<File>) => {
    setProblem(null);
    try {
      const added = await Promise.all([...list].filter((file) => file.type.startsWith("image/")).map(referencePicture));
      setReferences((held) => [...held, ...added].slice(0, MAX_CHAT_PICTURES - 1));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };

  // Waiting comments go out with whatever is written, and say themselves which moments they are about.
  const going = comments.waiting.slice(0, MAX_COMMENTS_SENT);
  const ready = going.length > 0 ? !busy : text.trim() !== "";
  /** Sends the message; the text goes away only once the Studio has it. */
  const send = async () => {
    const words = text.trim();
    if (!ready || sending || disabled) return;
    setSending(true);
    setProblem(null);
    const picture = withMoment && !forTeam && going.length === 0 ? filmPicture(film.picture()) : null;
    const refused = going.length > 0
      ? await comments.send(going.map(({ id }) => id), { text: words, references })
      : await onSend({
        text: words,
        ...(withMoment && !forTeam ? { moment: film.moment } : {}),
        pictures: [...(picture ? [{ kind: "moment" as const, dataUrl: picture }] : []), ...references.map((dataUrl) => ({ kind: "reference" as const, dataUrl }))],
      });
    setSending(false);
    if (refused) return setProblem(refused);
    write("");
    setReferences([]);
    setWithMoment(true);
  };

  // The scene the film stands in is named already; choosing it on the timeline does not name it twice.
  const selected = (film.moment.selected ?? []).filter((one) => !film.label.endsWith(`, ${one}`));
  return (
    <form
      className="flex shrink-0 flex-col gap-2 border-t border-line p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      onDragOver={(event) => {
        if (![...event.dataTransfer.items].some((item) => item.kind === "file")) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDropping(false);
        void addPictures(event.dataTransfer.files);
      }}
    >
      {problem ? <Problem className="text-sm">{problem}</Problem> : null}
      <div data-testid="comment-list" className={cn("flex flex-col gap-2 rounded-lg border bg-paper-2 p-2 focus-within:border-select", dropping ? "border-select bg-select-tint" : "border-line")}>
        <CommentTray key={film.id} comments={comments} />
        <textarea
          ref={field}
          data-testid="chat-field"
          aria-label={forTeam ? "Write to your team" : `Write to ${agentName}`}
          rows={going.length > 0 ? 1 : 2}
          maxLength={MAX_CHAT_TEXT}
          readOnly={sending}
          value={text}
          placeholder={forTeam ?? (going.length > 0 ? "Add something, or just send" : comments.all.length > 0 ? `Tell ${agentName} what to change...` : "Say what to change, or click the film")}
          onChange={(event) => {
            if (!text) film.onWrite();
            write(event.target.value);
          }}
          onKeyDown={(event) => {
            // Enter sends, Shift+Enter starts a new line; a composing input method uses Enter itself.
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
          onPaste={(event) => {
            if (event.clipboardData.files.length === 0) return;
            event.preventDefault();
            void addPictures(event.clipboardData.files);
          }}
          className="w-full resize-none bg-transparent px-1 pt-1 font-sans text-sm text-ink outline-hidden placeholder:text-ink-mute"
        />
        {references.length > 0 ? (
          <ul className="flex flex-wrap gap-2 px-1">
            {references.map((picture, index) => (
              <li key={`${index}-${picture.length}`} className="relative">
                <img src={picture} alt={`Picture ${index + 1}`} className="h-14 w-14 rounded-lg border border-line object-cover" />
                <button type="button" aria-label={`Leave out picture ${index + 1}`} onClick={() => { setProblem(null); setReferences((held) => held.filter((_, at) => at !== index)); }} className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-paper-2 text-ink">
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {going.length > 0 || forTeam ? null : (
          <div className="flex min-w-0 flex-wrap gap-1">
            {withMoment ? (
              <Chip onRemove={() => setWithMoment(false)} removeLabel="Leave out this moment">
                {film.label}{selected.length === 1 ? `, ${selected[0]}` : selected.length > 1 ? `, ${selected.length} selected` : ""}
              </Chip>
            ) : (
              <button type="button" onClick={() => setWithMoment(true)} className="h-6 rounded-lg px-2 font-sans text-xs text-ink-soft hover:bg-sunken">Add this moment</button>
            )}
          </div>
        )}
        {going.length > 0 && busy ? <p role="status" className="px-1 font-sans text-xs text-ink-soft">{agentName} is still working. You can send this when it is done.</p> : null}
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">{picker}</div>
          {forTeam ? null : (
            <Button tone="ghost" size="sm" iconOnly onClick={() => files.current?.click()} title="Add a picture" aria-label="Add a picture">
              <ImagePlus className="h-4 w-4" aria-hidden />
            </Button>
          )}
          <input ref={files} type="file" accept="image/*" multiple hidden onChange={(event) => { void addPictures([...(event.target.files ?? [])]); event.target.value = ""; }} />
          <Button type="submit" tone="primary" size="md" iconOnly={going.length === 0} className={going.length > 0 ? "px-3" : undefined} disabled={disabled || sending || !ready}
            title={going.length === 0 ? "Send (Enter)" : busy ? `Waits until ${agentName} is done` : "Send your comments (Cmd+Enter)"} aria-label={going.length === 0 ? "Send" : undefined}>
            {going.length > 0 ? <span>Send {going.length} to {agentName}</span> : null}
            {sending ? <Spinner /> : <ArrowUp className="h-4 w-4" aria-hidden />}
          </Button>
        </div>
      </div>
    </form>
  );
}
