/**
 * File Description: Compare public declarations across both sides of a PR, independent of file boundaries.
 * Inputs and outputs: Git diff and source blobs -> additions, changes and removals by name.
 * Used by: scripts/proof/pr.mjs before accepting a written claim.
 */
import ts from "typescript";

const printer = ts.createPrinter({ removeComments: true });
const text = node => node ? printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()).trim() : "";
const value = node => node && ts.isStringLiteralLike(node) ? node.text : text(node);

// Compare the control people see, not the callback or the component that holds it.
function control(node, add) {
  const tag = node.tagName.getText();
  const attrs = {};
  for (const prop of node.attributes.properties.filter(ts.isJsxAttribute)) {
    const init = prop.initializer;
    const expr = init && ts.isJsxExpression(init) ? init.expression : init;
    // Extracting a component can rename the values interpolated into an unchanged label.
    attrs[prop.name.getText()] = expr && ts.isTemplateExpression(expr)
      ? [expr.head.text, ...expr.templateSpans.map(span => span.literal.text)].join("{}")
      : value(expr);
  }
  const kind = tag.match(/(?:button|input|select|textarea|option|switch|slider|toggle|stepper|range)$/i)?.[0].toLowerCase();
  if (!kind && !Object.keys(attrs).some(key => /^on(Click|Change|Submit|PointerDown|Drop)$/.test(key))) return;
  const label = attrs["aria-label"] || attrs.ariaLabel || attrs.label;
  const id = attrs["data-testid"] || attrs.testId || attrs.id || attrs.name;
  // A forwarded input gets its identity at each use of the component.
  if (id && label && [attrs.id, attrs.testId, attrs["data-testid"]].includes(id)
    && /^(id|testId)$/.test(id) && /^(label|ariaLabel)$/.test(label)) return;
  const caption = ts.isJsxOpeningElement(node) ? node.parent.children.filter(ts.isJsxText).map(child => child.text.trim()).join(" ").trim() : "";
  const name = label || caption || id || attrs.placeholder || attrs.title || kind || tag;
  const options = ["role", "min", "max", "step", "defaultValue", "defaultChecked", "options", "placeholder"];
  add("control " + name, [kind || tag, id, caption, kind === "option" ? attrs.value : undefined, attrs.type || (kind === "input" ? "text" : ""), ...options.map(k => attrs[k])]);
}

function declarations(file, source, add) {
  if (file === "aideos.config.json") {
    for (const [key, setting] of Object.entries(JSON.parse(source))) add("setting " + key, setting);
    return;
  }
  if (file.startsWith("bin/")) {
    for (const match of source.matchAll(/^\s*([\w:-]+(?:\|[\w:-]+)*)\)/gm)) {
      for (const word of match[1].split("|")) add("command " + word);
    }
    return;
  }
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (tree.parseDiagnostics.length) throw Error("Video required: cannot identify definitions near " + file + ":" + (tree.getLineAndCharacterOfPosition(tree.parseDiagnostics[0].start).line + 1));
  const choices = new Set(Array.from(source.matchAll(/\.(?:enum|choices)\(\s*(\w+)/g), match => match[1]));
  function visit(node, scope = "") {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) control(node, add);
    if (ts.isVariableDeclaration(node) && node.initializer) {
      scope = node.name.getText();
      const init = node.initializer;
      if (ts.isArrayLiteralExpression(init) || (ts.isAsExpression(init) && ts.isArrayLiteralExpression(init.expression))) {
        const array = ts.isArrayLiteralExpression(init) ? init : init.expression;
        const exported = ts.isVariableStatement(node.parent.parent) && node.parent.parent.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
        if ((choices.has(scope) || exported) && array.elements.every(ts.isStringLiteralLike)) {
          for (const item of array.elements) add("choice " + scope + "." + item.text);
        }
      }
    }
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const field = node.name.getText();
      const init = node.initializer ?? node.name;
      const path = scope ? scope + "." + field : field;
      if (field === "id" && node.parent.properties.some(p => p.name?.getText() === "reach")) add("card " + value(init));
      const parent = node.parent.parent;
      const schemaField = ts.isCallExpression(parent) && /\.(?:object|strictObject|looseObject|extend|safeExtend)$/.test(parent.expression.getText());
      if (schemaField || field === "inputSchema" || /^(?:z\s*\.|\w+Schema\b)/.test(init.getText())) {
        const shape = ts.isObjectLiteralExpression(init) || /\b(?:strictObject|object)\s*\(/.test(init.getText());
        add("field " + path, shape ? "object" : text(init));
        scope = path;
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const [first, second] = node.arguments;
      if (["registerTool", "tool"].includes(method)) {
        scope = value(first);
        add("tool " + scope);
      }
      if (["command", "option", "requiredOption", "argument", "addOption"].includes(method)) {
        const owner = node.expression.expression.getText().match(/\.command\(\s*["']([^"']+)/)?.[1];
        add(method + " " + (owner ? owner + " " : "") + value(first), node.arguments.slice(1).map(text));
      }
      if (["choices", "default", "enum", "literal"].includes(method)) {
        const owner = node.expression.expression.getText().match(/(?:new Option|\.option)\(\s*["']([^"']+)/)?.[1] || scope;
        add(method + " " + owner, value(first));
      }
      if (method === "registerTool" && second && ts.isObjectLiteralExpression(second)) {
        const input = second.properties.find(prop => prop.name?.getText() === "inputSchema")?.initializer;
        if (input && ts.isObjectLiteralExpression(input)) {
          for (const prop of input.properties) add("input " + scope + "." + (prop.name?.getText() || text(prop)), text(prop));
        }
      }
    }
    ts.forEachChild(node, child => visit(child, scope));
  }
  visit(tree);
}

// Both sides contribute to the same multiset, so an extraction cancels even across many files.
export function publicChanges(git, range) {
  const counts = new Map();
  const entries = git("diff", "--raw", "--no-abbrev", "--no-renames", "-z", range).split("\0");
  for (let i = 0; i + 1 < entries.length; i += 2) {
    const file = entries[i + 1];
    if (!/^(?:bin\/|aideos\.config\.json$)|\.[cm]?[jt]sx?$/.test(file) || /\.(test|journey|live)\.[cm]?[jt]sx?$/.test(file)) continue;
    const [, , before, after] = entries[i].split(" ");
    for (const [blob, sign] of [[before, -1], [after, 1]]) {
      if (/^0+$/.test(blob)) continue;
      declarations(file, git("cat-file", "blob", blob), (name, detail) => {
        const key = JSON.stringify([name, detail]);
        counts.set(key, (counts.get(key) || 0) + sign);
      });
    }
  }
  const added = [], removed = [];
  for (const [key, count] of counts) if (count) (count > 0 ? added : removed).push(JSON.parse(key)[0]);
  return { added, removed };
}
