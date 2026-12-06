/**
 * File Description: Lays out the blocks of one panel (a `frame` shot's stage card or an inset panel) as Film.tsx's CSS flex column does: a column centred in the panel (`justify-content: center`), `gap` 2.5 grid between the blocks, a block of natural height keeping it, and a growing block (`flex: 1` with `min-height: 0`: a LayerStack, a Plot, an AttentionArcs, a VectorSpace and a ScaleBar, which also has a `max-height`) sharing what the others leave, equally, up to its cap. Any number of blocks, in any order. A column whose natural blocks do not fit the panel is reported, since Chrome overflows it both ways and that is not drawn natively. Pure: no I/O.
 * Inputs and outputs: the panel's rect, the gap and each block's natural height or growth -> each block's top and height, and whether the column overflows.
 * Used by: backend/renderIr/emit.ts (textCards, the shot's block column).
 */

/** One block of the column: a natural height, or `grow` (with an optional cap) for a `flex: 1` block. */
export interface ColumnItem {
  /** The block's height when it does not grow. */
  height?: number;
  /** A `flex: 1` block: takes an equal share of the height the natural blocks and the gaps leave. */
  grow?: boolean;
  /** The most a growing block's height may be (`max-height`). */
  max?: number;
}

/** Where the column puts each block, and whether the natural blocks (with their gaps) are taller than the panel. */
export interface ColumnLayout {
  tops: number[];
  heights: number[];
  overflow: boolean;
}

/**
 * Resolves a flex column in a panel: growing blocks split the free height equally (a capped one stops at its cap and the rest
 * share what it leaves, as flexbox freezes a violated item), and the whole column is centred in the panel. A column with an
 * uncapped growing block fills the panel exactly, so it starts at the panel's top.
 */
export function layoutColumn(items: ColumnItem[], rect: { y: number; h: number }, gap: number): ColumnLayout {
  const heights = items.map((item) => (item.grow ? 0 : item.height ?? 0));
  const gaps = gap * Math.max(0, items.length - 1);
  const fixed = items.reduce((sum, item, i) => (item.grow ? sum : sum + heights[i]), 0);
  // Written as `fixed + gaps` in this order so a headline over one growing block gets exactly `panel - (headline + gap)`.
  const used = fixed + gaps;
  const free = rect.h - used;
  const growers = items.map((item, i) => (item.grow ? i : -1)).filter((i) => i >= 0);
  let remaining = free;
  let open = growers;
  while (open.length > 0) {
    const share = remaining / open.length;
    const capped = open.filter((i) => items[i].max !== undefined && share > (items[i].max as number));
    if (capped.length === 0) {
      for (const i of open) heights[i] = Math.max(0, share);
      break;
    }
    for (const i of capped) {
      heights[i] = items[i].max as number;
      remaining -= heights[i];
    }
    open = open.filter((i) => !capped.includes(i));
  }
  const total = heights.reduce((sum, h) => sum + h, 0) + gaps;
  let slack = rect.h - total;
  if (Math.abs(slack) < 1e-9) slack = 0;
  // A column that fills the panel starts at its top and offsets each block from it; a centred one starts at its centred top and
  // adds each block's height and gap in turn (the two orders round differently, and each matches how its layout was first written).
  let offset = 0;
  let chain = rect.y + slack / 2;
  const tops = items.map((_, i) => {
    const t = slack === 0 ? rect.y + offset : chain;
    offset += heights[i] + gap;
    chain = chain + heights[i] + gap;
    return t;
  });
  return { tops, heights, overflow: free < -1e-9 };
}
