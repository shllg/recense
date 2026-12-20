import { addBlobCleanup, listBlobCleanups, removeBlobCleanup } from "../db/repo/blob-cleanups.ts";
import { removeUnreferencedBlob } from "../db/repo/blob-removal.ts";
import type { AppDeps } from "./app.ts";
import { yieldToLoop } from "./pacing.ts";

export const CLEANUP_BATCH = 16;

export async function retryBlobCleanups(deps: AppDeps, ownerId: string) {
  let pending: string[];
  try {
    pending = await deps.db.read((q) => listBlobCleanups(ownerId, q));
  } catch {
    console.error("recense: could not list pending blob cleanups");
    return 0;
  }
  return cleanBlobs(deps, ownerId, pending, "retry");
}

async function cleanBlob(deps: AppDeps, ownerId: string, hash: string, retry: boolean) {
  try {
    const row = await removeUnreferencedBlob(deps.db, ownerId, hash, retry);
    if (row.skipped || (!retry && !row.removed)) return;
    // A failed unlink left the file but no row. Only count those bytes if the file goes.
    const size = row.removed ? row.bytes : deps.blobs.sizeOnDisk(hash);
    const unlinked = await deps.blobs.unlinkIfUnheld(hash);
    return unlinked ? size : row.bytes;
  } catch (error) {
    // Record the failure before releasing the lock so the next put can cancel it.
    if (!retry) {
      try {
        await deps.db.query((q) => addBlobCleanup(ownerId, q, hash));
      } catch {
        console.error("recense: could not record pending blob cleanup");
      }
    }
    throw error;
  }
}

/**
 * Free the blobs nothing of this owner uses any more, a batch at a time with a yield between
 * batches. Each blob goes under its sha's lock, so a put of the same content is whole before or
 * after the removal. Resolves always; failures are logged.
 */
export async function cleanBlobs(
  deps: AppDeps,
  ownerId: string,
  candidates: readonly string[],
  operation: "a review delete" | "retry" = "a review delete",
): Promise<number> {
  const retry = operation === "retry";
  let bytes = 0;
  for (let i = 0; i < candidates.length; i += CLEANUP_BATCH) {
    for (const hash of candidates.slice(i, i + CLEANUP_BATCH)) {
      try {
        await deps.blobs.exclusive(hash, async () => {
          // Leave a held retry pending unless a put already cancelled it.
          if (retry && deps.blobs.leased(ownerId, hash)) return;
          const freed = await cleanBlob(deps, ownerId, hash, retry);
          if (freed === undefined) return;
          bytes += freed;
          if (retry) await deps.db.query((q) => removeBlobCleanup(ownerId, q, hash));
        });
      } catch {
        console.error(retry ? "recense: blob cleanup retry failed" : `recense: blob cleanup after ${operation} failed`);
      }
    }
    await yieldToLoop("lifecycle-blob-cleanup");
  }
  return bytes;
}
