/**
 * File Description: The refusal of the film chat: a request that cannot be carried out, said in one sentence the owner reads.
 * Inputs and outputs: an HTTP status and a sentence -> an error that carries both.
 * Used by: backend/studioChat/chat.ts, backend/studioChat/comments.ts, backend/studioChat/store.ts, backend/studioChat/routes.ts, backend/filmApproval/routes.ts.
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

/** The comments of a film are there but cannot be read, so nothing may be written over them. */
export class UnreadableComments extends ChatRefusal {
  // Names the file, so the owner can look at it or put an older copy back.
  constructor() {
    super(409, "The comments cannot be read: comments/comments.json in the film's folder is damaged or from a newer Studio. It stays as it is.");
  }
}
