import {
  answerLine,
  hidesWriteupBlock,
  type ItemThreadKey,
  LINK_READ_MARKDOWN_BYTES,
  type LinkRead,
  type PlacementLocation,
  type Target,
} from "@recense/contract";
import {
  type ItemFragment,
  itemThread,
  type LinkContent,
  threadCommentMarkdown,
  threadCommentParts,
  threadTargetMarkdown,
} from "@recense/core";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { needsYouText, readHandoffAnswers } from "../../db/repo/questions.ts";
import { commentContributor, commentOrder, contributorFields } from "../../db/repo/thread-access.ts";
import { comments, contributors, picks, placements, revisionQuestions, revisions, threads } from "../../db/schema.ts";
import { ApiError } from "../http/errors.ts";
import { type ReadContext, type Revision, readTopic, writeupBytes } from "./sources.ts";

async function threadWhere(
  ctx: ReadContext,
  revision: Pick<Revision, "id" | "seq">,
  place: PlacementLocation | Target,
): Promise<LinkRead["where"]> {
  switch (place.kind) {
    case "question":
    case "review":
      return { area: "review" };
    case "file":
    case "lines":
      return { area: "diff", path: place.path };
    case "doc-span":
    case "html-span":
    case "pdf-page":
    case "source-lines":
      return { area: "doc", path: place.path };
    case "topic":
      return { area: "writeup", section: (await readTopic(ctx, revision.id, place.slug))?.title ?? place.slug };
    case "writeup-span": {
      const bytes = await writeupBytes(ctx, revision.id);
      if (!bytes) return { area: "review" };
      const result = await ctx.run({ kind: "thread-section", bytes, blockId: place.blockId, seq: revision.seq });
      if (result.kind !== "thread-section") throw new ApiError("internal");
      return result.label ? { area: "writeup", section: result.label } : { area: "review" };
    }
  }
}

export async function readThread(
  ctx: ReadContext,
  reviewId: string,
  newest: Revision,
  id: string,
  item?: {
    latestRevisionId: string;
    start?: ItemThreadKey["at"];
    add: (at: ItemThreadKey["at"], fragment: ItemFragment) => boolean;
  },
): Promise<LinkContent> {
  const { q, ownerId } = ctx;
  const row = await q
    .select({ thread: threads, location: placements.location, createdSeq: revisions.seq, needsYouText })
    .from(threads)
    .innerJoin(
      revisions,
      and(
        eq(revisions.ownerId, ownerId),
        eq(revisions.reviewId, reviewId),
        eq(revisions.id, threads.createdRevisionId),
      ),
    )
    .leftJoin(
      placements,
      and(
        eq(placements.ownerId, ownerId),
        eq(placements.reviewId, reviewId),
        eq(placements.threadId, threads.id),
        eq(placements.revisionId, newest.id),
        eq(placements.status, "placed"),
      ),
    )
    .where(and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId), eq(threads.id, id)))
    .get();
  if (!row) throw new ApiError("not_found");
  const { thread, location } = row;
  const hidden =
    (thread.target.kind === "writeup-span" && hidesWriteupBlock(thread.target.blockId, row.createdSeq)) ||
    (location?.kind === "writeup-span" && hidesWriteupBlock(location.blockId, newest.seq));
  const where = hidden
    ? { area: "review" as const }
    : await threadWhere(
        ctx,
        location ? newest : { id: thread.createdRevisionId, seq: row.createdSeq },
        location ?? thread.target,
      );
  const on = hidden
    ? threadTargetMarkdown({ kind: "review" }, where)
    : threadTargetMarkdown(thread.target, where, location, item !== undefined, row.needsYouText);
  let markdown = `${on}\n\nState: ${thread.state}`;
  // Whole items stream the same paragraphs directly to their pager. A spot
  // stops once even its UTF-16 length exceeds the UTF-8 output budget.
  const start = item?.start;
  let done = start === "n";
  if (item && (!start || start === "h")) done = item.add("h", { lead: itemThread(id), body: markdown });
  const handoffAnswer = readHandoffAnswers(ownerId, q, reviewId);
  // Spot reads keep the mailbox order. Items seek straight to the first
  // surviving comment at or after the key, then advance strictly per batch.
  const key = sql`(${comments.createdAt}, ${comments.id})`;
  let seek = typeof start === "object" ? sql`${key} >= (${start.createdAt}, ${start.id})` : undefined;
  const order = item ? comments.createdAt : commentOrder;
  let cursor = 0;
  while (!done && (item || markdown.length <= LINK_READ_MARKDOWN_BYTES)) {
    const page = await q
      .select({
        body: comments.body,
        answer: comments.answer,
        pickChoices: picks.choices,
        questionChanged: sql<boolean>`${picks.fingerprint} is not ${revisionQuestions.fingerprint}`.mapWith(Boolean),
        author: comments.author,
        contributor: contributorFields,
        outcome: comments.outcome,
        sendId: comments.sendId,
        id: comments.id,
        ord: order,
      })
      .from(comments)
      .leftJoin(contributors, commentContributor(ownerId, reviewId))
      .leftJoin(picks, and(eq(picks.ownerId, ownerId), eq(picks.reviewId, reviewId), eq(picks.commentId, comments.id)))
      .leftJoin(
        revisionQuestions,
        and(
          eq(revisionQuestions.ownerId, ownerId),
          eq(revisionQuestions.reviewId, reviewId),
          // A page cursor pins the item text, but picks always compare against the latest question.
          eq(revisionQuestions.revisionId, item?.latestRevisionId ?? newest.id),
          eq(revisionQuestions.questionId, picks.questionId),
          isNull(revisionQuestions.needsYou),
        ),
      )
      .where(
        and(
          eq(comments.ownerId, ownerId),
          eq(comments.reviewId, reviewId),
          eq(comments.threadId, id),
          item ? seek : gt(commentOrder, cursor),
        ),
      )
      .orderBy(order, ...(item ? [comments.id] : []))
      .limit(32);
    for (const comment of page) {
      const choiceLine =
        comment.answer && thread.questionId
          ? answerLine(await handoffAnswer(thread.questionId, comment.answer, "", newest.id))
          : undefined;
      if (item) done = item.add({ createdAt: comment.ord, id: comment.id }, threadCommentParts(comment, choiceLine));
      else markdown += `\n\n${threadCommentMarkdown(comment, choiceLine)}`;
      if (done || (!item && markdown.length > LINK_READ_MARKDOWN_BYTES)) break;
    }
    const last = page.at(-1);
    if (!last || page.length < 32) break;
    if (item) seek = sql`${key} > (${last.ord}, ${last.id})`;
    else cursor = last.ord;
  }
  const unplacedNote = `The thread has no place in revision ${newest.seq}.`;
  return {
    spot: "thread",
    revision: newest.seq,
    where,
    markdown,
    ...(!location && { note: hidden ? unplacedNote : `${unplacedNote} Showing its original target.` }),
  };
}
