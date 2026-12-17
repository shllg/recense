import {
  compileItemQuery,
  createItemFilter,
  type InboxItem,
  type ItemBranchResult,
  type ItemKindKey,
  type ItemProjectResult,
  type ItemQueryNode,
  type ItemQueryRequest,
  type ItemQueryResult,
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
import { listItemTags } from "./item-tags.ts";
import { snoozeInEffect } from "./snooze.ts";

export { listItemTags } from "./item-tags.ts";
export { requireReview as requireItem } from "./thread-access.ts";

export const isQuestionOpen = sql<number>`not exists(
  select 1 from threads t join comments c on c.owner_id=t.owner_id and c.review_id=t.review_id and c.thread_id=t.id
  left join sends s on s.owner_id=c.owner_id and s.review_id=c.review_id and s.id=c.send_id
  where t.owner_id=revision_questions.owner_id and t.review_id=revision_questions.review_id
  and t.question_id=revision_questions.question_id and c.author='user'
  and (c.send_id is null or s.revision_id=revision_questions.revision_id))`;
const openQuestionCount = sql<
  number | null
>`case when exists(select 1 from question_sets qs where qs.owner_id=revisions.owner_id and qs.revision_id=revisions.id)
  then (select count(*) from revision_questions where owner_id=revisions.owner_id and revision_id=revisions.id and ${isQuestionOpen}) end`;

export const revisionKind = sql<ItemKindKey>`case when ${revisions.writeupEmpty} and ${revisions.base} is null
  then case when exists(select 1 from question_sets qs where qs.owner_id=revisions.owner_id and qs.revision_id=revisions.id)
  and not exists(select 1 from files f where f.owner_id=revisions.owner_id and f.revision_id=revisions.id and f.role='doc')
  then 'ask' else 'publish' end else 'review' end`.as("kind");
const projectName = sql<string | null>`coalesce(${reviews.project}, nullif(${repos.name}, '.git'))`;
export const itemProject = projectName.as("project");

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

type ReviewTiming = Pick<typeof reviews.$inferSelect, "id" | "state" | "approvedAt">;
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
      needsYouCount: revisions.needsYouCount,
      openQuestions: openQuestionCount,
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
      needsYouCount: row.needsYouCount,
      openQuestions: row.openQuestions,
      unsentCount: draftCounts.get(review.id) ?? 0,
      openThreads: openCounts.get(review.id) ?? 0,
      pendingSend: pendingIds.has(review.id),
      agentWaiting: waiting.has(review.id),
      updatedAt: new Date(review.updatedAt).toISOString(),
      createdAt: new Date(review.createdAt).toISOString(),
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

export const listedItem = and(isNull(reviews.binnedAt), isNull(reviews.movedToUrl));

function recentNames(latest: Iterable<[name: string, updatedAt: number, tier?: number]>, limit: number) {
  return [...latest]
    .sort(
      ([a, aTime, aTier = 0], [b, bTime, bTier = 0]) => aTier - bTier || bTime - aTime || (a < b ? -1 : a > b ? 1 : 0),
    )
    .slice(0, limit)
    .map(([name]) => name);
}

function matchingNames(rows: { name: string | null; updatedAt: number | null }[], term: string, limit: number) {
  const needle = term.trim().toLowerCase();
  const matches: [string, number, number][] = [];
  for (const { name, updatedAt } of rows) {
    if (name === null || updatedAt === null) continue;
    const folded = name.toLowerCase();
    const start = folded.indexOf(needle);
    if (start < 0) continue;
    const tier = name === term ? 0 : folded === needle ? 1 : start === 0 ? 2 : 3;
    matches.push([name, updatedAt, tier]);
  }
  return recentNames(matches, limit);
}

export async function searchItemBranches(ownerId: string, q: Queries, term: string): Promise<ItemBranchResult> {
  const rows = await q
    .select({ name: reviews.branch, updatedAt: max(reviews.updatedAt) })
    .from(reviews)
    .where(and(eq(reviews.ownerId, ownerId), listedItem, isNotNull(reviews.branch)))
    .groupBy(reviews.branch);
  return { branches: matchingNames(rows, term, LIMITS.itemBranchChoices) };
}

export async function searchItemProjects(ownerId: string, q: Queries, term: string): Promise<ItemProjectResult> {
  const rows = await q
    .select({ name: projectName, updatedAt: max(reviews.updatedAt) })
    .from(reviews)
    .leftJoin(repos, and(eq(repos.ownerId, ownerId), eq(repos.id, reviews.repoId)))
    .where(and(eq(reviews.ownerId, ownerId), listedItem))
    .groupBy(projectName);
  return { projects: matchingNames(rows, term, LIMITS.itemProjectChoices) };
}

function candidates(ownerId: string, q: Queries) {
  return q
    .select({
      id: reviews.id,
      title: reviews.title,
      branch: reviews.branch,
      repo: repos.key,
      repoName: repos.name,
      pinnedAt: reviewPins.createdAt,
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
    .leftJoin(reviewPins, and(eq(reviewPins.ownerId, ownerId), eq(reviewPins.reviewId, reviews.id)))
    .where(and(eq(reviews.ownerId, ownerId), listedItem))
    .all();
}

type Candidate = Awaited<ReturnType<typeof candidates>>[number];

function prepareFilter(now: number, where?: ItemQueryNode) {
  const query = compileItemQuery(where);
  const tagsByItem = new Map<string, Set<string>>();
  const emptyTags = new Set<string>();
  const waitingIds = query.usesWaiting ? new Set<string>() : undefined;
  function matches(row: Candidate) {
    return query.matches(
      {
        ...row,
        pinned: row.pinnedAt !== null,
        snoozed: row.snoozedAt !== null,
        tags: tagsByItem.get(row.id) ?? emptyTags,
        waiting: waitingIds?.has(row.id) ?? false,
      },
      now,
    );
  }
  return { ...query, matches: where && matches, tagsByItem, waitingIds };
}

export type ItemOptions = Pick<ItemRowContext, "now" | "approvedActiveHours" | "agentWaiting"> & {
  approvedActiveLimit: number;
};

export async function activeApprovalIds(
  ownerId: string,
  q: Queries,
  selected: (ReviewTiming & { groupId: string | null })[],
  options: ItemOptions,
) {
  const { now, approvedActiveHours, approvedActiveLimit } = options;
  const ids = new Set<string>();
  if (
    approvedActiveLimit > 0 &&
    selected.some((row) => row.groupId === null && approvalEnd(row, null, options) !== null)
  ) {
    const selection = inboxSelection(ownerId, q, now);
    for (const row of await selection.activeApprovals(approvedActiveHours, approvedActiveLimit)) ids.add(row.id);
  }
  return ids;
}

async function evaluateItems(ownerId: string, q: Queries, request: ItemQueryRequest, options: ItemOptions) {
  const { definition, search } = request;
  const { now } = options;
  const { refs, tagsByItem, waitingIds, matches, windows, usesSnooze } = prepareFilter(now, definition.where);
  const rows = await candidates(ownerId, q);
  const machines = new Map<string, Candidate["origin"]>();
  const projects = new Map<string, number>();
  const branches = new Map<string, number>();
  const repositories = new Map<string, { id: string; name: string }>();
  let nextChange = Infinity;
  for (const row of rows) {
    machines.set(row.origin.id, row.origin);
    if (row.project !== null)
      projects.set(row.project, Math.max(projects.get(row.project) ?? -Infinity, row.updatedAt));
    if (row.branch !== null) branches.set(row.branch, Math.max(branches.get(row.branch) ?? -Infinity, row.updatedAt));
    if (row.repo !== null && row.repoName !== null) repositories.set(row.repo, { id: row.repo, name: row.repoName });
    for (const { time, duration } of windows) {
      const end = row[time] + duration;
      if (end > now) nextChange = Math.min(nextChange, end);
    }
    if (usesSnooze && row.state === "open" && row.snoozedUntil !== null && snoozeInEffect(row, now))
      nextChange = Math.min(nextChange, row.snoozedUntil);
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

  const activeApprovedIds = await activeApprovalIds(ownerId, q, selected, options);
  // A waking open item occupies an approval place even when the filter hides it.
  if (activeApprovedIds.size && selected.some((row) => activeApprovedIds.has(row.id))) {
    const [nextWake] = await inboxSelection(ownerId, q, now).select(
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
    projects: recentNames(projects, LIMITS.itemProjectChoices),
    branches: recentNames(branches, LIMITS.itemBranchChoices),
    repositories: [...repositories.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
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
  const { sorted, activeApprovedIds, nextChange, machines, projects, branches, repositories } = evaluation;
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
    branches,
    repositories,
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
