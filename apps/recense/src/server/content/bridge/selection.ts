import type { PassageFingerprint } from "@recense/contract";
import { FRAME_LIMITS } from "@recense/contract/rules";
import { findPassage } from "../../../../../../packages/core/src/passage/passage.ts";
import { card } from "./card.ts";
import { diagramSourceShown, diagrams, updateDiagramSource } from "./diagram-source.ts";
import {
  body,
  children,
  createRange,
  descriptor,
  documentValue,
  dom,
  elementValue,
  getComputedStyle,
  localName,
  nodeType,
  omitted,
  post,
  rangeCall,
  read,
  renderedParent,
  scroller,
  styleCall,
  textData,
  write,
} from "./dom.ts";
import { holdPosition, releasePin, reveal, schedulePosition } from "./position.ts";

type Anchor = Partial<Record<"threadId" | "quote" | "prefix" | "suffix", unknown>>;
export const ranges = new Map<string, Range>();
const installedStyles = new Set<string>();
const jumpScroll = window.Element.prototype.scrollTo as (options: ScrollToOptions) => void;
const elementRect = window.Element.prototype.getBoundingClientRect;
const firstRects = window.Range.prototype.getClientRects;
let jumpRange: Range | null = null;
export function markedRanges() {
  return jumpRange ? [...ranges.values(), jumpRange] : ranges.values();
}

