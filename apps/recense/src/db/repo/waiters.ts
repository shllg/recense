import { randomUUID } from "node:crypto";
import { and, eq, gt, lte, max, sql } from "drizzle-orm";
import type { Principal } from "../../server/auth/principal.ts";
import type { Db, Queries } from "../client.ts";
import { agentWaiters, revisions } from "../schema.ts";
import { requireReview } from "./thread-access.ts";

export async function storedWaits(ownerId: string, q: Queries, now: number): Promise<Map<string, number>> {
  const newestRevision = q
    .select({ seq: max(revisions.seq) })
    .from(revisions)
    .where(and(eq(revisions.ownerId, ownerId), eq(revisions.reviewId, agentWaiters.reviewId)));
  const rows = await q
    .select({ reviewId: agentWaiters.reviewId, revision: sql<number | null>`${newestRevision}` })
    .from(agentWaiters)
    .where(and(eq(agentWaiters.ownerId, ownerId), gt(agentWaiters.expiresAt, now)))
    .groupBy(agentWaiters.reviewId);
  const waits = new Map<string, number>();
  for (const { reviewId, revision } of rows) {
    if (revision !== null) waits.set(reviewId, revision);
  }
  return waits;
}

export function beginWait(ownerId: string, db: Db, principal: Principal, reviewId: string, now: number) {
  return db.transaction(
    async (q) => {
      await requireReview(ownerId, q, reviewId, principal);
      await q.delete(agentWaiters).where(and(eq(agentWaiters.ownerId, ownerId), lte(agentWaiters.expiresAt, now)));
      const id = randomUUID();
      await q.insert(agentWaiters).values({ id, ownerId, reviewId, expiresAt: now + 30000 });
      return id;
    },
    { offThread: true },
  );
}

export function renewWait(ownerId: string, db: Db, id: string, now: number) {
  return db.transaction(
    async (q) => {
      await q
        .update(agentWaiters)
        .set({ expiresAt: now + 30000 })
        .where(and(eq(agentWaiters.ownerId, ownerId), eq(agentWaiters.id, id)));
    },
    { offThread: true },
  );
}

export function endWait(ownerId: string, db: Db, id: string) {
  return db.transaction(
    async (q) => {
      await q.delete(agentWaiters).where(and(eq(agentWaiters.ownerId, ownerId), eq(agentWaiters.id, id)));
    },
    { offThread: true },
  );
}
