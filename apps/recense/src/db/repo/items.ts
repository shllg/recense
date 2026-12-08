import {
  createItemFilter,
  type InboxItem,
  type ItemKindKey,
  type ItemQueryNode,
  type ItemQueryRequest,
  type ItemQueryResult,
  type ItemTag,
  LIMITS,
} from "@recense/contract";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  max,
  min,
  ne,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { ApiError } from "../../server/http/errors.ts";
import type { Db, Queries } from "../client.ts";
import {
  agentWaiters,
  comments,
  deliveries,
  instances,
  itemTags,
  repos,
  reviewGroupMembers,
  reviewGroups,
  reviewPins,
  reviews,
  revisions,
  sends,
  tags,
  threads,
} from "../schema.ts";
import { snoozeInEffect } from "./snooze.ts";

export { requireReview as requireItem } from "./thread-access.ts";

export async function listItemTags(ownerId: string, q: Queries, itemIds: string[]) {
  const result = new Map<string, ItemTag[]>();
  if (!itemIds.length) return result;
  const rows = await q
    .selectDistinct({ itemId: itemTags.itemId, id: tags.id, name: tags.name })
    .from(itemTags)
    .innerJoin(tags, and(eq(tags.ownerId, ownerId), eq(tags.id, itemTags.tagId)))
    .where(and(eq(itemTags.ownerId, ownerId), inArray(itemTags.itemId, itemIds)))
    .orderBy(asc(tags.nameKey), asc(tags.id));
  for (const { itemId, id, name } of rows) {
    const list = result.get(itemId);
    if (list) list.push({ id, name });
    else result.set(itemId, [{ id, name }]);
  }
  return result;
}

export function isPublishRevision(revision: Pick<typeof revisions.$inferSelect, "writeupEmpty" | "base">) {
  return revision.writeupEmpty && revision.base === null;
}

export const revisionKind = sql<ItemKindKey>`case when ${revisions.writeupEmpty} and ${revisions.base} is null
  then 'publish' else 'review' end`.as("kind");
export const itemProject = sql<string | null>`coalesce(${reviews.project}, nullif(${repos.name}, '.git'))`.as(
  "project",
);

export function newestRevisionJoin(ownerId: string, q: Queries) {
  const newest = q
    .select({ seq: max(revisions.seq) })
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviews.id)));
  return and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviews.id), eq(revisions.seq, newest));
}

// The inbox and flat item list share the finite number of places for ungrouped approvals.
export function inboxSelection(ownerId: string, q: Queries, now: number, reviewId?: string) {
  const newest = newestRevisionJoin(ownerId, q);
  const asleep = and(
    isNotNull(reviews.snoozedAt),
    or(isNull(reviews.snoozedUntil), gt(reviews.snoozedUntil, now)),
  ) as SQL;
  const openActive = and(isNull(reviewGroupMembers.groupId), eq(reviews.state, "open"), not(asleep));
  const select = (where: SQL | undefined, order: SQL[], limit: number) =>
    q
      .select({
        id: reviews.id,
        updatedAt: reviews.updatedAt,
        snoozedUntil: reviews.snoozedUntil,
        state: reviews.state,
      })
      .from(reviews)
      .innerJoin(revisions, newest)
      .leftJoin(
        reviewGroupMembers,
        and(eq(reviewGroupMembers.ownerId, ownerId), eq(reviewGroupMembers.reviewId, reviews.id)),
      )
      .leftJoin(reviewPins, and(eq(reviewPins.ownerId, ownerId), eq(reviewPins.reviewId, reviews.id)))
      .where(
        and(
          eq(reviews.ownerId, ownerId),
          reviewId === undefined
            ? isNull(reviews.binnedAt)
            : or(isNull(reviews.binnedAt), isNotNull(reviews.movedToUrl)),
          where,
        ),
      )
      .orderBy(...order)
      .limit(limit)
      .all();

  async function activeApprovals(hours: number, limit: number, openCount?: number) {
    if (!hours || !limit) return [];
    const occupied = openCount ?? (await select(openActive, [], LIMITS.inboxItems)).length;
    const places = Math.min(limit, LIMITS.inboxItems - occupied);
    if (places <= 0) return [];
    return select(
      and(
        isNull(reviewGroupMembers.groupId),
        eq(reviews.state, "approved"),
        gt(reviews.approvedAt, now - hours * 3_600_000),
      ),
      [desc(reviews.approvedAt), asc(reviews.id)],
      places,
    );
  }
  return { select, asleep, openActive, activeApprovals };
}

