import { setImmediate } from "node:timers/promises";
import { decodeText } from "@recense/core";
import { and, eq, gt } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { owners, revisions, writeups } from "../db/schema.ts";
import type { BlobStore } from "../store/blobs.ts";

/** Startup maintenance enumerates owners, then reads sources and fills revisions within one owner at a time. */
export async function backfillNeedsYouCounts(db: Db, blobs: BlobStore, signal?: AbortSignal) {
  const ownerRows = await db.read((q) => q.select({ ownerId: owners.id }).from(owners));
  for (const { ownerId } of ownerRows) {
    const pending = and(eq(revisions.ownerId, ownerId), eq(revisions.needsYouKnown, false));
    let lastId = "";
    while (!signal?.aborted) {
      const rows = await db.read((q) =>
        q
          .select({ id: revisions.id, sourceBlob: writeups.sourceBlob })
          .from(revisions)
          .leftJoin(writeups, and(eq(writeups.ownerId, ownerId), eq(writeups.revisionId, revisions.id)))
          .where(and(pending, gt(revisions.id, lastId)))
          .orderBy(revisions.id)
          .limit(100),
      );
      if (!rows.length) break;
      const updates: { id: string; count: number | null }[] = [];
      for (const { id, sourceBlob } of rows) {
        if (signal?.aborted) return;
        lastId = id;
        let count = null;
        if (sourceBlob !== null) {
          let bytes: Uint8Array | null;
          try {
            bytes = await blobs.get(ownerId, sourceBlob);
          } catch {
            // Leave this revision pending for the next server start.
            continue;
          }
          try {
            const source: unknown = bytes && JSON.parse(decodeText(bytes));
            if (source && typeof source === "object" && "needsYou" in source && Array.isArray(source.needsYou))
              count = source.needsYou.length;
          } catch {
            // An unreadable historical writeup has no recoverable count.
          }
        }
        updates.push({ id, count });
      }
      if (signal?.aborted) return;
      await db.transaction(
        async (q) => {
          for (const { id, count } of updates)
            await q
              .update(revisions)
              .set({ needsYouCount: count, needsYouKnown: true })
              .where(and(pending, eq(revisions.id, id)));
        },
        { offThread: true },
      );
      await setImmediate();
    }
  }
}
