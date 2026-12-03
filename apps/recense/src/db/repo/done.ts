import { type DoneItem, type DoneQuery, DoneView, LIMITS, matchItemFields } from "@recense/contract";
import { and, asc, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import type { Db } from "../client.ts";
import { instances, repos, reviewGroupMembers, reviews, revisions } from "../schema.ts";

/** One snapshot supplies the unfiltered facets, filtered total and cursor page. */
export function listDone(ownerId: string, db: Db, query: DoneQuery): Promise<DoneView> {
  return db.read(async (q) => {
    const newestSeq = q
      .select({ seq: max(revisions.seq) })
      .from(revisions)
      .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, reviews.id)));
    const rows = await q
      .select({
        id: reviews.id,
        title: reviews.title,
        state: reviews.state,
        origin: { id: instances.id, name: instances.name },
        project: sql<string | null>`coalesce(${reviews.project}, nullif(${repos.name}, '.git'))`,
        branch: reviews.branch,
        updatedAt: reviews.updatedAt,
        newestRevision: revisions.seq,
        kind: sql<DoneItem["kind"]>`case when ${revisions.writeupEmpty} and ${revisions.base} is null
          then 'publish' else 'review' end`,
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
      )
      .orderBy(desc(reviews.updatedAt), asc(reviews.id))
      .all();

    const machines = new Map<string, DoneItem["origin"]>();
    const projects = new Set<string>();
    const cursor = query.beforeAt && query.beforeId ? { at: Date.parse(query.beforeAt), id: query.beforeId } : null;
    const items = [];
    let total = 0;
    let more = false;
    for (const row of rows) {
      machines.set(row.origin.id, row.origin);
      if (row.project !== null) projects.add(row.project);
      if (
        (query.kind && row.kind !== query.kind) ||
        (query.machine && row.origin.id !== query.machine) ||
        (query.project && row.project !== query.project) ||
        (query.q && matchItemFields(query.q, row) === null)
      )
        continue;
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
