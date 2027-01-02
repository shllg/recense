import { createHash } from "node:crypto";
import {
  type AgentReviewDiff,
  AgentReviewList,
  type AgentReviewQuery,
  diffImageType,
  type ItemKindKey,
  LIMITS,
  NEEDS_YOU_PATH,
  tagNameKey,
} from "@recense/contract";
import { and, asc, desc, eq, exists, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Principal } from "../../server/auth/principal.ts";
import { yieldToLoop } from "../../server/pacing.ts";
import type { Db, Queries } from "../client.ts";
import {
  comments,
  deliveries,
  diffImages,
  files,
  itemTags,
  picks,
  reviews,
  revisions,
  sends,
  tags,
  threads,
} from "../schema.ts";

import { listItemTags } from "./item-tags.ts";

// Shared by the agent reader and inbox. Both expressions are correlated with
// the selected revision, including when a reader pins an older revision.
const hasQuestionSet = sql`exists(select 1 from question_sets qs where qs.owner_id=revisions.owner_id and qs.revision_id=revisions.id)`;
const hasDoc = sql`exists(select 1 from files f where f.owner_id=revisions.owner_id and f.revision_id=revisions.id and f.role='doc')`;
const publicationKind = sql`case when ${hasQuestionSet} and not ${hasDoc} then 'ask' else 'publish' end`;
export const revisionKind =
  sql<ItemKindKey>`case when ${revisions.writeupEmpty} and ${revisions.base} is null then ${publicationKind} else 'review' end`.as(
    "kind",
  );

const threadComments = sql`threads t join comments c on c.owner_id=t.owner_id and c.review_id=t.review_id and c.thread_id=t.id`;
const commentSend = sql`left join sends s on s.owner_id=c.owner_id and s.review_id=c.review_id and s.id=c.send_id`;
const sameReview = sql`t.owner_id=revision_questions.owner_id and t.review_id=revision_questions.review_id`;
const answer = sql`t.question_id=revision_questions.question_id and c.author='user' and (c.send_id is null or s.revision_id=revision_questions.revision_id)`;
// CommentText allows only nonblank text or "". Like publicAnswer, restore a matching draft's
// set-aside choice only if the viewed revision still offers its id and label.
const offersDroppedChoice = sql`exists(select 1 from json_each(c.answer, '$.dropped') dropped, json_each(revision_questions.options) offered where json_extract(dropped.value, '$.id') = json_extract(offered.value, '$.id') and json_extract(dropped.value, '$.label') = json_extract(offered.value, '$.label'))`;
const answersRow = sql`revision_questions.needs_you is null or c.body <> '' or (revision_questions.type <> 'text' and (json_array_length(c.answer, '$.choices') > 0 or (c.send_id is null and json_extract(c.answer, '$.fingerprint') = revision_questions.fingerprint and json_array_length(c.answer, '$.dropped') > 0 and ${offersDroppedChoice})))`;
function questionOpen(sentOnly: boolean) {
  const sent = sentOnly ? sql`and c.send_id is not null` : sql``;
  return sql<number>`not exists(select 1 from ${threadComments} ${commentSend} where ${sameReview} and ${answer} ${sent} and (${answersRow}))`;
}

export const isQuestionOpen = questionOpen(false);
// A draft made after approval is private and cannot change the hand-off.
export const isQuestionOpenForHandoff = questionOpen(true);

