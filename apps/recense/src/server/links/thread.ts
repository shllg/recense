import {
  answerLine,
  hidesWriteupBlock,
  LINK_READ_MARKDOWN_BYTES,
  type LinkRead,
  type PlacementLocation,
  type Target,
} from "@recense/contract";
import { type LinkContent, threadCommentMarkdown, threadTargetMarkdown } from "@recense/core";
import { and, eq, gt } from "drizzle-orm";
import { readHandoffAnswers } from "../../db/repo/questions.ts";
import { commentOrder } from "../../db/repo/thread-access.ts";
import { comments, placements, revisions, threads } from "../../db/schema.ts";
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
  addPart?: (markdown: string) => boolean,
): Promise<LinkContent> {
  const { q, ownerId } = ctx;
  const row = await q
    .select({ thread: threads, location: placements.location, createdSeq: revisions.seq })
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
    : threadTargetMarkdown(thread.target, where, location, addPart !== undefined);
  let markdown = `${on}\n\nState: ${thread.state}`;
  // Whole items stream the same paragraphs directly to their pager. A spot
  // stops once even its UTF-16 length exceeds the UTF-8 output budget.
  let done = addPart?.(markdown);
  const handoffAnswer = readHandoffAnswers(ownerId, q, reviewId);
  let cursor = 0;
  while (!done && markdown.length <= LINK_READ_MARKDOWN_BYTES) {
    const page = await q
      .select({
        body: comments.body,
        answer: comments.answer,
        author: comments.author,
        outcome: comments.outcome,
        sendId: comments.sendId,
        ord: commentOrder,
      })
      .from(comments)
      .where(
        and(
          eq(comments.ownerId, ownerId),
          eq(comments.reviewId, reviewId),
          eq(comments.threadId, id),
          gt(commentOrder, cursor),
        ),
      )
      .orderBy(commentOrder)
      .limit(32);
    for (const comment of page) {
      cursor = comment.ord;
      const choiceLine =
        comment.answer && thread.questionId
          ? answerLine(await handoffAnswer(thread.questionId, comment.answer, "", newest.id))
          : undefined;
      const part = threadCommentMarkdown(comment, choiceLine);
      if (addPart) done = addPart(part);
      else markdown += `\n\n${part}`;
      if (done || markdown.length > LINK_READ_MARKDOWN_BYTES) break;
    }
    if (page.length < 32) break;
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
