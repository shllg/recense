import { randomUUID } from "node:crypto";
import {
  answerLine,
  DEFAULT_MODE,
  type HandoffAnswer,
  type HandoffComment,
  LEASE_SECONDS,
  LIMITS,
  MODE_LABELS,
  type TakeAccept,
  type UnplacedReason,
  type WaitResult,
} from "@recense/contract";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { Db, Queries } from "../../db/client.ts";
import { isQuestionOpenForHandoff } from "../../db/repo/agent-reviews.ts";
import { pruneDraftChoices, publicAnswer, readHandoffAnswers } from "../../db/repo/questions.ts";
import { snoozeInEffect } from "../../db/repo/snooze.ts";
import { commentOrder, newestRevision, requireReview } from "../../db/repo/thread-access.ts";
import {
  comments,
  deliveries,
  placements,
  reviews,
  revisionQuestions,
  revisions,
  sends,
  threads,
} from "../../db/schema.ts";
import type { Principal } from "../auth/principal.ts";
import { ApiError } from "../http/errors.ts";
import {
  envelopeBytes,
  jsonBytes,
  loadContributorContext,
  loadHistory,
  loadPickContext,
  loadPicks,
  pendingCommentSizes,
  placementOrMissing,
  sendSizes,
} from "./payload.ts";

async function reopen(ownerId: string, q: Queries, reviewId: string, now: number, approvedRevisions: string[]) {
  if (!approvedRevisions.length) return;
  return q
    .update(reviews)
    .set({ state: "open", approvedRevision: null, approvedAt: null, updatedAt: now })
    .where(
      and(eq(reviews.ownerId, ownerId), eq(reviews.id, reviewId), inArray(reviews.approvedRevision, approvedRevisions)),
    )
    .returning({ id: reviews.id })
    .get();
}

/** Run after releasing expired leases on take, or before carrying drafts on publish. */
export async function releaseStaleApprovals(
  ownerId: string,
  q: Queries,
  reviewId: string,
  newestId: string,
  now: number,
) {
  const stale = await q
    .update(sends)
    .set({ setAsideAt: now })
    .where(
      and(
        eq(sends.ownerId, ownerId),
        eq(sends.reviewId, reviewId),
        eq(sends.kind, "approve"),
        ne(sends.revisionId, newestId),
        isNull(sends.deliveryId),
        isNull(sends.setAsideAt),
      ),
    )
    .returning({ id: sends.id, revisionId: sends.revisionId });
  if (!stale.length) return { stale, released: false };
  // Only restore the last user answer. A later Send or an existing draft supersedes the Accept.
  const released = await q
    .update(comments)
    .set({ sendId: null })
    .where(
      and(
        eq(comments.ownerId, ownerId),
        eq(comments.reviewId, reviewId),
        sql`comments.rowid in (select c.rowid from comments c
        where c.owner_id = ${ownerId} and c.review_id = ${reviewId} and c.author = 'user' and c.answer is not null
          and c.send_id in (select value from json_each(${JSON.stringify(stale.map((s) => s.id))}))
          and not exists (select 1 from comments d where d.owner_id = c.owner_id and d.review_id = c.review_id
            and d.thread_id = c.thread_id and d.author = 'user' and (d.send_id is null or d.rowid > c.rowid)))`,
      ),
    )
    .returning({ threadId: comments.threadId });
  if (released.length)
    await q
      .update(threads)
      .set({ state: "open", updatedAt: now })
      .where(
        and(
          eq(threads.ownerId, ownerId),
          eq(threads.reviewId, reviewId),
          sql`${threads.id} in (select value from json_each(${JSON.stringify(released.map((row) => row.threadId))}))`,
        ),
      );
  return { stale, released: released.length > 0 };
}

// A redelivered approval cannot speak for a row the reviewer has since answered.
// Only sent comments count here, so drafts stay private.
const latestSentAnswer = sql`not exists (select 1 from comments later
  where later.owner_id = ${comments.ownerId} and later.review_id = ${comments.reviewId}
    and later.thread_id = ${comments.threadId} and later.author = 'user'
    and later.send_id is not null and later.rowid > ${commentOrder})`;

