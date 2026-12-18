import {
  type ItemRead,
  type ItemReadRequest,
  type ItemThreadKey,
  LINK_READ_RUN_MS,
  parseItemReadCursor,
} from "@recense/contract";
import {
  ITEM_DIFF,
  ITEM_DOCS,
  ITEM_QUESTION_STATUS,
  ITEM_THREADS,
  ITEM_TOPICS,
  ItemPager,
  itemHeader,
  itemQuestionStatus,
  itemThread,
  itemTopic,
  itemUnits,
} from "@recense/core";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { isQuestionOpen, revisionKind } from "../../db/repo/agent-reviews.ts";
import { requireReview } from "../../db/repo/thread-access.ts";
import { files, questionSets, revisionQuestions, revisions, threads, topics } from "../../db/schema.ts";
import { ApiError } from "../http/errors.ts";
import { boundedLinkRun } from "./read.ts";
import { blobBytes, type ReadContext, type Revision, writeupBytes } from "./sources.ts";
import { readThread } from "./thread.ts";
import type { ItemWork } from "./work.ts";

type Part = () => string[] | Promise<string[]>;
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
    return result.units;
  };

  if (kind === "review") {
    parts.push(async () => {
      const bytes = await writeupBytes(ctx, id);
      return bytes ? format({ kind: "item-writeup", bytes, seq }) : [];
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
  if (ranked.length) parts.push(() => [ITEM_TOPICS]);
  for (const topic of ranked) {
    parts.push(() => {
      const paths = rows.filter((file) => file.topic === topic.slug).map((file) => file.path);
      return itemUnits(itemTopic(topic, paths));
    });
  }

  const docs = rows.filter((file) => file.role === "doc");
  if (docs.length) parts.push(() => [ITEM_DOCS]);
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
  if (diffs.length) parts.push(() => [ITEM_DIFF]);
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
    parts.push(() => [ITEM_QUESTION_STATUS]);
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

const HEAD = { createdAt: 0, id: "00000000-0000-0000-0000-000000000000" };
const NOTE = { createdAt: Number.MAX_SAFE_INTEGER, id: "ffffffff-ffff-ffff-ffff-ffffffffffff" };

async function readThreads(
  ctx: ReadContext,
  reviewId: string,
  revision: Revision,
  heading: number,
  start: { part: number; unit: number | ItemThreadKey },
  pager: ItemPager,
  checkTime: () => void,
) {
  // The heading has its own numeric part. The following part holds all
  // threads, so its number depends only on the pinned revision.
  const part = heading + 1;
  const key = typeof start.unit === "number" ? undefined : start.unit;
  if (start.part > part || (start.part === part && !key)) throw new ApiError("not_found");
  if (start.part === heading && start.unit !== 0) throw new ApiError("not_found");
  const { q, ownerId } = ctx;
  const order = sql`(${threads.createdAt}, ${threads.id})`;
  let seek = key ? sql`${order} >= (${key.threadTime}, ${key.threadId})` : undefined;
  let first = true;
  for (;;) {
    checkTime();
    const rows = await q
      .select({ id: threads.id, createdAt: threads.createdAt })
      .from(threads)
      .where(and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId), seek))
      .orderBy(threads.createdAt, threads.id)
      .limit(32);
    if (first) {
      if (!rows.length && start.part >= heading) throw new ApiError("not_found");
      if (rows.length && !key && pager.add(heading, 0, ITEM_THREADS)) return;
      first = false;
    }
    for (const row of rows) {
      const resume = key?.threadTime === row.createdAt && key.threadId === row.id ? key : undefined;
      const add = (markdown: string, comment = HEAD) => {
        checkTime();
        if (comment === HEAD && resume && (resume.commentTime !== 0 || resume.commentId !== HEAD.id)) return false;
        const id = [row.createdAt, row.id, comment.createdAt, comment.id].join("-");
        const same = resume?.commentTime === comment.createdAt && resume.commentId === comment.id;
        const units = itemUnits(comment === HEAD ? [itemThread(row.id), markdown].join(GAP) : markdown);
        // An edited draft may now have fewer pieces. Never apply a stale
        // piece index to the next surviving comment or thread.
        for (const [i, unit] of units.entries()) {
          if (same && i < resume.piece) continue;
          if (pager.add(part, i ? `${id}-${i}` : id, unit)) return true;
        }
        return false;
      };
      const content = await readThread(ctx, reviewId, revision, row.id, { start: resume, add });
      if (pager.next || (content.note && add(content.note, NOTE))) return;
    }
    const last = rows.at(-1);
    if (!last || rows.length < 32) return;
    seek = sql`${order} > (${last.createdAt}, ${last.id})`;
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
  const start = cursor ?? { page: 1, part: 0, unit: 0 };
  if (start.part === 0 && start.page !== 1) throw new ApiError("not_found");
  const parts = await itemParts(ctx, reviewId, shown, () => [itemHeader(info)]);
  const pager = new ItemPager();
  for (const [part, format] of parts.entries()) {
    if (part < start.part) continue;
    checkTime();
    const index = part === start.part ? start.unit : 0;
    if (typeof index !== "number") throw new ApiError("not_found");
    const units = await format();
    if (part === start.part && index >= units.length) throw new ApiError("not_found");
    for (const [i, unit] of units.entries()) {
      if (i >= index && pager.add(part, i, unit)) break;
    }
    if (pager.next) break;
  }
  if (!pager.next) await readThreads(ctx, reviewId, shown, parts.length, start, pager, checkTime);
  checkTime();
  const { next } = pager;
  if (next && !Number.isSafeInteger(start.page + 1)) throw new ApiError("not_found");
  const markdown = pager.finish();
  if (!markdown) throw new ApiError("not_found");
  return {
    reviewId,
    spot: "item",
    ...info,
    page: start.page,
    markdown,
    ...(next && { next: `${shown.seq}.${start.page + 1}.${next.part}.${next.unit}` }),
    ...(request.linkedRevision !== undefined && { linkedRevision: request.linkedRevision }),
    ...(shown.seq < latest.seq && { note: `Revision ${latest.seq} is newer than revision ${shown.seq} shown here.` }),
  };
}
