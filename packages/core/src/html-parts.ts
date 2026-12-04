import { LIMITS } from "@recense/contract";
import { type DefaultTreeAdapterTypes, defaultTreeAdapter, html } from "parse5";
import { htmlLookInsertAt, stripHtmlLook } from "./html-look-file.ts";
import { HTML_PART_TAGS, omittedHtmlTags as omitted } from "./html-rules.ts";
import { htmlPart, parseDocHtml } from "./place/html.ts";
import { blockHash } from "./render/hash.ts";
import { normalizeText } from "./render/normalize.ts";
import { type SourcePart, SourcePartOverflow, sourceLineAt } from "./source-lines.ts";

export { HTML_PART_TAGS } from "./html-rules.ts";

const partTags = new Set(HTML_PART_TAGS);

// The bridge's collectParts is kept in parity by the bridge tests.
function* collectParts(tree: DefaultTreeAdapterTypes.Document | null) {
  const body = tree && htmlPart(tree, "body");
  if (!body || !defaultTreeAdapter.isElementNode(body)) return;
  const parts: { chunks: string[]; element: DefaultTreeAdapterTypes.Element }[] = [];
  const pending: { nodes: Iterator<DefaultTreeAdapterTypes.Node>; part?: string[] }[] = [
    { nodes: body.childNodes[Symbol.iterator]() },
  ];
  while (pending.length) {
    const entry = pending.at(-1);
    if (!entry) break;
    const next = entry.nodes.next();
    if (next.done) {
      pending.pop();
      continue;
    }
    const node = next.value;
    if (defaultTreeAdapter.isTextNode(node)) entry.part?.push(node.value);
    else if (defaultTreeAdapter.isElementNode(node) && !omitted.has(node.tagName)) {
      let part = entry.part;
      if (node.namespaceURI === html.NS.HTML && partTags.has(node.tagName)) {
        part = [];
        parts.push({ chunks: part, element: node });
      }
      pending.push({ nodes: node.childNodes[Symbol.iterator](), part });
    }
  }
  let count = 0;
  for (const { chunks, element } of parts) {
    const text = normalizeText(chunks.join(""));
    if (!text) continue;
    yield { text, element };
    if (++count === LIMITS.htmlPartsPerDoc) break;
  }
}

export function htmlPartTexts(tree: DefaultTreeAdapterTypes.Document | null): string[] {
  return Array.from(collectParts(tree), ({ text }) => text);
}

async function* hashedParts(tree: DefaultTreeAdapterTypes.Document | null) {
  const counts = new Map<string, number>();
  for (const { text, element } of collectParts(tree)) {
    const hash = await blockHash(text);
    const count = (counts.get(hash) ?? 0) + 1;
    counts.set(hash, count);
    yield { hash: count === 1 ? hash : `${hash}-${count}`, element };
  }
}

export async function htmlPartHashes(tree: DefaultTreeAdapterTypes.Document | null): Promise<string[]> {
  const hashes: string[] = [];
  for await (const { hash } of hashedParts(tree)) hashes.push(hash);
  return hashes;
}

export async function htmlSourceParts(
  published: string,
  maxCount: number = LIMITS.htmlPartsPerDoc,
): Promise<SourcePart[]> {
  const source = stripHtmlLook(published);
  const removed = published.length - source.length;
  const at = removed ? htmlLookInsertAt(published) : Infinity;
  const line = sourceLineAt(published);
  const originalLine = (offset: number) => line(offset < at ? offset : offset + removed);
  const tree = parseDocHtml(source, undefined, true);
  if (!tree) throw new Error("HTML source has no usable tree");
  const parts: SourcePart[] = [];
  let count = 0;
  for await (const { hash, element } of hashedParts(tree)) {
    if (++count > maxCount) continue;
    const loc = element.sourceCodeLocation;
    if (!loc) throw new Error("HTML part has no source location");
    parts.push({ hash, start: originalLine(loc.startOffset), end: originalLine(loc.endOffset - 1) });
  }
  if (count > maxCount) throw new SourcePartOverflow(count);
  return parts;
}
