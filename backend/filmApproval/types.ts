/**
 * File Description: What the Studio shows of a film's style and music that wait for the owner's approval. Browser-safe.
 * Inputs and outputs: none (types).
 * Used by: backend/filmApproval/view.ts, backend/filmApproval/routes.ts, editor/src/components/chat/ApprovalCard.tsx.
 */

import type { MusicChoice, StyleRecipeId } from "../../src/styleRecipes";

/** One piece of music to listen to: an item of the audio library, or a file the Studio serves. */
export interface ApprovalTrack {
  title: string;
  /** Where in the film it plays, when it has such a place. */
  part?: string;
  item?: string;
  src?: string;
}

/** What the owner can choose for one channel. */
export interface ApprovalChannel {
  id: string;
  name: string;
  styles: Array<{ id: StyleRecipeId | null; name: string; summary: string; music: Array<{ id: MusicChoice; name: string }> }>;
}

/** Choices as the owner sends them back. */
export interface ApprovalChoice {
  channel: string;
  style: StyleRecipeId | null;
  music: MusicChoice;
}

/** A film whose style and music wait for the owner. */
export interface WaitingApproval {
  film: string;
  title: string;
  /** False while the film was not started: it waits for this approval. */
  started: boolean;
  /** Names exactly these choices, so an approval never lands on others. */
  revision: string;
  choice: ApprovalChoice;
  channelName: string;
  style: { name: string; summary: string };
  /** `exact`: these pieces play in this film. Otherwise they are examples. */
  music: { name: string; tracks: ApprovalTrack[]; exact: boolean };
  channels: ApprovalChannel[];
}