export async function overriddenPicks(ownerId: string, q: Queries, reviewId: string) {
  const original = alias(sends, "original_send");
  const other = alias(picks, "other_pick");
  // Only a later Send overrides a decision. Picks followed together stand together.
  const laterSend = and(
    eq(sends.ownerId, ownerId),
    eq(sends.reviewId, reviewId),
    sql`${sends}.rowid > ${original}.rowid`,
  );
  const laterAnswer = q
    .select({ id: comments.id })
    .from(threads)
    .innerJoin(
      comments,
      and(eq(comments.ownerId, ownerId), eq(comments.reviewId, reviewId), eq(comments.threadId, threads.id)),
    )
    .innerJoin(sends, and(laterSend, eq(sends.id, comments.sendId)))
    .where(
      and(
        eq(threads.ownerId, ownerId),
        eq(threads.reviewId, reviewId),
        eq(threads.questionId, picks.questionId),
        sql`json_extract(${threads.target}, '$.path') <> ${NEEDS_YOU_PATH}`,
        eq(comments.author, "user"),
      ),
    );
  const laterPick = q
    .select({ id: other.commentId })
    .from(other)
    .innerJoin(sends, and(laterSend, eq(sends.id, other.sendId)))
    .where(and(eq(other.ownerId, ownerId), eq(other.reviewId, reviewId), eq(other.questionId, picks.questionId)));
  const overrides = await q
    .select({ id: picks.commentId })
    .from(picks)
    .innerJoin(
      original,
      and(eq(original.ownerId, ownerId), eq(original.reviewId, reviewId), eq(original.id, picks.sendId)),
    )
    .where(and(eq(picks.ownerId, ownerId), eq(picks.reviewId, reviewId), or(exists(laterAnswer), exists(laterPick))));
  return new Set(overrides.map(({ id }) => id));
}

type DiffRow = Pick<
  typeof files.$inferSelect,
  "oldPath" | "status" | "oldBlob" | "newBlob" | "oldHash" | "newHash" | "flag"
> & {
  path: string | null;
  oldImageBlob: string | null;
  newImageBlob: string | null;
  oldImageFlag: typeof diffImages.$inferSelect.flag;
  newImageFlag: typeof diffImages.$inferSelect.flag;
};

type HashOnlySide = AgentReviewDiff["hashOnly"][number];

const LINE_END = Buffer.from("\n");

function sideValue(row: DiffRow, side: "old" | "new", sidePath: string) {
  const old = side === "old";
  const inStatus = row.status !== (old ? "added" : "deleted");
  const text = old ? row.oldBlob : row.newBlob;
  const hash = old ? row.oldHash : row.newHash;
  const image = old ? row.oldImageBlob : row.newImageBlob;
  const imageFlag = old ? row.oldImageFlag : row.newImageFlag;
  if (!inStatus) {
    const unexpected = text !== null || image !== null || imageFlag !== null || hash !== null;
    return { plain: unexpected ? "unexpected" : null, recorded: null };
  }
  if (hash !== null && image !== null && hash !== image) return { plain: "unexpected", recorded: null };
  if (imageFlag !== null) return { plain: imageFlag, recorded: hash };
  if (image === null) return { plain: text ?? row.flag, recorded: text === null ? hash : null };
  if (text !== null && text !== image) return { plain: "unexpected", recorded: null };
  if (text === null && diffImageType(sidePath) === "image/svg+xml")
    return { plain: row.flag ?? "unexpected", recorded: hash };
  return { plain: image, recorded: null };
}

function sideLine(path: string, side: HashOnlySide["side"], value: string): Buffer {
  return Buffer.concat([Buffer.from(`${path}\t${side}\t${value}`), LINE_END]);
}

