import { randomUUID } from "node:crypto";
import {
  type AnswerInput,
  type ContributorTarget,
  type CreateThreadRequest,
  currentPicks,
  type TakePicksRequest,
  type Target,
} from "@recense/contract";
import { and, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { ApiError } from "../../server/http/errors.ts";
import { computePlacements, type PlacementDeps } from "../../server/mailbox/placement.ts";
import { publishSlots } from "../../server/publish/lifecycle.ts";
import type { Db, Queries } from "../client.ts";
import { comments, contributors, files, picks, placements, revisions, threads, topics, writeups } from "../schema.ts";

import { answerThreads, reviewPicks } from "./picks.ts";
import { answerForWrite, choicesForWrite, pickQuestions, placementQuestions } from "./questions.ts";
import { eventInfo, newestRevision, requireComment, requireReview, requireThread } from "./thread-access.ts";

/** Read a single revision history for all targets in a batch. */
export async function placementSnapshots(
  ownerId: string,
  q: Queries,
  reviewId: string,
  seq: number,
  targets: (Target | ContributorTarget)[],
  answer = false,
) {
  const question = targets.some((target) => target.kind === "question");
  const topicText = targets.some((target) => target.kind === "topic" && target.part);
  const slugs = targets.flatMap((target) => (target.kind === "topic" ? [target.slug] : []));
  const history = await q
    .select()
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId), gte(revisions.seq, seq)))
    .orderBy(revisions.seq);
  if (history[0]?.seq !== seq) throw new ApiError(answer ? "invalid_request" : "invalid_target");
  const snapshots = [];
  for (const revision of history)
    snapshots.push({
      revision,
      questions: question ? await placementQuestions(ownerId, q, revision.id) : undefined,
      files: await q
        .select()
        .from(files)
        .where(and(eq(files.ownerId, ownerId), eq(files.revisionId, revision.id))),
      topics: topicText
        ? await q
            .select({ slug: topics.slug, title: topics.title, summary: topics.summary })
            .from(topics)
            .where(and(eq(topics.ownerId, ownerId), eq(topics.revisionId, revision.id), inArray(topics.slug, slugs)))
        : await q
            .select({ slug: topics.slug })
            .from(topics)
            .where(and(eq(topics.ownerId, ownerId), eq(topics.revisionId, revision.id))),
      writeup: await q
        .select()
        .from(writeups)
        .where(and(eq(writeups.ownerId, ownerId), eq(writeups.revisionId, revision.id)))
        .get(),
    });
  return snapshots;
}

export async function createThread(
  ownerId: string,
  db: Db,
  reviewId: string,
  request: CreateThreadRequest,
  deps: PlacementDeps,
  now: () => number,
) {
  const release = await publishSlots.acquire(deps.signal);
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snapshot = await db.query(async (q) => {
        await requireReview(ownerId, q, reviewId);
        const snapshots = await placementSnapshots(
          ownerId,
          q,
          reviewId,
          request.revision,
          [request.target],
          !!request.answer,
        );
        if (
          request.target.kind === "question" &&
          snapshots[0]?.questions?.get(request.target.questionId) !== request.target.path
        )
          throw new ApiError("invalid_request");
        return snapshots;
      });
      const threadId = randomUUID();
      const computed = await computePlacements(ownerId, threadId, request.target, snapshot, deps);
      const result = await db.transaction(async (q) => {
        await requireReview(ownerId, q, reviewId);
        const newest = await newestRevision(ownerId, q, reviewId);
        if (newest.id !== snapshot.at(-1)?.revision.id) return null;
        const createdRevisionId = snapshot[0]?.revision.id;
        if (!createdRevisionId) throw new ApiError("invalid_target");
        const commentId = randomUUID();
        const time = now();
        const questionId = request.target.kind === "question" ? request.target.questionId : null;
        if (
          questionId &&
          (await q
            .select({ id: threads.id })
            .from(threads)
            .where(
              and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId), eq(threads.questionId, questionId)),
            )
            .get())
        )
          throw new ApiError("invalid_state");
        const answer = await answerForWrite(ownerId, q, reviewId, questionId, request.answer, request.revision);
        await q.insert(threads).values({
          id: threadId,
          ownerId,
          reviewId,
          target: request.target,
          questionId,
          createdRevisionId,
          createdAt: time,
          updatedAt: time,
        });
        await q.insert(comments).values({
          id: commentId,
          ownerId,
          reviewId,
          threadId,
          author: "user",
          body: request.body,
          answer,
          createdAt: time,
          updatedAt: time,
        });
        for (const row of computed) await q.insert(placements).values({ ownerId, reviewId, threadId, ...row });
        return { threadId, commentId, reviewId, revision: newest.seq };
      });
      if (result) return result;
    }
    throw new ApiError("publish_conflict");
  } finally {
    release();
  }
}

