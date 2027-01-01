/**
 * File Description: The five places Studio prepares posts for and the local requests they share.
 * Inputs and outputs: A film, post and local date -> saved draft, reminder or prepared files.
 * Used by: PostPanel, PostEditor and PostCalendar.
 */
import type { Draft, Post } from "../../../../backend/posting/schema";
export type { Draft, Post, CalendarData } from "../../../../backend/posting/schema";

export const sites = {
  youtube: { name: "YouTube", url: "https://www.youtube.com/upload" },
  linkedin: { name: "LinkedIn", url: "https://www.linkedin.com/feed/" },
  instagram: { name: "Instagram", url: "https://www.instagram.com/" },
  tiktok: { name: "TikTok", url: "https://www.tiktok.com/upload" },
  x: { name: "X", url: "https://x.com/compose/post" },
};
export const platforms = Object.keys(sites) as Draft["platform"][];
export const shapes = { long: "Wide", reel: "Short" };
export const shortOnly = (site: Draft["platform"]) => site === "instagram" || site === "tiktok";
export const editable = (post: Post) => ["draft", "reminder", "missed"].includes(post.state);
export const stateNames = {
  draft: "Draft", reminder: "Reminder", missed: "Past due", posted: "Posted",
  scheduled: "Scheduled", uploading: "Sending", failed: "Needs attention",
};

export type FilmPosts = { posts: Post[]; defaults: Omit<Draft, "platform" | "format" | "at"> };

export async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch("/api/posting" + path, body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : {});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Couldn't load posts. Try again.");
  return data;
}

// Calendar dates and time inputs are always local, including around midnight and clock changes.
export function localTime(date: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function when(post: Post) {
  const time = post.postedAt ?? post.at;
  return time ? new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
}
