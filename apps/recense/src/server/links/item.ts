import { type ItemRead, type ItemReadRequest, LINK_READ_RUN_MS, parseItemReadCursor } from "@recense/contract";
import {
  ITEM_DIFF,
  ITEM_DOCS,
  ITEM_THREADS,
  ITEM_TOPICS,
  ItemPager,
  itemHeader,
  itemQuestionStatus,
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

type Part = () => string | Promise<string>;
// A plain string keeps the agent graph scan free of multiline templates.
const GAP = "\n\n";

async function itemParts(
  ctx: ReadContext,
  reviewId: string,
  revision: Revision & Pick<ItemRead, "kind">,
  header: Part,
) {
  const parts: Part[] = [header];
  const { q, ownerId } = ctx;
  const { id, seq, kind } = revision;
  const format = async (work: ItemWork) => {
    const result = await ctx.run(work);
    if (result.kind !== "item-markdown") throw new ApiError("internal");
    return result.markdown;
  };

  if (kind === "review") {
    parts.push(async () => {
      const bytes = await writeupBytes(ctx, id);
      return bytes ? format({ kind: "item-writeup", bytes, seq }) : "";
    });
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
  if (ranked.length) parts.push(() => ITEM_TOPICS);
  for (const topic of ranked) {
    parts.push(() => {
      const paths = rows.filter((file) => file.topic === topic.slug).map((file) => file.path);
      return itemTopic(topic, paths);
    });
  }

  const docs = rows.filter((file) => file.role === "doc");
  if (docs.length) parts.push(() => ITEM_DOCS);
  for (const doc of docs) {
    parts.push(async () => {
      const kind = doc.media === "text/html" ? "html" : doc.media === "text/plain" ? "source" : "markdown";
      const hash = kind === "html" ? doc.next : doc.rendered;
      if (kind === "html" && !hash) throw new ApiError("not_found");
      const bytes = hash ? await blobBytes(ctx, hash) : null;
      return format({ kind: "item-doc", path: doc.path, format: kind, bytes });
    });
  }

  const diffs = kind === "review" ? rows.filter((file) => file.role === "diff") : [];
  if (diffs.length) parts.push(() => ITEM_DIFF);
  for (const file of diffs) {
    parts.push(async () => {
      const old = file.old ? await blobBytes(ctx, file.old) : null;
      const next = file.next ? await blobBytes(ctx, file.next) : null;
      return format({ kind: "item-diff", file, old, next });
    });
  }

  const set = await q
    .select({ hash: questionSets.renderedBlob })
    .from(questionSets)
    .where(and(eq(questionSets.ownerId, ownerId), eq(questionSets.reviewId, reviewId), eq(questionSets.revisionId, id)))
    .get();
  if (set?.hash) {
    const hash = set.hash;
    parts.push(async () => format({ kind: "item-questions", bytes: await blobBytes(ctx, hash) }));
    parts.push(async () => {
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
      return itemQuestionStatus(states);
    });
  }
  return parts;
}

async function readParts(
  ctx: ReadContext,
  reviewId: string,
  revision: Revision,
  parts: Part[],
  start: number,
  pager: ItemPager,
  checkTime: () => void,
) {
  for (let part = start; part < parts.length; part++) {
    checkTime();
    const format = parts[part];
    if (!format) throw new ApiError("not_found");
    // All parts after the optional writeup have a heading. Their separator
    // can fill the page before we open the next file or start another job.
    if (part > 1 && pager.add(part, GAP, true)) return;
    const markdown = await format();
    if (pager.add(part, part === 1 && markdown ? `${GAP}${markdown}` : markdown)) return;
  }

  // The pinned revision fixes indices 0..parts.length-1. Reserve parts.length
  // for the threads heading, then add each thread's rowid to that base. A
  // deleted row leaves a gap, so later threads keep their cursor positions.
  const heading = parts.length;
  const { q, ownerId } = ctx;
  const order = sql<number>`${threads}.rowid`;
  let cursor = Math.max(0, start - heading - 1);
  let first = true;
  for (;;) {
    checkTime();
    const rows = await q
      .select({ id: threads.id, ord: order })
      .from(threads)
      .where(and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId), gt(order, cursor)))
      .orderBy(order)
      .limit(32);
    if (first) {
      if (!rows.length && start >= heading) throw new ApiError("not_found");
      if (rows.length && start <= heading && pager.add(heading, `${GAP}${ITEM_THREADS}`)) return;
      first = false;
    }
    for (const row of rows) {
      cursor = row.ord;
      const part = heading + row.ord;
      let complete = false;
      const add = (paragraph: string) => {
        checkTime();
        complete = pager.add(part, `${GAP}${paragraph}`, true);
        return complete;
      };
      if (add(itemThread(row.id))) return;
      const content = await readThread(ctx, reviewId, revision, row.id, add);
      if (complete || (content.note && add(content.note))) return;
    }
    if (rows.length < 32) return;
  }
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
  const cursor = request.next ? parseItemReadCursor(request.next) : undefined;
  if (!latest || (request.linkedRevision ?? 0) > latest.seq || (cursor?.revision ?? 0) > latest.seq)
    throw new ApiError("not_found");
  const shown =
    !cursor || cursor.revision === latest.seq
      ? latest
      : await q
          .select(fields)
          .from(revisions)
          .where(and(owned, eq(revisions.seq, cursor.revision)))
          .get();
  if (!shown) throw new ApiError("not_found");

  const info = { title, kind: shown.kind, revision: shown.seq, latestRevision: latest.seq };
  const start = cursor ?? { page: 1, part: 0, offset: 0 };
  if (start.part === 0 && start.page !== 1) throw new ApiError("not_found");
  const parts = await itemParts(ctx, reviewId, shown, () => itemHeader(info));
  const pager = new ItemPager(start);
  await readParts(ctx, reviewId, shown, parts, start.part, pager, checkTime);
  checkTime();
  const result = pager.finish();
  if ("error" in result) throw new ApiError(result.error);
  const { markdown, next } = result;
  if (next && !Number.isSafeInteger(start.page + 1)) throw new ApiError("not_found");
  return {
    reviewId,
    spot: "item",
    ...info,
    page: start.page,
    markdown,
    ...(next && { next: `${shown.seq}.${start.page + 1}.${next.part}.${next.offset}` }),
    ...(request.linkedRevision !== undefined && { linkedRevision: request.linkedRevision }),
    ...(shown.seq < latest.seq && { note: `Revision ${latest.seq} is newer than revision ${shown.seq} shown here.` }),
  };
}