export function takePicks(ownerId: string, db: Db, reviewId: string, request: TakePicksRequest, now: number) {
  return db.transaction(async (q) => {
    await requireReview(ownerId, q, reviewId);
    const newest = await newestRevision(ownerId, q, reviewId);
    if (request.revision !== newest.seq) throw new ApiError("stale_revision");
    const person = await q
      .select({ id: contributors.id })
      .from(contributors)
      .where(
        and(
          eq(contributors.ownerId, ownerId),
          eq(contributors.reviewId, reviewId),
          eq(contributors.name, request.name),
          eq(contributors.label, request.label),
        ),
      )
      .get();
    if (!person) throw new ApiError("not_found");
    const rows = await reviewPicks(ownerId, q, reviewId, newest.id);
    const groups = currentPicks(
      rows.filter(({ contributor }) => contributor.name === request.name && contributor.label === request.label),
    );
    // One current pick per question for this contributor, including answered questions.
    const selected = new Set(request.picks);
    if (groups.size !== selected.size || [...groups.values()].some(([pick]) => !pick || !selected.has(pick.id)))
      throw new ApiError("invalid_state", "picks_changed");
    const answers = await answerThreads(ownerId, q, reviewId, newest.id, [...groups.keys()]);
    const questions = await pickQuestions(ownerId, q, reviewId, newest.id);
    let taken = 0;
    let first: string | undefined;
    for (const [questionId, [pick]] of groups) {
      const existing = answers.get(questionId);
      const question = questions.get(questionId);
      if (!pick || !question || (existing && !existing.open)) continue;
      const { path } = question;
      const answer = choicesForWrite(
        question,
        pick.choices.map(({ id }) => id),
      );
      if (!answer) throw new ApiError("invalid_state", "picks_changed");
      const scope = { ownerId, reviewId, createdAt: now, updatedAt: now };
      const threadId = existing?.id ?? randomUUID();
      if (existing) {
        await q
          .update(threads)
          .set({ state: "open", updatedAt: now })
          .where(and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId), eq(threads.id, threadId)));
      } else {
        const target = { kind: "question" as const, questionId, path };
        await q.insert(threads).values({ ...scope, id: threadId, target, questionId, createdRevisionId: newest.id });
        await q.insert(placements).values({
          ownerId,
          reviewId,
          threadId,
          revisionId: newest.id,
          status: "placed",
          location: target,
          carried: { path },
        });
      }
      await q.insert(comments).values({ ...scope, threadId, author: "user", body: "", answer });
      first ??= threadId;
      taken++;
    }
    return { taken, threadId: first };
  });
}

