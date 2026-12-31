/**
 * File Description: The button that brings a hidden chat panel back. It stands on the left where the panel was, in a column of its own, so it covers nothing of the page.
 * Inputs and outputs: who answers, their state and its colour -> a press that opens the chat.
 * Used by: editor/src/App.tsx.
 */

import { MessageSquare } from "lucide-react";
import { Button, cn } from "../ui";

export function ChatOpener({ name, state, tone, onOpen }: { name: string; state: string; tone: string; onOpen: () => void }) {
  const label = `Talk to ${name}, ${state}`;
  return (
    <div data-testid="chat-opener" className="hidden w-12 shrink-0 flex-col items-center border-r border-line bg-paper-2 pt-2 md:flex">
      <Button tone="ghost" size="md" iconOnly className="relative" onClick={onOpen} title={label} aria-label={label}>
        <MessageSquare aria-hidden className="h-4 w-4" />
        <span aria-hidden className={cn("absolute right-1.5 top-1.5 h-2 w-2 rounded-full", tone)} />
      </Button>
    </div>
  );
}
