import type { RevisionView } from "@recense/contract";
import { placeSpan } from "../../../../packages/core/src/place/span.ts";
import { blockAnchor } from "./selection.ts";

type Noun = "paragraph" | "section" | "passage";
export const originNote = (from: number) => `This link was made on revision ${from}.`;
export const missingNote = (noun: Noun) => `Could not find the linked ${noun}.`;
export const fallbackNote = (noun: Noun, shown: number, from: number) =>
  `The linked ${noun} is not in revision ${shown}. This is revision ${from}, where the link was made.`;

type RevisionBlocks = Pick<RevisionView, "seq" | "writeup" | "docs">;

function blocksAt(revision: RevisionBlocks, path?: string) {
  if (path === undefined) return revision.writeup.sections.flatMap((section) => section.blocks);
  const doc = revision.docs.find((doc) => doc.kind === "markdown" && doc.path === path);
  return doc?.kind === "markdown" ? doc.blocks : [];
}

type BlockLanding =
  | { kind: "stay"; note?: string }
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
  const blocks = blocksAt(shown, path);
  const older = from !== undefined && from < shown.seq;
  if (blocks.some((block) => block.id === blockId)) return { kind: "stay", note: older ? originNote(from) : undefined };
  if (!older || pinned) return { kind: "stay", note: missingNote("paragraph") };
  if (!linked) return { kind: "lookup", revision: from };
  const original = blocksAt(linked, path).find((block) => block.id === blockId);
  if (!original) return { kind: "stay", note: missingNote("paragraph") };
  const anchor = blockAnchor(original);
  const placement = placeSpan(
    blocks,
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
