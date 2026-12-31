/**
 * File Description: An error line of the chat: what went wrong, said aloud to screen readers, with its copy button.
 * Inputs and outputs: the sentence -> the line.
 * Used by: editor/src/components/chat/FilmChat.tsx, Composer.tsx, ApprovalCard.tsx.
 */

import { cn } from "../ui";
import { CopyButton } from "./CopyButton";

/** One error line. */
export function Problem({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn("group/copy relative min-h-6 pr-7", className)}>
      <p role="alert" className="break-words font-sans text-danger-text">{children}</p>
      <CopyButton text={children} label="Copy the error" always className="right-0 top-0" />
    </div>
  );
}
