/**
 * File Description: The refusal of the film chat: a request that cannot be carried out, said in one sentence the owner reads.
 * Inputs and outputs: an HTTP status and a sentence -> an error that carries both.
 * Used by: backend/studioChat/chat.ts, backend/studioChat/comments.ts, backend/studioChat/routes.ts.
 */

/** A refusal the owner should read, with the HTTP status that fits. */
export class ChatRefusal extends Error {
  readonly status: number;

  // Keeps the status beside the sentence.
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
