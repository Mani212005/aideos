/**
 * File Description: Shows what an agent answered, with bold words, lists and line breaks instead of the signs that stand for them.
 * Inputs and outputs: the answer text -> its blocks; the words themselves are always plain text.
 * Used by: editor/src/components/chat/FilmChat.tsx.
 */

import { cn } from "../ui";
import { answerBlocks, type Words } from "./answerBlocks";

// Words with their looks.
function Marked({ words }: { words: Words[] }) {
  return words.map(({ text, look }, index) => {
    if (look === "bold") return <strong key={index} className="font-semibold">{text}</strong>;
    if (look === "italic") return <em key={index}>{text}</em>;
    if (look === "code") return <span key={index} className="font-mono text-xs">{text}</span>;
    return text;
  });
}

/** An answer of the agent. */
export function AnswerText({ answer, className }: { answer: string; className?: string }) {
  return (
    <div data-testid="chat-answer" className={cn("flex flex-col gap-2 break-words font-sans text-sm", className)}>
      {answerBlocks(answer).map((block, index) => {
        if (block.kind !== "list") return <p key={index} className={cn("whitespace-pre-wrap", block.kind === "heading" && "font-semibold")}><Marked words={block.words} /></p>;
        const items = block.items.map((words, at) => <li key={at}><Marked words={words} /></li>);
        return block.start === null
          ? <ul key={index} className="flex list-disc flex-col gap-1 pl-5">{items}</ul>
          : <ol key={index} start={block.start} className="flex list-decimal flex-col gap-1 pl-5">{items}</ol>;
      })}
    </div>
  );
}