export async function revisionDiff(rows: readonly DiffRow[], signal?: AbortSignal): Promise<AgentReviewDiff | null> {
  if (signal?.aborted) return null;
  const plainLines: Buffer[] = [];
  const hashLines: Buffer[] = [];
  const recordedSides = new Map<Buffer, HashOnlySide>();
  let processed = 0;
  for (const row of rows) {
    // The left join produces a single null path for a revision without diff files.
    if (row.path === null) continue;
    for (const side of ["old", "new"] as const) {
      const sidePath = side === "old" ? (row.oldPath ?? row.path) : row.path;
      const { plain, recorded } = sideValue(row, side, sidePath);
      const line = plain === null ? null : sideLine(sidePath, side, plain);
      if (line) plainLines.push(line);
      if (recorded !== null) {
        const hashLine = sideLine(sidePath, side, recorded);
        hashLines.push(hashLine);
        recordedSides.set(hashLine, { path: sidePath, side });
      } else if (line) {
        hashLines.push(line);
      }
    }
    if (++processed % 500 === 0) {
      await yieldToLoop("agent-review-diff");
      if (signal?.aborted) return null;
    }
  }
  const hashOnly: HashOnlySide[] = [];
  let hashed = 0;
  async function digestLines(lines: Buffer[]) {
    const hash = createHash("sha256");
    for (const line of lines.sort(Buffer.compare)) {
      hash.update(line);
      const side = recordedSides.get(line);
      if (side) hashOnly.push(side);
      if (++hashed % 500 === 0) {
        await yieldToLoop("agent-review-diff");
        if (signal?.aborted) return null;
      }
    }
    return hash.digest("hex");
  }
  const digest = await digestLines(plainLines);
  if (digest === null || signal?.aborted) return null;
  if (!recordedSides.size) return { files: processed, digest, hashDigest: digest, hashOnly: [] };
  const hashDigest = await digestLines(hashLines);
  if (hashDigest === null || signal?.aborted) return null;
  return { files: processed, digest, hashDigest, hashOnly };
}

async function readRevisionDiff(
  db: Db,
  ownerId: string,
  revisionId: string,
  signal?: AbortSignal,
): Promise<AgentReviewDiff | null> {
  const oldImage = alias(diffImages, "old_image");
  const newImage = alias(diffImages, "new_image");
  const rows = await db.read((q) =>
    q
      .select({
        path: files.path,
        oldPath: files.oldPath,
        status: files.status,
        oldBlob: files.oldBlob,
        newBlob: files.newBlob,
        oldHash: files.oldHash,
        newHash: files.newHash,
        flag: files.flag,
        oldImageBlob: oldImage.blob,
        oldImageFlag: oldImage.flag,
        newImageBlob: newImage.blob,
        newImageFlag: newImage.flag,
      })
      .from(revisions)
      .leftJoin(
        files,
        and(eq(files.ownerId, revisions.ownerId), eq(files.revisionId, revisions.id), eq(files.role, "diff")),
      )
      .leftJoin(
        oldImage,
        and(eq(oldImage.ownerId, files.ownerId), eq(oldImage.fileId, files.id), eq(oldImage.side, "old")),
      )
      .leftJoin(
        newImage,
        and(eq(newImage.ownerId, files.ownerId), eq(newImage.fileId, files.id), eq(newImage.side, "new")),
      )
      .where(and(eq(revisions.ownerId, ownerId), eq(revisions.id, revisionId)))
      .all(),
  );
  return rows.length ? revisionDiff(rows, signal) : null;
}

/**
 * Lists the owner's reviews published from the token's instance, newest first. A token without
 * an instance sees an empty list. The optional exact head (newest or approved) and key filters
 * apply before the row limit. Each listed revision carries its number, head and code diff summary.
 * A Send on the newest open revision passes the turn to the agent unless set aside. An answer
 * waits until set aside or confirmed. An older approval counts only during a live delivery lease.
 * The list reads no comment, writeup or doc content and writes nothing.
 */