export function addComment(
  ownerId: string,
  db: Db,
  threadId: string,
  body: string,
  now: number,
  input?: AnswerInput,
  revision?: number,
) {
  return db.transaction(async (q) => {
    const thread = await requireThread(ownerId, q, threadId);
    if (thread.target.kind === "question" && thread.questionId === null) throw new ApiError("invalid_state");
    const commentId = randomUUID();
    await q.insert(comments).values({
      id: commentId,
      ownerId,
      reviewId: thread.reviewId,
      threadId,
      body,
      answer: await answerForWrite(ownerId, q, thread.reviewId, thread.questionId, input, revision),
      author: "user",
      createdAt: now,
      updatedAt: now,
    });
    await q
      .update(threads)
      .set({ state: "open", updatedAt: now })
      .where(and(eq(threads.ownerId, ownerId), eq(threads.id, threadId)));
    return { ...(await eventInfo(ownerId, q, thread.reviewId, threadId)), commentId };
  });
}
export function editComment(
  ownerId: string,
  db: Db,
  commentId: string,
  body: string,
  now: number,
  input?: AnswerInput,
  revision?: number,
) {
  return db.transaction(async (q) => {
    const comment = await requireComment(ownerId, q, commentId);
    if (comment.author !== "user") throw new ApiError("not_found");
    if (comment.sendId) throw new ApiError("comment_frozen");
    const thread = await requireThread(ownerId, q, comment.threadId);
    const answer = await answerForWrite(
      ownerId,
      q,
      thread.reviewId,
      thread.questionId,
      input,
      revision,
      comment.answer?.dropped,
    );
    await q
      .update(comments)
      .set({ body, answer, updatedAt: now })
      .where(and(eq(comments.ownerId, ownerId), eq(comments.id, commentId)));
    return eventInfo(ownerId, q, comment.reviewId, comment.threadId, commentId);
  });
}
export function deleteComment(ownerId: string, db: Db, commentId: string) {
  return db.transaction(async (q) => {
    const comment = await requireComment(ownerId, q, commentId);
    if (comment.author !== "user") throw new ApiError("not_found");
    if (comment.sendId) throw new ApiError("comment_frozen");
    await q.delete(comments).where(and(eq(comments.ownerId, ownerId), eq(comments.id, commentId)));
    const remaining = await q
      .select({ id: comments.id })
      .from(comments)
      .where(and(eq(comments.ownerId, ownerId), eq(comments.threadId, comment.threadId)))
      .limit(1);
    if (!remaining.length) {
      await q.delete(placements).where(and(eq(placements.ownerId, ownerId), eq(placements.threadId, comment.threadId)));
      await q.delete(threads).where(and(eq(threads.ownerId, ownerId), eq(threads.id, comment.threadId)));
    }
    return eventInfo(ownerId, q, comment.reviewId, comment.threadId, commentId);
  });
}
export function setThreadState(ownerId: string, db: Db, threadId: string, state: "open" | "resolved", now: number) {
  return db.transaction(async (q) => {
    const thread = await requireThread(ownerId, q, threadId);
    if (state === "resolved" && thread.target.kind === "question" && thread.questionId === null) {
      const { reviewId } = thread;
      const followed = await q
        .select({ id: picks.commentId })
        .from(comments)
        .innerJoin(
          picks,
          and(eq(picks.ownerId, ownerId), eq(picks.reviewId, reviewId), eq(picks.commentId, comments.id)),
        )
        .where(
          and(
            eq(comments.ownerId, ownerId),
            eq(comments.reviewId, reviewId),
            eq(comments.threadId, threadId),
            isNotNull(picks.sendId),
          ),
        )
        .get();
      if (followed) throw new ApiError("comment_frozen");
    }
    await q
      .update(threads)
      .set({ state, updatedAt: now })
      .where(and(eq(threads.ownerId, ownerId), eq(threads.id, threadId)));
    return eventInfo(ownerId, q, thread.reviewId, threadId);
  });
}
export const resolveThread = (ownerId: string, db: Db, threadId: string, now: number) =>
  setThreadState(ownerId, db, threadId, "resolved", now);
export const reopenThread = (ownerId: string, db: Db, threadId: string, now: number) =>
  setThreadState(ownerId, db, threadId, "open", now);
