/**
 * File Description: Re-exports the single shared plain-error translator from src/dl/plainError.ts so chat, team cards, and the storyboard view always show the exact same plain sentences.
 * Inputs and outputs: raw error string and context -> PlainError fields and one-line plain summary.
 * Used by: editor/src/components/chat/PlainErrorBox.tsx, editor/src/components/team/TeamCard.tsx, editor/src/components/chat/FilmChat.tsx, backend/agentBridge/liveActivity.test.ts.
 */

export {
  explainError,
  plainErrorSummary,
  type PlainErrorContext,
} from "../../../../src/dl/plainError";
