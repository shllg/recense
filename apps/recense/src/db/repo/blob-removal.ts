import { sql } from "drizzle-orm";
import type { Db } from "../client.ts";
import { pendingBlobCleanup, removeBlobCleanup } from "./blob-cleanups.ts";

/**
 * Remove an owner's blob row once no row of that owner references it. The reference check and the
 * delete are one statement in one write transaction, so a row that gained a reference cannot lose its
 * blob. The caller holds the sha's lock and then calls BlobStore.unlinkIfUnheld, which checks every owner.
 */
export function removeUnreferencedBlob(db: Db, ownerId: string, sha: string, retry = false) {
  return db.transaction(
    async (q) => {
      if (!/^[0-9a-f]{64}$/.test(sha)) return { removed: false, bytes: 0, skipped: true };
      // An upload may have cancelled this retry since the list was read. Even a put
      // in a caller's transaction cannot slip between this check and the delete.
      if (retry && !(await pendingBlobCleanup(ownerId, q, sha).get()))
        return { removed: false, bytes: 0, skipped: true };
      const removed = await q.values<[number]>(sql`DELETE FROM blobs
        WHERE owner_id = ${ownerId} AND sha256 = ${sha}
          AND NOT EXISTS (SELECT 1 FROM files WHERE owner_id = ${ownerId}
            AND (old_blob = ${sha} OR new_blob = ${sha} OR rendered_blob = ${sha}))
          AND NOT EXISTS (SELECT 1 FROM diff_images WHERE owner_id = ${ownerId} AND blob = ${sha})
          AND NOT EXISTS (SELECT 1 FROM question_sets WHERE owner_id = ${ownerId} AND (source_blob = ${sha} OR rendered_blob = ${sha}))
          AND NOT EXISTS (SELECT 1 FROM writeups WHERE owner_id = ${ownerId}
            AND (source_blob = ${sha} OR rendered_blob = ${sha}))
          AND NOT EXISTS (SELECT 1 FROM viewed_files WHERE owner_id = ${ownerId}
            AND (old_blob = ${sha} OR new_blob = ${sha}))
        RETURNING size`);
      if (retry && removed.length === 0) {
        // A missing row still needs an unlink. For a live reference, retire this retry
        // before another removal can mark the last reference and queue the same hash.
        const [kept] = await q.values<[number]>(
          sql`SELECT 1 FROM blobs WHERE owner_id = ${ownerId} AND sha256 = ${sha}`,
        );
        if (kept) {
          await removeBlobCleanup(ownerId, q, sha);
          return { removed: false, bytes: 0, skipped: true };
        }
      }
      return { removed: removed.length > 0, bytes: removed[0]?.[0] ?? 0 };
    },
    { offThread: true },
  );
}
