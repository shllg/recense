import { FRAME_LIMITS } from "@recense/contract/rules";
import { card } from "./card.ts";
import { diagramSourceShown, diagrams, updateDiagramSource } from "./diagram-source.ts";
import {
  body,
  children,
  createRange,
  descriptor,
  documentValue,
  dom,
  localName,
  nodeType,
  omitted,
  post,
  rangeCall,
  read,
  textData,
  write,
} from "./dom.ts";
import { holdPosition } from "./position.ts";

type Anchor = Partial<Record<"threadId" | "quote" | "prefix" | "suffix", unknown>>;
export const ranges = new Map<string, Range>();
let highlightStyle = false;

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
export let lastAnchors: Anchor[] | undefined;
export function highlight(anchors: Anchor[]) {
  lastAnchors = anchors;
  ranges.clear();
  const supported = typeof CSS !== "undefined" && CSS.highlights && typeof Highlight !== "undefined";
  if (supported) dom(window.HighlightRegistry.prototype, "delete", CSS.highlights, "recense-quotes");
  const value = model();
  for (const anchor of anchors) {
    if (
      !anchor ||
      typeof anchor.threadId !== "string" ||
      typeof anchor.quote !== "string" ||
      !anchor.quote ||
      anchor.quote.length > FRAME_LIMITS.quoteChars ||
      typeof anchor.prefix !== "string" ||
      anchor.prefix.length > FRAME_LIMITS.prefixSuffixChars ||
      typeof anchor.suffix !== "string" ||
      anchor.suffix.length > FRAME_LIMITS.prefixSuffixChars
    )
      continue;
    const pattern = anchor.prefix + anchor.quote + anchor.suffix;
    const found = uniqueOffset(value.text, pattern);
    if (found < 0) continue;
    const start = found + anchor.prefix.length;
    const range = value.range(start, start + anchor.quote.length);
    if (!range) continue;
    ranges.set(anchor.threadId, range);
  }
  if (supported && ranges.size) {
    if (
      !highlightStyle &&
      typeof CSSStyleSheet !== "undefined" &&
      descriptor(window.Document.prototype, "adoptedStyleSheets")
    ) {
      try {
        const sheet = new CSSStyleSheet();
        dom(
          window.CSSStyleSheet.prototype,
          "replaceSync",
          sheet,
          "::highlight(recense-quotes) { background-color: #fde68a; color: #171717; }",
        );
        write(window.Document.prototype, "adoptedStyleSheets", document, [
          ...documentValue("adoptedStyleSheets"),
          sheet,
        ]);
        highlightStyle = true;
      } catch {
        /* Highlight support never requires a DOM fallback. */
      }
    }
    dom(window.HighlightRegistry.prototype, "set", CSS.highlights, "recense-quotes", new Highlight(...ranges.values()));
  }
  const changed = diagrams.filter(
    (diagram) => diagram.host && diagramSourceShown(diagram, ranges) !== diagram.sourceShown,
  );
  if (changed.length)
    holdPosition(() => {
      for (const diagram of changed) updateDiagramSource(diagram, ranges);
    });
}