async function approvalAnswers(ownerId: string, q: Queries, reviewId: string, deliveryId: string) {
  const rows = await q
    .select({
      questionId: revisionQuestions.questionId,
      needsYou: revisionQuestions.needsYou,
      prompt: revisionQuestions.prompt,
      type: revisionQuestions.type,
      answer: comments.answer,
      note: comments.body,
    })
    .from(sends)
    .innerJoin(
      comments,
      and(eq(comments.ownerId, ownerId), eq(comments.reviewId, reviewId), eq(comments.sendId, sends.id)),
    )
    .innerJoin(
      threads,
      and(eq(threads.ownerId, ownerId), eq(threads.reviewId, reviewId), eq(threads.id, comments.threadId)),
    )
    .innerJoin(
      revisionQuestions,
      and(
        eq(revisionQuestions.ownerId, ownerId),
        eq(revisionQuestions.reviewId, reviewId),
        eq(revisionQuestions.revisionId, sends.revisionId),
        eq(revisionQuestions.questionId, threads.questionId),
      ),
    )
    .where(
      and(
        eq(sends.ownerId, ownerId),
        eq(sends.reviewId, reviewId),
        eq(sends.deliveryId, deliveryId),
        eq(sends.kind, "approve"),
        eq(comments.author, "user"),
        latestSentAnswer,
      ),
    )
    .orderBy(revisionQuestions.position, commentOrder);
  const answers = new Map<string, HandoffAnswer>();
  for (const { questionId, needsYou, prompt, type, answer, note } of rows)
    if (needsYou && answer)
      answers.set(questionId, { questionId, needsYou, prompt, type, ...publicAnswer(answer), note });
  return [...answers.values()];
}

async function openRowRecommendations(ownerId: string, q: Queries, reviewId: string, revisionId: string) {
  const rows = await q
    .select({
      questionId: revisionQuestions.questionId,
      prompt: revisionQuestions.prompt,
      options: revisionQuestions.options,
    })
    .from(revisionQuestions)
    .where(
      and(
        eq(revisionQuestions.ownerId, ownerId),
        eq(revisionQuestions.reviewId, reviewId),
        eq(revisionQuestions.revisionId, revisionId),
        isNotNull(revisionQuestions.needsYou),
        eq(revisionQuestions.type, "one"),
        isQuestionOpenForHandoff,
      ),
    )
    .orderBy(revisionQuestions.position);
  return rows.flatMap(({ questionId, prompt, options }) => {
    const choice = options.find((option) => option.recommended);
    return choice ? [{ questionId, prompt, choice: { id: choice.id, label: choice.label } }] : [];
  });
}

