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
export function selectionToAnchor(
  selection: Selection,
  root: HTMLElement,
): Anchor | TopicAnchor | { error: "empty" | "cross-block" | "diagram" | "too-long" } {
  if (selection.isCollapsed || selection.rangeCount !== 1) return { error: "empty" };
  const range = selection.getRangeAt(0);
  const blockAt = (node: Node) =>
    (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
      "[data-block-id], [data-topic-slug][data-topic-part]",
    );
  const first = blockAt(range.startContainer);
  if (!first || !root.contains(first)) return { error: "empty" };
  let effective = range;
  if (!first.contains(range.endContainer)) {
    // Chromium ends a triple-click selection at the start of the element after the paragraph.
    const tail = range.cloneRange();
    tail.setStart(first, first.childNodes.length);
    if (!normalizeText(tail.toString())) {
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
  const quote = normalizeText(effective.toString());
  if (quote.length > LIMITS.quoteChars) return { error: "too-long" };
  if (quote.length === 0 || !quote.isWellFormed()) return { error: "empty" };
  const through = effective.cloneRange();
  through.selectNodeContents(first);
  through.setEnd(effective.endContainer, effective.endOffset);
  const end = normalizeText(through.toString()).length;
  const start = end - quote.length;
  if (start < 0 || normalizeText(text).slice(start, end) !== quote) return { error: "empty" };
  const anchor = makeSpan({ id: id ?? topicPart ?? "", text, html: "", kind: "paragraph", section: "" }, start, end);
  if (/^[\uDC00-\uDFFF]/.test(anchor.prefix)) anchor.prefix = anchor.prefix.slice(1);
  anchor.suffix = clipText(anchor.suffix, LIMITS.prefixSuffixChars);
  return slug && topicPart
    ? { slug, part: topicPart, quote: anchor.quote, prefix: anchor.prefix, suffix: anchor.suffix }
    : anchor;
}
