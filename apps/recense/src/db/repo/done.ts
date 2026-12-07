import { createItemFilter, type DoneItem, type DoneQuery, DoneView, LIMITS } from "@recense/contract";
import { and, asc, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import type { Db, Queries } from "../client.ts";
import { instances, repos, reviewGroupMembers, reviews, revisions } from "../schema.ts";
import { listItemTags } from "./items.ts";

export function doneRowsQuery(ownerId: string, q: Queries) {
  const newestSeq = q
    .select({ seq: max(revisions.seq) })
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviews.id)));
  return q
    .select({
      id: reviews.id,
      title: reviews.title,
      state: reviews.state,
      origin: { id: reviews.originInstanceId, name: instances.name },
      project: sql<string | null>`coalesce(${reviews.project}, nullif(${repos.name}, '.git'))`.as("project"),
      branch: reviews.branch,
      updatedAt: reviews.updatedAt,
      newestRevision: revisions.seq,
      kind: sql<DoneItem["kind"]>`case when ${revisions.writeupEmpty} and ${revisions.base} is null
        then 'publish' else 'review' end`.as("kind"),
    })
    .from(reviews)
    .innerJoin(
      revisions,
      and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviews.id), eq(revisions.seq, newestSeq)),
    )
    .innerJoin(instances, eq(instances.id, reviews.originInstanceId))
    .leftJoin(repos, and(eq(repos.ownerId, ownerId), eq(repos.id, reviews.repoId)))
    .leftJoin(
      reviewGroupMembers,
      and(eq(reviewGroupMembers.ownerId, ownerId), eq(reviewGroupMembers.reviewId, reviews.id)),
    )
    .where(
      and(
        eq(reviews.ownerId, ownerId),
        inArray(reviews.state, ["approved", "settled"]),
        isNull(reviews.binnedAt),
        isNull(reviews.movedToUrl),
        isNull(reviewGroupMembers.reviewId),
      ),
    )
    .orderBy(desc(reviews.updatedAt), asc(reviews.id));
}

/** One statement supplies both the rows and the unfiltered machine and project facets. */
export function listDone(ownerId: string, db: Db, query: DoneQuery): Promise<DoneView> {
  return db.read(async (q) => {
    const rows = await doneRowsQuery(ownerId, q).all();
    const machines = new Map<string, DoneItem["origin"]>();
    const projects = new Set<string>();
    const matches = query.q ? createItemFilter(query.q) : undefined;
    const cursor = query.beforeAt && query.beforeId ? { at: Date.parse(query.beforeAt), id: query.beforeId } : null;
    const items = [];
    let total = 0;
    let more = false;
    for (const row of rows) {
      machines.set(row.origin.id, row.origin);
      if (row.project !== null) projects.add(row.project);
      if (query.kind !== undefined && row.kind !== query.kind) continue;
      if (query.machine !== undefined && row.origin.id !== query.machine) continue;
      if (query.project !== undefined && row.project !== query.project) continue;
      if (matches && !matches(row)) continue;
      total++;
      if (cursor && (row.updatedAt > cursor.at || (row.updatedAt === cursor.at && row.id <= cursor.id))) continue;
      if (items.length < LIMITS.doneItems) {
        items.push({ ...row, updatedAt: new Date(row.updatedAt).toISOString() });
      } else more = true;
    }
    const tags = await listItemTags(
      ownerId,
      q,
      items.map((item) => item.id),
    );
    return DoneView.parse({
      items: items.map((item) => ({ ...item, tags: tags.get(item.id) ?? [] })),
      total,
      more,
      machines: [...machines.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
      projects: [...projects].sort((a, b) => a.localeCompare(b)),
    });
  });
}
