import { randomUUID } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { LIMITS, MediaRemovalResult, PublishResponse, RevisionView, StorageView } from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as cleanup from "../../db/repo/blob-cleanups.ts";
import * as removal from "../../db/repo/blob-removal.ts";
import { markRemovedMedia } from "../../db/repo/storage.ts";
import { readTopicMedia } from "../../db/repo/viewed.ts";
import { diffImages, docAssets, files, reviews, revisions, viewedFiles, writeups } from "../../db/schema.ts";
import { STAGE_PIN_MS } from "../../store/blobs.ts";
import { mp4, webm } from "../../test/recording.ts";
import { cleanBlobs, retryBlobCleanups } from "../clean-blobs.ts";
import { error, mailboxFixture } from "../mailbox/test-support.ts";
import { IMAGE_TYPES, RECORDING_TYPES } from "../media.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
  // Advance the store's lease clock alongside the route's age cutoff.
  vi.spyOn(Date, "now").mockImplementation(f.deps.now);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await f.cleanup();
});

const week = 7 * 86_400_000;
const route = "/storage/media-removal";
const image = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");
const empty = { files: 0, writeups: 0, bytes: 0 };
const filePath = (hash: string) => join(f.deps.stateDir, "blobs", hash.slice(0, 2), hash);

async function remove(kind = "recordings", who: "reviewer" | "foreign" = "reviewer") {
  const response = await f.request(route, "POST", { kind, olderThanDays: 7 }, who);
  expect(response.status).toBe(200);
  return MediaRemovalResult.parse(await response.json());
}
async function storage() {
  const response = await f.request("/storage", "GET");
  expect(response.status).toBe(200);
  return StorageView.parse(await response.json());
}
async function view(id: string, seq = 1, who: "reviewer" | "foreign" = "reviewer") {
  const response = await f.request(`/reviews/${id}/revisions/${seq}`, "GET", undefined, who);
  expect(response.status).toBe(200);
  return RevisionView.parse(await response.json());
}
async function publish(key: string, media: Record<string, Buffer | string>, foreign = false) {
  const assets = [];
  for (const [path, data] of Object.entries(media)) {
    const newBlob =
      typeof data === "string"
        ? data
        : await f.deps.blobs.put(foreign ? f.otherOwnerId : f.ownerId, data, "application/octet-stream");
    assets.push({ path, role: "asset", oldBlob: null, oldPath: null, newBlob, flag: null });
  }
  const overview = assets.map(({ path }) => `![Caption for ${path}](${path})`).join("\n\n");
  const response = await f.request(
    "/publish",
    "POST",
    {
      reviewKey: key.repeat(64),
      branch: null,
      repo: null,
      base: null,
      head: null,
      title: `Synthetic ${key}`,
      files: assets,
      topics: [],
      writeup: { overview, tldr: "", decisions: null, topics: {} },
    },
    foreign ? "stranger" : "agent",
  );
  expect(response.status).toBe(200);
  const { reviewId, revision } = PublishResponse.parse(await response.json());
  // Publish uses the database clock. Pin the new row to the fixture clock for cutoff tests.
  await f.db.query((q) =>
    q
      .update(revisions)
      .set({ createdAt: f.deps.now() })
      .where(
        and(
          eq(revisions.ownerId, foreign ? f.otherOwnerId : f.ownerId),
          eq(revisions.reviewId, reviewId),
          eq(revisions.seq, revision),
        ),
      ),
  );
  return reviewId;
}

