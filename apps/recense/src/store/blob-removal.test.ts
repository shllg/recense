import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { expect, onTestFinished, test, vi } from "vitest";
import { removeUnreferencedBlob } from "../db/repo/blob-removal.ts";
import { testDb } from "../db/test-support.ts";
import { BlobStore, STAGE_PIN_MS } from "./blobs.ts";

const bytes = new TextEncoder().encode("Synthetic content for a removal race");
const sha = createHash("sha256").update(bytes).digest("hex");

async function fixture() {
  const ctx = await testDb();
  const store = new BlobStore(ctx.db, ctx.dir);
  return { ...ctx, store, fileThere: async () => (await store.readStaged(sha, bytes.length)) !== null };
}
/** A removal that stops after its row delete, holding the sha's lock until `release` is called. */
function pausedRemoval(f: Awaited<ReturnType<typeof fixture>>, ownerId: string, order: string[] = []) {
  const gate = Promise.withResolvers<void>();
  const rowGone = Promise.withResolvers<boolean>();
  const done = f.store.exclusive(sha, async () => {
    const { removed } = await removeUnreferencedBlob(f.db, ownerId, sha);
    rowGone.resolve(removed);
    await gate.promise;
    const unlinked = await f.store.unlinkIfUnheld(sha);
    order.push("removal ended");
    return unlinked;
  });
  onTestFinished(async () => {
    gate.resolve();
    await done;
  });
  return { done, rowGone: rowGone.promise, release: () => gate.resolve() };
}

function observeQueuedLock(store: BlobStore, onEnter?: () => void) {
  const queued = Promise.withResolvers<void>();
  const exclusive = store.exclusive.bind(store);
  vi.spyOn(store, "exclusive").mockImplementationOnce((sha, operation) => {
    const result = exclusive(sha, () => {
      onEnter?.();
      return operation();
    });
    queued.resolve();
    return result;
  });
  return queued.promise;
}

test.each(["put", "scoped put", "putStream"])("%s leases the owner's row for 15 minutes", async (method) => {
  const f = await fixture();
  try {
    vi.setSystemTime(Date.now());
    if (method === "putStream")
      await f.store.putStream(f.ownerId, Readable.from([bytes]), sha, bytes.length, bytes.length);
    else if (method === "scoped put")
      await f.db.transaction((q) => f.store.put(f.ownerId, bytes, "text/plain", sha, q));
    else await f.store.put(f.ownerId, bytes, "text/plain");
    expect(f.store.leased(f.ownerId, sha)).toBe(true);
    expect(f.store.leased(f.otherOwnerId, sha)).toBe(false);
    vi.setSystemTime(Date.now() + STAGE_PIN_MS);
    expect(f.store.leased(f.ownerId, sha)).toBe(false);
  } finally {
    vi.useRealTimers();
    await f.cleanup();
  }
});

test("lease renewals skip pruning until the map grows past its next threshold", async () => {
  const f = await fixture();
  try {
    vi.setSystemTime(Date.now());
    // Exercise the map directly so thousands of leases need no file or database writes.
    const store = f.store as unknown as { lease: BlobStore["lease"]; leases: BlobStore["leases"] };
    const hash = (i: number) => i.toString(16).padStart(64, "0");
    const renew = (i: number) => store.lease(f.ownerId, hash(i));
    const count = 4097;
    for (let i = 0; i < count; i++) renew(i);
    vi.setSystemTime(Date.now() + 1);
    renew(0);
    vi.setSystemTime(Date.now() + STAGE_PIN_MS - 1);
    for (let i = 0; i < 100; i++) renew(0);
    expect(store.leases.size).toBe(count);
    for (let i = count; i < 2 * count; i++) renew(i);
    expect(store.leases.size).toBe(2 * count);
    renew(2 * count);
    expect(store.leases.size).toBe(count + 2);
    expect(f.store.leased(f.ownerId, hash(0))).toBe(true);
    expect(f.store.leased(f.ownerId, hash(1))).toBe(false);
    expect(f.store.leased(f.ownerId, hash(2 * count))).toBe(true);
  } finally {
    vi.useRealTimers();
    await f.cleanup();
  }
});

