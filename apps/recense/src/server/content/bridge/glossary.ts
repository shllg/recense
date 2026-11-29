import { FRAME_LIMITS } from "@recense/contract/rules";
import { longMarkRun } from "../../../../../../packages/core/src/render/doc-terms.ts";
import { limitDefinition } from "../../../../../../packages/core/src/render/glossary-definition.ts";
import {
  docGlossaryForm,
  glossaryEntry,
  isGlossaryHeading,
} from "../../../../../../packages/core/src/render/glossary-rules.ts";
import { phrasing } from "../../../../../../packages/core/src/render/phrasing.ts";
import {
  body,
  children,
  createElement,
  createText,
  dom,
  elementCall,
  htmlElement,
  localName,
  nodeType,
  nodeValue,
  omitted,
  styleCall,
  styleOf,
  textData,
} from "./dom.ts";
import { collectTextNodes, label, nodes, TEXT_VISITS_MAX } from "./headings.ts";
import { frameTermMatcher, scanTerms } from "./scan.ts";

// The glossary of an HTML doc: the first dl after a heading named Glossary. It is read, marked and drawn
// inside the frame; nothing about it crosses to the parent.

type Entry = { term: string; aliases: string[]; definition: string; dt: Node };
export let glossary: Entry[] = [];
let glossaryList: Node | undefined;
export const termMarks = new WeakMap<Node, number>();
// Text of an element with a space around block elements, so neighbouring paragraphs do not run together.
function glossaryText(root: Node) {
  const parts = [];
  const pending = [{ nodes: children(root)[Symbol.iterator](), block: false }];
  let left = 20000,
    visits = 20000;
  while (pending.length && left > 0 && visits > 0) {
    const entry = pending[pending.length - 1] as (typeof pending)[number];
    const next = entry.nodes.next();
    if (next.done) {
      pending.pop();
      if (entry.block) parts.push(" ");
      continue;
    }
    visits--;
    const node = next.value;
    if (nodeType(node) === 3) {
      const part = textData(node).slice(0, left);
      parts.push(part);
      left -= part.length;
    } else if (nodeType(node) === 1 && !omitted.has(localName(node))) {
      const block = !(htmlElement(node) && phrasing.has(localName(node)));
      if (block) parts.push(" ");
      pending.push({ nodes: children(node)[Symbol.iterator](), block });
    }
  }
  return parts.join("");
}
export function readGlossary() {
  glossary = [];
  glossaryList = undefined;
  if (!body()) return;
  let heading: Node | undefined,
    list: Node | undefined,
    headingCount = 0;
  for (const node of nodes(body(), TEXT_VISITS_MAX)) {
    if (!htmlElement(node)) continue;
    const name = localName(node);
    if (!heading) {
      if (/^h[1-6]$/.test(name)) {
        if (++headingCount > FRAME_LIMITS.headingsPerDoc) return;
        // Only "glossary" has to match, so a short label is enough. The raw budget leaves room for
        // whitespace and icons before the word; the heading cap bounds the cost.
        if (isGlossaryHeading(label(node, 16, 800))) heading = node;
      }
    } else if (name === "dl" && !dom(window.Node.prototype, "contains", heading, node)) {
      list = node;
      break;
    }
  }
  if (!list) return;
  // A dl holds dt and dd children, or div groups of them.
  const items = [];
  for (const child of children(list)) {
    if (!htmlElement(child)) continue;
    const name = localName(child);
    if (name === "dt" || name === "dd") items.push(child);
    else if (name === "div") {
      for (const inner of children(child)) {
        if (items.length >= 10000) break;
        if (htmlElement(inner) && (localName(inner) === "dt" || localName(inner) === "dd")) items.push(inner);
      }
    }
    if (items.length >= 10000) break;
  }
  const seen = new Set<string>();
  let run: { dts: Node[]; dds: Node[] } | undefined;
  const finish = () => {
    const current = run;
    run = undefined;
    if (!current?.dds.length || glossary.length >= FRAME_LIMITS.glossaryTerms) return;
    const [dt, ...aliasNodes] = current.dts;
    const term = glossaryText(dt as Node);
    const definition = limitDefinition(docGlossaryForm(current.dds.map((dd) => glossaryText(dd)).join(" ")));
    function* aliases() {
      for (const alias of aliasNodes) yield glossaryText(alias);
    }
    const entry = glossaryEntry(term, definition, aliases(), seen);
    if (entry) glossary.push({ ...entry, dt: dt as Node });
  };
  for (const item of items) {
    if (localName(item) === "dt") {
      if (run?.dds.length) finish();
      if (!run) run = { dts: [], dds: [] };
      run.dts.push(item);
    } else if (run) run.dds.push(item);
  }
  finish();
  if (glossary.length) glossaryList = list;
}
function termMark(text: string, index: number) {
  const mark = createElement("span");
  const style = styleOf(mark);
  styleCall("setProperty", style, "text-decoration", "underline dotted");
  styleCall("setProperty", style, "text-underline-offset", "0.15em");
  styleCall("setProperty", style, "cursor", "help");
  for (const [name, value] of [
    ["tabindex", "0"],
    ["role", "button"],
    ["aria-haspopup", "dialog"],
    ["aria-expanded", "false"],
  ] as const)
    elementCall("setAttribute", mark, name, value);
  dom(window.Node.prototype, "appendChild", mark, createText(text));
  termMarks.set(mark, index);
  return mark;
}
export function markTerms() {
  if (!glossary.length) return;
  const matcher = frameTermMatcher(glossary);
  if (!matcher.forms.length) return;
  const textNodes = collectTextNodes(glossaryList);
  const seen = new Set<number>();
  let segmenter: Intl.Segmenter | undefined;
  for (const node of textNodes) {
    if (seen.size === glossary.length) break;
    const value = textData(node);
    const parent = nodeValue("parentNode", node);
    if (!parent || longMarkRun(value) || value !== value.normalize("NFC")) continue;
    // Grapheme boundaries are found only when a candidate range has an edge scanTerms cannot be sure of.
    let boundaries: Set<number> | undefined;
    const segment = () => {
      segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
      boundaries = new Set([value.length]);
      for (const { index } of segmenter.segment(value)) boundaries.add(index);
    };
    const accept = (start: number, length: number) =>
      !boundaries || (boundaries.has(start) && boundaries.has(start + length));
    const replacements: Node[] = [];
    let end = 0;
    const scanned = scanTerms(
      matcher,
      value,
      accept,
      seen,
      (entry, start, length) => {
        if (start > end) replacements.push(createText(value.slice(end, start)));
        replacements.push(termMark(value.slice(start, start + length), entry));
        end = start + length;
        seen.add(entry);
        return seen.size === glossary.length;
      },
      segment,
    );
    if (!scanned) break;
    if (!replacements.length) continue;
    if (end < value.length) replacements.push(createText(value.slice(end)));
    const fragment = dom(window.Document.prototype, "createDocumentFragment", document);
    for (const part of replacements) dom(window.Node.prototype, "appendChild", fragment, part);
    dom(window.Node.prototype, "replaceChild", parent, fragment, node);
  }
}
