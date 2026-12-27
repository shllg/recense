import { addressedIn } from "@recense/contract";
import { and, desc, eq, exists, lte, type SQL, sql } from "drizzle-orm";
import type { Principal } from "../../server/auth/principal.ts";
import { ApiError } from "../../server/http/errors.ts";
import type { Queries } from "../client.ts";
import { comments, contributors, placements, reviews, revisions, threads } from "../schema.ts";

export async function requireReview(
  ownerId: string,
  q: Queries,
  reviewId: string,
  principal?: Principal,
  mutation = true,
  nested = false,
  /** Restore, delete for good, grant listing and revocation, and settling an already-claimed delivery. */
  allowBinned = false,
) {
  const review = await q
    .select()
    .from(reviews)
    .where(
      and(
        eq(reviews.ownerId, ownerId),
        eq(reviews.id, reviewId),
        principal?.kind === "agent" ? eq(reviews.originInstanceId, principal.instanceId ?? "") : undefined,
      ),
    )
    .get();
  if (!review) throw new ApiError(nested ? "not_found" : "unknown_review");
  if (mutation && review.movedToUrl) throw new ApiError("review_moved");
  if (review.binnedAt !== null && review.movedToUrl === null && !allowBinned) throw new ApiError("review_in_bin");
  return review;
}
export async function newestRevision(ownerId: string, q: Queries, reviewId: string) {
  const revision = await q
    .select()
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId)))
    .orderBy(desc(revisions.seq))
    .get();
  if (!revision) throw new ApiError("invalid_target");
  return revision;
}
export async function requireThread(ownerId: string, q: Queries, threadId: string) {
  const thread = await q
    .select()
    .from(threads)
    .where(and(eq(threads.ownerId, ownerId), eq(threads.id, threadId)))
    .get();
  if (!thread) throw new ApiError("not_found");
  await requireReview(ownerId, q, thread.reviewId);
  return thread;
}
export function threadHasComments(ownerId: string, q: Queries, filter?: SQL) {
  return exists(
    q
      .select({ id: comments.id })
      .from(comments)
      .where(
        and(
          eq(comments.ownerId, ownerId),
          eq(comments.reviewId, threads.reviewId),
          eq(comments.threadId, threads.id),
          filter,
        ),
      ),
  );
}
export async function requireComment(ownerId: string, q: Queries, commentId: string, principal?: Principal) {
  const comment = await q
    .select()
    .from(comments)
    .where(and(eq(comments.ownerId, ownerId), eq(comments.id, commentId)))
    .get();
  if (!comment) throw new ApiError("not_found");
  await requireReview(ownerId, q, comment.reviewId, principal, true, true);
  return comment;
}
export async function eventInfo(ownerId: string, q: Queries, reviewId: string, threadId: string, commentId?: string) {
  return {
    reviewId,
    threadId,
    revision: (await newestRevision(ownerId, q, reviewId)).seq,
    ...(commentId ? { commentId } : {}),
  };
}

// Durable insertion order is independent of wall-clock adjustments.
export const commentOrder = sql<number>`comments.rowid`;

export async function addressedThreads(
  ownerId: string,
  q: Queries,
  reviewId: string,
  seq: number,
  rows: readonly { thread: { id: string }; placement: { status: string } | null }[],
  ordered: readonly Pick<typeof comments.$inferSelect, "threadId" | "author" | "outcome" | "createdAt">[],
) {
  const result = new Map<string, number>();
  const ids = rows.filter(({ placement }) => placement?.status === "unplaced").map(({ thread }) => thread.id);
  if (!ids.length || !ordered.some((comment) => comment.outcome === "fixed")) return result;
  // Bind the ids once, even when the review has more threads than SQLite parameters.
  const history = await q
    .select({
      threadId: placements.threadId,
      reason: placements.reason,
      seq: revisions.seq,
      createdAt: revisions.createdAt,
    })
    .from(placements)
    .innerJoin(
      revisions,
      and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId), eq(revisions.id, placements.revisionId)),
    )
    .where(
      and(
        eq(placements.ownerId, ownerId),
        eq(placements.reviewId, reviewId),
        eq(placements.status, "unplaced"),
        sql`${placements.threadId} in (select value from json_each(${JSON.stringify(ids)}))`,
        lte(revisions.seq, seq),
      ),
    )
    .orderBy(desc(revisions.seq))
    .all();
  const byThread = Map.groupBy(ordered, (comment) => comment.threadId);
  for (const [id, unplaced] of Map.groupBy(history, (row) => row.threadId)) {
    const first = addressedIn(seq, byThread.get(id) ?? [], unplaced);
    if (first !== undefined) result.set(id, first);
  }
  return result;
}

export const contributorFields = { name: contributors.name, label: contributors.label };
export function commentContributor(ownerId: string, reviewId: string) {
  return and(
    eq(contributors.ownerId, ownerId),
    eq(contributors.reviewId, reviewId),
    eq(contributors.id, comments.contributorId),
  );
}
