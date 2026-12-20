import { z } from "zod";
import { PublishRequest } from "./publish.ts";

export const REMOVED_MEDIA_FEATURE = "removed-media";

const count = z.int().nonnegative();
export const StorageView = z.object({
  totalBytes: count,
  files: z.object({ recordings: count, images: count, other: count }),
  databaseBytes: count,
  backupBytes: count,
  largestReviews: z
    .array(
      z.object({
        id: z.uuid(),
        title: PublishRequest.shape.title,
        bytes: count,
        binned: z.boolean(),
      }),
    )
    .max(5),
});
export type StorageView = z.infer<typeof StorageView>;

export const MediaRemovalRequest = z.strictObject({
  kind: z.enum(["recordings", "media"]),
  olderThanDays: z.int().min(1).max(3650),
});
export type MediaRemovalRequest = z.infer<typeof MediaRemovalRequest>;

export const MediaRemovalResult = z.object({ files: count, writeups: count, bytes: count });
export type MediaRemovalResult = z.infer<typeof MediaRemovalResult>;
