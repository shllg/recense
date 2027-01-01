import { currentPicks, tallyPicks } from "@recense/contract";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { ApiError } from "../../server/http/errors.ts";
import type { Queries } from "../client.ts";
import { comments, contributors, picks, revisionQuestions, threads } from "../schema.ts";
import { isQuestionOpen } from "./agent-reviews.ts";
import { commentContributor, commentOrder, contributorFields } from "./thread-access.ts";

/** Include superseded picks here. A Send may already have followed one. */
export function reviewPicks(ownerId: string, q: Queries, reviewId: string, revisionId: string) {
  const original = alias(revisionQuestions, "original");
  return q
    .select({
      id: picks.commentId,
      questionId: picks.questionId,
      choices: picks.choices,
      sendId: picks.sendId,
      contributor: contributorFields,
      threadId: comments.threadId,
      state: threads.state,
      prompt: original.prompt,
      type: original.type,
      questionChanged: sql<boolean>`${picks.fingerprint} is not ${revisionQuestions.fingerprint}`.mapWith(Boolean),
      // Only read the reasons themselves when they fit in a hand-off.
      reasonBytes: sql<number>`length(cast(json_quote(${comments.body}) as blob)) - 2`,
    })
    .from(picks)
    .innerJoin(
      comments,
      and(eq(comments.ownerId, ownerId), eq(comments.reviewId, reviewId), eq(comments.id, picks.commentId)),
    )
    .innerJoin(
      threads,
      and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId), eq(threads.id, comments.threadId)),
    )
    .innerJoin(contributors, commentContributor(ownerId, reviewId))
    .innerJoin(
      original,
      and(
        eq(original.ownerId, ownerId),
        eq(original.reviewId, reviewId),
        eq(original.revisionId, threads.createdRevisionId),
        eq(original.questionId, picks.questionId),
        isNull(original.needsYou),
      ),
    )
    .leftJoin(
      revisionQuestions,
      and(
        eq(revisionQuestions.ownerId, ownerId),
        eq(revisionQuestions.reviewId, reviewId),
        eq(revisionQuestions.revisionId, revisionId),
        eq(revisionQuestions.questionId, picks.questionId),
        isNull(revisionQuestions.needsYou),
      ),
    )
    .where(and(eq(picks.ownerId, ownerId), eq(picks.reviewId, reviewId)))
    .orderBy(commentOrder);
}
export type ReviewPick = Awaited<ReturnType<typeof reviewPicks>>[number];

export async function answerThreads(
  ownerId: string,
  q: Queries,
  reviewId: string,
  revisionId: string,
  questionIds: string[],
) {
  const rows = await q
    .select({ id: threads.id, questionId: threads.questionId, open: isQuestionOpen })
    .from(threads)
    .innerJoin(
      revisionQuestions,
      and(
        eq(revisionQuestions.ownerId, ownerId),
        eq(revisionQuestions.reviewId, reviewId),
        eq(revisionQuestions.revisionId, revisionId),
        eq(revisionQuestions.questionId, threads.questionId),
        isNull(revisionQuestions.needsYou),
      ),
    )
    .where(and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId), inArray(threads.questionId, questionIds)));
  return new Map(rows.map((row) => [row.questionId, row]));
}

export async function picksToFollow(ownerId: string, q: Queries, reviewId: string, revisionId: string, ids: string[]) {
  const selected = new Set(ids);
  const groups = currentPicks(await reviewPicks(ownerId, q, reviewId, revisionId));
  const following: ReviewPick[] = [];
  for (const group of groups.values()) {
    if (!group.some((row) => selected.has(row.id))) continue;
    if (group.some((row) => !selected.has(row.id) || row.sendId !== null) || !tallyPicks(group).agreed)
      throw new ApiError("invalid_state", "picks_changed");
    following.push(...group);
  }
  // An unmatched id may be missing, foreign, superseded, dismissed or on a changed question.
  if (following.length !== ids.length) throw new ApiError("invalid_state", "picks_changed");
  const answers = await answerThreads(
    ownerId,
    q,
    reviewId,
    revisionId,
    following.map((row) => row.questionId),
  );
  if ([...answers.values()].some((row) => !row.open)) throw new ApiError("invalid_state", "picks_changed");
  return following;
}
