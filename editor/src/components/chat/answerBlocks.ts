/**
 * File Description: Reads the light marks agents write in their answers: bold, italic, code, headings and lists. Everything else, HTML and link addresses included, is plain text or left out, so an answer can never put markup into the page.
 * Inputs and outputs: the answer text, also a half written one -> blocks of marked words.
 * Used by: editor/src/components/chat/AnswerText.tsx.
 */

/** Some words with one look. */
export interface Words {
  text: string;
  look?: "bold" | "italic" | "code";
}

/** One block of an answer. A paragraph keeps its line breaks. */
export type AnswerBlock = { kind: "text" | "heading"; words: Words[] } | { kind: "list"; start: number | null; items: Words[][] };

const LIST_ITEM = /^\s*(?:[-*•]|(\d{1,3})[.)])\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*?)\s*#*$/;
const FENCE = /^\s*```/;
/** Marks only count around words: "2 * 3 * 4" and "snake_case_name" stay as they are. */
const MARKED = /`([^`\n]+)`|\*{2,3}(?=\S)([\s\S]*?\S)\*{2,3}|(?<![\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])|(?<!\w)_(?=[^\s_])([^_\n]*[^\s_])_(?!\w)|!?\[([^\]\n]*)\]\([^)\n]*\)/g;

/** The words of a stretch of text. A bold mark whose end has not arrived yet is left out. */
export function markedWords(text: string): Words[] {
  const words: Words[] = [];
  const plain = (part: string) => {
    const clean = part.replace(/\*\*(?=\S)/g, "");
    if (clean) words.push({ text: clean });
  };
  let from = 0;
  for (const match of text.matchAll(MARKED)) {
    plain(text.slice(from, match.index));
    const [whole, code, bold, star, underscore, link] = match;
    if (code !== undefined) words.push({ text: code, look: "code" });
    else if (bold !== undefined) words.push({ text: bold.replace(/[*`]/g, ""), look: "bold" });
    else if (link !== undefined) plain(link);
    else words.push({ text: star ?? underscore, look: "italic" });
    from = match.index + whole.length;
  }
  plain(text.slice(from));
  return words;
}

/** The blocks of an answer, in order. */
export function answerBlocks(answer: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let paragraph: string[] = [];
  let list: Extract<AnswerBlock, { kind: "list" }> | null = null;
  const endParagraph = () => {
    if (paragraph.length) blocks.push({ kind: "text", words: markedWords(paragraph.join("\n")) });
    paragraph = [];
  };
  for (const line of answer.split(/\r?\n/)) {
    if (FENCE.test(line)) continue;
    const item = LIST_ITEM.exec(line);
    if (item) {
      endParagraph();
      const numbered = item[1] !== undefined;
      if (!list || (list.start !== null) !== numbered) {
        list = { kind: "list", start: numbered ? Number(item[1]) : null, items: [] };
        blocks.push(list);
      }
      list.items.push(markedWords(item[2]));
      continue;
    }
    if (!line.trim()) {
      endParagraph();
      continue;
    }
    list = null;
    const heading = HEADING.exec(line);
    if (heading) {
      endParagraph();
      blocks.push({ kind: "heading", words: markedWords(heading[1]) });
    } else paragraph.push(line);
  }
  endParagraph();
  return blocks;
}
