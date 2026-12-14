import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { expect, onTestFinished, test, vi } from "vitest";
import { blobs, reviews, revisions, writeups } from "../db/schema.ts";
import { testDb } from "../db/test-support.ts";
import { BlobStore } from "../store/blobs.ts";
import { backfillNeedsYouCounts } from "./needs-you-backfill.ts";

async function seedRevisions(f: Awaited<ReturnType<typeof testDb>>, ownerId: string, sources: (string | null)[]) {
  const reviewId = randomUUID();
  await f.db.transaction(async (q) => {
    await q.insert(reviews).values({
      id: reviewId,
      ownerId,
      originInstanceId: f.instanceId,
      reviewKey: "a".repeat(64),
      title: "Synthetic review",
    });
    for (const [index, sourceBlob] of sources.entries()) {
      const id = randomUUID();
      await q.insert(revisions).values({ id, ownerId, reviewId, seq: index + 1, contentKey: randomUUID() });
      if (sourceBlob !== null)
        await q.insert(writeups).values({ ownerId, revisionId: id, sourceBlob, renderedBlob: sourceBlob });
    }
  });
  return () =>
    f.db.read((q) =>
      q
        .select({ count: revisions.needsYouCount, known: revisions.needsYouKnown })
        .from(revisions)
        .where(eq(revisions.ownerId, ownerId))
        .orderBy(revisions.seq),
    );
}

test("the backfill reads each owner's source once and marks missing or unreadable sources known", async () => {
  const f = await testDb();
  onTestFinished(() => f.cleanup());
  const store = new BlobStore(f.db, join(f.dir, "state"));
  const put = (ownerId: string, text: string) => store.put(ownerId, Buffer.from(text), "application/json");
  const two = await put(f.ownerId, '{"needsYou":[{"kind":"decide","text":"First"},{"kind":"answer","text":"Second"}]}');
  const empty = await put(f.ownerId, '{"needsYou":[]}');
  const omitted = await put(f.ownerId, "{}");
  const missing = "f".repeat(64);
  await f.db.query((q) =>
    q.insert(blobs).values({ ownerId: f.ownerId, sha256: missing, size: 2, mediaType: "application/json" }),
  );
  const invalid = await put(f.ownerId, "{");
  const invalidUtf8 = await store.put(
    f.ownerId,
    Buffer.concat([Buffer.from('{"needsYou":["'), Buffer.from([255]), Buffer.from('"]}')]),
    "application/json",
  );
  const wrongType = await put(f.ownerId, '{"needsYou":"unknown"}');
  const sources = [two, empty, omitted, missing, invalid, invalidUtf8, wrongType];
  const firstRows = await seedRevisions(f, f.ownerId, [...sources, null]);
  const one = await put(f.otherOwnerId, '{"needsYou":[{"kind":"accept","text":"Third"}]}');
  const otherRows = await seedRevisions(f, f.otherOwnerId, [one]);
  const get = vi.spyOn(store, "get");

  await backfillNeedsYouCounts(f.db, store);
  const expected = [2, 0, null, null, null, null, null, null].map((count) => ({ count, known: true }));
  expect(await firstRows()).toEqual(expected);
  expect(await otherRows()).toEqual([{ count: 1, known: true }]);
  expect(get).toHaveBeenCalledTimes(sources.length + 1);
  for (const source of sources) expect(get).toHaveBeenCalledWith(f.ownerId, source);
  expect(get).toHaveBeenCalledWith(f.otherOwnerId, one);

  get.mockClear();
  const transaction = vi.spyOn(f.db, "transaction");
  await backfillNeedsYouCounts(f.db, store);
  expect(get).not.toHaveBeenCalled();
  expect(transaction).not.toHaveBeenCalled();
  expect(await firstRows()).toEqual(expected);
  expect(await otherRows()).toEqual([{ count: 1, known: true }]);
});

test("a failed blob read leaves only that revision pending for the next run", async () => {
  const f = await testDb();
  onTestFinished(() => f.cleanup());
  const store = new BlobStore(f.db, join(f.dir, "state"));
  const put = (text: string) => store.put(f.ownerId, Buffer.from(text), "application/json");
  const empty = await put('{"needsYou":[]}');
  const two = await put('{"needsYou":[{"kind":"decide","text":"First"},{"kind":"answer","text":"Second"}]}');
  const rows = await seedRevisions(f, f.ownerId, [empty, two, empty]);
  const read = store.get.bind(store);
  const get = vi.spyOn(store, "get").mockImplementation(async (ownerId, sha) => {
    if (sha === two) throw new Error("Temporary read failure");
    return read(ownerId, sha);
  });
  await backfillNeedsYouCounts(f.db, store);
  const knownEmpty = { count: 0, known: true };
  expect(await rows()).toEqual([knownEmpty, { count: null, known: false }, knownEmpty]);

  get.mockReset().mockImplementation(read);
  await backfillNeedsYouCounts(f.db, store);
  expect(get).toHaveBeenCalledExactlyOnceWith(f.ownerId, two);
  expect(await rows()).toEqual([knownEmpty, { count: 2, known: true }, knownEmpty]);
});

test("shutdown leaves unfinished revisions for the next run", async () => {
  const f = await testDb();
  onTestFinished(() => f.cleanup());
  const store = new BlobStore(f.db, join(f.dir, "state"));
  const hash = await store.put(f.ownerId, Buffer.from('{"needsYou":[]}'), "application/json");
  const rows = await seedRevisions(f, f.ownerId, Array<string>(101).fill(hash));
  const controller = new AbortController();
  const read = store.get.bind(store);
  const get = vi.spyOn(store, "get").mockImplementation((ownerId, sha) => {
    if (get.mock.calls.length === 101) controller.abort();
    return read(ownerId, sha);
  });
  await backfillNeedsYouCounts(f.db, store, controller.signal);
  expect((await rows()).filter(({ known }) => !known)).toEqual([{ count: null, known: false }]);
  get.mockClear();
  await backfillNeedsYouCounts(f.db, store);
  expect(get).toHaveBeenCalledTimes(1);
  expect(await rows()).toEqual(Array(101).fill({ count: 0, known: true }));
});
