/**
 * File Description: Translate the Brand book fields into the facts a new film keeps.
 * Inputs and outputs: Saved brand to editable lines and back to a checked update.
 * Used by: BrandBook.tsx.
 */
import { brandFacts, type BrandFacts } from "../../../../src/dl/brand";
import { BRAND_COLOURS } from "../../../../src/dl/tokens";
import { DELIVERY_CONFIG } from "../../../../src/dl/delivery";
import { MONO, SANS } from "../../../../src/dl/tokens";

export interface SavedBrand {
  slug: string;
  displayName: string;
  revision: string;
  youtubeHandle?: string;
  brand: BrandFacts;
}

export const logoPath = (slug: string) => `/api/brands/${slug}/logo`;
export const platforms = ["YouTube", "Instagram", "TikTok", "LinkedIn", "X"];

export function bookDraft(saved?: SavedBrand) {
  const facts = saved?.brand ?? {};
  const card = facts.endCard;
  const youtube = facts.handles?.youtube ?? saved?.youtubeHandle ?? "";
  return {
    look: facts.look,
    name: saved?.displayName ?? "",
    colours: { ...BRAND_COLOURS, ...facts.colours },
    heading: facts.fonts?.[0] ?? SANS,
    body: facts.fonts?.[1] ?? MONO,
    label: card?.label === saved?.displayName.slice(0, 40) ? "" : card?.label ?? "",
    headline: card?.headline ?? DELIVERY_CONFIG.endCard.headline,
    spokenLine: card?.spokenLine ?? DELIVERY_CONFIG.endCard.spokenLine,
    handle: card?.handle ?? youtube,
    handles: { ...facts.handles, youtube } as Record<string, string>,
    voice: facts.voice ? `${facts.voice.provider}-${facts.voice.id}` : "",
    use: facts.words?.use.join("\n") ?? "",
    avoid: facts.words?.avoid.join("\n") ?? "",
    links: facts.links?.join("\n") ?? "",
    logo: facts.logo && saved ? logoPath(saved.slug) : "",
  };
}

export type Draft = ReturnType<typeof bookDraft>;
export const cardLabel = (draft: Draft) => draft.label.trim() || draft.name.trim().slice(0, 40) || DELIVERY_CONFIG.endCard.label;
const lines = (value: string) => value.split("\n").map(line => line.trim()).filter(Boolean);

export function bookUpdate(draft: Draft, saved?: SavedBrand) {
  const displayName = draft.name.trim();
  if (!displayName) throw new Error("Give your brand a name.");
  const voice = draft.voice.startsWith("kokoro-") ? { provider: "kokoro", id: draft.voice.slice(7) }
    : draft.voice ? saved?.brand.voice : undefined;
  const parsed = brandFacts.safeParse({
    look: draft.look,
    colours: draft.colours,
    fonts: [draft.heading, draft.body, ...(saved?.brand.fonts?.slice(2) ?? [])],
    endCard: {
      label: cardLabel(draft), headline: draft.headline.trim() || DELIVERY_CONFIG.endCard.headline,
      handle: draft.handle, spokenLine: draft.spokenLine,
    },
    handles: Object.fromEntries(Object.entries(draft.handles).filter(([, value]) => value.trim())),
    voice, words: { use: lines(draft.use), avoid: lines(draft.avoid) }, links: lines(draft.links),
  });
  if (!parsed.success) {
    const key = parsed.error.issues[0].path[0];
    if (key === "links") throw new Error("Add up to 30 links, one per line, starting with https:// or http://.");
    if (key === "words") throw new Error("Use up to 100 lines in each list, with up to 80 letters per line.");
    throw new Error("Check your colours and the text on the end card.");
  }
  const change = { displayName, brand: parsed.data };
  return saved ? { ...change, slug: saved.slug, revision: saved.revision, removeLogo: !draft.logo, clearVoice: !voice, clearLook: Boolean(saved.brand.look && !draft.look) } : change;
}