test("storage counts each blob once, with recordings first, and ranks distinct bytes in each review including the bin", async () => {
  const { ownerId, revisionId, reviewId, deps } = f;
  expect((await storage()).backupBytes).toBe(0);
  const dir = join(deps.stateDir, "backups");
  await mkdir(dir);
  await writeFile(join(dir, "first.db"), "one");
  await writeFile(join(dir, "second.db"), "two");
  const recording = await deps.blobs.put(ownerId, mp4, "video/mp4");
  const picture = await deps.blobs.put(ownerId, image, "image/png");
  const other = await deps.blobs.put(ownerId, Buffer.from("data"), "text/plain");
  const unreferenced = await deps.blobs.put(ownerId, Buffer.from("free"), "text/plain");
  const diff = randomUUID();
  await f.db.query(async (q) => {
    const file = { ownerId, revisionId, role: "asset" as const, newBlob: recording };
    await q.insert(files).values([
      { ...file, path: "video.mp4", mediaType: "video/mp4", ord: 0 },
      { ...file, path: "alias.png", mediaType: "image/png", ord: 1 },
      {
        ...file,
        id: diff,
        path: "diff.png",
        role: "diff",
        mediaType: "text/plain",
        newBlob: null,
        oldBlob: other,
        ord: 2,
      },
    ]);
    await q.insert(diffImages).values({ ownerId, fileId: diff, side: "new", blob: picture });
    await q.insert(writeups).values({ ownerId, revisionId, sourceBlob: other, renderedBlob: other });
    for (let i = 1; i < 6; i++) {
      const reviewId = randomUUID();
      const id = randomUUID();
      await q.insert(reviews).values({
        ownerId,
        id: reviewId,
        originInstanceId: f.instanceId,
        reviewKey: String(i).repeat(64),
        title: `Review ${i}`,
        updatedAt: i,
        binnedAt: i === 5 ? i : null,
      });
      await q.insert(revisions).values({ ownerId, reviewId, id, seq: 1, contentKey: randomUUID() });
      await q.insert(files).values({ ...file, revisionId: id, path: "shared.mp4", ord: 0, mediaType: "video/mp4" });
    }
  });
  const result = await storage();
  const sizes = await Promise.all(["", "-wal", "-shm"].map((suffix) => stat(f.file + suffix)));
  const databaseBytes = sizes.reduce((n, s) => n + s.size, 0);
  expect(result.files).toEqual({ recordings: mp4.length, images: image.length, other: 8 });
  expect(result.databaseBytes).toBe(databaseBytes);
  expect(result.backupBytes).toBe(6);
  expect(result.totalBytes).toBe(databaseBytes + 6 + mp4.length + image.length + 8);
  expect(result.largestReviews.map((r) => r.title)).toEqual([
    "Synthetic review",
    "Review 5",
    "Review 4",
    "Review 3",
    "Review 2",
  ]);
  expect(result.largestReviews[0]).toMatchObject({ id: reviewId, binned: false, bytes: mp4.length + image.length + 4 });
  expect(result.largestReviews[1]).toMatchObject({ binned: true, bytes: mp4.length });
  expect(await deps.blobs.has(ownerId, unreferenced)).toBe(true);
});

