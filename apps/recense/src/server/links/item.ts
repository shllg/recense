import { type ItemRead, type ItemReadRequest, LINK_READ_RUN_MS } from "@recense/contract";
import {
  ITEM_DIFF,
  ITEM_DOCS,
  ITEM_THREADS,
  ITEM_TOPICS,
  ItemPager,
  itemHeader,
  itemThread,
  itemTopic,
} from "@recense/core";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { isQuestionOpen, revisionKind } from "../../db/repo/agent-reviews.ts";
import { requireReview } from "../../db/repo/thread-access.ts";
import { files, questionSets, revisionQuestions, revisions, threads, topics } from "../../db/schema.ts";
import { ApiError } from "../http/errors.ts";
import { boundedLinkRun } from "./read.ts";
import { blobBytes, type ReadContext, type Revision, writeupBytes } from "./sources.ts";
import { readThread } from "./thread.ts";
import type { ItemWork } from "./work.ts";

type AddPart = (markdown: string) => boolean;

async function readThreads(ctx: ReadContext, reviewId: string, revision: Revision, add: AddPart) {
  const { q, ownerId } = ctx;
  const order = sql<number>`${threads}.rowid`;
  let cursor = 0;
  for (;;) {
    const rows = await q
      .select({ id: threads.id, ord: order })
      .from(threads)
      .where(and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId), gt(order, cursor)))
      .orderBy(order)
      .limit(32);
    if (!cursor && rows.length && add(ITEM_THREADS)) return;
    for (const row of rows) {
      cursor = row.ord;
      if (add(itemThread(row.id))) return;
      let complete = false;
      const content = await readThread(ctx, reviewId, revision, row.id, (part) => {
        complete = add(part);
        return complete;
      });
      if (complete || (content.note && add(content.note))) return;
    }
    if (rows.length < 32) return;
  }
}

async function readParts(
  ctx: ReadContext,
  reviewId: string,
  revision: Revision & Pick<ItemRead, "kind">,
  write: AddPart,
) {
  const { q, ownerId } = ctx;
  const { id, seq, kind } = revision;
  const add = (part: string) => part !== "" && (write("\n\n") || write(part));
  const format = async (work: ItemWork) => {
    const result = await ctx.run(work);
    if (result.kind !== "item-markdown") throw new ApiError("internal");
    return result.markdown;
  };

  if (kind === "review") {
    const bytes = await writeupBytes(ctx, id);
    if (bytes && add(await format({ kind: "item-writeup", bytes, seq }))) return;
  }

  // The revision id comes from the owner's review. Load only file metadata here,
  // leaving each doc and each diff side in the blob store until its turn.
  const rows = await q
    .select({
      path: files.path,
      oldPath: files.oldPath,
      role: files.role,
      topic: files.topicSlug,
      status: files.status,
      flag: files.flag,
      media: files.mediaType,
      rendered: files.renderedBlob,
      old: files.oldBlob,
      next: files.newBlob,
    })
    .from(files)
    .where(and(eq(files.ownerId, ownerId), eq(files.revisionId, id), inArray(files.role, ["doc", "diff"])))
    .orderBy(files.ord);
  const ranked = await q
    .select({ slug: topics.slug, title: topics.title, summary: topics.summary })
    .from(topics)
    .where(and(eq(topics.ownerId, ownerId), eq(topics.revisionId, id)))
    .orderBy(topics.importance, sql`${topics}.rowid`);
  if (ranked.length && add(ITEM_TOPICS)) return;
  for (const topic of ranked) {
    const paths = rows.filter((file) => file.topic === topic.slug).map((file) => file.path);
    if (add(itemTopic(topic, paths))) return;
  }

  const docs = rows.filter((file) => file.role === "doc");
  if (docs.length && add(ITEM_DOCS)) return;
  for (const doc of docs) {
    // Every file and question set has a heading. Its separator alone can
    // establish that another page exists before we read the blob.
    if (write("\n\n")) return;
    const formatName = doc.media === "text/html" ? "html" : doc.media === "text/plain" ? "source" : "markdown";
    const hash = formatName === "html" ? doc.next : doc.rendered;
    if (formatName === "html" && !hash) throw new ApiError("not_found");
    const bytes = hash ? await blobBytes(ctx, hash) : null;
    if (write(await format({ kind: "item-doc", path: doc.path, format: formatName, bytes }))) return;
  }

  const diffs = kind === "review" ? rows.filter((file) => file.role === "diff") : [];
  if (diffs.length && add(ITEM_DIFF)) return;
  for (const file of diffs) {
    if (write("\n\n")) return;
    const old = !file.flag && file.old ? await blobBytes(ctx, file.old) : null;
    const next = !file.flag && file.next ? await blobBytes(ctx, file.next) : null;
    if (write(await format({ kind: "item-diff", file, old, next }))) return;
  }

  const set = await q
    .select({ hash: questionSets.renderedBlob })
    .from(questionSets)
    .where(and(eq(questionSets.ownerId, ownerId), eq(questionSets.reviewId, reviewId), eq(questionSets.revisionId, id)))
    .get();
  if (set?.hash) {
    if (write("\n\n")) return;
    const states = await q
      .select({ id: revisionQuestions.questionId, open: isQuestionOpen })
      .from(revisionQuestions)
      .where(
        and(
          eq(revisionQuestions.ownerId, ownerId),
          eq(revisionQuestions.reviewId, reviewId),
          eq(revisionQuestions.revisionId, id),
        ),
      )
      .orderBy(revisionQuestions.position);
    if (write(await format({ kind: "item-questions", bytes: await blobBytes(ctx, set.hash), states }))) return;
  }
  await readThreads(ctx, reviewId, revision, add);
}

export async function readReviewItem(
  db: Omit<ReadContext, "run">,
  reviewId: string,
  request: ItemReadRequest,
  run: ReadContext["run"],
): Promise<ItemRead> {
  const deadline = performance.now() + LINK_READ_RUN_MS;
  const checkTime = () => {
    if (performance.now() >= deadline) throw new ApiError("too_large", "item_read_timeout");
  };
  const ctx = { ...db, run: boundedLinkRun(run, deadline) };
  const { ownerId, q } = ctx;
  const { title } = await requireReview(ownerId, q, reviewId, undefined, false);
  const owned = and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviewId));
  const fields = { id: revisions.id, seq: revisions.seq, base: revisions.base, kind: revisionKind };
  const latest = await q.select(fields).from(revisions).where(owned).orderBy(desc(revisions.seq)).limit(1).get();
  if (!latest || (request.linkedRevision ?? 0) > latest.seq || (request.revision ?? 0) > latest.seq)
    throw new ApiError("not_found");
  const shown =
    request.revision === undefined || request.revision === latest.seq
      ? latest
      : await q
          .select(fields)
          .from(revisions)
          .where(and(owned, eq(revisions.seq, request.revision)))
          .get();
  if (!shown) throw new ApiError("not_found");

  const info = { title, kind: shown.kind, revision: shown.seq, latestRevision: latest.seq };
  const pager = new ItemPager(request.page ?? 1);
  pager.add(itemHeader(info));
  await readParts(ctx, reviewId, shown, (part) => {
    checkTime();
    return pager.add(part);
  });
  checkTime();
  const page = pager.finish();
  if (!page) throw new ApiError("not_found");
  return {
    reviewId,
    spot: "item",
    ...info,
    ...page,
    ...(request.linkedRevision !== undefined && { linkedRevision: request.linkedRevision }),
    ...(shown.seq < latest.seq && { note: `Revision ${latest.seq} is newer than revision ${shown.seq} shown here.` }),
  };
}
