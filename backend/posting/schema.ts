/**
 * File Description: The parts of a post that can be edited and the record saved for it.
 * Inputs and outputs: Saved or incoming data -> checked post fields.
 * Used by: the post store, Studio routes and posting controls.
 */
import { z } from "zod";

export const draft = z.object({
  platform: z.enum(["youtube", "linkedin", "instagram", "tiktok", "x"]),
  format: z.enum(["long", "reel"]),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(10000),
  tags: z.array(z.string().trim().min(1).max(100)).max(50),
  coverSeconds: z.number().nonnegative().finite(),
  at: z.string().datetime({ offset: true }).nullable(),
}).strict();
export const post = draft.extend({
  id: z.string().uuid(),
  revision: z.number().int().positive(),
  state: z.enum(["draft", "scheduled", "reminder", "missed", "uploading", "posted", "failed"]),
  postedAt: z.string().datetime().optional(),
  videoId: z.string().regex(/^[\w-]{11}$/).optional(),
  error: z.string().optional(),
});
export type Post = z.infer<typeof post>;
export type Draft = z.infer<typeof draft>;
export type Version = Pick<Post, "id" | "revision">;
export interface CalendarData {
  entries: (Post & { film: string })[];
  unavailable: string[];
  films: { film: string; formats: Draft["format"][] }[];
}
