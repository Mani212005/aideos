/**
 * File Description: Tool cards of the ways a film can end (src/dl/delivery.ts draws the end card).
 * Inputs and outputs: none (data) -> tool cards.
 * Used by: backend/toolbox/catalog.ts.
 */

import type { ToolCard } from "../toolbox/card";

export const ENDING_CARDS: readonly ToolCard[] = [
  {
    id: "ending/end-card", name: "End card",
    does: "A closing card with like, subscribe and the channel handle, and one spoken line.",
    goodFor: "channels that are growing", notFor: "films that should end on a feeling",
    use: 'cta "on" in the production controls, or a channel rule; its words are in aideos.config.json (endCard), its handle comes from the channel profile', reach: "film", direction: "canvas",
    limits: "One wording for every channel today.",
  },
  {
    id: "ending/spoken-ask", name: "Spoken ask",
    does: "The last sentence asks the viewer to do one thing about this subject.",
    goodFor: "lessons, opinions, anything to try", notFor: "horror, grief, poetry",
    use: "write it as the last narration line", reach: "film",
    limits: "With cta on, the export gate checks that it is spoken and names the subject. It reads English only.",
  },
  {
    id: "ending/last-image", name: "End on the picture",
    does: "Stops on the final image, with no card and no request.",
    goodFor: "horror, children's stories, poetry, a twist", notFor: "a film whose job is a click",
    use: "nothing to do: a new film ends this way unless its channel or its plan asks for more", reach: "film",
  },
];
