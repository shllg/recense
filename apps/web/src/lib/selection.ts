import { LIMITS, type RenderedBlock, type TopicTarget } from "@recense/contract";
import { makeSpan } from "../../../../packages/core/src/place/span.ts";
import { normalizeText } from "../../../../packages/core/src/render/normalize.ts";

export function clipText(text: string, limit: number) {
  const clipped = text.slice(0, limit);
  return /[\uD800-\uDBFF]$/.test(clipped) ? clipped.slice(0, -1) : clipped;
}
export function blockAnchor(block: Pick<RenderedBlock, "id" | "text">) {
  return { blockId: block.id, quote: clipText(normalizeText(block.text), LIMITS.quoteChars), prefix: "", suffix: "" };
}
type Anchor = ReturnType<typeof makeSpan>;
type TopicAnchor = Required<Pick<TopicTarget, "slug" | "part" | "quote" | "prefix" | "suffix">>;
function blockAt(node: Node) {
  return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    "[data-block-id], [data-topic-slug][data-topic-part]",
  );
}
function hasOtherBlockText(tail: Range, first: HTMLElement) {
  const walker = first.ownerDocument.createTreeWalker(tail.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!tail.intersectsNode(node)) continue;
    const block = blockAt(node);
    if (!block || block === first) continue;
    const start = node === tail.startContainer ? tail.startOffset : 0;
    const end = node === tail.endContainer ? tail.endOffset : undefined;
    if (normalizeText((node as Text).data.slice(start, end))) return true;
  }
  return false;
}
// Removal notices are UI text. They have no offsets in the original block.
function selectedText(range: Range, block: HTMLElement) {
  if (!block.querySelector(".em-media-removal")) return range.toString();
  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node) || node.parentElement?.classList.contains("em-media-removal")) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : undefined;
    text += (node as Text).data.slice(start, end);
  }
  return text;
}

export function selectionToAnchor(
  selection: Selection,
  root: HTMLElement,
): Anchor | TopicAnchor | { error: "empty" | "cross-block" | "diagram" | "too-long" } {
  if (selection.isCollapsed || selection.rangeCount !== 1) return { error: "empty" };
  const range = selection.getRangeAt(0);
  const first = blockAt(range.startContainer);
  if (!first || !root.contains(first)) return { error: "empty" };
  let effective = range;
  if (!first.contains(range.endContainer)) {
    // Chromium's triple-click can include labels before the next paragraph.
    const tail = range.cloneRange();
    tail.setStart(first, first.childNodes.length);
    if (!hasOtherBlockText(tail, first)) {
      effective = range.cloneRange();
      effective.setEnd(first, first.childNodes.length);
    }
  }
  const last = blockAt(effective.endContainer);
  if (!last || !root.contains(last)) return { error: "empty" };
  if (first !== last) return { error: "cross-block" };
  const id = first.dataset.blockId;
  const slug = first.dataset.topicSlug;
  const part = first.dataset.topicPart;
  const topicPart = slug && (part === "title" || part === "summary") ? part : undefined;
  const text = first.dataset.blockText;
  if ((!id && !topicPart) || text === undefined) return { error: "empty" };
  if (id && (first.dataset.blockKind === "diagram" || first.dataset.blockKind === "chart"))
    return normalizeText(text) ? blockAnchor({ id, text }) : { error: "empty" };
  const quote = normalizeText(selectedText(effective, first));
  if (quote.length > LIMITS.quoteChars) return { error: "too-long" };
  if (quote.length === 0 || !quote.isWellFormed()) return { error: "empty" };
  const through = effective.cloneRange();
  through.selectNodeContents(first);
  through.setEnd(effective.endContainer, effective.endOffset);
  const end = normalizeText(selectedText(through, first)).length;
  const start = end - quote.length;
  if (start < 0 || normalizeText(text).slice(start, end) !== quote) return { error: "empty" };
  const anchor = makeSpan({ id: id ?? topicPart ?? "", text, html: "", kind: "paragraph", section: "" }, start, end);
  if (/^[\uDC00-\uDFFF]/.test(anchor.prefix)) anchor.prefix = anchor.prefix.slice(1);
  anchor.suffix = clipText(anchor.suffix, LIMITS.prefixSuffixChars);
  return slug && topicPart
    ? { slug, part: topicPart, quote: anchor.quote, prefix: anchor.prefix, suffix: anchor.suffix }
    : anchor;
}
