/**
 * File Description: An error line of the chat: what went wrong, said aloud to screen readers, with its copy button.
 * Inputs and outputs: the sentence -> the line.
 * Used by: editor/src/components/chat/FilmChat.tsx, Composer.tsx, ApprovalCard.tsx.
 */

import type { ReactNode } from "react";
import { cn } from "../ui";
import { CopyButton } from "./CopyButton";

/** One error line, with what to do about it under it. Those buttons come before the copy button for the keyboard and screen readers. */
export function Problem({ children, className, actions }: { children: string; className?: string; actions?: ReactNode }) {
  return (
    <div className={cn("group/copy relative min-h-6", actions ? "flex flex-col gap-3 [&>p]:pr-7" : "pr-7", className)}>
      <p role="alert" className="break-words font-sans text-danger-text">{children}</p>
      {actions}
      <CopyButton text={children} label="Copy the error" always className="right-0 top-0" />
    </div>
  );
}