// Map normalized UTF-16 offsets back to body text nodes without modifying the DOM.
function model() {
  const nodes: { node: Node; start: number; end: number }[] = [];
  const parts = [];
  let length = 0;
  const pending: Node[] = body() ? [body()] : [];
  while (pending.length) {
    const node = pending.pop() as Node;
    if (nodeType(node) === 3) {
      nodes.push({ node, start: length, end: length + textData(node).length });
      parts.push(textData(node));
      length += textData(node).length;
    } else if (nodeType(node) === 1 && !omitted.has(localName(node).toLowerCase())) {
      for (let i = children(node).length - 1; i >= 0; i--) pending.push(children(node)[i] as Node);
    }
  }
  const raw = parts.join("");
  const chunks: { start: number; end: number; rawStart: number; rawEnd: number; identity: boolean }[] = [];
  const texts: string[] = [];
  let size = 0;
  function add(value: string, start: number, end: number) {
    chunks.push({
      start: size,
      end: size + value.length,
      rawStart: start,
      rawEnd: end,
      identity: raw.slice(start, end) === value,
    });
    texts.push(value);
    size += value.length;
  }
  for (const match of raw.matchAll(/\p{White_Space}+|[^\p{White_Space}]+/gu)) {
    const value = match[0];
    if (/^\p{White_Space}/u.test(value)) add(" ", match.index, match.index + value.length);
    else if (value === value.normalize("NFC")) add(value, match.index, match.index + value.length);
    else {
      for (const part of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)) {
        const start = match.index + part.index;
        add(part.segment.normalize("NFC"), start, start + part.segment.length);
      }
    }
  }
  const joined = texts.join("");
  const trim = joined.length - joined.trimStart().length;
  const text = joined.trim();
  function normalizedOffset(rawOffset: number, end: boolean) {
    for (const chunk of chunks) {
      if (rawOffset <= chunk.rawStart) return Math.max(0, Math.min(text.length, chunk.start - trim));
      if (rawOffset < chunk.rawEnd) {
        const offset = chunk.identity ? chunk.start + rawOffset - chunk.rawStart : end ? chunk.end : chunk.start;
        return Math.max(0, Math.min(text.length, offset - trim));
      }
    }
    return text.length;
  }
  function rawOffset(offset: number, end: boolean) {
    offset += trim;
    for (const chunk of chunks) {
      if (offset < chunk.end || (end && offset === chunk.end))
        return chunk.identity ? chunk.rawStart + offset - chunk.start : end ? chunk.rawEnd : chunk.rawStart;
    }
    return raw.length;
  }
  function point(offset: number, end: boolean): [Node, number] | null {
    for (const entry of nodes) {
      if (offset < entry.end || (end && offset === entry.end)) return [entry.node, Math.max(0, offset - entry.start)];
    }
    const last = nodes[nodes.length - 1];
    return last ? [last.node, textData(last.node).length] : null;
  }
  function range(start: number, end: number) {
    const first = point(rawOffset(start, false), false);
    const last = point(rawOffset(end, true), true);
    if (!first || !last) return null;
    const result = createRange();
    rangeCall("setStart", result, ...first);
    rangeCall("setEnd", result, ...last);
    return result;
  }
  function boundary(container: Node, offset: number, end: boolean) {
    const direct = nodes.find((entry) => entry.node === container);
    if (direct) return normalizedOffset(direct.start + offset, end);
    const before = createRange();
    rangeCall("selectNodeContents", before, body());
    rangeCall("setEnd", before, container, offset);
    let position = 0;
    for (const entry of nodes) {
      if (rangeCall("comparePoint", before, entry.node, textData(entry.node).length) > 0) break;
      position = entry.end;
    }
    return normalizedOffset(position, end);
  }
  return { text, range, boundary };
}
const getSelection = () => dom(window.Document.prototype, "getSelection", document);
export function hasSelection(within?: Element) {
  const selection = getSelection();
  if (!selection || read(window.Selection.prototype, "isCollapsed", selection)) return false;
  if (!within) return true;
  if (read(window.Selection.prototype, "rangeCount", selection) !== 1) return false;
  const range = dom(window.Selection.prototype, "getRangeAt", selection, 0);
  return dom(window.Node.prototype, "contains", within, read(window.Range.prototype, "commonAncestorContainer", range));
}
export function clearSelection() {
  const selection = getSelection();
  if (selection) dom(window.Selection.prototype, "removeAllRanges", selection);
}
const deselect = () => post({ type: "recense:deselect" });
export function capture(event?: Event) {
  // The glossary card is recense's own: events and selections inside it never become comment anchors.
  if (card && event && dom(window.Event.prototype, "composedPath", event).includes(card.host)) return;
  const selection = getSelection();
  if (
    !selection ||
    read(window.Selection.prototype, "isCollapsed", selection) ||
    read(window.Selection.prototype, "rangeCount", selection) !== 1 ||
    !body()
  )
    return deselect();
  const range = dom(window.Selection.prototype, "getRangeAt", selection, 0);
  const inCard = (node: Node | null) =>
    card &&
    (node === card.host ||
      dom(window.Node.prototype, "contains", card.host, node) ||
      dom(window.Node.prototype, "contains", card.dialog, node));
  if (
    inCard(read(window.Range.prototype, "startContainer", range)) ||
    inCard(read(window.Range.prototype, "endContainer", range)) ||
    inCard(read(window.Selection.prototype, "focusNode", selection))
  )
    return deselect();
  if (
    !dom(window.Node.prototype, "contains", body(), read(window.Range.prototype, "startContainer", range)) ||
    !dom(window.Node.prototype, "contains", body(), read(window.Range.prototype, "endContainer", range))
  )
    return deselect();
  const proposal = proposeQuote(range, "recense:anchor");
  if (!proposal) deselect();
  return proposal === "recense:anchor";
}

// HTML placement counts overlapping occurrences of the context-qualified quote.
function uniqueOffset(text: string, pattern: string) {
  const first = text.indexOf(pattern);
  return first >= 0 && text.indexOf(pattern, first + 1) < 0 ? first : -1;
}