async function claimSends(
  db: Db,
  principal: Principal,
  reviewId: string,
  now: number,
  accepts: readonly TakeAccept[],
  authorize?: (q: Queries) => Promise<void>,
  maxBytes: number = LIMITS.handoffBytes,
): Promise<Exclude<WaitResult, { kind: "pending" }> | { kind: "pending"; revision: number } | null> {
  const ownerId = principal.ownerId;
  const byteLimit = Math.min(maxBytes, LIMITS.handoffBytes);
  // An empty poll reads committed state without waiting behind a publishing writer.
  const available = await db.read(async (q) => {
    await requireReview(ownerId, q, reviewId, principal);
    return q
      .select({ id: sends.id })
      .from(sends)
      .leftJoin(deliveries, and(eq(deliveries.ownerId, ownerId), eq(deliveries.id, sends.deliveryId)))
      .where(
        and(
          eq(sends.ownerId, ownerId),
          eq(sends.reviewId, reviewId),
          isNull(sends.setAsideAt),
          or(isNull(sends.deliveryId), and(isNull(deliveries.confirmedAt), lt(deliveries.leaseUntil, now))),
        ),
      )
      .limit(1)
      .get();
  });
  if (!available) return null;
  return db.transaction(async (q) => {
    await authorize?.(q);
    await requireReview(ownerId, q, reviewId, principal);
    const newest = await newestRevision(ownerId, q, reviewId);
    const expired = and(
      eq(deliveries.ownerId, ownerId),
      eq(deliveries.reviewId, reviewId),
      isNull(deliveries.confirmedAt),
      lt(deliveries.leaseUntil, now),
    );
    // Release first, respecting the composite foreign key from Send to delivery.
    await q
      .update(sends)
      .set({ deliveryId: null, setAsideAt: null })
      .where(
        and(
          eq(sends.ownerId, ownerId),
          eq(sends.reviewId, reviewId),
          inArray(sends.deliveryId, q.select({ id: deliveries.id }).from(deliveries).where(expired)),
        ),
      );
    await q.delete(deliveries).where(expired);
    const unclaimed = and(
      eq(sends.ownerId, ownerId),
      eq(sends.reviewId, reviewId),
      isNull(sends.deliveryId),
      isNull(sends.setAsideAt),
    );
    const { stale, released } = await releaseStaleApprovals(ownerId, q, reviewId, newest.id, now);
    if (released) {
      const current = await q
        .select()
        .from(revisionQuestions)
        .where(
          and(
            eq(revisionQuestions.ownerId, ownerId),
            eq(revisionQuestions.reviewId, reviewId),
            eq(revisionQuestions.revisionId, newest.id),
          ),
        );
      await pruneDraftChoices(ownerId, q, reviewId, current);
    }
    const reopened = await reopen(
      ownerId,
      q,
      reviewId,
      now,
      stale.map((s) => s.revisionId),
    );
    const pending = released || reopened ? { kind: "pending" as const, revision: newest.seq } : null;
    if (!(await q.select({ id: sends.id }).from(sends).where(unclaimed).limit(1).get())) return pending;
    // Both the compatibility check and the guarded UPDATE select the same FIFO
    // prefix of whole Sends. A page comment beyond this window can wait.
    const nextSends = sql`
      with pending_comments as materialized (${pendingCommentSizes(ownerId, reviewId, newest.id)}),
        send_sizes as materialized (${sendSizes(ownerId, reviewId)})
      select id from (
        select s.id, row_number() over (order by +s.rowid) as position,
          sum(coalesce(ss.comment_count, 0))
            over (order by +s.rowid rows unbounded preceding) as comment_count,
          sum(case when s.instruction is null then 0 else 1 end)
            over (order by +s.rowid rows unbounded preceding) as instruction_count,
          sum(coalesce(ss.bytes, 0) + case when s.instruction is null then 0
            else length(cast(json_quote(s.instruction) as blob)) + 1 end)
            over (order by +s.rowid rows unbounded preceding) as payload_bytes
        from sends s left join send_sizes ss on ss.send_id = s.id
        where s.owner_id = ${ownerId} and s.review_id = ${reviewId}
          and s.delivery_id is null and s.set_aside_at is null
      ) where position = 1 or (comment_count <= ${LIMITS.commentsPerHandoff}
        and instruction_count <= ${LIMITS.instructionsPerHandoff}
        and payload_bytes + ${envelopeBytes} <= ${byteLimit})`;
    const withPdfPages = accepts.includes("pdf-page");
    const withPicks = accepts.includes("picks");
    // Size the FIFO prefix once for both compatibility probes.
    const probes = [];
    if (!withPdfPages)
      probes.push(sql`
        select 1 from next
        cross join comments c indexed by comments_owner_review_send_idx
          on c.owner_id = ${ownerId} and c.review_id = ${reviewId} and c.send_id = next.id
        join threads t on t.owner_id = ${ownerId} and t.review_id = ${reviewId} and t.id = c.thread_id
        where c.author = 'user' and json_extract(t.target, '$.kind') = 'pdf-page'`);
    if (!withPicks)
      probes.push(sql`
        select 1 from next
        cross join picks k indexed by picks_owner_review_send_idx
          on k.owner_id = ${ownerId} and k.review_id = ${reviewId} and k.send_id = next.id`);
    if (probes.length) {
      const unsupported = await q.values(sql`
        with next as materialized (${nextSends}) ${sql.join(probes, sql` union all `)} limit 1`);
      if (unsupported.length) throw new ApiError("client_outdated");
    }
    const deliveryId = randomUUID();
    await q
      .insert(deliveries)
      .values({ id: deliveryId, ownerId, reviewId, leaseUntil: now + LEASE_SECONDS * 1000, createdAt: now });
    await q
      .update(sends)
      .set({ deliveryId })
      .where(and(unclaimed, sql`${sends.id} in (${nextSends})`));
    const claimed = await q
      .select({ send: sends, seq: revisions.seq })
      .from(sends)
      .innerJoin(
        revisions,
        and(eq(revisions.ownerId, ownerId), eq(revisions.id, sends.revisionId), eq(revisions.reviewId, reviewId)),
      )
      .where(and(eq(sends.ownerId, ownerId), eq(sends.reviewId, reviewId), eq(sends.deliveryId, deliveryId)))
      .orderBy(sql`+sends.rowid`);
    if (!claimed.length) {
      await q.delete(deliveries).where(and(eq(deliveries.ownerId, ownerId), eq(deliveries.id, deliveryId)));
      return pending;
    }
    const go = claimed.filter((row) => row.send.kind === "go");
    const latest = go.at(-1);
    if (!latest) {
      // Leading approvals and the first queued Go are indivisible. A smaller
      // budget must roll back this claim instead of hiding feedback behind approval.
      if (
        await q
          .select({ id: sends.id })
          .from(sends)
          .where(and(unclaimed, eq(sends.kind, "go")))
          .limit(1)
          .get()
      )
        throw new ApiError("too_large");
      const answers = await approvalAnswers(ownerId, q, reviewId, deliveryId);
      const approval = claimed.at(-1)?.send;
      const openRecommendations = approval?.optionsShown
        ? await openRowRecommendations(ownerId, q, reviewId, approval.revisionId)
        : [];
      return {
        kind: "approve",
        reviewId,
        deliveryId,
        revision: newest.seq,
        ...(answers.length && { answers }),
        ...(openRecommendations.length && { openRecommendations }),
      };
    }
    const approvalSetAside = claimed.some((row) => row.send.kind === "approve");
    if (approvalSetAside) {
      await q
        .update(sends)
        .set({ setAsideAt: now })
        .where(
          and(
            eq(sends.ownerId, ownerId),
            eq(sends.reviewId, reviewId),
            eq(sends.deliveryId, deliveryId),
            eq(sends.kind, "approve"),
          ),
        );
      await reopen(
        ownerId,
        q,
        reviewId,
        now,
        claimed.filter((s) => s.send.kind === "approve").map((s) => s.send.revisionId),
      );
    }
    // Positional rows avoid decoding and mapping unused table columns for large Sends.
    const sentComments = await q.values<
      [
        string,
        string,
        string,
        number,
        string,
        "placed" | "unplaced" | null,
        string | null,
        UnplacedReason | null,
        string | null,
        string,
      ]
    >(sql`select ${comments.id}, ${comments.threadId}, ${comments.body}, ${commentOrder},
        ${threads.target}, ${placements.status}, ${placements.location}, ${placements.reason}, ${comments.answer}, ${sends.revisionId}
      from ${sends} cross join ${comments} indexed by comments_owner_review_send_idx
      join ${threads} on ${threads.ownerId} = ${ownerId} and ${threads.reviewId} = ${reviewId}
        and ${threads.id} = ${comments.threadId}
      left join ${placements} on ${placements.ownerId} = ${ownerId} and ${placements.reviewId} = ${reviewId}
        and ${placements.threadId} = ${comments.threadId} and ${placements.revisionId} = ${newest.id}
      where ${sends.ownerId} = ${ownerId} and ${sends.reviewId} = ${reviewId}
        and ${sends.id} = ${comments.sendId} and ${sends.deliveryId} = ${deliveryId}
        and ${comments.ownerId} = ${ownerId} and ${comments.reviewId} = ${reviewId} and ${comments.author} = 'user'
        ${approvalSetAside ? sql`and (${sends.kind} <> 'approve' or ${latestSentAnswer})` : sql``}
      order by +${commentOrder}`);
    const commentOrders = new Map<string, number>();
    const output: HandoffComment[] = [];
    const handoffAnswer = readHandoffAnswers(ownerId, q, reviewId);
    const contexts = new Map<string, Pick<HandoffComment, "target" | "placement">>();
    let missingPlacement = false;
    let clientLineBytes = 0;
    for (const [id, threadId, body, order, target, status, location, reason, stored, sendRevision] of sentComments) {
      let context = contexts.get(threadId);
      if (!context) {
        const placement = placementOrMissing(status, location, reason);
        if (placement.status === "unplaced" && placement.reason === "not-placed") missingPlacement = true;
        context = { target: JSON.parse(target), placement };
        contexts.set(threadId, context);
      }
      commentOrders.set(id, order);
      const answer =
        stored && context.target.kind === "question"
          ? await handoffAnswer(context.target.questionId, JSON.parse(stored), body, sendRevision)
          : undefined;
      if (answer) clientLineBytes += jsonBytes({ line: answerLine(answer) }) - 1;
      output.push({
        ...(answer && { answer }),
        id,
        threadId,
        target: context.target,
        body,
        placement: context.placement,
        history: [],
      });
    }
    const mode = latest.send.mode ?? DEFAULT_MODE;
    if (missingPlacement) console.error("recense: missing placement during handoff");
    await authorize?.(q);
    const result: Extract<WaitResult, { kind: "go" }> = {
      kind: "go",
      reviewId,
      deliveryId,
      revision: newest.seq,
      sentOn: latest.seq,
      mode,
      modeLabel: MODE_LABELS[mode],
      instructions: go.flatMap(({ send }) => (send.instruction === null ? [] : [send.instruction])),
      approvalSetAside,
      comments: output,
    };
    const withContributors = accepts.includes("contributor");
    const budget = byteLimit - clientLineBytes;
    const context = withPicks
      ? await loadPicks(ownerId, q, result, newest.id, new Set(go.map(({ send }) => send.id)))
      : [];
    const bytes = await loadHistory(ownerId, q, result, commentOrders, budget, withContributors);
    const { used, field } = await loadPickContext(ownerId, q, result, context, budget - bytes);
    if (withContributors)
      await loadContributorContext(
        ownerId,
        q,
        result,
        newest.id,
        budget - bytes - used,
        withPdfPages,
        LIMITS.contributorContextBytes - field,
      );
    return result;
  });
}

