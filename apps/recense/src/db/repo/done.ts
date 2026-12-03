import { createItemFilter, type DoneItem, type DoneQuery, DoneView, LIMITS } from "@recense/contract";
import { and, asc, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import type { Db } from "../client.ts";
import { instances, repos, reviewGroupMembers, reviews, revisions } from "../schema.ts";

/** One statement supplies the unfiltered facets, filtered total and cursor page. */
export function listDone(ownerId: string, db: Db, query: DoneQuery): Promise<DoneView> {
  return db.read(async (q) => {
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
    const facets = q.$with("facets").as(
      q
        .selectDistinct({
          id: done.origin.id,
          name: done.origin.name,
          project: sql<string | null>`${done.project}`.as("facet_project"),
        })
        .from(done),
    );
    // A facet pair survives even if no item passes the filters. IS also joins two null projects.
    const rows = await q
      .with(done, facets)
      .select()
      .from(facets)
      .leftJoin(
        done,
        and(
          eq(done.origin.id, facets.id),
          sql`${done.project} is ${facets.project}`,
          query.kind ? eq(done.kind, query.kind) : undefined,
          query.machine ? eq(done.origin.id, query.machine) : undefined,
          query.project ? eq(done.project, query.project) : undefined,
        ),
      )
      .orderBy(desc(done.updatedAt), asc(done.id))
      .all();

    const machines = new Map<string, DoneItem["origin"]>();
    const projects = new Set<string>();
    const matches = query.q ? createItemFilter(query.q) : undefined;
    const cursor = query.beforeAt && query.beforeId ? { at: Date.parse(query.beforeAt), id: query.beforeId } : null;
    const items = [];
    let total = 0;
    let more = false;
    for (const { facets: facet, done: row } of rows) {
      machines.set(facet.id, { id: facet.id, name: facet.name });
      if (facet.project !== null) projects.add(facet.project);
      if (!row || (matches && !matches(row))) continue;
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