test.each(["hasWhole", "hasContent"])("%s returns false without waiting for another owner's lock", async (method) => {
  const f = await fixture();
  onTestFinished(() => f.cleanup());
  await f.store.put(f.otherOwnerId, bytes, "text/plain");
  const removal = pausedRemoval(f, f.otherOwnerId);
  expect(await removal.rowGone).toBe(true);
  const queued = observeQueuedLock(f.store);
  const present =
    method === "hasWhole" ? f.store.hasWhole(f.ownerId, sha) : f.store.hasContent(f.ownerId, sha, bytes.length);
  expect(await Promise.race([present, queued])).toBe(false);
  expect(f.store.leased(f.ownerId, sha)).toBe(false);
  removal.release();
  expect(await removal.done).toBe(true);
});

test.each(["hasWhole", "hasContent"])("%s establishes its lease before the next lock holder runs", async (method) => {
  const f = await fixture();
  try {
    await f.store.put(f.ownerId, bytes, "text/plain");
    vi.setSystemTime(Date.now() + STAGE_PIN_MS);
    expect(await f.store.hasContent(f.ownerId, sha, bytes.length + 1)).toBe(false);
    expect(f.store.leased(f.ownerId, sha)).toBe(false);
    const queued = observeQueuedLock(f.store);
    const present =
      method === "hasWhole" ? f.store.hasWhole(f.ownerId, sha) : f.store.hasContent(f.ownerId, sha, bytes.length);
    await queued;
    const next = f.store.exclusive(sha, async () => f.store.leased(f.ownerId, sha));
    expect(await present).toBe(true);
    expect(await next).toBe(true);
  } finally {
    vi.useRealTimers();
    await f.cleanup();
  }
});

test("a put of the same content queues behind a removal, so its file and row survive together", async () => {
  const f = await fixture();
  onTestFinished(() => f.cleanup());
  await f.store.put(f.ownerId, bytes, "text/plain");
  const order: string[] = [];
  const removal = pausedRemoval(f, f.ownerId, order);
  expect(await removal.rowGone).toBe(true);
  // The other owner's put arrives while the removal holds the lock: it must not run yet.
  const queued = observeQueuedLock(f.store, () => order.push("put entered"));
  const putting = f.store.put(f.otherOwnerId, bytes, "text/plain");
  onTestFinished(async () => {
    removal.release();
    await removal.done;
    await putting;
  });
  await queued;
  removal.release();
  const removed = await removal.done;
  await putting;
  expect(order).toEqual(["removal ended", "put entered"]);
  expect(removed).toBe(true);
  expect(await f.store.has(f.otherOwnerId, sha)).toBe(true);
  expect(await f.fileThere()).toBe(true);
  expect(await f.store.get(f.otherOwnerId, sha)).toEqual(bytes);
});

test("a put queued first is whole before the removal checks for rows, so the file stays", async () => {
  const f = await fixture();
  onTestFinished(() => f.cleanup());
  await f.store.put(f.ownerId, bytes, "text/plain");
  let rowWhenRemovalStarted: boolean | undefined;
  // Hold the lock, queue a put, queue the removal behind it, then let them run in order.
  const gate = Promise.withResolvers<void>();
  const order: string[] = [];
  const holder = f.store.exclusive(sha, async () => {
    await gate.promise;
    order.push("holder ended");
  });
  onTestFinished(async () => {
    gate.resolve();
    await holder;
  });
  const queued = observeQueuedLock(f.store, () => order.push("put entered"));
  const putting = f.store.put(f.otherOwnerId, bytes, "text/plain");
  onTestFinished(async () => {
    gate.resolve();
    await holder;
    await putting;
  });
  await queued;
  const removal = f.store.exclusive(sha, async () => {
    order.push("removal entered");
    rowWhenRemovalStarted = await f.store.has(f.otherOwnerId, sha);
    await removeUnreferencedBlob(f.db, f.ownerId, sha);
    return f.store.unlinkIfUnheld(sha);
  });
  gate.resolve();
  await holder;
  await putting;
  expect(await removal).toBe(false);
  expect(order).toEqual(["holder ended", "put entered", "removal entered"]);
  // The put's file and row were both committed when the removal looked.
  expect(rowWhenRemovalStarted).toBe(true);
  expect(await f.store.get(f.otherOwnerId, sha)).toEqual(bytes);
});