export function proposeQuote(range: Range, type: "recense:pick" | "recense:anchor") {
  const value = model();
  let start = value.boundary(
    read(window.Range.prototype, "startContainer", range),
    read(window.Range.prototype, "startOffset", range),
    false,
  );
  let end = value.boundary(
    read(window.Range.prototype, "endContainer", range),
    read(window.Range.prototype, "endOffset", range),
    true,
  );
  const selected = value.text.slice(start, end);
  start += selected.length - selected.trimStart().length;
  end -= selected.length - selected.trimEnd().length;
  if (type === "recense:pick" && end - start > FRAME_LIMITS.quoteChars) {
    end = start + FRAME_LIMITS.quoteChars;
    if (/[\uD800-\uDBFF]/.test(value.text.charAt(end - 1)) && /[\uDC00-\uDFFF]/.test(value.text.charAt(end))) end--;
  }
  const quote = value.text.slice(start, end);
  if (!quote || quote.length > FRAME_LIMITS.quoteChars) return;
  const prefix = value.text.slice(Math.max(0, start - FRAME_LIMITS.prefixSuffixChars), start);
  const suffix = value.text.slice(end, end + FRAME_LIMITS.prefixSuffixChars);
  if (uniqueOffset(value.text, prefix + quote + suffix) < 0) {
    post({ type: "recense:ambiguous" });
    return "recense:ambiguous";
  }
  post({ type, quote, prefix, suffix });
  return type;
}
type Passage = { quote: string; prefix: string; suffix: string };
function validPassage(anchor: Anchor): anchor is Anchor & Passage {
  return (
    !!anchor &&
    typeof anchor.quote === "string" &&
    anchor.quote.length > 0 &&
    anchor.quote.length <= FRAME_LIMITS.quoteChars &&
    typeof anchor.prefix === "string" &&
    anchor.prefix.length <= FRAME_LIMITS.prefixSuffixChars &&
    typeof anchor.suffix === "string" &&
    anchor.suffix.length <= FRAME_LIMITS.prefixSuffixChars
  );
}
function passageRange(value: ReturnType<typeof model>, anchor: Passage) {
  const offset = uniqueOffset(value.text, anchor.prefix + anchor.quote + anchor.suffix);
  if (offset < 0) return null;
  const start = offset + anchor.prefix.length;
  return value.range(start, start + anchor.quote.length);
}
export function paintsHighlights() {
  return typeof CSS !== "undefined" && !!CSS.highlights && typeof Highlight !== "undefined";
}
function paint(name: string, css: string, marks: Range[]) {
  if (!paintsHighlights()) return;
  if (!marks.length) {
    dom(window.HighlightRegistry.prototype, "delete", CSS.highlights, name);
    return;
  }
  if (
    !installedStyles.has(name) &&
    typeof CSSStyleSheet !== "undefined" &&
    descriptor(window.Document.prototype, "adoptedStyleSheets")
  ) {
    try {
      const sheet = new CSSStyleSheet();
      dom(window.CSSStyleSheet.prototype, "replaceSync", sheet, css);
      write(window.Document.prototype, "adoptedStyleSheets", document, [...documentValue("adoptedStyleSheets"), sheet]);
      installedStyles.add(name);
    } catch {
      /* Highlight support never requires a DOM fallback. */
    }
  }
  dom(window.HighlightRegistry.prototype, "set", CSS.highlights, name, new Highlight(...marks));
}

