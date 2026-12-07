import { LINK_READ_MARKDOWN_BYTES, type LinkRead, type PlacementLocation, type Target } from "@recense/contract";
import { type LinkContent, threadCommentMarkdown, threadTargetMarkdown } from "@recense/core";
import { and, eq, gt } from "drizzle-orm";
import { commentOrder } from "../../db/repo/thread-access.ts";
import { comments, placements, threads } from "../../db/schema.ts";
import { ApiError } from "../http/errors.ts";
import { type ReadContext, type Revision, readTopic, readWriteup } from "./sources.ts";

async function threadWhere(
  ctx: ReadContext,
  revisionId: string,
  place: PlacementLocation | Target,
): Promise<LinkRead["where"]> {
  switch (place.kind) {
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
      return { area: "writeup", section: (await readTopic(ctx, revisionId, place.slug))?.title ?? place.slug };
    case "writeup-span": {
      const { sections } = await readWriteup(ctx, revisionId);
      const section = sections.find((s) => s.blocks.some((b) => b.id === place.blockId));
      if (!section) throw new ApiError("not_found");
      return { area: "writeup", section: section.label };
    }
  }
}

export async function readThread(
  ctx: ReadContext,
  reviewId: string,
  newest: Revision,
  id: string,
): Promise<LinkContent> {
  const { q, ownerId } = ctx;
  const row = await q
    .select({ thread: threads, location: placements.location })
    .from(threads)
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
  const where = await threadWhere(ctx, location ? newest.id : thread.createdRevisionId, location ?? thread.target);
  let markdown = `${threadTargetMarkdown(thread.target, where)}\n\nState: ${thread.state}`;
  // Stop loading bodies once even their UTF-16 length exceeds the UTF-8 output budget.
  let cursor = 0;
  while (markdown.length <= LINK_READ_MARKDOWN_BYTES) {
    const page = await q
      .select({
        body: comments.body,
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
      markdown += `\n\n${threadCommentMarkdown(comment)}`;
      if (markdown.length > LINK_READ_MARKDOWN_BYTES) break;
    }
    if (page.length < 32) break;
  }
  return {
    spot: "thread",
    revision: newest.seq,
    where,
    markdown,
    ...(!location && { note: `The thread has no place in revision ${newest.seq}.` }),
  };
}