type ReviewTiming = Pick<typeof reviews.$inferSelect, "id" | "state" | "approvedAt" | "snoozedAt" | "snoozedUntil">;
interface ItemRowContext {
  now: number;
  approvedActiveHours: number;
  activeApprovedIds?: ReadonlySet<string>;
  waitingIds?: ReadonlySet<string>;
  agentWaiting?: (ownerId: string, reviewId: string) => boolean;
}

async function itemWaiters(ownerId: string, q: Queries, context: ItemRowContext, pageIds?: string[]) {
  const rows = await q
    .select({ id: agentWaiters.reviewId, expiry: min(agentWaiters.expiresAt) })
    .from(agentWaiters)
    .where(
      and(
        eq(agentWaiters.ownerId, ownerId),
        gt(agentWaiters.expiresAt, context.now),
        pageIds && inArray(agentWaiters.reviewId, pageIds),
      ),
    )
    .groupBy(agentWaiters.reviewId);
  const expiries = new Map(rows.map(({ id, expiry }) => [id, expiry]));
  return {
    expiries,
    has: (id: string) => (context.agentWaiting?.(ownerId, id) ?? false) || expiries.has(id),
  };
}

function approvalEnd(review: ReviewTiming, groupId: string | null, context: ItemRowContext) {
  if (
    review.state !== "approved" ||
    review.approvedAt === null ||
    !context.approvedActiveHours ||
    (groupId === null && context.activeApprovedIds && !context.activeApprovedIds.has(review.id))
  )
    return null;
  const end = review.approvedAt + context.approvedActiveHours * 3_600_000;
  return end > context.now ? end : null;
}

