import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { beginWait, endWait, renewWait } from "../db/repo/waiters.ts";
import { reviews, revisions } from "../db/schema.ts";
import { ReviewEvents } from "./events.ts";
import { mailboxFixture } from "./mailbox/test-support.ts";
import { watchStoredWaits } from "./stored-wait-watcher.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
let events: ReviewEvents;
let stop: () => void;
let tick: () => Promise<void>;
let timer: ReturnType<typeof setInterval>;
const clock = { setInterval, clearInterval };
const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];

beforeEach(async () => {
  f = await mailboxFixture();
  events = new ReviewEvents(f.deps.now);
  vi.spyOn(clock, "setInterval").mockImplementation((callback) => {
    tick = async () => {
      await callback();
    };
    timer = setInterval(() => {}, 60_000);
    return timer;
  });
  vi.spyOn(clock, "clearInterval");
  stop = watchStoredWaits(f.db, events, { clock, now: f.deps.now });
});

afterEach(async () => {
  stop();
  for (const reader of readers.splice(0)) await reader.cancel();
  vi.restoreAllMocks();
  await f.cleanup();
});

async function openStream(ownerId: string) {
  const reader = events.stream(ownerId, null, "session").getReader();
  readers.push(reader);
  const frame = async () => new TextDecoder().decode((await reader.read()).value);
  expect(await frame()).toBe(": connected\n\n");
  return {
    close: () => reader.cancel(),
    async expectWaiting(...waits: { reviewId: string; revision: number }[]) {
      // The marker follows every frame the tick queued for this owner.
      events.emit(ownerId, { type: "views" });
      for (const wait of waits) expect(await frame()).toBe(`event: waiting\ndata: ${JSON.stringify(wait)}\n\n`);
      expect(await frame()).toBe("event: views\ndata: {}\n\n");
    },
  };
}

function begin(ownerId = f.ownerId, reviewId = f.reviewId) {
  return beginWait(
    ownerId,
    f.db,
    { ownerId, instanceId: f.instanceId, kind: "agent", tokenId: randomUUID(), scopes: [] },
    reviewId,
    f.deps.now(),
  );
}

test("the first wait and last end notify only the review's owner, with its newest revision", async () => {
  const owner = await openStream(f.ownerId);
  const other = await openStream(f.otherOwnerId);
  await f.revision(2);
  const first = await begin();
  await tick();
  await owner.expectWaiting({ reviewId: f.reviewId, revision: 2 });
  await other.expectWaiting();

  f.advance(1000);
  await renewWait(f.ownerId, f.db, first, f.deps.now());
  await tick();
  await owner.expectWaiting();
  const second = await begin();
  await f.revision(3);
  await tick();
  await owner.expectWaiting();
  await endWait(f.ownerId, f.db, first);
  await tick();
  await owner.expectWaiting();

  await endWait(f.ownerId, f.db, second);
  await tick();
  await owner.expectWaiting({ reviewId: f.reviewId, revision: 3 });
  await other.expectWaiting();
});

test("expiry ends the wait even if the CLI leaves its row behind", async () => {
  const owner = await openStream(f.ownerId);
  const wait = { reviewId: f.reviewId, revision: 1 };
  await begin();
  await tick();
  await owner.expectWaiting(wait);
  f.advance(29_999);
  await tick();
  await owner.expectWaiting();
  f.advance(1);
  await tick();
  await owner.expectWaiting(wait);
  f.advance(1);
  await tick();
  await owner.expectWaiting();
});

test("a failed read preserves the owner's baseline while the other owner receives its own wait", async () => {
  const owner = await openStream(f.ownerId);
  const other = await openStream(f.otherOwnerId);
  const wait = { reviewId: f.reviewId, revision: 1 };
  const first = await begin();
  await tick();
  await owner.expectWaiting(wait);
  await other.expectWaiting();
  await endWait(f.ownerId, f.db, first);

  const reviewId = randomUUID();
  await f.db.query(async (q) => {
    await q.insert(reviews).values({
      id: reviewId,
      ownerId: f.otherOwnerId,
      originInstanceId: f.instanceId,
      reviewKey: "b".repeat(64),
      title: "Other synthetic review",
    });
    await q.insert(revisions).values({ ownerId: f.otherOwnerId, reviewId, seq: 1, contentKey: randomUUID() });
  });
  await begin(f.otherOwnerId, reviewId);
  vi.spyOn(f.db, "read").mockRejectedValueOnce(new Error("synthetic read failure"));
  await tick();
  await owner.expectWaiting();
  await other.expectWaiting({ reviewId, revision: 1 });
  await tick();
  await owner.expectWaiting(wait);
  await other.expectWaiting();
});

test("ticks skip owners without streams and reannounce a stored wait after reopening", async () => {
  const wait = { reviewId: f.reviewId, revision: 1 };
  await begin();
  const read = vi.spyOn(f.db, "read");
  const emit = vi.spyOn(events, "emit");
  await tick();
  expect(read).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
  const owner = await openStream(f.ownerId);
  await tick();
  await owner.expectWaiting(wait);
  await owner.close();
  read.mockClear();
  emit.mockClear();
  await tick();
  expect(read).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
  const reopened = await openStream(f.ownerId);
  await tick();
  await reopened.expectWaiting(wait);
});

test.each(["close", "stop"])("an in-flight read cannot overlap or emit after %s", async (action) => {
  const owner = await openStream(f.ownerId);
  const pending = Promise.withResolvers<Map<string, number>>();
  const read = vi.spyOn(f.db, "read").mockReturnValueOnce(pending.promise);
  const emit = vi.spyOn(events, "emit");
  const running = tick();
  await tick();
  expect(read).toHaveBeenCalledTimes(1);
  if (action === "close") await owner.close();
  else {
    expect(clock.setInterval).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 2000);
    expect(timer.hasRef()).toBe(false);
    stop();
    expect(clock.clearInterval).toHaveBeenCalledExactlyOnceWith(timer);
  }
  pending.resolve(new Map([[f.reviewId, 1]]));
  await running;
  await tick();
  expect(read).toHaveBeenCalledTimes(1);
  expect(emit).not.toHaveBeenCalled();
});
