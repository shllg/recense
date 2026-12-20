import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import {
  LIMITS,
  MediaRemovalRequest,
  MediaRemovalResult,
  ReviewEvent,
  ReviewEventName,
  RevisionView,
  StorageView,
} from "./index.ts";

test("the owner-wide media event carries no review or file data", () => {
  expect(ReviewEventName.parse("media")).toBe("media");
  expect(ReviewEvent.parse({ type: "media", reviewId: randomUUID(), path: "clip.mp4" })).toEqual({ type: "media" });
});

test("storage reports safe counts and up to five reviews with valid titles", () => {
  const review = { id: randomUUID(), title: "Synthetic", bytes: 2, binned: true };
  const view = {
    files: { recordings: 1, images: 2, other: 0 },
    databaseBytes: 3,
    backupBytes: 0,
    totalBytes: 6,
    largestReviews: [review],
  };
  expect(StorageView.parse(view)).toEqual(view);
  for (const patch of [
    { largestReviews: Array(6).fill(review) },
    { largestReviews: [{ ...review, title: " " }] },
    { files: { ...view.files, other: -1 } },
    { backupBytes: 0.1 },
    { totalBytes: 2 ** 53 },
  ])
    expect(StorageView.safeParse({ ...view, ...patch }).success).toBe(false);
});

test("removal accepts only the kind and whole days, and returns nonnegative counts", () => {
  for (const kind of ["recordings", "media"]) {
    for (const olderThanDays of [1, 3650])
      expect(MediaRemovalRequest.parse({ kind, olderThanDays })).toEqual({ kind, olderThanDays });
    for (const olderThanDays of [0, 3651, 1.5, "1"])
      expect(MediaRemovalRequest.safeParse({ kind, olderThanDays }).success).toBe(false);
  }
  for (const patch of [{ kind: "images" }, { ownerId: "foreign" }])
    expect(MediaRemovalRequest.safeParse({ kind: "media", olderThanDays: 1, ...patch }).success).toBe(false);
  const counts = { files: 2, writeups: 1, bytes: 0 };
  expect(MediaRemovalResult.parse(counts)).toEqual(counts);
  for (const patch of [{ files: -1 }, { writeups: 0.5 }, { bytes: 2 ** 53 }])
    expect(MediaRemovalResult.safeParse({ ...counts, ...patch }).success).toBe(false);
});

test("older revisions default to no removed media and each marker has an internal URL and timestamp", () => {
  const revision = {
    seq: 1,
    base: null,
    head: null,
    main: null,
    writeupEmpty: true,
    topics: [],
    files: [],
    writeup: { sections: [] },
    docs: [],
    threads: [],
    changedBlocks: [],
  };
  expect(RevisionView.parse(revision).removedMedia).toEqual([]);
  const marker = { url: `/api/v1/media/${"a".repeat(64)}`, removedAt: "2026-03-01T10:00:00Z" };
  const parse = (removedMedia: unknown[]) => RevisionView.safeParse({ ...revision, removedMedia });
  expect(parse([marker]).data?.removedMedia).toEqual([marker]);
  for (const invalid of [
    [{ ...marker, url: "/other" }],
    [{ ...marker, removedAt: "yesterday" }],
    Array(LIMITS.mediaPerRevision + 1).fill(marker),
  ])
    expect(parse(invalid).success).toBe(false);
});
