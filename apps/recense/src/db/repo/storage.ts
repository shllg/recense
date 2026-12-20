import type { MediaRemovalRequest, StorageView } from "@recense/contract";
import { sql } from "drizzle-orm";
import type { Db } from "../client.ts";
import { addBlobCleanup } from "./blob-cleanups.ts";

type MediaTypes = { recordings: string[]; images: string[] };

// A removal can release only files.new_blob. All other references always retain their
// blob, and count toward their review even if no current file uses the same content.
function otherReferences(ownerId: string) {
  return sql`
    SELECT r.review_id, f.old_blob FROM files f JOIN revisions r ON r.id = f.revision_id
      WHERE f.owner_id = ${ownerId} AND r.owner_id = ${ownerId} AND f.old_blob IS NOT NULL
    UNION ALL SELECT r.review_id, f.rendered_blob FROM files f JOIN revisions r ON r.id = f.revision_id
      WHERE f.owner_id = ${ownerId} AND r.owner_id = ${ownerId} AND f.rendered_blob IS NOT NULL
    UNION ALL SELECT r.review_id, d.blob FROM diff_images d JOIN files f ON f.id = d.file_id
      JOIN revisions r ON r.id = f.revision_id
      WHERE d.owner_id = ${ownerId} AND f.owner_id = ${ownerId} AND r.owner_id = ${ownerId} AND d.blob IS NOT NULL
    UNION ALL SELECT r.review_id, w.source_blob FROM writeups w JOIN revisions r ON r.id = w.revision_id
      WHERE w.owner_id = ${ownerId} AND r.owner_id = ${ownerId}
    UNION ALL SELECT r.review_id, w.rendered_blob FROM writeups w JOIN revisions r ON r.id = w.revision_id
      WHERE w.owner_id = ${ownerId} AND r.owner_id = ${ownerId}
    UNION ALL SELECT review_id, source_blob FROM question_sets WHERE owner_id = ${ownerId}
    UNION ALL SELECT review_id, rendered_blob FROM question_sets WHERE owner_id = ${ownerId}
    UNION ALL SELECT review_id, old_blob FROM viewed_files WHERE owner_id = ${ownerId}
    UNION ALL SELECT review_id, new_blob FROM viewed_files WHERE owner_id = ${ownerId}`;
}

export function reviewStorage(ownerId: string, db: Db, types: MediaTypes) {
  return db.read(async (q) => {
    const totals = await q.values<[keyof StorageView["files"], number]>(sql`
      SELECT CASE
        WHEN sha256 IN (SELECT new_blob FROM files WHERE owner_id = ${ownerId} AND media_type IN ${types.recordings})
          THEN 'recordings'
        WHEN sha256 IN (SELECT new_blob FROM files WHERE owner_id = ${ownerId} AND media_type IN ${types.images})
          OR sha256 IN (SELECT blob FROM diff_images WHERE owner_id = ${ownerId})
          THEN 'images'
        ELSE 'other' END AS kind, SUM(size)
      FROM blobs WHERE owner_id = ${ownerId} GROUP BY kind`);
    const files = { recordings: 0, images: 0, other: 0 };
    for (const [kind, size] of totals) files[kind] = size;

    const largest = await q.values<[string, string, number, number]>(sql`
      WITH refs(review_id, sha) AS (
        ${otherReferences(ownerId)}
        UNION ALL SELECT r.review_id, f.new_blob FROM files f JOIN revisions r ON r.id = f.revision_id
          WHERE f.owner_id = ${ownerId} AND r.owner_id = ${ownerId}
      ), distinct_refs AS (SELECT DISTINCT review_id, sha FROM refs WHERE sha IS NOT NULL)
      SELECT r.id, r.title, COALESCE(SUM(b.size), 0) AS bytes, r.binned_at IS NOT NULL
      FROM reviews r LEFT JOIN distinct_refs d ON d.review_id = r.id
        LEFT JOIN blobs b ON b.owner_id = ${ownerId} AND b.sha256 = d.sha
      WHERE r.owner_id = ${ownerId}
      GROUP BY r.id ORDER BY bytes DESC, r.updated_at DESC, r.id LIMIT 5`);
    return {
      files,
      largestReviews: largest.map(([id, title, bytes, binned]) => ({ id, title, bytes, binned: !!binned })),
    };
  });
}

export function markRemovedMedia(
  ownerId: string,
  db: Db,
  types: MediaTypes,
  request: MediaRemovalRequest,
  now: number,
) {
  const cutoff = now - request.olderThanDays * 86_400_000;
  const eligible = request.kind === "recordings" ? types.recordings : [...types.recordings, ...types.images];
  return db.transaction(
    async (q) => {
      // Decide for the whole sha under the writer lock. Materialize before clearing any
      // references so that aliases see exactly the same selection throughout the update.
      const rows = await q.values<[string, string]>(sql`
      WITH retained(review_id, sha) AS (${otherReferences(ownerId)}),
      removable(sha) AS MATERIALIZED (
        SELECT f.new_blob FROM files f JOIN revisions r ON r.id = f.revision_id
        JOIN reviews v ON v.id = r.review_id AND v.owner_id = ${ownerId}
        WHERE f.owner_id = ${ownerId} AND r.owner_id = ${ownerId} AND f.new_blob IS NOT NULL
        GROUP BY f.new_blob
        HAVING MIN(v.moved_to_url IS NULL AND f.role = 'asset' AND f.parent_doc_id IS NULL AND f.removed_at IS NULL
          AND f.media_type IN ${eligible} AND r.created_at < ${cutoff}
          AND NOT EXISTS (SELECT 1 FROM doc_assets a WHERE a.owner_id = ${ownerId} AND a.asset_id = f.id))
        EXCEPT SELECT sha FROM retained
      )
      UPDATE files SET removed_blob = new_blob, removed_at = ${now}, new_blob = NULL
      WHERE owner_id = ${ownerId} AND new_blob IN (SELECT sha FROM removable)
      RETURNING removed_blob, revision_id`);
      const hashes = new Set<string>();
      const revisions = new Set<string>();
      for (const [hash, revision] of rows) {
        hashes.add(hash);
        revisions.add(revision);
      }
      // Commit the work with the marks so a stop before cleanup cannot strand the blobs.
      for (const hash of hashes) await addBlobCleanup(ownerId, q, hash);
      return { files: rows.length, writeups: revisions.size };
    },
    { offThread: true },
  );
}