/** Hydrate the selected ids in caller order, using one grouped query per count. */
export async function inboxRows(ownerId: string, q: Queries, ids: string[], context: ItemRowContext, where?: SQL) {
  if (!ids.length) return { items: [], answeredIds: new Set<string>() };
  const rows = await q
    .select({
      review: reviews,
      groupId: reviewGroupMembers.groupId,
      pinnedAt: reviewPins.createdAt,
      pinOrder: reviewPins.position,
      origin: { id: instances.id, name: instances.name },
      repo: repos.key,
      project: itemProject,
      revisionId: revisions.id,
      newestRevision: revisions.seq,
      kind: revisionKind,
    })
    .from(reviews)
    .innerJoin(revisions, newestRevisionJoin(ownerId, q))
    .innerJoin(instances, eq(instances.id, reviews.originInstanceId))
    .leftJoin(repos, and(eq(repos.ownerId, ownerId), eq(repos.id, reviews.repoId)))
    .leftJoin(
      reviewGroupMembers,
      and(eq(reviewGroupMembers.ownerId, ownerId), eq(reviewGroupMembers.reviewId, reviews.id)),
    )
    .leftJoin(reviewPins, and(eq(reviewPins.ownerId, ownerId), eq(reviewPins.reviewId, reviews.id)))
    .where(and(eq(reviews.ownerId, ownerId), inArray(reviews.id, ids), where));
  const tags = await listItemTags(ownerId, q, ids);
  const drafts = await q
    .select({ id: comments.reviewId, count: count() })
    .from(comments)
    .where(
      and(
        eq(comments.ownerId, ownerId),
        inArray(comments.reviewId, ids),
        eq(comments.author, "user"),
        isNull(comments.sendId),
      ),
    )
    .groupBy(comments.reviewId)
    .all();
  const open = await q
    .select({ id: threads.reviewId, count: count() })
    .from(threads)
    .where(and(eq(threads.ownerId, ownerId), inArray(threads.reviewId, ids), ne(threads.state, "resolved")))
    .groupBy(threads.reviewId)
    .all();
  const pending = await q
    .select({ id: sends.reviewId, count: count() })
    .from(sends)
    .leftJoin(
      deliveries,
      and(
        eq(deliveries.ownerId, ownerId),
        eq(deliveries.reviewId, sends.reviewId),
        eq(deliveries.id, sends.deliveryId),
      ),
    )
    .where(
      and(
        eq(sends.ownerId, ownerId),
        inArray(sends.reviewId, ids),
        isNull(sends.setAsideAt),
        isNull(deliveries.confirmedAt),
      ),
    )
    .groupBy(sends.reviewId)
    .all();

  // Only live Sends on the newest revision contribute to Answered and pickedUpAt.
  const answered = await q
    .select({ id: sends.reviewId, pickedUpAt: max(deliveries.confirmedAt) })
    .from(sends)
    .leftJoin(
      deliveries,
      and(
        eq(deliveries.ownerId, ownerId),
        eq(deliveries.reviewId, sends.reviewId),
        eq(deliveries.id, sends.deliveryId),
      ),
    )
    .where(
      and(
        eq(sends.ownerId, ownerId),
        inArray(sends.reviewId, ids),
        inArray(
          sends.revisionId,
          rows.map((row) => row.revisionId),
        ),
        isNull(sends.setAsideAt),
      ),
    )
    .groupBy(sends.reviewId);
  const pickedUp = new Map(answered.map((row) => [row.id, row.pickedUpAt]));
  const draftCounts = new Map(drafts.map((row) => [row.id, row.count]));
  const openCounts = new Map(open.map((row) => [row.id, row.count]));
  const pendingIds = new Set(pending.map((row) => row.id));
  const waiting = context.waitingIds ?? (await itemWaiters(ownerId, q, context, ids));

  const byId = new Map(rows.map((row) => [row.review.id, row]));
  const items: (InboxItem & { importedAt: string | null })[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    const { review, origin, repo, project, newestRevision, groupId, pinnedAt, pinOrder, kind } = row;
    const snoozed = review.state === "open" && snoozeInEffect(review, context.now);
    const activeUntil = approvalEnd(review, groupId, context);
    const pickedUpAt = pickedUp.get(id);
    items.push({
      id: review.id,
      groupId,
      tags: tags.get(review.id) ?? [],
      pinnedAt: pinnedAt === null || review.movedToUrl !== null ? null : new Date(pinnedAt).toISOString(),
      pinOrder: pinnedAt === null || review.movedToUrl !== null ? null : pinOrder,
      title: review.title,
      origin,
      repo,
      project,
      branch: review.branch,
      state: review.state,
      newestRevision,
      unsentCount: draftCounts.get(review.id) ?? 0,
      openThreads: openCounts.get(review.id) ?? 0,
      pendingSend: pendingIds.has(review.id),
      agentWaiting: waiting.has(review.id),
      updatedAt: new Date(review.updatedAt).toISOString(),
      movedTo: review.movedToUrl,
      importedAt: review.importedAt === null ? null : new Date(review.importedAt).toISOString(),
      list:
        review.state === "settled" || (review.state === "approved" && activeUntil === null)
          ? "done"
          : snoozed
            ? "snoozed"
            : "active",
      snoozed,
      activeUntil: activeUntil === null ? null : new Date(activeUntil).toISOString(),
      snoozedUntil: snoozed && review.snoozedUntil !== null ? new Date(review.snoozedUntil).toISOString() : null,
      releasedAt: review.releasedAt === null ? null : new Date(review.releasedAt).toISOString(),
      kind,
      pickedUpAt: pickedUpAt == null ? null : new Date(pickedUpAt).toISOString(),
    });
  }
  return { items, answeredIds: new Set(pickedUp.keys()) };
}

const listedItem = and(isNull(reviews.binnedAt), isNull(reviews.movedToUrl));

function candidates(ownerId: string, q: Queries) {
  return q
    .select({
      id: reviews.id,
      title: reviews.title,
      branch: reviews.branch,
      origin: { id: instances.id, name: instances.name },
      project: itemProject,
      kind: revisionKind,
      groupId: reviewGroupMembers.groupId,
      createdAt: reviews.createdAt,
      updatedAt: reviews.updatedAt,
      state: reviews.state,
      approvedAt: reviews.approvedAt,
      snoozedAt: reviews.snoozedAt,
      snoozedUntil: reviews.snoozedUntil,
    })
    .from(reviews)
    .innerJoin(revisions, newestRevisionJoin(ownerId, q))
    .innerJoin(instances, eq(instances.id, reviews.originInstanceId))
    .leftJoin(repos, and(eq(repos.ownerId, ownerId), eq(repos.id, reviews.repoId)))
    .leftJoin(
      reviewGroupMembers,
      and(eq(reviewGroupMembers.ownerId, ownerId), eq(reviewGroupMembers.reviewId, reviews.id)),
    )
    .where(and(eq(reviews.ownerId, ownerId), listedItem))
    .all();
}

