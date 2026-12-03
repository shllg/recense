import { FRAME_LIMITS } from "@recense/contract/rules";
import { cleanDocTitle } from "../../../../../../packages/core/src/clean-doc-title.ts";
import { HTML_NESTING_LIMIT, HTML_PART_TAGS } from "../../../../../../packages/core/src/html-rules.ts";
import { descriptionSpans } from "./description.ts";
import {
  body,
  children,
  documentElement,
  htmlElement,
  localName,
  namespace,
  nodeType,
  omitted,
  read,
  textData,
} from "./dom.ts";

const partTags = new Set(HTML_PART_TAGS);
export function* nodes(root: Node, limit = Infinity) {
  const pending: Iterator<Node>[] = [[root][Symbol.iterator]()];
  while (pending.length) {
    const next = (pending[pending.length - 1] as Iterator<Node>).next();
    if (next.done) {
      pending.pop();
      continue;
    }
    if (limit-- <= 0) return;
    const node = next.value;
    if (nodeType(node) === 1 && omitted.has(localName(node))) continue;
    yield node;
    if (nodeType(node) === 1) pending.push(children(node)[Symbol.iterator]());
  }
}
export function label(root: Node, maximum: number = FRAME_LIMITS.headingTextChars, rawBudget = maximum * 4) {
  let left = rawBudget;
  const parts = [];
  for (const node of nodes(root, rawBudget * 8)) {
    if (nodeType(node) !== 3) continue;
    const part = textData(node).slice(0, left);
    parts.push(part);
    left -= part.length;
    if (!left) break;
  }
  return cleanLabel(parts.join(""), maximum, rawBudget);
}
export function cleanLabel(text: string, maximum: number = FRAME_LIMITS.headingTextChars, rawBudget = maximum * 4) {
  return cleanDocTitle(text.slice(0, rawBudget), maximum);
}
function withinNestingLimit() {
  if (!documentElement()) return false;
  const depth: { node: Node; level: number }[] = [{ node: documentElement(), level: 1 }];
  const voids = new Set([
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr",
  ]);
  while (depth.length) {
    const { node, level } = depth.pop() as (typeof depth)[number];
    if (nodeType(node) !== 1 || descriptionSpans.has(node)) continue;
    if (
      level > HTML_NESTING_LIMIT &&
      !(namespace(node) === "http://www.w3.org/1999/xhtml" && voids.has(localName(node)))
    )
      return false;
    const content =
      localName(node) === "template" && namespace(node) === "http://www.w3.org/1999/xhtml"
        ? read(window.HTMLTemplateElement.prototype, "content", node as HTMLTemplateElement)
        : node;
    for (const child of children(content)) depth.push({ node: child, level: level + 1 });
  }
  return true;
}
function collectHeadings() {
  if (!body() || !withinNestingLimit()) return [];
  const found = [];
  for (const node of nodes(body())) {
    if (
      nodeType(node) !== 1 ||
      namespace(node) !== "http://www.w3.org/1999/xhtml" ||
      (localName(node) !== "h2" && localName(node) !== "h3")
    )
      continue;
    found.push({ element: node, label: label(node) });
    if (found.length === FRAME_LIMITS.headingsPerDoc) break;
  }
  return found;
}
// Kept in parity with htmlPartTexts by the bridge tests.
function collectParts() {
  if (!body() || !withinNestingLimit()) return [];
  const found: { element: Node; nonempty: boolean }[] = [];
  const pending: { nodes: Iterator<Node>; part?: (typeof found)[number] }[] = [
    { nodes: children(body())[Symbol.iterator](), part: undefined },
  ];
  while (pending.length) {
    const entry = pending[pending.length - 1] as (typeof pending)[number];
    const next = entry.nodes.next();
    if (next.done) {
      pending.pop();
      continue;
    }
    const node = next.value;
    if (nodeType(node) === 3) {
      // Mirror normalizeText's collapse plus trim: trim also strips U+FEFF; its other chars are White_Space.
      if (entry.part && /[^\p{White_Space}\uFEFF]/u.test(textData(node))) entry.part.nonempty = true;
    } else if (nodeType(node) === 1 && !omitted.has(localName(node))) {
      let part = entry.part;
      if (namespace(node) === "http://www.w3.org/1999/xhtml" && partTags.has(localName(node))) {
        part = { element: node, nonempty: false };
        found.push(part);
      }
      pending.push({ nodes: children(node)[Symbol.iterator](), part });
    }
  }
  return found
    .filter((part) => part.nonempty)
    .slice(0, FRAME_LIMITS.htmlPartsPerDoc)
    .map((part) => part.element);
}

export let headings: ReturnType<typeof collectHeadings> = [];
export let parts: Node[] = [];
export function collectStructure() {
  headings = collectHeadings();
  parts = collectParts();
}

const skipText = new Set([
  ...omitted,
  "a",
  "code",
  "pre",
  "kbd",
  "samp",
  "textarea",
  "title",
  "button",
  "select",
  "option",
]);
const skipGlossaryText = new Set([...skipText, "h1", "h2", "h3", "h4", "h5", "h6"]);
export const TEXT_VISITS_MAX = 100000;

// Collect before replacing: childNodes is live, so mutations must not revisit new text nodes.
export function collectTextNodes(glossaryList?: Node) {
  const skipped = glossaryList ? skipGlossaryText : skipText;
  const textNodes: Node[] = [];
  const pending: Iterator<Node>[] = body() ? [[body()][Symbol.iterator]()] : [];
  let visits = TEXT_VISITS_MAX;
  while (pending.length && visits) {
    const next = (pending[pending.length - 1] as Iterator<Node>).next();
    if (next.done) {
      pending.pop();
      continue;
    }
    visits--;
    const node = next.value;
    if (nodeType(node) === 3) textNodes.push(node);
    else if (htmlElement(node) && !skipped.has(localName(node)) && node !== glossaryList)
      pending.push(children(node)[Symbol.iterator]());
  }
  return textNodes;
}
