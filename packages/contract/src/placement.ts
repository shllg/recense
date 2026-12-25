import { z } from "zod";
import { FilePath, TopicSlug } from "./review.ts";
import { BlockId, FileTarget, PdfPageTarget, QuestionTarget, ReviewTarget, type Target, TopicPart } from "./target.ts";
import type { CommentAuthor, Outcome } from "./thread.ts";

export const UnplacedReason = z.enum([
  "block-gone",
  "ambiguous",
  "topic-gone",
  "file-gone",
  "lines-gone",
  "not-placed",
]);
export type UnplacedReason = z.infer<typeof UnplacedReason>;

/** Comments in insertion order, unplaced revisions newest first through the requested sequence. */
export function addressedIn(
  seq: number,
  comments: readonly { author: CommentAuthor; outcome: Outcome | null; createdAt: number }[],
  history: readonly { seq: number; reason: UnplacedReason | null; createdAt: number }[],
): number | undefined {
  const reply = comments.findLast((comment) => comment.author === "agent");
  if (reply?.outcome !== "fixed") return;
  let first: number | undefined;
  for (const revision of history) {
    // Both a placed revision and a missing placement leave a gap in this sequence.
    if (revision.seq !== seq) break;
    const { reason } = revision;
    if (reason !== "block-gone" && reason !== "topic-gone" && reason !== "file-gone" && reason !== "lines-gone") break;
    // Millisecond timestamps can tie when a publish immediately follows a reply.
    if (revision.createdAt >= reply.createdAt) first = seq;
    seq--;
  }
  return first;
}

const reasons: Record<UnplacedReason, string> = {
  "block-gone": "The block this comment was on is gone.",
  ambiguous: "The quoted text now appears more than once.",
  "topic-gone": "The topic this comment was on is gone.",
  "file-gone": "The file this comment was on is no longer in the diff.",
  "lines-gone": "The lines this comment was on are gone.",
  "not-placed": "This comment has no place in this revision.",
};
export function unplacedReason(kind: Target["kind"], reason: UnplacedReason) {
  if (kind === "question" && reason === "block-gone") return "No longer asked";
  if (kind === "pdf-page") {
    if (reason === "block-gone") return "The page this comment was on is no longer in the PDF.";
    if (reason === "file-gone") return "The PDF this comment was on is no longer in this revision.";
  }
  return reasons[reason];
}

const spanRange = z
  .object({ start: z.int().nonnegative(), end: z.int().positive() })
  .refine((range) => range.end > range.start, { path: ["end"], message: "span end must be after start" });

export const PlacementLocation = z.discriminatedUnion("kind", [
  spanRange.safeExtend({ kind: z.literal("writeup-span"), blockId: BlockId }),
  spanRange.safeExtend({ kind: z.literal("doc-span"), path: FilePath, blockId: BlockId }),
  spanRange.safeExtend({ kind: z.literal("html-span"), path: FilePath }),
  z
    .object({
      kind: z.literal("lines"),
      path: FilePath,
      side: z.enum(["old", "new"]),
      start: z.int().positive(),
      end: z.int().positive(),
    })
    .refine((range) => range.end >= range.start, { path: ["end"], message: "line end must be at least start" }),
  z
    .object({ kind: z.literal("source-lines"), path: FilePath, start: z.int().positive(), end: z.int().positive() })
    .refine((range) => range.end >= range.start, { path: ["end"], message: "line end must be at least start" }),
  FileTarget,
  QuestionTarget,
  z
    .object({
      kind: z.literal("topic"),
      slug: TopicSlug,
      part: TopicPart.optional(),
      start: z.int().nonnegative().optional(),
      end: z.int().positive().optional(),
    })
    .superRefine((location, ctx) => {
      const fields = [location.part, location.start, location.end];
      if (fields.some((value) => value !== undefined) && fields.some((value) => value === undefined)) {
        ctx.addIssue({ code: "custom", message: "part, start and end must all be present or absent" });
      }
      if (location.start !== undefined && location.end !== undefined && location.end <= location.start) {
        ctx.addIssue({ code: "custom", path: ["end"], message: "span end must be after start" });
      }
    }),
  ReviewTarget,
  PdfPageTarget,
]);
export type PlacementLocation = z.infer<typeof PlacementLocation>;

export const Placement = z.discriminatedUnion("status", [
  z.object({ status: z.literal("placed"), location: PlacementLocation }),
  z.object({ status: z.literal("unplaced"), reason: UnplacedReason }),
]);
export type Placement = z.infer<typeof Placement>;
