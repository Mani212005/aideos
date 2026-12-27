/**
 * File Description: Pure, dependency-free SVG document parser for the Aideos scene engine.
 * Turns an SVG source string into a typed, serializable element tree so that the renderer can
 * address individual elements by id, apply per-frame animated state to them, and keep element
 * identity stable between frames. Has zero Node runtime imports so it runs in Remotion's browser
 * bundle and in Node tests alike.
 * Inputs and outputs: raw SVG XML string -> parsed SvgDocument element tree.
 * Used by: src/dl/scene/SceneView.tsx, backend/sceneKit/svg.ts, backend/scene/loadSceneAssets.ts, the SVG device emitters in backend/renderIr.
 */

/** A single parsed SVG element: tag name, attributes, text content and children. */
export interface SvgNode {
  tag: string;
  attrs: Record<string, string>;
  children: SvgNode[];
  /** Literal text content, present only for text-bearing tags such as <text> and <tspan>. */
  text?: string;
}

/** A parsed SVG document: the root <svg> attributes plus its child element tree. */
export interface SvgDocument {
  viewBox: string | null;
  preserveAspectRatio: string | null;
  children: SvgNode[];
}

/** The error raised when an SVG source string cannot be parsed into a well-formed element tree. */
function parseError(message: string): Error {
  return new Error(`SVG_PARSE_ERROR: ${message}`);
}

/** Tags whose literal character content is meaningful and must survive the round trip. */
const TEXT_TAGS = new Set(["text", "tspan", "textPath", "title", "desc", "style"]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** Decodes the XML entity references that can legally appear in SVG attribute values and text. */
function decodeEntities(raw: string): string {
  return raw.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    const named = NAMED_ENTITIES[body];
    return named === undefined ? match : named;
  });
}

/** Escapes a string so it is safe to emit as XML character data. */
export function escapeXmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Escapes a value for a double-quoted XML attribute. */
export function escapeXmlAttr(value: string): string {
  return escapeXmlText(value).replace(/"/g, "&quot;");
}

/** Parses the attribute section of a start tag into a plain attribute record. */
function parseAttributes(source: string, tagName: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_:][-.\w:]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;

  while ((match = attrRegex.exec(source)) !== null) {
    const name = match[1];
    const value = match[2] !== undefined ? match[2] : (match[3] ?? "");
    attrs[name] = decodeEntities(value);
  }

  // A bare attribute with no value (valid in HTML, never in SVG/XML) is a parse failure rather
  // than something to silently drop, because dropping it would change how the asset renders.
  const withoutPairs = source.replace(attrRegex, " ");
  const stray = withoutPairs.match(/[^\s/]+/);
  if (stray) {
    throw parseError(
      `Malformed attribute "${stray[0]}" on <${tagName}>: every SVG attribute must be written as name="value".`,
    );
  }

  return attrs;
}

/** Parses an SVG source string into a typed document tree, throwing on malformed markup. */
export function parseSvgDocument(source: string): SvgDocument {
  if (typeof source !== "string" || source.trim().length === 0) {
    throw parseError("Source is empty.");
  }

  // Strip comments, XML declarations, doctypes and CDATA wrappers before tokenising.
  const cleaned = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, body: string) => body);

  const rootStart = cleaned.search(/<svg[\s>]/i);
  if (rootStart === -1) {
    throw parseError("No root <svg> element found.");
  }

  const tagRegex = /<\s*(\/)?\s*([A-Za-z_:][-.\w:]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/)?>/g;
  tagRegex.lastIndex = rootStart;

  const stack: SvgNode[] = [];
  let root: SvgNode | null = null;
  let match: RegExpExecArray | null;
  let lastIndex = rootStart;

  while ((match = tagRegex.exec(cleaned)) !== null) {
    const isClosing = Boolean(match[1]);
    const tagName = match[2];
    const attrSource = match[3] ?? "";
    const selfClosing = Boolean(match[4]);

    // Capture character data that sits between the previous tag and this one.
    const between = cleaned.slice(lastIndex, match.index);
    lastIndex = tagRegex.lastIndex;
    const parent = stack[stack.length - 1];
    if (parent && TEXT_TAGS.has(parent.tag)) {
      const textChunk = decodeEntities(between);
      if (textChunk.trim().length > 0) {
        parent.text = (parent.text ?? "") + textChunk;
      }
    }

    if (isClosing) {
      const open = stack.pop();
      if (!open) {
        throw parseError(`Unexpected closing tag </${tagName}> with no matching open tag.`);
      }
      if (open.tag !== tagName) {
        throw parseError(
          `Mismatched closing tag: <${open.tag}> is closed by </${tagName}>.`,
        );
      }
      if (stack.length === 0) break;
      continue;
    }

    const node: SvgNode = {
      tag: tagName,
      attrs: parseAttributes(attrSource, tagName),
      children: [],
    };

    if (stack.length === 0) {
      if (tagName !== "svg") {
        throw parseError(`Root element must be <svg>, found <${tagName}>.`);
      }
      root = node;
    } else {
      stack[stack.length - 1].children.push(node);
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (!root) {
    throw parseError("No root <svg> element found.");
  }
  if (stack.length > 0) {
    throw parseError(
      `Unclosed element(s): ${stack.map((n) => `<${n.tag}>`).join(", ")}.`,
    );
  }

  return {
    viewBox: root.attrs.viewBox ?? null,
    preserveAspectRatio: root.attrs.preserveAspectRatio ?? null,
    children: root.children,
  };
}

/** Walks every node in a document tree in document order, calling visit on each. */
export function walkSvgNodes(doc: SvgDocument, visit: (node: SvgNode) => void): void {
  const recurse = (nodes: SvgNode[]) => {
    for (const node of nodes) {
      visit(node);
      recurse(node.children);
    }
  };
  recurse(doc.children);
}

/** Collects every id attribute declared anywhere in the document, in document order. */
export function collectSvgElementIds(doc: SvgDocument): string[] {
  const ids: string[] = [];
  walkSvgNodes(doc, (node) => {
    const id = node.attrs.id;
    if (id) ids.push(id);
  });
  return ids;
}

/** The typefaces a document names in `font-family`, first name of each list, as they are written. */
export function svgTypefaces(doc: SvgDocument): Set<string> {
  const names = new Set<string>();
  // The root's own attributes are left out: the renderer does not read text styling there.
  walkSvgNodes(doc, ({ attrs: { style, "font-family": attribute } }) => {
    const list = style?.match(/(?:^|;)\s*font-family\s*:\s*([^;]+)/i)?.[1] ?? attribute;
    const name = list?.split(",")[0].replace(/["']/g, "").trim();
    if (name) names.add(name);
  });
  return names;
}

/** Reads the four numbers of a viewBox attribute, or null when it is absent or malformed. */
export function parseViewBox(
  viewBox: string | null,
): { minX: number; minY: number; width: number; height: number } | null {
  if (!viewBox) return null;
  const parts = viewBox.trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  if (parts[2] <= 0 || parts[3] <= 0) return null;
  return { minX: parts[0], minY: parts[1], width: parts[2], height: parts[3] };
}
