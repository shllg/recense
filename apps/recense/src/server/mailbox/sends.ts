import { randomUUID } from "node:crypto";
import { DEFAULT_MODE, isPlainAccept, LIMITS, NEEDS_YOU_PATH, type SendRequest } from "@recense/contract";
import { and, count, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { revisionKind } from "../../db/repo/items.ts";
import { picksToFollow } from "../../db/repo/picks.ts";
import { newestRevision, requireReview } from "../../db/repo/thread-access.ts";
import { comments, deliveries, picks, reviews, revisionQuestions, revisions, sends, threads } from "../../db/schema.ts";
import { ApiError } from "../http/errors.ts";
import { answerReserve, commentTargetReserve, envelopeBytes, jsonBytes, pickReserve } from "./payload.ts";

export function createSend(ownerId: string, db: Db, reviewId: string, request: SendRequest, now: number) {
  return db.transaction(async (q) => {
    const review = await requireReview(ownerId, q, reviewId);
    // A retired review is done; the reviewer reopens it before sending again.
    if (review.state === "settled") throw new ApiError("invalid_state");
    const newest = await newestRevision(ownerId, q, reviewId);
    if (request.revision !== newest.seq) throw new ApiError("stale_revision");
    const kind = (
      await q
        .select({ kind: revisionKind })
        .from(revisions)
        .where(and(eq(revisions.ownerId, ownerId), eq(revisions.id, newest.id)))
        .get()
    )?.kind;
    if (kind === "ask" && request.kind === "approve") throw new ApiError("invalid_state");
    const userComments = and(
      eq(comments.ownerId, ownerId),
      eq(comments.reviewId, reviewId),
      eq(comments.author, "user"),
    );
    const unsent = and(userComments, isNull(comments.sendId));
    const total = (await q.select({ count: count() }).from(comments).where(unsent).get())?.count ?? 0;
    const commentThread = and(
      eq(threads.ownerId, ownerId),
      eq(threads.reviewId, reviewId),
      eq(threads.id, comments.threadId),
    );
    if (request.kind === "approve" && total) {
      const answers = await q
        .select({
          body: comments.body,
          answer: comments.answer,
          target: threads.target,
          fingerprint: revisionQuestions.fingerprint,
          type: revisionQuestions.type,
          options: revisionQuestions.options,
        })
        .from(comments)
        .innerJoin(threads, commentThread)
        .innerJoin(
          revisionQuestions,
          and(
            eq(revisionQuestions.ownerId, ownerId),
            eq(revisionQuestions.reviewId, reviewId),
            eq(revisionQuestions.revisionId, newest.id),
            eq(revisionQuestions.questionId, threads.questionId),
            isNotNull(revisionQuestions.needsYou),
          ),
        )
        .where(unsent);
      if (
        answers.length !== total ||
        !answers.every(
          (row) =>
            row.target.kind === "question" &&
            row.target.path === NEEDS_YOU_PATH &&
            row.answer?.fingerprint === row.fingerprint &&
            isPlainAccept(row, row.type === "yes-no" ? undefined : row.options),
        )
      )
        throw new ApiError("unsent_comments");
    }
    const ids = request.followPicks ?? [];
    if (request.kind === "go" && !total && !ids.length && !request.instruction?.trim())
      throw new ApiError("empty_send");
    if (total > LIMITS.commentsPerHandoff) throw new ApiError("too_large");
    if (request.kind === "go") {
      let bytes = envelopeBytes + (request.instruction?.trim() ? jsonBytes(request.instruction) + 1 : 0);
      if (ids.length) {
        const following = await picksToFollow(ownerId, q, reviewId, newest.id, ids);
        for (const pick of following) bytes += pickReserve(pick);
        if (bytes > LIMITS.handoffBytes) throw new ApiError("too_large");
      }
      // Leading approvals travel with the first Go. An unconfirmed lease can return them to the queue.
      const approvals = q
        .select({ id: sends.id })
        .from(sends)
        .leftJoin(
          deliveries,
          and(eq(deliveries.ownerId, ownerId), eq(deliveries.reviewId, reviewId), eq(deliveries.id, sends.deliveryId)),
        )
        .where(
          and(
            eq(sends.ownerId, ownerId),
            eq(sends.reviewId, reviewId),
            eq(sends.revisionId, newest.id),
            eq(sends.kind, "approve"),
            or(
              and(isNull(sends.deliveryId), isNull(sends.setAsideAt)),
              and(isNotNull(deliveries.id), isNull(deliveries.confirmedAt)),
            ),
          ),
        );
      const pending = await q
        .select({ threadId: threads.id, body: comments.body, answer: comments.answer, target: threads.target })
        .from(comments)
        .innerJoin(threads, commentThread)
        .where(and(userComments, or(isNull(comments.sendId), inArray(comments.sendId, approvals))))
        .limit(LIMITS.commentsPerHandoff + 1);
      if (pending.length > LIMITS.commentsPerHandoff) throw new ApiError("too_large");
      const targetReserves = new Map<string, number>();
      for (const comment of pending) {
        let targetBytes = targetReserves.get(comment.threadId);
        if (targetBytes === undefined) {
          targetBytes = commentTargetReserve(comment.target);
          targetReserves.set(comment.threadId, targetBytes);
        }
        bytes += targetBytes + jsonBytes(comment.body) - 2 + answerReserve(comment.body, comment.answer);
        if (bytes > LIMITS.handoffBytes) throw new ApiError("too_large");
      }
    }
    const sendId = randomUUID();
    await q.insert(sends).values({
      id: sendId,
      ownerId,
      reviewId,
      revisionId: newest.id,
      kind: request.kind,
      mode: request.kind === "go" ? (kind === "ask" ? DEFAULT_MODE : (request.mode ?? DEFAULT_MODE)) : null,
      instruction: request.kind === "go" && request.instruction?.trim() ? request.instruction : null,
      optionsShown: request.optionsShown ?? null,
      createdAt: now,
    });
    if (request.kind === "go" && ids.length)
      await q
        .update(picks)
        .set({ sendId })
        .where(and(eq(picks.ownerId, ownerId), eq(picks.reviewId, reviewId), inArray(picks.commentId, ids)));
    if (total) {
      await q.update(comments).set({ sendId }).where(unsent);
      await q
        .update(threads)
        .set({ state: "sent", updatedAt: now })
        .where(
          and(
            eq(threads.ownerId, ownerId),
            eq(threads.reviewId, reviewId),
            inArray(
              threads.id,
              q
                .select({ id: comments.threadId })
                .from(comments)
                .where(
                  and(eq(comments.ownerId, ownerId), eq(comments.reviewId, reviewId), eq(comments.sendId, sendId)),
                ),
            ),
          ),
        );
    }
    if (request.kind === "approve") {
      await q
        .update(reviews)
        .set({ state: "approved", approvedRevision: newest.id, approvedAt: now, updatedAt: now })
        .where(and(eq(reviews.ownerId, ownerId), eq(reviews.id, reviewId)));
    }
    return { reviewId, revision: newest.seq, sendId };
  });
}