const jumpCss = `@layer recense {
  ::highlight(recense-jump) { background-color: #cbd5e1; color: #17212d; }
  :root[data-theme="dark"] ::highlight(recense-jump) { background-color: #475569; color: #f8fafc; }
}`;
function setJump(range: Range | null) {
  jumpRange = range;
  paint("recense-jump", jumpCss, range ? [range] : []);
  updateSources();
}
export function clearJump() {
  setJump(null);
}
function lengthIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}
function isJump(data: Record<string, unknown>): data is Record<string, unknown> & PassageFingerprint {
  return (
    Object.keys(data).length === 6 &&
    ["type", "prefixLength", "quoteLength", "suffixLength", "hash", "tag"].every((key) => Object.hasOwn(data, key)) &&
    lengthIn(data.prefixLength, 0, FRAME_LIMITS.prefixSuffixChars) &&
    lengthIn(data.suffixLength, 0, FRAME_LIMITS.prefixSuffixChars) &&
    lengthIn(data.quoteLength, 1, FRAME_LIMITS.quoteChars) &&
    typeof data.hash === "string" &&
    data.hash.length === 16 &&
    /^[0-9a-f]{16}$/.test(data.hash) &&
    typeof data.tag === "string" &&
    data.tag.length === 32 &&
    /^[0-9a-f]{32}$/.test(data.tag)
  );
}
// Align to the nearer edge when a passage is larger than its scrollport.
function passageDelta(start: number, end: number, size: number, align: "center" | "nearest") {
  if (align === "center") return (start + end - size) / 2;
  if (start < 0 && end > size) return 0;
  if (start < 0 || end > size) return Math.abs(start) < Math.abs(end - size) ? start : end - size;
  return 0;
}
export function scrollPassage(range: Range, align: "center" | "nearest") {
  const root = scroller();
  const start = read(window.Range.prototype, "startContainer", range);
  const end = read(window.Range.prototype, "endContainer", range);
  // Open the start's details last so an exclusive accordion keeps it open.
  if (end !== start) reveal(end);
  reveal(start);
  const measure = () => (align === "center" ? firstRects.call(range)[0] : rangeCall("getBoundingClientRect", range));
  let rect = measure();
  // scrollTo clamps each container and the root to its actual range, including negative offsets in RTL.
  for (let node: Node | null = start; rect && node && node !== root; node = renderedParent(node)) {
    if (!(node instanceof window.Element)) continue;
    const style = getComputedStyle.call(window, node);
    const scrollable = (axis: "x" | "y") =>
      ["auto", "scroll", "overlay"].includes(styleCall("getPropertyValue", style, `overflow-${axis}`));
    const width = elementValue("clientWidth", node);
    const height = elementValue("clientHeight", node);
    const horizontal = elementValue("scrollWidth", node) > width && scrollable("x");
    const vertical = elementValue("scrollHeight", node) > height && scrollable("y");
    if (!horizontal && !vertical) continue;
    const box = elementRect.call(node);
    const options: ScrollToOptions = { behavior: "instant" };
    const x = rect.left - box.left - elementValue("clientLeft", node);
    const y = rect.top - box.top - elementValue("clientTop", node);
    const dx = horizontal ? passageDelta(x, x + rect.width, width, align) : 0;
    const dy = vertical ? passageDelta(y, y + rect.height, height, align) : 0;
    if (dx) options.left = elementValue("scrollLeft", node) + dx;
    if (dy) options.top = elementValue("scrollTop", node) + dy;
    if (dx || dy) {
      jumpScroll.call(node, options);
      rect = measure();
    }
  }
  if (!rect) return;
  const dx = passageDelta(rect.left, rect.right, elementValue("clientWidth", root), align);
  const dy = passageDelta(rect.top, rect.bottom, elementValue("clientHeight", root), align);
  if (dx || dy)
    jumpScroll.call(root, {
      left: elementValue("scrollLeft", root) + dx,
      top: elementValue("scrollTop", root) + dy,
      behavior: "instant",
    });
}
export function jump(data: Record<string, unknown>) {
  if (!isJump(data)) return;
  const value = model();
  const start = findPassage(value.text, data);
  const range = start < 0 ? null : value.range(start, start + data.quoteLength);
  setJump(range);
  if (range) {
    releasePin();
    scrollPassage(range, "center");
    schedulePosition();
  }
  post({ type: "recense:jumped", found: range !== null });
}

export let lastAnchors: Anchor[] | undefined;
export function highlight(anchors: Anchor[]) {
  lastAnchors = anchors;
  ranges.clear();
  const value = model();
  for (const anchor of anchors) {
    if (!validPassage(anchor) || typeof anchor.threadId !== "string") continue;
    const range = passageRange(value, anchor);
    if (range) ranges.set(anchor.threadId, range);
  }
  paint("recense-quotes", "::highlight(recense-quotes) { background-color: #fde68a; color: #171717; }", [
    ...ranges.values(),
  ]);
  updateSources();
}
function updateSources() {
  const changed = diagrams.filter(
    (diagram) => diagram.host && diagramSourceShown(diagram, markedRanges()) !== diagram.sourceShown,
  );
  if (changed.length)
    holdPosition(() => {
      for (const diagram of changed) updateDiagramSource(diagram, markedRanges());
    });
}
