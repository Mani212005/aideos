/**
 * File Description: The small copy button of one item of the chat. It is quiet until the item is pointed at or the button has the focus, shows for a moment that it copied, and says so when the clipboard refuses.
 * Inputs and outputs: the plain text and a name for the button -> the text on the clipboard.
 * Used by: editor/src/components/chat/FilmChat.tsx, Composer.tsx, ApprovalCard.tsx, editor/src/components/team/TeamCard.tsx.
 */

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button, cn } from "../ui";

/** How long the button shows that it copied. */
const SHOWN_MS = 1600;

/** The button of one item. The item around it is `relative group/copy`; `className` places the button where it covers no words. */
export function CopyButton({ text, label, always = false, className }: { text: string; label: string; always?: boolean; className?: string }) {
  const [state, setState] = useState<"ready" | "copied" | "failed">("ready");
  useEffect(() => {
    if (state !== "copied") return;
    const timer = window.setTimeout(() => setState("ready"), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [state]);
  const copy = async () => {
    try {
      // A page without clipboard access has no `navigator.clipboard` at all, which lands here too.
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  };
  return (
    <>
      <Button
        tone="ghost"
        size="xs"
        iconOnly
        onClick={() => void copy()}
        title={state === "copied" ? "Copied" : label}
        aria-label={label}
        className={cn("absolute select-none", !always && state === "ready" && "opacity-40 group-hover/copy:opacity-100 focus-visible:opacity-100", className)}
      >
        {state === "copied" ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
      </Button>
      <span role="status" className="sr-only">{state === "copied" ? "Copied" : ""}</span>
      {state === "failed" ? <span role="alert" className="block font-sans text-xs text-danger-text">Could not copy. Select the text and copy it by hand.</span> : null}
    </>
  );
}
