import {
  createItemFilter,
  type ItemSearchRequest,
  type ItemSearchResult,
  LIMITS,
  matchItemFields,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
import type { Db } from "../client.ts";
import { instances, repos, reviewGroupMembers, reviewPins, reviews, revisions } from "../schema.ts";
import {
  activeApprovalIds,
  type ItemOptions,
  inboxRows,
  itemProject,
  listedItem,
  newestRevisionJoin,
} from "./items.ts";

export function searchItems(
  ownerId: string,
  db: Db,
  { q: term }: ItemSearchRequest,
  options: ItemOptions,
): Promise<ItemSearchResult> {
  return db.read(async (q) => {
    const rows = await q
      .select({
        id: reviews.id,
        title: reviews.title,
        branch: reviews.branch,
        origin: { id: instances.id, name: instances.name },
        project: itemProject,
        state: reviews.state,
        approvedAt: reviews.approvedAt,
        groupId: reviewGroupMembers.groupId,
        pinId: reviewPins.reviewId,
        updatedAt: reviews.updatedAt,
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
      .where(and(eq(reviews.ownerId, ownerId), listedItem));
    const matches: ((typeof rows)[number] & { score: number })[] = [];
    const passesFilter = createItemFilter(term);
    for (const row of rows) {
      if (!passesFilter(row)) continue;
      const score = matchItemFields(term, row);
      if (score !== null) matches.push({ ...row, score });
    }
    const activeApprovedIds = await activeApprovalIds(ownerId, q, matches, options);
    const done = (row: (typeof rows)[number]) =>
      row.groupId === null &&
      row.pinId === null &&
      (row.state === "settled" || (row.state === "approved" && !activeApprovedIds.has(row.id)));
    matches.sort(
      (a, b) =>
        Number(done(a)) - Number(done(b)) ||
        b.score - a.score ||
        b.updatedAt - a.updatedAt ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    const ids = matches.slice(0, LIMITS.itemSearchItems).map((row) => row.id);
    const { items } = await inboxRows(ownerId, q, ids, { ...options, activeApprovedIds }, listedItem);
    return { items, total: matches.length };
  });
}
