import type { RevisionView } from "@recense/contract";
import { placeSpan } from "../../../../packages/core/src/place/span.ts";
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
  const match = blocks.find((block) => block.id === blockId);
  const missing = { kind: "missing" as const, note: missingNote("paragraph") };
  if (!older) return match ? { kind: "stay" } : missing;
  if (pinned && !match) return missing;
  if (!linked) return { kind: "lookup", revision: from };
  const original = blocksAt(linked, path).find((block) => block.id === blockId);
  if (!original) return missing;
  if (match?.kind === original.kind && match.text === original.text) return { kind: "stay", note: originNote(from) };
  const anchor = blockAnchor(original);
  // An inherited id must not win the quote search either.
  const candidates = match ? blocks.filter((block) => block !== match && block.kind === original.kind) : blocks;
  const placement = placeSpan(
    candidates,
    path === undefined ? { kind: "writeup-span", ...anchor } : { kind: "doc-span", path, ...anchor },
  );
  if (placement.status === "placed" && "blockId" in placement.location)
    return { kind: "move", blockId: placement.location.blockId };
  return {
    kind: "fallback",
    revision: from,
    note: fallbackNote(original.kind === "heading" ? "section" : "paragraph", shown.seq, from),
  };
}