test("a stage between the row delete and the unlink pins the file; release lets a later removal go", async () => {
  const f = await fixture();
  onTestFinished(() => f.cleanup());
  await f.store.put(f.ownerId, bytes, "text/plain");
  const removal = pausedRemoval(f, f.ownerId);
  expect(await removal.rowGone).toBe(true);
  // An import stages the same bytes: no row exists yet, only the file and the pin.
  f.store.stage(bytes);
  removal.release();
  expect(await removal.done).toBe(false);
  expect(await f.fileThere()).toBe(true);
  f.store.release([sha]);
  expect(await f.store.exclusive(sha, () => f.store.unlinkIfUnheld(sha))).toBe(true);
  expect(await f.fileThere()).toBe(false);
});

test("pins are reference-counted: one import's release leaves another import's hold", async () => {
  const f = await fixture();
  try {
    f.store.stage(bytes);
    f.store.stage(bytes);
    f.store.release([sha]);
    expect(await f.store.exclusive(sha, () => f.store.unlinkIfUnheld(sha))).toBe(false);
    expect(await f.fileThere()).toBe(true);
    f.store.release([sha]);
    expect(await f.store.exclusive(sha, () => f.store.unlinkIfUnheld(sha))).toBe(true);
    expect(await f.fileThere()).toBe(false);
    // A release with no hold is harmless.
    f.store.release([sha]);
  } finally {
    await f.cleanup();
  }
});

test("a pin expires, so an orphaned staged file does not stay forever", async () => {
  const f = await fixture();
  try {
    f.store.stage(bytes);
    expect(await f.store.exclusive(sha, () => f.store.unlinkIfUnheld(sha))).toBe(false);
    const real = Date.now;
    Date.now = () => real() + STAGE_PIN_MS + 1;
    try {
      expect(await f.store.exclusive(sha, () => f.store.unlinkIfUnheld(sha))).toBe(true);
    } finally {
      Date.now = real;
    }
    expect(await f.fileThere()).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("another owner's row keeps the file; the owner's own unreferenced row goes", async () => {
  const f = await fixture();
  try {
    await f.store.put(f.ownerId, bytes, "text/plain");
    await f.store.put(f.otherOwnerId, bytes, "text/plain");
    const removed = await f.store.exclusive(sha, async () => {
      const row = await removeUnreferencedBlob(f.db, f.ownerId, sha);
      return { row: row.removed, file: await f.store.unlinkIfUnheld(sha) };
    });
    expect(removed).toEqual({ row: true, file: false });
    expect(await f.store.has(f.ownerId, sha)).toBe(false);
    expect(await f.store.get(f.otherOwnerId, sha)).toEqual(bytes);
    const last = await f.store.exclusive(sha, async () => {
      const row = await removeUnreferencedBlob(f.db, f.otherOwnerId, sha);
      return { row: row.removed, file: await f.store.unlinkIfUnheld(sha) };
    });
    expect(last).toEqual({ row: true, file: true });
    expect(await f.fileThere()).toBe(false);
  } finally {
    await f.cleanup();
  }
});

test("the lock runs callers in order and keeps going after one throws", async () => {
  const f = await fixture();
  onTestFinished(() => f.cleanup());
  const order: number[] = [];
  const release = Promise.withResolvers<void>();
  const first = f.store.exclusive(sha, async () => {
    await release.promise;
    order.push(1);
    throw new Error("first failed");
  });
  const second = f.store.exclusive(sha, async () => order.push(2));
  const third = f.store.exclusive("0".repeat(64), async () => order.push(3));
  const failed = expect(first).rejects.toThrow("first failed");
  onTestFinished(async () => {
    release.resolve();
    await failed;
    await second;
  });
  await third;
  release.resolve();
  await failed;
  await second;
  expect(order).toEqual([3, 1, 2]);
});
