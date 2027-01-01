/**
 * File Description: One row per site alongside the existing export controls.
 * Inputs and outputs: Film and shape -> editable drafts and reminders for that film.
 * Used by: TestSwimOverlay.
 */
import { useEffect, useState } from "react";
import { CalendarDays } from "lucide-react";
import { Badge, Button, Note, Panel } from "../ui";
import { PostEditor } from "./PostEditor";
import { editable, platforms, request, shapes, shortOnly, sites, stateNames, when, type Draft, type FilmPosts, type Post } from "./posts";

interface PanelProps {
  film: string;
  format: Draft["format"];
  onCalendar: () => void;
}

export function PostPanel({ film, format, onCalendar }: PanelProps) {
  const [data, setData] = useState<FilmPosts>();
  const [error, setError] = useState("");
  const [selection, setSelection] = useState<{ initial: Draft; post?: Post }>();
  useEffect(() => {
    if (selection) return;
    let live = true;
    void request<FilmPosts>("/" + film).then(result => {
      if (live) { setData(result); setError(""); }
    }).catch(err => { if (live) setError(err.message); });
    return () => { live = false; };
  }, [film, selection]);

  const saved = (post: Post) => setData(old => old && { ...old, posts: [...old.posts.filter(p => p.id !== post.id), post] });

  return (
    <Panel role="region" aria-label="Post it" className="relative w-full max-w-xl flex-[1.3_1_370px] rounded-2xl text-left">
      <div className="p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-brand text-[26px] leading-tight">Post it</h2>
          <Button tone="ghost" onClick={onCalendar}><CalendarDays size={15} />See calendar</Button>
        </div>
        <p className="mt-1 text-xs text-ink-soft">Get the video, cover and words ready. Only you can post them.</p>
      </div>
      {error && <Note tone="warn" className="m-3">{error}</Note>}
      {!data && !error && <p role="status" className="px-4 pb-4">Loading posts...</p>}
      {data && platforms.map(platform => {
        const name = sites[platform].name;
        const drafts = data.posts.filter(p => p.platform === platform && editable(p));
        const shape = shortOnly(platform) ? "reel" : format;
        const create = () => setSelection({ initial: { ...data.defaults, platform, format: shape, at: null } });
        return (
          <div key={platform} className="border-t border-line px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-sm">{name}</strong>
              {!drafts.length && <Badge tone="quiet">{shapes[shape]}</Badge>}
              <Button className="ml-auto" tone={drafts.length ? "ghost" : "primary"} onClick={create} aria-label={drafts.length ? `New post for ${name}` : `Prepare for ${name}`}>
                {drafts.length ? "New post" : "Prepare to post"}
              </Button>
            </div>
            {drafts.map(post => (
              <button key={post.id} type="button" className="mt-1 flex w-full flex-wrap items-center gap-2 rounded-lg bg-sunken p-2 text-left text-xs hover:bg-select-tint"
                onClick={() => setSelection({ initial: post, post })}>
                <span className="min-w-20 flex-1 truncate font-semibold">{post.title}</span>
                <span>{shapes[post.format]}</span>
                <span className={post.state === "missed" ? "text-warn" : "text-ink-soft"}>{stateNames[post.state]} {when(post)}</span>
                <span className="font-semibold text-select-text">Open</span>
              </button>
            ))}
            {data.posts.filter(p => p.platform === platform && !editable(p)).map(post => (
              <p key={post.id} className="mt-1 break-words text-xs text-ink-soft">{post.title} · {stateNames[post.state]} {when(post)}</p>
            ))}
          </div>
        );
      })}
      {selection && <PostEditor {...selection} film={film} onSaved={saved} close={() => setSelection(undefined)} />}
    </Panel>
  );
}
