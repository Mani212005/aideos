/**
 * File Description: Keeps revisioned social posts beside each film and projects reminders at read time.
 * Inputs and outputs: Film id, owner edits and clock -> posts and calendar entries.
 * Used by: Studio posting routes and package preparation.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { writeJsonAtomic } from "../fsAtomic";
import { FILM_ID, packageDir, packageFilmFilePath, readFilm, withFilmLock } from "../pipeline/filmStore";
import { listVideoPackages, resolvePackageDir } from "../videoPackageLoader";

const draft = z.object({
  platform: z.enum(["youtube", "linkedin", "instagram", "tiktok", "x"]),
  format: z.enum(["long", "reel"]),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(10000),
  tags: z.array(z.string().trim().min(1).max(100)).max(50),
  coverSeconds: z.number().nonnegative().finite(),
  at: z.string().datetime({ offset: true }).nullable(),
}).strict();
const post = draft.extend({
  id: z.string().uuid(),
  revision: z.number().int().positive(),
  state: z.enum(["draft", "scheduled", "reminder", "missed", "uploading", "posted", "failed"]),
  postedAt: z.string().datetime().optional(),
  videoId: z.string().regex(/^[\w-]{11}$/).optional(),
  error: z.string().optional(),
});
export type Post = z.infer<typeof post>;
const fileSchema = z.object({
  schema: z.literal("aideos.posts/1"),
  posts: z.array(post).refine(items => new Set(items.map(item => item.id)).size === items.length, "Duplicate post id"),
});
const editable = { edit: "draft", plan: "reminder", mark: "posted", upload: "uploading" } as const;
const transitions = {
  draft: editable, reminder: { ...editable, overdue: "missed" }, missed: editable,
  uploading: { fail: "failed", publish: "posted", schedule: "scheduled" },
  failed: { upload: "uploading" }, scheduled: { publish: "posted" }, posted: {},
} as const;

/** A package's posts.json exists but is unreadable, invalid or not a regular file. */
export class CorruptPostsError extends Error {
  readonly film: string;
  readonly file: string;

  constructor(film: string, file: string, cause: unknown) {
    super(`posts.json for "${film}" is unreadable (${file}): ${cause instanceof Error ? cause.message : String(cause)}. Fix or restore the file.`);
    this.name = "CorruptPostsError";
    this.film = film;
    this.file = file;
  }
}

type Event = keyof typeof editable | "overdue" | "fail" | "publish" | "schedule";
function transition(state: Post["state"], event: Event): Post["state"] {
  const row: Partial<Record<Event, Post["state"]>> = transitions[state];
  const next = row[event];
  if (!next) throw new Error(`Cannot ${event} a ${state} post`);
  return next;
}

export function filmFolder(film: string): string {
  const dir = packageDir(film);
  const dirStat = fs.lstatSync(dir, { throwIfNoEntry: false });
  const filmStat = dirStat?.isDirectory() ? fs.lstatSync(packageFilmFilePath(dir), { throwIfNoEntry: false }) : undefined;
  if (resolvePackageDir(film) !== dir || !dirStat?.isDirectory() || !filmStat?.isFile())
    throw new Error("Film not found");
  return dir;
}

export function defaults(film: string) {
  const credits = path.join(filmFolder(film), "renders", "description-credits.txt");
  const source = readFilm(film);
  if (!source) throw new Error("Film not found");
  const script = source.shots.map(s => s.scriptText).filter(Boolean).join(" ");
  const attribution = fs.lstatSync(credits, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(credits, "utf8").trim() : "";
  const words = [source.title, script, attribution].join(" ").match(/[\p{L}\p{N}]{4,50}/gu) ?? [];
  return {
    title: source.title.slice(0, 100),
    description: [script.slice(0, 500), attribution].filter(Boolean).join("\n\n"),
    tags: [...new Set(words.map(word => word.toLowerCase()))].slice(0, 8),
    coverSeconds: 0,
  };
}

function readStoredPosts(film: string): Post[] {
  const file = path.join(filmFolder(film), "posts.json");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile()) throw new CorruptPostsError(film, file, "not a regular file");
  try {
    return fileSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))).posts;
  } catch (error) {
    throw new CorruptPostsError(film, file, error);
  }
}

function projectPost(item: Post, now: number): Post {
  return item.state === "reminder" && item.at && Date.parse(item.at) < now
    ? { ...item, state: transition(item.state, "overdue") } : item;
}

export function posts(film: string, now = Date.now()): Post[] {
  return readStoredPosts(film).map(item => projectPost(item, now));
}

export function calendar(now = Date.now()) {
  return listVideoPackages().flatMap(film => {
    if (!FILM_ID.test(film)) return [];
    if (!fs.lstatSync(path.join(packageDir(film), "posts.json"), { throwIfNoEntry: false })) return [];
    try {
      return posts(film, now).map(item => ({ film, ...item }));
    } catch (error) {
      if (!fs.existsSync(packageFilmFilePath(packageDir(film)))) return [];
      throw error;
    }
  }).sort((a, b) => Date.parse(a.postedAt ?? a.at ?? "9999") - Date.parse(b.postedAt ?? b.at ?? "9999"));
}

export type Version = Pick<Post, "id" | "revision">;
export function current(items: Post[], version: Version): Post {
  const item = items.find(p => p.id === version.id && p.revision === version.revision);
  if (!item) throw new Error("Post changed. Reload before continuing.");
  return item;
}

function changePost(film: string, version: Version | null, change: (previous?: Post) => Post): Post {
  const dir = filmFolder(film);
  return withFilmLock(dir, () => {
    const items = readStoredPosts(film);
    const previous = version ? current(items, version) : undefined;
    const next = post.parse(change(previous));
    if (previous) items.splice(items.indexOf(previous), 1);
    if (items.some(p => p.id === next.id)) throw new Error("Post already exists");
    writeJsonAtomic(path.join(dir, "posts.json"), { schema: "aideos.posts/1", posts: [...items, next] });
    return next;
  });
}

export function saveDraft(film: string, id: string, revision: number, input: z.infer<typeof draft>) {
  const data = draft.parse(input);
  if (["instagram", "tiktok"].includes(data.platform) && data.format !== "reel") throw new Error("Choose a Short");
  return changePost(film, revision ? { id, revision } : null, previous => ({
    ...data, id, revision: revision + 1, state: transition(previous?.state ?? "draft", data.at ? "plan" : "edit"),
  }));
}
