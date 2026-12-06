import type { RenderedBlock, RevisionView } from "@recense/contract";
import { placeSpan } from "../../../../packages/core/src/place/span.ts";
import { blockIdentity } from "../../../../packages/core/src/render/block-id.ts";
import { headingLevel } from "./block-section.ts";
import { blockAnchor } from "./selection.ts";

type Noun = "paragraph" | "section" | "passage" | "topic";
export const originNote = (from: number) => `This link was made on revision ${from}.`;
export const missingNote = (noun: Noun) => `Could not find the linked ${noun}.`;
export const fallbackNote = (noun: Noun, shown: number, from: number) =>
  `The linked ${noun} is not in revision ${shown}. This is revision ${from}, where the link was made.`;

export const passageFallbackNote = (from: number) =>
  `The linked passage was missing from a newer revision. This is revision ${from}, where the link was made.`;

type RevisionDocs = Pick<RevisionView, "base" | "docs" | "files">;
type RevisionBlocks = RevisionDocs & Pick<RevisionView, "seq" | "writeup">;

export function linkedDoc(shown: RevisionDocs, path: string, kind: "html" | "markdown", original?: RevisionDocs) {
  const exact = shown.docs.find((doc) => doc.kind === kind && doc.path === path);
  if (exact || !original || original.base !== shown.base) return exact;
  if (!original.docs.some((doc) => doc.kind === kind && doc.path === path)) return;
  // Published oldPath values name the common base, even when the doc was already renamed at copy time.
  const basePath =
    original.files.find((file) => file.role !== "asset" && file.path === path && file.oldPath)?.oldPath ?? path;
  const rename = shown.files.find((file) => file.role !== "asset" && (file.oldPath ?? file.path) === basePath);
  return rename && shown.docs.find((doc) => doc.kind === kind && doc.path === rename.path);
}

function blocksAt(revision: RevisionBlocks, path?: string, original?: RevisionDocs) {
  if (path === undefined) return revision.writeup.sections.flatMap((section) => section.blocks);
  const doc = linkedDoc(revision, path, "markdown", original);
  return doc?.kind === "markdown" ? doc.blocks : [];
}

type BlockLanding =
  | { kind: "stay"; note?: string }
  | { kind: "missing"; note: string }
  | { kind: "lookup"; revision: number }
  | { kind: "move"; blockId: string }
  | { kind: "fallback"; revision: number; note: string };

export const MAX_ALIGNED_PAIRS = 1_000_000;

function blockKey(block: RenderedBlock) {
  return [blockIdentity(block.id), block.kind, headingLevel(block)].join("\0");
}

function alignedMiddleIndex(linked: string[], shown: string[], target: number) {
  const width = shown.length + 1;
  const pairs = (linked.length + 1) * width;
  if (!shown.length || pairs > MAX_ALIGNED_PAIRS) return;

  // Each cell holds the longest common subsequence length of the two suffixes starting there.
  const table = new Uint32Array(pairs);
  const lengthAt = (i: number, j: number) => table[i * width + j] as number;
  for (let i = linked.length - 1; i >= 0; i--) {
    for (let j = shown.length - 1; j >= 0; j--) {
      table[i * width + j] =
        linked[i] === shown[j] ? 1 + lengthAt(i + 1, j + 1) : Math.max(lengthAt(i + 1, j), lengthAt(i, j + 1));
    }
  }
  let i = 0;
  let j = 0;
  while (i <= target && j < shown.length) {
    if (linked[i] === shown[j]) {
      if (i === target) return j;
      i++;
      j++;
    } else if (lengthAt(i + 1, j) >= lengthAt(i, j + 1)) i++;
    else j++;
  }
}

function sameBlock(linkedBlocks: RenderedBlock[], index: number, shownBlocks: RenderedBlock[]) {
  const linked = linkedBlocks.map(blockKey);
  const shown = shownBlocks.map(blockKey);
  const key = linked[index];
  if (key === undefined) return;
  const first = shown.indexOf(key);
  if (first < 0) return;
  if (first === shown.lastIndexOf(key) && linked.indexOf(key) === linked.lastIndexOf(key)) return shownBlocks[first];

  let start = 0;
  let linkedEnd = linked.length;
  let shownEnd = shown.length;
  while (start < linkedEnd && start < shownEnd && linked[start] === shown[start]) {
    if (index === start) return shownBlocks[start];
    start++;
  }
  while (start < linkedEnd && start < shownEnd && linked[linkedEnd - 1] === shown[shownEnd - 1]) {
    linkedEnd--;
    shownEnd--;
    if (index === linkedEnd) return shownBlocks[shownEnd];
  }
  const paired = alignedMiddleIndex(linked.slice(start, linkedEnd), shown.slice(start, shownEnd), index - start);
  if (paired !== undefined) return shownBlocks[start + paired];
}

export function resolveBlockLink(
  shown: RevisionBlocks,
  blockId: string,
  path: string | undefined,
  from: number | undefined,
  pinned: boolean,
  linked?: RevisionBlocks,
): BlockLanding {
  const blocks = blocksAt(shown, path, linked);
  const older = from !== undefined && from < shown.seq;
  const missing = { kind: "missing" as const, note: missingNote("paragraph") };
  if (!older) return blocks.some((block) => block.id === blockId) ? { kind: "stay" } : missing;
  if (!linked) return { kind: "lookup", revision: from };
  const linkedBlocks = blocksAt(linked, path);
  const index = linkedBlocks.findIndex((block) => block.id === blockId);
  const original = linkedBlocks[index];
  if (!original) return missing;
  const match = sameBlock(linkedBlocks, index, blocks);
  if (match)
    return match.id === blockId ? { kind: "stay", note: originNote(from) } : { kind: "move", blockId: match.id };
  const anchor = blockAnchor(original);
  // An unverified repeat must not win the quote search.
  const identity = blockIdentity(blockId);
  const candidates = blocks.filter((block) => block.kind === original.kind && blockIdentity(block.id) !== identity);
  const placement = placeSpan(
    candidates,
    path === undefined ? { kind: "writeup-span", ...anchor } : { kind: "doc-span", path, ...anchor },
  );
  if (placement.status === "placed" && "blockId" in placement.location)
    return { kind: "move", blockId: placement.location.blockId };
  const noun = original.kind === "heading" ? "section" : "paragraph";
  if (pinned) return { kind: "missing", note: missingNote(noun) };
  return {
    kind: "fallback",
    revision: from,
    note: fallbackNote(noun, shown.seq, from),
  };
}
