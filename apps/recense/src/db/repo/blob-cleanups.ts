import { and, eq } from "drizzle-orm";
import type { Queries } from "../client.ts";
import { blobCleanups } from "../schema.ts";

function cleanupKey(ownerId: string, sha: string) {
  return and(eq(blobCleanups.ownerId, ownerId), eq(blobCleanups.sha256, sha));
}

export function pendingBlobCleanup(ownerId: string, q: Queries, sha: string) {
  return q.select().from(blobCleanups).where(cleanupKey(ownerId, sha));
}

export async function addBlobCleanup(ownerId: string, q: Queries, sha: string) {
  await q.insert(blobCleanups).values({ ownerId, sha256: sha }).onConflictDoNothing();
}

export async function listBlobCleanups(ownerId: string, q: Queries) {
  const rows = await q.select({ sha: blobCleanups.sha256 }).from(blobCleanups).where(eq(blobCleanups.ownerId, ownerId));
  return rows.map(({ sha }) => sha);
}

export async function removeBlobCleanup(ownerId: string, q: Queries, sha: string) {
  await q.delete(blobCleanups).where(cleanupKey(ownerId, sha));
}