type Candidate = Awaited<ReturnType<typeof candidates>>[number];

function prepareFilter(where?: ItemQueryNode) {
  const refs = { tag: new Set<string>(), group: new Set<string>(), machine: new Set<string>() };
  const tagsByItem = new Map<string, Set<string>>();
  let waitingIds: Set<string> | undefined;
  function compile(node: ItemQueryNode): (row: Candidate) => boolean {
    if ("all" in node) {
      const children = node.all.map(compile);
      return (row) => children.every((matches) => matches(row));
    }
    if ("any" in node) {
      const children = node.any.map(compile);
      return (row) => children.some((matches) => matches(row));
    }
    if ("not" in node) {
      const child = compile(node.not);
      return (row) => !child(row);
    }
    if (node.field === "text") return createItemFilter(node.value);
    if (node.field === "waiting") {
      waitingIds ??= new Set<string>();
      const ids = waitingIds;
      return (row) => ids.has(row.id) === (node.op === "is");
    }
    const field = node.field;
    if (field === "tag" || field === "group" || field === "machine") for (const id of node.values) refs[field].add(id);
    const values = new Set<string | null>(node.values);
    return (row) => {
      let match: boolean;
      switch (field) {
        case "tag": {
          const assigned = tagsByItem.get(row.id);
          match = assigned !== undefined && node.values.some((id) => assigned.has(id));
          break;
        }
        case "machine":
          match = values.has(row.origin.id);
          break;
        case "group":
          match = values.has(row.groupId);
          break;
        default:
          match = values.has(row[field]);
      }
      return node.op === "is" ? match : !match;
    };
  }
  const matches = where && compile(where);
  return { refs, tagsByItem, waitingIds, matches };
}

type ItemOptions = Pick<ItemRowContext, "now" | "approvedActiveHours" | "agentWaiting"> & {
  approvedActiveLimit: number;
};

