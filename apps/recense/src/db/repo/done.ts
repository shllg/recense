import { createItemFilter, type DoneItem, type DoneQuery, DoneView, LIMITS } from "@recense/contract";
import { and, asc, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import type { Db, Queries } from "../client.ts";
import { instances, repos, reviewGroupMembers, reviews, revisions } from "../schema.ts";

export function doneQueries(ownerId: string, q: Queries, query: DoneQuery) {
  const newestSeq = q
    .select({ seq: max(revisions.seq) })
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviews.id)));
  const done = q.$with("done").as(
    q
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
          isNull(reviewGroupMembers.reviewId),
        ),
      ),
  );
  const filteredRows = q
    .with(done)
    .select()
    .from(done)
    .where(
      and(
        query.kind ? eq(done.kind, query.kind) : undefined,
        query.machine ? eq(done.origin.id, query.machine) : undefined,
        query.project ? eq(done.project, query.project) : undefined,
      ),
    )
    .orderBy(desc(done.updatedAt), asc(done.id));
  const facetPairs = q.with(done).selectDistinct({ origin: done.origin, project: done.project }).from(done);
  return { filteredRows, facetPairs };
}

/**
 * The first statement supplies the rows, total and page. The second reads the facets,
 * so a write that commits between them can only change the filter options.
 */
export function listDone(ownerId: string, db: Db, query: DoneQuery): Promise<DoneView> {
  return db.read(async (q) => {
    const { filteredRows, facetPairs } = doneQueries(ownerId, q, query);
    const rows = await filteredRows.all();
    const facets = await facetPairs.all();
    const machines = new Map<string, DoneItem["origin"]>();
    const projects = new Set<string>();
    for (const { origin, project } of facets) {
      machines.set(origin.id, origin);
      if (project !== null) projects.add(project);
    }
    const matches = query.q ? createItemFilter(query.q) : undefined;
    const cursor = query.beforeAt && query.beforeId ? { at: Date.parse(query.beforeAt), id: query.beforeId } : null;
    const items = [];
    let total = 0;
    let more = false;
    for (const row of rows) {
      if (matches && !matches(row)) continue;
      total++;
      if (cursor && (row.updatedAt > cursor.at || (row.updatedAt === cursor.at && row.id <= cursor.id))) continue;
      if (items.length < LIMITS.doneItems) {
        items.push({ ...row, updatedAt: new Date(row.updatedAt).toISOString() });
      } else more = true;
    }
    return DoneView.parse({
      items,
      total,
      more,
      machines: [...machines.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
      projects: [...projects].sort((a, b) => a.localeCompare(b)),
    });
  });
}
