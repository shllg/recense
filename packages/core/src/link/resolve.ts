import { LIMITS, type LinkRead, type RenderedBlock, unpackSpan } from "@recense/contract";
import { findPassage } from "../passage/passage.ts";
import { docText } from "../place/html.ts";
import { placeSpan } from "../place/span.ts";
import { sectionBlockId } from "../render/block-id.ts";
import { normalizeText } from "../render/normalize.ts";
import { blocksToMarkdown } from "./markdown.ts";

export type BlockSource = { where: LinkRead["where"]; blocks: RenderedBlock[] };
export type LinkContent = Pick<LinkRead, "spot" | "where" | "markdown" | "revision" | "note" | "truncated">;

// Block IDs distinguish content whose Markdown is identical, such as a replaced image.
export type RevisionContent = LinkContent & { blockIds?: string[] };

function headingLevel(block: RenderedBlock) {
  return block.kind === "heading" ? Number(/^<h([1-6])[\s>]/.exec(block.html)?.[1]) || 0 : 0;
}

function findBlock(sources: BlockSource[], id: string) {
  for (const { where, blocks } of sources) {
    const start = blocks.findIndex((block) => block.id === id);
    const block = blocks[start];
    if (!block) continue;
    const level = headingLevel(block);
    let end = start + 1;
    while (level && end < blocks.length) {
      const next = blocks[end];
      const nextLevel = next && headingLevel(next);
      if (nextLevel && nextLevel <= level) break;
      end++;
    }
    return { block, where, blocks: blocks.slice(start, end) };
  }
}

function fallbackNote(spot: LinkRead["spot"], latest: number, from: number) {
  return `The linked ${spot} is not in revision ${latest}. This is revision ${from}, where the link was made.`;
}

export function resolveLinkedBlock(
  id: string,
  from: number,
  original: BlockSource[],
  latest: number,
  newest: BlockSource[],
): LinkContent | undefined {
  const old = findBlock(original, id);
  if (!old || from > latest) return;
  const spot = old.block.kind === "heading" ? "section" : "paragraph";
  const sameKind = (b: RenderedBlock) =>
    b.kind === old.block.kind && b.pdfCard === old.block.pdfCard && headingLevel(b) === headingLevel(old.block);
  let current = from === latest ? old : findBlock(newest, id);
  if (!current && old.where.area === "doc") {
    const path = old.where.path;
    const renamed = newest.find((source) => source.where.area === "doc" && source.where.path !== path);
    const section = renamed?.blocks[0]?.section;
    if (renamed && section) {
      const suffix = id.slice(old.block.section.length + 1);
      current = findBlock([renamed], sectionBlockId(section, suffix));
    }
  }
  if (!current || !sameKind(current.block)) {
    const quote = normalizeText(old.block.text)
      .slice(0, LIMITS.quoteChars)
      .replace(/[\uD800-\uDBFF]$/, "");
    const placement = placeSpan(
      newest.flatMap((source) => source.blocks.filter(sameKind)),
      {
        kind: "writeup-span",
        blockId: id,
        quote,
        prefix: "",
        suffix: "",
      },
    );
    current =
      placement.status === "placed" && "blockId" in placement.location
        ? findBlock(newest, placement.location.blockId)
        : undefined;
  }
  const content = (found: typeof old, revision: number): RevisionContent => ({
    blockIds: found.blocks.map((block) => block.id),
    spot,
    revision,
    where: found.where,
    markdown: blocksToMarkdown(found.blocks),
  });
  const originalContent = content(old, from);
  return resolveLinkedContent(
    from,
    originalContent,
    latest,
    current && from < latest ? content(current, latest) : undefined,
  );
}

type DocFile = { path: string; oldPath: string | null; role: string; mediaType: string };
type DocRevision<F extends DocFile> = { base: string | null; files: F[] };

export function baseDocPath(files: DocFile[], path: string) {
  return files.find((file) => file.role !== "asset" && file.path === path && file.oldPath)?.oldPath ?? path;
}

export function linkedDocFile<F extends DocFile>(
  shown: DocRevision<F>,
  path: string,
  mediaType: string,
  original?: DocRevision<F>,
) {
  const doc = (file: F) => file.role === "doc" && file.mediaType === mediaType;
  const at = (files: F[], name: string) => files.find((file) => doc(file) && file.path === name);
  const exact = at(shown.files, path);
  if (exact || !original || original.base !== shown.base || !at(original.files, path)) return exact;
  const basePath = baseDocPath(original.files, path);
  const rename = shown.files.find((file) => file.role !== "asset" && (file.oldPath ?? file.path) === basePath);
  return rename && at(shown.files, rename.path);
}

export function linkedPassage(html: string, span: string) {
  const text = docText(html);
  if (text === null) return;
  const fingerprint = unpackSpan(span);
  const start = findPassage(text, fingerprint);
  if (start >= 0) return text.slice(start, start + fingerprint.quoteLength);
}

function locationLabel(where: LinkRead["where"]) {
  if ("path" in where) return where.path;
  if ("section" in where) return where.section;
}

export function resolveLinkedContent(
  from: number,
  original: RevisionContent | undefined,
  latest: number,
  newest: RevisionContent | undefined,
): LinkContent | undefined {
  if (!original || from > latest) return;
  const { blockIds: before = [], ...linked } = original;
  if (from === latest) return linked;
  if (!newest) return { ...linked, note: fallbackNote(linked.spot, latest, from) };

  const { blockIds: after = [], ...shown } = newest;
  const unchanged =
    linked.where.area === shown.where.area &&
    locationLabel(linked.where) === locationLabel(shown.where) &&
    before.length === after.length &&
    before.every((id, index) => id === after[index]) &&
    linked.markdown === shown.markdown;
  return unchanged ? shown : { ...shown, note: `The linked ${linked.spot} changed since revision ${from}.` };
}
