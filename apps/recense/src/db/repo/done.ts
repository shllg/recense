import { createItemFilter, type DoneItem, type DoneQuery, DoneView, LIMITS } from "@recense/contract";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db, Queries } from "../client.ts";
import { instances, repos, reviewGroupMembers, reviews, revisions } from "../schema.ts";
import { itemProject, listItemTags, newestRevisionJoin, revisionKind } from "./items.ts";

export function doneRowsQuery(ownerId: string, q: Queries) {
  return q
    .select({
      id: reviews.id,
      title: reviews.title,
      state: reviews.state,
      origin: { id: reviews.originInstanceId, name: instances.name },
      project: itemProject,
      branch: reviews.branch,
      updatedAt: reviews.updatedAt,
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
