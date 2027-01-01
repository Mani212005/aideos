/**
 * File Description: Edit one site's words and reminder, then collect the files to post by hand.
 * Inputs and outputs: A film and one new or saved draft -> one saved revision at a time.
 * Used by: PostPanel and PostCalendar.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Download, ExternalLink, X } from "lucide-react";
import { Button, Field, Input, Note, Select, Textarea } from "../ui";
import { localTime, platforms, request, shapes, shortOnly, sites, type Draft, type Post } from "./posts";

export function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={e => { e.preventDefault(); close(); }} onKeyDown={e => e.stopPropagation()}
      className="m-auto max-h-[90dvh] w-[min(480px,94vw)] overflow-y-auto rounded-2xl border border-line bg-paper-2 p-5 text-left text-sm text-ink shadow-float backdrop:bg-matte/60">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="break-words font-brand text-[24px] leading-tight">{title}</h2>
        <Button iconOnly tone="ghost" aria-label="Close post" onClick={close}><X size={16} /></Button>
      </div>
      {children}
    </dialog>
  );
}

function CopyText({ label, value }: { label: string; value: string }) {
  const [status, setStatus] = useState("");
  if (!value) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("Copied");
    } catch {
      setStatus("Select the text to copy it.");
    }
  };
  return (
    <div className="border-t border-line py-2">
      <div className="flex flex-wrap items-center justify-between">
        <strong>{label}</strong>
        <Button tone="ghost" onClick={() => void copy()} aria-label={`Copy ${label.toLowerCase()}`}>
          <Copy size={14} /><span role="status">{status || "Copy"}</span>
        </Button>
      </div>
      <p className="max-h-32 select-text overflow-auto whitespace-pre-wrap break-words text-ink-soft">{value}</p>
    </div>
  );
}

interface EditorProps {
  film: string;
  initial: Draft;
  post?: Post;
  planning?: boolean;
  onSaved: (post: Post) => void;
  close: () => void;
}

export function PostEditor({ film, initial, post, planning, onSaved, close }: EditorProps) {
  const [version, setVersion] = useState(() => ({ id: post?.id ?? crypto.randomUUID(), revision: post?.revision ?? 0 }));
  const [platform, setPlatform] = useState(initial.platform);
  const [format, setFormat] = useState(initial.format);
  const [time, setTime] = useState(initial.at ? localTime(new Date(initial.at)) : "");
  const [ready, setReady] = useState<Post | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const site = sites[platform];
  const path = "/" + film;
  const folder = `/api/posting/${film}/${version.id}/${version.revision}/`;
  const dismiss = () => { if (!busy) close(); };

  async function save(form: HTMLFormElement, prepare: boolean) {
    if (busy) return;
    const fields = new FormData(form);
    const text = (key: string) => String(fields.get(key) ?? "").trim();
    if (time && localTime(new Date(time)) !== time) return setError("Choose a time that exists on this day.");
    const draft: Draft = {
      platform, format, at: time ? new Date(time).toISOString() : null,
      title: text("title"), description: text("description"), coverSeconds: Number(text("cover")),
      tags: text("tags").split(",").map(tag => tag.trim()).filter(Boolean),
    };
    setError("");
    setBusy(true);
    let savedDraft = false;
    try {
      const saved = await request<Post>(path, { ...version, draft });
      const next = { id: saved.id, revision: saved.revision };
      setVersion(next);
      savedDraft = true;
      onSaved(saved);
      if (prepare) {
        await request(path + "/prepare", next);
        setReady(saved);
      } else close();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Couldn't save this post.";
      setError(savedDraft ? `${time ? "Reminder" : "Draft"} saved. ${message}` : message);
    } finally {
      setBusy(false);
    }
  }

  async function mark() {
    setBusy(true);
    try {
      onSaved(await request<Post>(path + "/mark", version));
      close();
    } catch {
      setError("Couldn't mark this post. Reopen it and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={planning ? `Plan a post for “${initial.title}”` : ready ? `Ready for ${site.name}` : `Prepare for ${site.name}`} close={dismiss}>
      {ready ? (
        <>
          <video controls muted playsInline poster={folder + "cover.png"} src={folder + "video.mp4"} className="max-h-48 w-full rounded-lg bg-matte" />
          <div className="my-2 flex flex-wrap gap-4 text-xs font-semibold text-select-text">
            {(["video.mp4", "cover.png", "post.txt"] as const).map((name, i) => (
              <a key={name} href={folder + name} download={name} className="inline-flex items-center gap-1 py-2 hover:underline">
                <Download size={14} />{["Video", "Cover", "Text"][i]}
              </a>
            ))}
          </div>
          <CopyText label="Title" value={ready.title} />
          <CopyText label="Description" value={ready.description} />
          <CopyText label="Tags" value={ready.tags.join(", ")} />
          <p className="my-3 text-xs text-ink-soft">Save the files and copy the words. You finish the post on {site.name}.</p>
          <div className="flex flex-wrap justify-between gap-2">
            <Button disabled={busy} onClick={() => void mark()}><Check size={14} />I posted this on {site.name}</Button>
            <a className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-ink" href={site.url} target="_blank" rel="noopener noreferrer">
              Open {site.name}<ExternalLink size={14} />
            </a>
          </div>
        </>
      ) : (
        <form onSubmit={event => {
          event.preventDefault();
          void save(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "prepare");
        }}>
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <div className="flex gap-3">
              {planning ? <Field label="Where" htmlFor="post-site" className="min-w-0 flex-1">
                <Select id="post-site" value={platform} onChange={e => {
                  const next = e.target.value as Draft["platform"];
                  setPlatform(next);
                  setFormat(shortOnly(next) ? "reel" : initial.format);
                }}>
                  {platforms.map(key => <option key={key} value={key}>{sites[key].name}</option>)}
                </Select>
              </Field> : null}
              <Field label="Video" htmlFor="post-format" className="min-w-0 flex-1">
                <Select id="post-format" value={format} onChange={e => setFormat(e.target.value as Draft["format"])} disabled={shortOnly(platform)}>
                  {!shortOnly(platform) && <option value="long">Wide</option>}
                  <option value="reel">Short</option>
                </Select>
              </Field>
            </div>
            <Field label="Remind me" htmlFor="post-at" hint="Studio keeps this on your calendar. You post it yourself.">
              <Input id="post-at" type="datetime-local" required={planning} value={time} onChange={e => setTime(e.target.value)} />
              {!planning && time && <Button tone="ghost" className="self-start" onClick={() => setTime("")}>Remove reminder</Button>}
            </Field>
            <details open={!planning} className="rounded-xl border border-line bg-paper p-3">
              <summary className="cursor-pointer text-sm font-semibold">Title, text and cover</summary>
              <div className="mt-3 space-y-2">
                <Field label="Title" htmlFor="post-title"><Input required id="post-title" name="title" maxLength={200} defaultValue={initial.title} /></Field>
                <Field label="Description" htmlFor="post-description"><Textarea id="post-description" name="description" rows={3} maxLength={10000} defaultValue={initial.description} /></Field>
                <Field label="Tags, separated by commas" htmlFor="post-tags"><Input id="post-tags" name="tags" defaultValue={initial.tags.join(", ")} /></Field>
                <Field label="Cover frame (seconds from the start)" htmlFor="post-cover"><Input id="post-cover" name="cover" type="number" min="0" step="any" required defaultValue={initial.coverSeconds} /></Field>
              </div>
            </details>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="submit" tone={planning ? "primary" : "default"}>{time ? "Save reminder" : "Save draft"}</Button>
              {!planning && <Button type="submit" value="prepare" tone="primary">{busy ? "Working..." : `Prepare ${shapes[format].toLowerCase()} video`}</Button>}
            </div>
          </fieldset>
        </form>
      )}
      {error && <Note role="alert" className="mt-3" tone="danger">{error}</Note>}
    </Sheet>
  );
}