export async function listAgentReviews(
  db: Db,
  principal: Principal,
  baseUrl: string,
  query: AgentReviewQuery = {},
  { now = Date.now(), signal }: { now?: number; signal?: AbortSignal } = {},
): Promise<AgentReviewList> {
  if (principal.instanceId === null) return { items: [] };
  const instanceId = principal.instanceId;
  const newest = alias(revisions, "newest");
  const approved = alias(revisions, "approved");
  const { rows, assigned } = await db.readSnapshot(async (q) => {
    const taggedItems =
      query.tag === undefined
        ? undefined
        : q
            .select({ id: itemTags.itemId })
            .from(itemTags)
            .innerJoin(tags, and(eq(tags.ownerId, principal.ownerId), eq(tags.id, itemTags.tagId)))
            .where(and(eq(itemTags.ownerId, principal.ownerId), eq(tags.nameKey, tagNameKey(query.tag))));
    const rows = await q
      .select({
        id: reviews.id,
        title: reviews.title,
        branch: reviews.branch,
        state: reviews.state,
        movedToUrl: reviews.movedToUrl,
        updatedAt: reviews.updatedAt,
        newestId: newest.id,
        newestSeq: newest.seq,
        newestHead: newest.head,
        newestSent: sql<boolean>`exists (select 1 from ${sends} s where s.owner_id = ${reviews.ownerId} and s.review_id = ${reviews.id} and s.revision_id = ${newest.id} and s.set_aside_at is null)`,
        // 'go' sorts after 'approve', so max prefers a Go as take does and returns null for no rows.
        answerKind: sql<
          typeof sends.$inferSelect.kind | null
        >`(select max(s.kind) from ${sends} s left join ${deliveries} d on d.owner_id = s.owner_id and d.review_id = s.review_id and d.id = s.delivery_id where s.owner_id = ${reviews.ownerId} and s.review_id = ${reviews.id} and s.kind in ('go', 'approve') and s.set_aside_at is null and d.confirmed_at is null and (s.kind = 'go' or s.revision_id = ${newest.id} or d.lease_until >= ${now}))`,
        approvedId: approved.id,
        approvedSeq: approved.seq,
        approvedHead: approved.head,
      })
      .from(reviews)
      .leftJoin(
        newest,
        and(
          eq(newest.ownerId, reviews.ownerId),
          eq(newest.reviewId, reviews.id),
          eq(
            newest.seq,
            sql`(select max(r.seq) from ${revisions} r where r.owner_id = ${reviews.ownerId} and r.review_id = ${reviews.id})`,
          ),
        ),
      )
      .leftJoin(
        approved,
        and(
          eq(approved.ownerId, reviews.ownerId),
          eq(approved.reviewId, reviews.id),
          eq(approved.id, reviews.approvedRevision),
        ),
      )
      .where(
        and(
          eq(reviews.ownerId, principal.ownerId),
          eq(reviews.originInstanceId, instanceId),
          isNull(reviews.binnedAt),
          taggedItems && inArray(reviews.id, taggedItems),
          query.key === undefined ? undefined : eq(reviews.reviewKey, query.key),
          query.head === undefined ? undefined : or(eq(approved.head, query.head), eq(newest.head, query.head)),
        ),
      )
      .orderBy(desc(reviews.updatedAt), asc(reviews.id))
      .limit(LIMITS.agentReviews)
      .all();
    const assigned = await listItemTags(
      principal.ownerId,
      q,
      rows.map((row) => row.id),
    );
    return { rows, assigned };
  });
  const diffs = new Map<string, AgentReviewDiff | null>();
  if (query.diff !== "0") {
    const revisionIds = rows.flatMap((row) => (row.movedToUrl === null ? [row.newestId, row.approvedId] : []));
    for (const id of new Set(revisionIds)) {
      if (id === null) continue;
      if (diffs.size) await yieldToLoop("agent-review-diff");
      if (signal?.aborted) break;
      const diff = await readRevisionDiff(db, principal.ownerId, id, signal);
      if (signal?.aborted) break;
      diffs.set(id, diff);
    }
  }
  return AgentReviewList.parse({
    items: rows.map((row) => ({
      id: row.id,
      title: row.title,
      tags: assigned.get(row.id) ?? [],
      branch: row.branch,
      state: row.state,
      turn: row.state !== "open" || row.newestId === null ? null : row.newestSent ? "agent" : "reviewer",
      answerWaiting: row.movedToUrl === null ? row.answerKind !== null : null,
      answerKind: row.movedToUrl === null ? row.answerKind : null,
      newest:
        row.newestId === null ? null : { revision: row.newestSeq, head: row.newestHead, diff: diffs.get(row.newestId) },
      approved:
        row.approvedId === null
          ? null
          : { revision: row.approvedSeq, head: row.approvedHead, diff: diffs.get(row.approvedId) },
      updatedAt: new Date(row.updatedAt).toISOString(),
      url: `${baseUrl}/r/${row.id}`,
    })),
  });
}