async function evaluateItems(ownerId: string, q: Queries, request: ItemQueryRequest, options: ItemOptions) {
  const { definition, search } = request;
  const { refs, tagsByItem, waitingIds, matches } = prepareFilter(definition.where);
  const rows = await candidates(ownerId, q);
  const machines = new Map<string, Candidate["origin"]>();
  const projects = new Set<string>();
  for (const row of rows) {
    machines.set(row.origin.id, row.origin);
    if (row.project !== null) projects.add(row.project);
  }
  for (const id of refs.machine) if (!machines.has(id)) throw new ApiError("not_found");
  if (refs.tag.size) {
    const ids = [...refs.tag];
    const assignments = await q
      .selectDistinct({ item: itemTags.itemId, tag: itemTags.tagId })
      .from(itemTags)
      .where(and(eq(itemTags.ownerId, ownerId), inArray(itemTags.tagId, ids)));
    for (const { item, tag } of assignments) {
      const assigned = tagsByItem.get(item);
      if (assigned) assigned.add(tag);
      else tagsByItem.set(item, new Set([tag]));
    }
    const owned = await q
      .select({ id: tags.id })
      .from(tags)
      .where(and(eq(tags.ownerId, ownerId), inArray(tags.id, ids)));
    if (owned.length !== ids.length) throw new ApiError("not_found");
  }
  if (refs.group.size) {
    const owned = await q
      .select({ id: reviewGroups.id })
      .from(reviewGroups)
      .where(and(eq(reviewGroups.ownerId, ownerId), inArray(reviewGroups.id, [...refs.group])));
    if (owned.length !== refs.group.size) throw new ApiError("not_found");
  }

  let nextChange = Infinity;
  if (waitingIds) {
    const waiters = await itemWaiters(ownerId, q, options);
    for (const { id } of rows) {
      if (waiters.has(id)) waitingIds.add(id);
      nextChange = Math.min(nextChange, waiters.expiries.get(id) ?? Infinity);
    }
  }
  const time = definition.sort === "created" ? "createdAt" : "updatedAt";
  let selected = matches ? rows.filter(matches) : rows;
  selected.sort((a, b) => b[time] - a[time] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (definition.limit !== null) selected = selected.slice(0, definition.limit);
  if (search) selected = selected.filter(createItemFilter(search));

  const { now, approvedActiveHours, approvedActiveLimit } = options;
  const activeApprovedIds = new Set<string>();
  if (
    approvedActiveLimit > 0 &&
    selected.some((row) => row.groupId === null && approvalEnd(row, null, options) !== null)
  ) {
    const selection = inboxSelection(ownerId, q, now);
    for (const row of await selection.activeApprovals(approvedActiveHours, approvedActiveLimit))
      activeApprovedIds.add(row.id);
    // A waking open item occupies an approval place even when the filter hides it.
    if (selected.some((row) => activeApprovedIds.has(row.id))) {
      const [nextWake] = await selection.select(
        and(
          isNull(reviewGroupMembers.groupId),
          eq(reviews.state, "open"),
          isNotNull(reviews.snoozedAt),
          gt(reviews.snoozedUntil, now),
        ),
        [asc(reviews.snoozedUntil)],
        1,
      );
      nextChange = Math.min(nextChange, nextWake?.snoozedUntil ?? Infinity);
    }
  }
  const context = { ...options, activeApprovedIds };
  for (const row of selected) {
    const end =
      row.state === "open" && snoozeInEffect(row, now) ? row.snoozedUntil : approvalEnd(row, row.groupId, context);
    if (end !== null) nextChange = Math.min(nextChange, end);
  }

  return {
    sorted: selected.map((row) => ({ id: row.id, at: row[time] })),
    activeApprovedIds,
    waitingIds,
    evaluatedAt: now,
    nextChange,
    machines: [...machines.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    projects: [...projects].sort((a, b) => a.localeCompare(b)),
  };
}

type Evaluation = Awaited<ReturnType<typeof evaluateItems>>;

async function itemPage(
  ownerId: string,
  q: Queries,
  evaluation: Evaluation,
  options: ItemOptions,
  cursor?: string,
): Promise<ItemQueryResult> {
  const { sorted, activeApprovedIds, nextChange, machines, projects } = evaluation;
  let start = 0;
  if (cursor) {
    const separator = cursor.indexOf(".");
    const at = Number(cursor.slice(0, separator));
    const id = cursor.slice(separator + 1);
    // First row strictly after the cursor in descending time, ascending id order.
    let end = sorted.length;
    while (start < end) {
      const mid = Math.floor((start + end) / 2);
      const row = sorted[mid];
      if (!row || row.at < at || (row.at === at && row.id > id)) end = mid;
      else start = mid + 1;
    }
  }
  const page = sorted.slice(start, start + LIMITS.itemQueryPage);
  const last = page.at(-1);
  const { items } = await inboxRows(
    ownerId,
    q,
    page.map((row) => row.id),
    { ...options, activeApprovedIds, waitingIds: evaluation.waitingIds },
    listedItem,
  );
  return {
    items,
    total: sorted.length,
    nextCursor: last && start + page.length < sorted.length ? `${last.at}.${last.id}` : null,
    nextChangeAt: Number.isFinite(nextChange) ? new Date(nextChange).toISOString() : null,
    serverTime: new Date(options.now).toISOString(),
    machines,
    projects,
  };
}

/** Cache the selection only. Each page hydrates its own counts and live waiter state. */
export function createItemQuery(db: Db) {
  const cache = new Map<string, Evaluation>();
  return async (ownerId: string, request: ItemQueryRequest, getOptions: (q: Queries) => Promise<ItemOptions>) => {
    const { page } = await db.readSnapshot(
      async (q, version) => {
        const options = await getOptions(q);
        const key = JSON.stringify([
          version,
          ownerId,
          request.definition,
          request.search,
          options.approvedActiveHours,
          options.approvedActiveLimit,
        ]);
        let evaluation = cache.get(key);
        if (!evaluation || options.now < evaluation.evaluatedAt || options.now >= evaluation.nextChange)
          evaluation = await evaluateItems(ownerId, q, request, options);
        return { key, evaluation, page: await itemPage(ownerId, q, evaluation, options, request.cursor) };
      },
      ({ key, evaluation }) => {
        // Skip caching waiting selections because live waits and stored expiries change between writes.
        if (evaluation.waitingIds) return;
        cache.delete(key);
        cache.set(key, evaluation);
        const oldest = cache.keys().next();
        if (cache.size > 4 && !oldest.done) cache.delete(oldest.value);
      },
    );
    return page;
  };
}