type Closing = { reason: "retired" | "snoozed"; until: number | null };

/** Why a review ends the wait of its agent, if it does: retired, or snoozed and still asleep. */
function closing(
  review: { state: string; snoozedAt: number | null; snoozedUntil: number | null },
  now: number,
): Closing | null {
  if (review.state === "settled") return { reason: "retired", until: null };
  if (review.state === "open" && snoozeInEffect(review, now)) return { reason: "snoozed", until: review.snoozedUntil };
  return null;
}

/**
 * Deliver any pending Send first. With none, a retired or snoozed review answers `closed` to a client
 * that announced it, and `review_closed` to one that did not.
 */
export async function takeDelivery(
  db: Db,
  principal: Principal,
  reviewId: string,
  now: number,
  authorize?: (q: Queries) => Promise<void>,
  maxBytes: number = LIMITS.handoffBytes,
  accepts: readonly TakeAccept[] = [],
  onPendingChange?: (revision: number) => void,
): Promise<Exclude<WaitResult, { kind: "pending" }> | null> {
  const claimed = await claimSends(db, principal, reviewId, now, accepts, authorize, maxBytes);
  if (claimed && claimed.kind !== "pending") return claimed;
  if (claimed) onPendingChange?.(claimed.revision);
  const review = await db.read((q) => requireReview(principal.ownerId, q, reviewId, principal));
  const reason = closing(review, now);
  const acceptsClosed = accepts.includes("closed");
  if (reason && acceptsClosed) {
    const closed = await closeDelivery(db, principal, reviewId, now, authorize);
    if (closed) return closed;
  }
  if (reason && !acceptsClosed) throw new ApiError("review_closed");
  return null;
}