test("old recordings leave captions and notices in the view and download, and a republish only restores the new revision", async () => {
  const { deps, ownerId } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  const png = await deps.blobs.put(ownerId, image, "image/png");
  const id = await publish("b", { "clip.mp4": mp4, "shot.png": image });
  const original = (await view(id)).writeup;
  f.advance(week);
  expect(await remove()).toEqual(empty);
  f.advance(1);
  const removedAt = new Date(deps.now()).toISOString();
  expect(await remove()).toEqual({ files: 1, writeups: 1, bytes: mp4.length });
  const url = `/api/v1/media/${hash}`;
  const revision = await view(id);
  expect(revision.removedMedia).toEqual([{ url, removedAt }]);
  const blocks = revision.writeup.sections[0]?.blocks;
  expect(blocks?.[0]?.html).toContain(`<video data-removed="${hash}"`);
  expect(blocks?.[1]?.html).toContain(`<img src="/api/v1/media/${png}"`);
  expect(blocks?.map(({ id, text }) => ({ id, text }))).toEqual(
    original.sections[0]?.blocks.map(({ id, text }) => ({ id, text })),
  );
  expect(await deps.blobs.has(ownerId, hash)).toBe(false);
  await expect(stat(filePath(hash))).rejects.toMatchObject({ code: "ENOENT" });
  await error(await f.request(`/media/${hash}`, "GET"), 404, "not_found");
  expect((await f.request(`/media/${png}`, "HEAD")).status).toBe(200);
  const row = await f.db.read((q) =>
    q
      .select()
      .from(files)
      .where(and(eq(files.ownerId, ownerId), eq(files.removedBlob, hash)))
      .get(),
  );
  expect(row).toMatchObject({ newBlob: null, removedBlob: hash, removedAt: deps.now() });
  if (!row) throw new Error("Missing marker");
  expect(await f.db.read((q) => readTopicMedia(ownerId, q, row.revisionId))).toContainEqual(["clip.mp4", hash]);
  expect(await publish("b", { "clip.mp4": mp4 })).toBe(id);
  const newer = await view(id, 2);
  expect(newer.removedMedia).toEqual([]);
  expect(newer.writeup.sections[0]?.blocks[0]?.html).toContain(`<video src="${url}"`);
  expect((await f.request(`/media/${hash}`, "HEAD")).status).toBe(200);
  expect(await remove("media")).toEqual({ files: 1, writeups: 1, bytes: image.length });
  const older = await view(id);
  expect(older.removedMedia).toContainEqual({ url, removedAt });
  expect(older.writeup.sections[0]?.blocks[0]?.html).toContain(`<video data-removed="${hash}"`);
  expect(older.writeup.sections[0]?.blocks[1]?.html).toContain(`<img data-removed="${png}"`);
  const download = await f.request(`/reviews/${id}/revisions/1/download`, "GET");
  expect(download.status).toBe(200);
  const html = await download.text();
  for (const caption of ["clip.mp4", "shot.png"]) expect(html).toContain(`Caption for ${caption}`);
  for (const kind of ["Recording", "Image"])
    expect(html).toContain(`${kind} removed to free space on ${removedAt.slice(0, 10)}`);
  expect(html).not.toMatch(/<video|<img|\/api\/v1\/media\//);
  expect(await remove("media")).toEqual(empty);
});

test("marking cannot push a full revision over the rendered byte budget", async () => {
  const id = await publish("b", { "clip.mp4": mp4, "shot.png": image });
  const original = await view(id);
  const bytes = Buffer.byteLength(JSON.stringify(original.writeup));
  const limit = LIMITS.renderedBytesPerRevision;
  try {
    Object.assign(LIMITS, { renderedBytesPerRevision: bytes });
    expect((await view(id)).writeup).toEqual(original.writeup);
    f.advance(week + 1);
    expect((await remove("media")).files).toBe(2);
    const marked = await view(id);
    expect(marked.removedMedia).toHaveLength(2);
    expect(Buffer.byteLength(JSON.stringify(marked.writeup))).toBeLessThan(bytes);
  } finally {
    Object.assign(LIMITS, { renderedBytesPerRevision: limit });
  }
});

const pendingFor = (ownerId: string) => f.db.read((q) => cleanup.listBlobCleanups(ownerId, q));

function markRecordings() {
  return markRemovedMedia(
    f.ownerId,
    f.db,
    { recordings: RECORDING_TYPES, images: IMAGE_TYPES },
    { kind: "recordings", olderThanDays: 7 },
    f.deps.now(),
  );
}

test("a HEAD hit keeps a marked blob until a publish can commit without uploading again", async () => {
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  await publish("b", { "clip.mp4": hash });
  f.advance(week + 1);
  expect(await deps.blobs.hasWhole(ownerId, hash)).toBe(true);
  expect(await remove()).toEqual({ files: 1, writeups: 1, bytes: 0 });
  expect(await deps.blobs.has(ownerId, hash)).toBe(true);
  expect((await stat(filePath(hash))).size).toBe(mp4.length);
  expect(await pendingFor(ownerId)).toEqual([hash]);
  expect(await deps.blobs.hasWhole(ownerId, hash)).toBe(false);
  const id = await publish("c", { "reused.mp4": hash });
  expect((await view(id)).removedMedia).toEqual([]);
  expect(await pendingFor(ownerId)).toEqual([hash]);
  f.advance(STAGE_PIN_MS);
  expect(await remove()).toEqual(empty);
  expect(await pendingFor(ownerId)).toEqual([]);
  expect(await deps.blobs.hasWhole(ownerId, hash)).toBe(true);
});

test("a removal frees unreferenced media as soon as its HEAD lease expires", async () => {
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  await publish("b", { "clip.mp4": hash });
  f.advance(week + 1);
  expect(await deps.blobs.hasWhole(ownerId, hash)).toBe(true);
  f.advance(STAGE_PIN_MS - 1);
  expect(await remove()).toEqual({ files: 1, writeups: 1, bytes: 0 });
  expect(await pendingFor(ownerId)).toEqual([hash]);
  f.advance(1);
  expect(await remove()).toEqual({ ...empty, bytes: mp4.length });
  expect(await pendingFor(ownerId)).toEqual([]);
  expect(await deps.blobs.has(ownerId, hash)).toBe(false);
  await expect(stat(filePath(hash))).rejects.toMatchObject({ code: "ENOENT" });
});

test("a put between marking and cleanup cancels the pending removal", async () => {
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  await publish("b", { "clip.mp4": hash });
  f.advance(week + 1);
  await markRecordings();
  expect(await pendingFor(ownerId)).toEqual([hash]);
  await deps.blobs.put(ownerId, mp4, "video/mp4");
  expect(await pendingFor(ownerId)).toEqual([]);
  f.advance(STAGE_PIN_MS);
  expect(await retryBlobCleanups(deps, ownerId)).toBe(0);
  expect(await deps.blobs.hasWhole(ownerId, hash)).toBe(true);
});

test("the next removal recovers bytes if the server stopped after marking", async () => {
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  await publish("b", { "clip.mp4": hash, "copy.mp4": hash });
  f.advance(week + 1);
  expect(await markRecordings()).toMatchObject({ files: 2, writeups: 1 });
  expect(await pendingFor(ownerId)).toEqual([hash]);
  expect(await pendingFor(f.otherOwnerId)).toEqual([]);
  expect(await remove()).toEqual({ ...empty, bytes: mp4.length });
  expect(await pendingFor(ownerId)).toEqual([]);
  expect(await deps.blobs.has(ownerId, hash)).toBe(false);
  await expect(stat(filePath(hash))).rejects.toMatchObject({ code: "ENOENT" });
});

test("a failed pending write rolls back the marks and earlier pending writes", async () => {
  const id = await publish("b", { "clip.mp4": mp4, "other.webm": webm });
  f.advance(week + 1);
  const add = cleanup.addBlobCleanup;
  vi.spyOn(cleanup, "addBlobCleanup")
    .mockImplementationOnce(add)
    .mockRejectedValueOnce(new Error("synthetic write failure"));
  await expect(markRecordings()).rejects.toThrow("synthetic write failure");
  expect(await pendingFor(f.ownerId)).toEqual([]);
  expect((await view(id)).removedMedia).toEqual([]);
});

test("an import presence check defers media removal only for the owner preparing the import", async () => {
  const { ownerId, otherOwnerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  const id = await publish("b", { "clip.mp4": hash });
  await publish("c", { "clip.mp4": mp4 }, true);
  f.advance(week + 1);
  expect(await deps.blobs.hasContent(ownerId, hash, mp4.length)).toBe(true);
  expect(await remove()).toEqual({ files: 1, writeups: 1, bytes: 0 });
  expect((await view(id)).removedMedia).toHaveLength(1);
  expect(await deps.blobs.has(ownerId, hash)).toBe(true);
  expect((await stat(filePath(hash))).size).toBe(mp4.length);
  expect(await pendingFor(ownerId)).toEqual([hash]);

  expect(await remove("recordings", "foreign")).toEqual({ files: 1, writeups: 1, bytes: mp4.length });
  expect(await deps.blobs.has(otherOwnerId, hash)).toBe(false);
  expect(await pendingFor(otherOwnerId)).toEqual([]);
  expect(await deps.blobs.get(ownerId, hash)).toEqual(new Uint8Array(mp4));

  f.advance(STAGE_PIN_MS + 1);
  expect(await remove()).toEqual({ ...empty, bytes: mp4.length });
  expect(await pendingFor(ownerId)).toEqual([]);
  expect(await deps.blobs.has(ownerId, hash)).toBe(false);
  await expect(stat(filePath(hash))).rejects.toMatchObject({ code: "ENOENT" });
});

test("a failed cleanup list read returns the committed marks and leaves the bytes for the next removal", async () => {
  const hash = await f.deps.blobs.put(f.ownerId, mp4, "video/mp4");
  await publish("b", { "clip.mp4": hash, "copy.mp4": hash });
  f.advance(week + 1);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(cleanup, "listBlobCleanups").mockRejectedValueOnce(new Error("synthetic private detail"));
  expect(await remove()).toEqual({ files: 2, writeups: 1, bytes: 0 });
  expect(log).toHaveBeenCalledExactlyOnceWith("recense: could not list pending blob cleanups");
  expect(await pendingFor(f.ownerId)).toEqual([hash]);
  expect(await remove()).toEqual({ ...empty, bytes: mp4.length });
  expect(await pendingFor(f.ownerId)).toEqual([]);
});

test.each(["removeUnreferencedBlob", "unlinkIfUnheld"] as const)(
  "cleanup continues after %s fails and retries the failed file on the next removal",
  async (method) => {
    const { ownerId, deps } = f;
    await publish("b", { "clip.mp4": mp4, "other.webm": webm, "shot.png": image });
    f.advance(week + 1);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const attempt = vi.spyOn(deps.blobs, "exclusive");
    const failure = new Error("synthetic private detail");
    if (method === "unlinkIfUnheld") vi.spyOn(deps.blobs, method).mockRejectedValueOnce(failure);
    else vi.spyOn(removal, method).mockRejectedValueOnce(failure);
    const result = await remove("media");
    expect(log).toHaveBeenCalledExactlyOnceWith("recense: blob cleanup retry failed");
    expect(attempt).toHaveBeenCalledTimes(3);
    const [failed, ...others] = attempt.mock.calls.map(([hash]) => hash);
    if (!failed) throw new Error("Missing failed hash");
    const pending = (await stat(filePath(failed))).size;
    expect(await pendingFor(ownerId)).toEqual([failed]);
    expect(await pendingFor(f.otherOwnerId)).toEqual([]);
    expect(await deps.blobs.has(ownerId, failed)).toBe(method === "removeUnreferencedBlob");
    expect(result).toEqual({ files: 3, writeups: 1, bytes: mp4.length + webm.length + image.length - pending });
    for (const hash of others) {
      expect(await deps.blobs.has(ownerId, hash)).toBe(false);
      await expect(stat(filePath(hash))).rejects.toMatchObject({ code: "ENOENT" });
    }
    attempt.mockClear();
    expect(await remove("media", "foreign")).toEqual(empty);
    expect(attempt).not.toHaveBeenCalled();
    expect(await pendingFor(ownerId)).toEqual([failed]);
    const event = vi.fn();
    deps.events?.subscribe(ownerId, null, event);
    expect(await remove("media")).toEqual({ ...empty, bytes: pending });
    expect(event).toHaveBeenCalledExactlyOnceWith({ type: "media" });
    expect(attempt).toHaveBeenCalledBefore(event);
    expect(await pendingFor(ownerId)).toEqual([]);
    expect(attempt).toHaveBeenCalledOnce();
    expect(await deps.blobs.has(ownerId, failed)).toBe(false);
    await expect(stat(filePath(failed))).rejects.toMatchObject({ code: "ENOENT" });
  },
);

test("a repeated failure stays pending and the successful retry adds bytes to the next removal only once", async () => {
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  await publish("b", { "clip.mp4": mp4, "shot.png": image });
  f.advance(week + 1);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const failure = new Error("synthetic unlink failure");
  vi.spyOn(deps.blobs, "unlinkIfUnheld").mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
  expect(await remove()).toEqual({ files: 1, writeups: 1, bytes: 0 });
  const event = vi.fn();
  deps.events?.subscribe(ownerId, null, event);
  expect(await remove()).toEqual(empty);
  expect(event).not.toHaveBeenCalled();
  expect(await pendingFor(ownerId)).toEqual([hash]);
  expect(await remove("media")).toEqual({ files: 1, writeups: 1, bytes: mp4.length + image.length });
  expect(await pendingFor(ownerId)).toEqual([]);
  expect(await remove("media")).toEqual(empty);
  expect(event).toHaveBeenCalledExactlyOnceWith({ type: "media" });
});

test("deleting a just-published review frees its unshared blobs immediately", async () => {
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  const id = await publish("b", { "clip.mp4": hash });
  expect(deps.blobs.leased(ownerId, hash)).toBe(true);
  expect((await f.request(`/reviews/${id}`, "DELETE")).status).toBe(204);
  await f.blobCleanup();
  expect(await deps.blobs.has(ownerId, hash)).toBe(false);
  await expect(stat(filePath(hash))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await pendingFor(ownerId)).toEqual([]);
});

test("losing the pending write on review deletion logs no content and does not stop the next hash", async () => {
  const first = await f.deps.blobs.put(f.ownerId, mp4, "video/mp4");
  const second = await f.deps.blobs.put(f.ownerId, webm, "video/webm");
  f.advance(week + 1);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const failure = new Error("synthetic private detail");
  vi.spyOn(cleanup, "addBlobCleanup").mockRejectedValueOnce(failure);
  const unlink = vi.spyOn(f.deps.blobs, "unlinkIfUnheld").mockRejectedValueOnce(failure);
  expect(await cleanBlobs(f.deps, f.ownerId, [first, second])).toBe(webm.length);
  expect(unlink).toHaveBeenCalledTimes(2);
  expect(log).toHaveBeenCalledWith("recense: could not record pending blob cleanup");
  expect(log).toHaveBeenCalledWith("recense: blob cleanup after a review delete failed");
  expect(JSON.stringify(log.mock.calls)).not.toContain("private detail");
});

test.each(["before", "during"])("a cleanup that fails %s permanent review deletion survives it", async (when) => {
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  const id = await publish("b", { "clip.mp4": mp4 });
  f.advance(week + 1);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const unlink = deps.blobs.unlinkIfUnheld.bind(deps.blobs);
  const attempt = vi.spyOn(deps.blobs, "unlinkIfUnheld").mockImplementation(async (sha) => {
    if (sha === hash) throw new Error("synthetic unlink failure");
    return unlink(sha);
  });
  if (when === "before") expect(await remove()).toEqual({ ...empty, files: 1, writeups: 1 });
  expect((await f.request(`/reviews/${id}`, "DELETE")).status).toBe(204);
  await f.blobCleanup();
  expect(log).toHaveBeenCalledOnce();
  expect(await pendingFor(ownerId)).toEqual([hash]);
  attempt.mockRestore();
  expect(await remove()).toEqual({ ...empty, bytes: mp4.length });
  expect(await pendingFor(ownerId)).toEqual([]);
  await expect(stat(filePath(hash))).rejects.toMatchObject({ code: "ENOENT" });
});

test.each(["put", "putStream"])("%s cancels only the uploading owner's retry before republish", async (method) => {
  const { ownerId, otherOwnerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, image, "image/png");
  await publish("b", { "shot.png": image });
  f.advance(week + 1);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(removal, "removeUnreferencedBlob").mockRejectedValueOnce(new Error("synthetic failure"));
  expect((await remove("media")).files).toBe(1);
  expect(await pendingFor(ownerId)).toEqual([hash]);
  // HEAD must not let the CLI skip the upload that cancels a pending cleanup.
  const head = () => f.request(`/blobs/${hash}`, "HEAD", undefined, "agent");
  expect((await head()).status).toBe(404);
  await f.db.query((q) => cleanup.addBlobCleanup(otherOwnerId, q, hash));
  if (method === "put") await deps.blobs.put(ownerId, image, "image/png");
  else await deps.blobs.putStream(ownerId, Readable.from([image]), hash, image.length, image.length);
  expect(await pendingFor(ownerId)).toEqual([]);
  expect((await head()).status).toBe(204);
  expect(await remove()).toEqual(empty);
  expect(await deps.blobs.hasWhole(ownerId, hash)).toBe(true);
  expect(await pendingFor(otherOwnerId)).toEqual([hash]);
  expect(await remove("media", "foreign")).toEqual(empty);
  expect(await pendingFor(otherOwnerId)).toEqual([]);
  expect(await deps.blobs.hasWhole(ownerId, hash)).toBe(true);
});

test("a put that wins the lock after listing cancels the queued retry", async () => {
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, image, "image/png");
  await f.db.query((q) => cleanup.addBlobCleanup(ownerId, q, hash));
  const exclusive = deps.blobs.exclusive.bind(deps.blobs);
  const attempt = vi.spyOn(deps.blobs, "exclusive").mockImplementationOnce(async (sha, run) => {
    await deps.blobs.put(ownerId, image, "image/png");
    return exclusive(sha, run);
  });
  const unlink = vi.spyOn(deps.blobs, "unlinkIfUnheld");
  expect(await remove()).toEqual(empty);
  expect(attempt).toHaveBeenCalledTimes(2);
  expect(unlink).not.toHaveBeenCalled();
  expect(await pendingFor(ownerId)).toEqual([]);
  expect(await deps.blobs.hasWhole(ownerId, hash)).toBe(true);
});

test("a live reference retires a pending cleanup without freeing the blob", async () => {
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  const id = await publish("b", { "clip.mp4": mp4 });
  f.advance(STAGE_PIN_MS);
  await f.db.query((q) => cleanup.addBlobCleanup(ownerId, q, hash));
  expect(await remove()).toEqual(empty);
  expect(await pendingFor(ownerId)).toEqual([]);
  expect(await deps.blobs.hasWhole(ownerId, hash)).toBe(true);
  expect((await view(id)).removedMedia).toEqual([]);
});

test("a retry that finds a live reference preserves a subsequent removal of the last reference", async () => {
  const { ownerId, deps } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  await publish("b", { "clip.mp4": hash });
  f.advance(week + 1);
  await f.db.query((q) => cleanup.addBlobCleanup(ownerId, q, hash));
  const check = removal.removeUnreferencedBlob;
  let marked: Awaited<ReturnType<typeof markRecordings>> | undefined;
  vi.spyOn(removal, "removeUnreferencedBlob").mockImplementationOnce(async (...args) => {
    const result = await check(...args);
    // The second removal commits before the first retry resumes outside its transaction.
    marked = await markRecordings();
    return result;
  });
  expect(await retryBlobCleanups(deps, ownerId)).toBe(0);
  expect(marked).toEqual({ files: 1, writeups: 1 });
  expect(await pendingFor(ownerId)).toEqual([hash]);
  expect(await remove()).toEqual({ ...empty, bytes: mp4.length });
  expect(await pendingFor(ownerId)).toEqual([]);
  expect(await deps.blobs.has(ownerId, hash)).toBe(false);
  await expect(stat(filePath(hash))).rejects.toMatchObject({ code: "ENOENT" });
});

test("only the owner's global stream gets a single media event when files are marked", async () => {
  const id = await publish("b", { "clip.mp4": mp4, "other.webm": webm });
  const own = vi.fn(),
    foreign = vi.fn(),
    review = vi.fn();
  f.deps.events?.subscribe(f.ownerId, null, own);
  f.deps.events?.subscribe(f.otherOwnerId, null, foreign);
  f.deps.events?.subscribe(f.ownerId, id, review);
  expect(await remove()).toEqual(empty);
  expect(own).not.toHaveBeenCalled();
  f.advance(week + 1);
  const cleanupStart = vi.spyOn(f.deps.blobs, "exclusive");
  expect((await remove()).files).toBe(2);
  expect(own).toHaveBeenCalledBefore(cleanupStart);
  expect(own).toHaveBeenCalledExactlyOnceWith({ type: "media" });
  expect(await remove()).toEqual(empty);
  expect(own).toHaveBeenCalledOnce();
  expect(foreign).not.toHaveBeenCalled();
  expect(review).not.toHaveBeenCalled();
});

test("a moved local copy retains its own recording and every alias of a shared recording", async () => {
  const moved = await publish("b", { "only.mp4": mp4, "shared.webm": webm });
  const ordinary = await publish("c", { "alias.webm": webm, "shot.png": image });
  f.advance(week + 1);
  await f.db.query((q) =>
    q
      .update(reviews)
      .set({ movedToUrl: `https://hub.example/r/${moved}` })
      .where(and(eq(reviews.ownerId, f.ownerId), eq(reviews.id, moved))),
  );
  expect(await remove("media")).toEqual({ files: 1, writeups: 1, bytes: image.length });
  expect((await view(moved)).removedMedia).toEqual([]);
  expect((await view(ordinary)).removedMedia).toHaveLength(1);
  expect((await storage()).files.recordings).toBe(mp4.length + webm.length);
});

test("a more recent revision or a younger review keeps all aliases visible, even in the bin", async () => {
  const id = await publish("b", { "clip.mp4": mp4, "shot.png": image });
  f.advance(week + 1);
  await publish("b", { "clip.mp4": mp4 });
  const other = await publish("c", { "copy.png": image });
  expect((await f.request(`/reviews/${other}/bin`)).status).toBe(204);
  expect(await remove("media")).toEqual(empty);
  expect((await view(id)).removedMedia).toEqual([]);
  f.advance(week + 1);
  expect(await remove("media")).toEqual({ files: 4, writeups: 3, bytes: mp4.length + image.length });
});

test("diff images, doc assets, parented files and viewed files protect every matching sha", async () => {
  const { ownerId, revisionId, reviewId, deps } = f;
  const doc = randomUUID(),
    asset = randomUUID(),
    diff = randomUUID();
  const hashes: string[] = [];
  for (const name of ["diff", "linked", "parent", "viewed"])
    hashes.push(await deps.blobs.put(ownerId, Buffer.from(name), "image/png"));
  await f.db.query(async (q) => {
    const base = { ownerId, revisionId, mediaType: "image/png", role: "asset" as const };
    await q
      .insert(files)
      .values([
        { ...base, role: "doc", path: "doc.md", mediaType: "text/markdown", ord: 0, id: doc },
        { ...base, role: "diff", path: "diff.png", mediaType: "text/plain", ord: 1, id: diff },
        ...hashes.map((newBlob, index) => ({ ...base, path: `media${index}.png`, ord: index + 2, newBlob })),
        { ...base, path: "linked.png", id: asset, newBlob: hashes[1], ord: 6 },
        { ...base, path: "parent.png", parentDocId: doc, newBlob: hashes[2], ord: 7 },
      ]);
    await q.insert(docAssets).values({ ownerId, revisionId, docId: doc, assetId: asset });
    await q.insert(diffImages).values({ ownerId, fileId: diff, side: "old", blob: hashes[0] });
    await q.insert(viewedFiles).values({ ownerId, reviewId, path: "viewed.png", revisionSeq: 1, oldBlob: hashes[3] });
  });
  f.advance(week + 1);
  expect(await remove("media")).toEqual(empty);
  for (const hash of hashes) expect((await stat(filePath(hash))).isFile()).toBe(true);
});

test("another owner retains the same bytes and sees no changes to their rows, markers or view", async () => {
  const hash = await f.deps.blobs.put(f.ownerId, mp4, "video/mp4");
  const own = await publish("b", { "clip.mp4": mp4, "own.webm": webm, "mine.png": image });
  const foreign = await publish("c", { "clip.mp4": mp4 }, true);
  expect((await storage()).largestReviews.map((r) => r.id)).not.toContain(foreign);
  f.advance(week + 1);
  const before = await view(foreign, 1, "foreign");
  expect(await remove()).toEqual({ files: 2, writeups: 1, bytes: mp4.length + webm.length });
  expect(await f.deps.blobs.has(f.ownerId, hash)).toBe(false);
  expect(await f.deps.blobs.get(f.otherOwnerId, hash)).toEqual(new Uint8Array(mp4));
  expect(await view(foreign, 1, "foreign")).toEqual(before);
  expect((await f.request(`/media/${hash}`, "HEAD", undefined, "foreign")).status).toBe(200);
  const ownView = await view(own);
  expect(await remove("media", "foreign")).toEqual({ files: 1, writeups: 1, bytes: mp4.length });
  expect(await view(own)).toEqual(ownView);
  expect(await remove("media")).toEqual({ files: 1, writeups: 1, bytes: image.length });
  await expect(stat(filePath(hash))).rejects.toMatchObject({ code: "ENOENT" });
});

test("a reference gained after marking keeps the blob and does not count as freed bytes", async () => {
  const { ownerId, deps, reviewId } = f;
  const hash = await deps.blobs.put(ownerId, mp4, "video/mp4");
  await publish("b", { "clip.mp4": mp4 });
  f.advance(week + 1);
  const exclusive = deps.blobs.exclusive.bind(deps.blobs);
  let retained: string | undefined;
  vi.spyOn(deps.blobs, "exclusive").mockImplementationOnce(async (sha, run) => {
    await f.db.query((q) =>
      q.insert(viewedFiles).values({
        ownerId,
        reviewId,
        path: "other.mp4",
        revisionSeq: 1,
        newBlob: sha,
      }),
    );
    const result = await exclusive(sha, run);
    retained = sha;
    return result;
  });
  expect(await remove()).toEqual({ files: 1, writeups: 1, bytes: 0 });
  expect(retained).toBe(hash);
  expect(await deps.blobs.hasWhole(ownerId, hash)).toBe(true);
});

test("only a reviewer can read storage or remove media with a valid request", async () => {
  await error(await f.request("/storage", "GET", undefined, "agent"), 403, "forbidden");
  await error(await f.request(route, "POST", { kind: "media", olderThanDays: 1 }, "agent"), 403, "forbidden");
  await error(await f.request(route, "POST", { kind: "media", olderThanDays: 0 }), 400, "invalid_request");
});
