import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { MediaRemovalRequest, MediaRemovalResult, StorageView } from "@recense/contract";
import type { Hono } from "hono";
import { markRemovedMedia, reviewStorage } from "../../db/repo/storage.ts";
import type { AppDeps } from "../app.ts";
import type { AppEnv } from "../auth/principal.ts";
import { retryBlobCleanups } from "../clean-blobs.ts";
import { parseBody } from "../http/body.ts";
import { IMAGE_TYPES, RECORDING_TYPES } from "../media.ts";

const types = { recordings: RECORDING_TYPES, images: IMAGE_TYPES };

async function fileBytes(path: string) {
  try {
    const stat = await lstat(path);
    return stat.isFile() ? stat.size : 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

async function backupBytes(dir: string) {
  try {
    if (!(await lstat(dir)).isDirectory()) return 0;
    let bytes = 0;
    for (const entry of await readdir(dir, { withFileTypes: true }))
      if (entry.isFile()) bytes += await fileBytes(join(dir, entry.name));
    return bytes;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

export function storageRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  app.get("/api/v1/storage", async (c) => {
    const { ownerId } = c.get("principal");
    const [{ files, largestReviews }, sizes, backups] = await Promise.all([
      reviewStorage(ownerId, deps.db, types),
      Promise.all(
        ["recense.db", "recense.db-wal", "recense.db-shm"].map((name) => fileBytes(join(deps.stateDir, name))),
      ),
      backupBytes(join(deps.stateDir, "backups")),
    ]);
    const databaseBytes = sizes.reduce((sum, size) => sum + size, 0);
    const totalBytes = files.recordings + files.images + files.other + databaseBytes + backups;
    return c.json(StorageView.parse({ files, databaseBytes, backupBytes: backups, totalBytes, largestReviews }));
  });
  app.post("/api/v1/storage/media-removal", async (c) => {
    const { ownerId } = c.get("principal");
    const request = parseBody(c, MediaRemovalRequest);
    const { files, writeups } = await markRemovedMedia(ownerId, deps.db, types, request, deps.now());
    if (files > 0) deps.events?.emit(ownerId, { type: "media" });
    const bytes = await retryBlobCleanups(deps, ownerId);
    if (files === 0 && bytes > 0) deps.events?.emit(ownerId, { type: "media" });
    return c.json(MediaRemovalResult.parse({ files, writeups, bytes }));
  });
}