async function closeDelivery(
  db: Db,
  principal: Principal,
  reviewId: string,
  now: number,
  authorize?: (q: Queries) => Promise<void>,
): Promise<Exclude<WaitResult, { kind: "pending" }> | null> {
  const ownerId = principal.ownerId;
  return db.transaction(async (q) => {
    await authorize?.(q);
    const review = await requireReview(ownerId, q, reviewId, principal);
    const why = closing(review, now);
    if (!why) return null;
    // A Send that arrived after the claim attempt is delivered first: leave it to the next claim of the wait.
    const waiting = await q
      .select({ id: sends.id })
      .from(sends)
      .leftJoin(deliveries, and(eq(deliveries.ownerId, ownerId), eq(deliveries.id, sends.deliveryId)))
      .where(
        and(
          eq(sends.ownerId, ownerId),
          eq(sends.reviewId, reviewId),
          isNull(sends.setAsideAt),
          or(isNull(sends.deliveryId), and(isNull(deliveries.confirmedAt), lt(deliveries.leaseUntil, now))),
        ),
      )
      .limit(1)
      .get();
    if (waiting) return null;
    const newest = await newestRevision(ownerId, q, reviewId);
    const sendless = sql`not exists (select 1 from sends where sends.owner_id = ${ownerId} and sends.delivery_id = deliveries.id)`;
    // Confirmed closed deliveries pile up with every wake; keep only the newest one.
    const newestConfirmed = await q
      .select({ id: deliveries.id })
      .from(deliveries)
      .where(
        and(
          eq(deliveries.ownerId, ownerId),
          eq(deliveries.reviewId, reviewId),
          isNotNull(deliveries.confirmedAt),
          sendless,
        ),
      )
      .orderBy(desc(sql`${deliveries}.rowid`))
      .limit(1)
      .get();
    if (newestConfirmed)
      await q
        .delete(deliveries)
        .where(
          and(
            eq(deliveries.ownerId, ownerId),
            eq(deliveries.reviewId, reviewId),
            isNotNull(deliveries.confirmedAt),
            ne(deliveries.id, newestConfirmed.id),
            sendless,
          ),
        );
    // A dead closed delivery has no Send to release; drop it before reusing a live one.
    await q
      .delete(deliveries)
      .where(
        and(
          eq(deliveries.ownerId, ownerId),
          eq(deliveries.reviewId, reviewId),
          isNull(deliveries.confirmedAt),
          lt(deliveries.leaseUntil, now),
          sendless,
        ),
      );
    const live = await q
      .select({ id: deliveries.id })
      .from(deliveries)
      .where(
        and(
          eq(deliveries.ownerId, ownerId),
          eq(deliveries.reviewId, reviewId),
          isNull(deliveries.confirmedAt),
          gte(deliveries.leaseUntil, now),
          sendless,
        ),
      )
      .orderBy(desc(sql`${deliveries}.rowid`))
      .limit(1)
      .get();
    const deliveryId = live?.id ?? randomUUID();
    if (!live)
      await q
        .insert(deliveries)
        .values({ id: deliveryId, ownerId, reviewId, leaseUntil: now + LEASE_SECONDS * 1000, createdAt: now });
    return {
      kind: "closed",
      reviewId,
      deliveryId,
      revision: newest.seq,
      reason: why.reason,
      until: why.until === null ? null : new Date(why.until).toISOString(),
    };
  });
}

export function confirmDelivery(db: Db, principal: Principal, deliveryId: string, now: number) {
  const ownerId = principal.ownerId;
  return db.transaction(async (q) => {
    const delivery = await q
      .select()
      .from(deliveries)
      .where(and(eq(deliveries.ownerId, ownerId), eq(deliveries.id, deliveryId)))
      .get();
    if (!delivery) return false;
    const review = await requireReview(ownerId, q, delivery.reviewId, principal, false, true, true);
    const confirmed = await q
      .update(deliveries)
      .set({ confirmedAt: now })
      .where(
        and(
          eq(deliveries.ownerId, ownerId),
          eq(deliveries.id, deliveryId),
          isNull(deliveries.confirmedAt),
          gte(deliveries.leaseUntil, now),
        ),
      )
      .returning({ id: deliveries.id })
      .get();
    if (!confirmed) return false;
    // A delivery with no Send is a closed answer. Its confirm is the proof of the agent that it stopped,
    // and the point where the review counts as released.
    const carriesSend = await q
      .select({ id: sends.id })
      .from(sends)
      .where(and(eq(sends.ownerId, ownerId), eq(sends.deliveryId, deliveryId)))
      .limit(1)
      .get();
    const why = carriesSend ? null : closing(review, now);
    if (why)
      await q
        .update(reviews)
        .set({ releasedAt: now, releasedReason: why.reason })
        .where(and(eq(reviews.ownerId, ownerId), eq(reviews.id, delivery.reviewId)));
    const revision = await newestRevision(ownerId, q, delivery.reviewId);
    return { reviewId: delivery.reviewId, revision: revision.seq, deliveryId };
  });
}

export function releaseUnreturnedDelivery(db: Db, principal: Principal, deliveryId: string) {
  const ownerId = principal.ownerId;
  return db.transaction(async (q) => {
    const owned = and(eq(deliveries.ownerId, ownerId), eq(deliveries.id, deliveryId), isNull(deliveries.confirmedAt));
    const delivery = await q.select().from(deliveries).where(owned).get();
    if (!delivery) return;
    await requireReview(ownerId, q, delivery.reviewId, principal, false, true, true);
    await q
      .update(sends)
      .set({ deliveryId: null, setAsideAt: null })
      .where(and(eq(sends.ownerId, ownerId), eq(sends.reviewId, delivery.reviewId), eq(sends.deliveryId, deliveryId)));
    await q.delete(deliveries).where(owned);
  });
}
