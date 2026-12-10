import { randomUUID } from "node:crypto";
import { InboxList, ItemSearchResult, LIMITS } from "@recense/contract";
import { afterEach, beforeEach, expect, test } from "vitest";
import * as t from "../../db/schema.ts";
import { error, mailboxFixture } from "../mailbox/test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
});
afterEach(async () => {
  await f.cleanup();
});

function row(overrides: Partial<typeof t.reviews.$inferInsert> = {}) {
  const id = randomUUID();
  return {
    id,
    ownerId: f.ownerId,
    originInstanceId: f.instanceId,
    reviewKey: id,
    title: "Atlas",
    updatedAt: f.deps.now(),
    ...overrides,
  };
}

async function seed(rows: ReturnType<typeof row>[]) {
  await f.db.transaction(async (q) => {
    for (let start = 0; start < rows.length; start += 100) {
      const batch = rows.slice(start, start + 100);
      await q.insert(t.reviews).values(batch);
      await q
        .insert(t.revisions)
        .values(batch.map(({ id, ownerId }) => ({ ownerId, reviewId: id, seq: 1, contentKey: randomUUID() })));
    }
  });
}

async function search(q: string, who: "reviewer" | "foreign" = "reviewer") {
  const response = await f.request("/items/search", "POST", { q }, who);
  expect(response.status).toBe(200);
  const body = await response.json();
  const parsed = ItemSearchResult.parse(body);
  expect(body).toEqual(parsed);
  return parsed;
}

async function inbox() {
  return InboxList.parse(await (await f.request("/reviews", "GET")).json());
}

test("search reaches an old settled pub and matches each word in its own field", async () => {
  const old = row({
    title: "Navigation brief",
    project: "Parcel",
    branch: "issue-739",
    state: "settled",
    updatedAt: f.deps.now() - 365 * 86_400_000,
  });
  await seed([old]);
  await f.db.query((q) =>
    q.insert(t.revisions).values({
      ownerId: f.ownerId,
      reviewId: old.id,
      seq: 2,
      contentKey: randomUUID(),
      writeupEmpty: true,
    }),
  );
  expect((await inbox()).items.map(({ id }) => id)).not.toContain(old.id);
  expect(await search("739 pcl synth nvgt")).toMatchObject({
    total: 1,
    items: [{ id: old.id, kind: "publish", list: "done", newestRevision: 2 }],
  });
});

test("search reaches past the active inbox cap and counts matches beyond its own cap", async () => {
  const now = f.deps.now();
  const recent = Array.from({ length: LIMITS.inboxItems }, (_, i) => row({ updatedAt: now - i }));
  const overflow = row({ title: "Atlas overflow", updatedAt: now - recent.length });
  await seed([overflow, ...recent]);
  expect((await inbox()).items.map(({ id }) => id)).not.toContain(overflow.id);
  expect(await search("overflow")).toMatchObject({ total: 1, items: [{ id: overflow.id, list: "active" }] });
  const result = await search("atlas");
  expect(result.total).toBe(recent.length + 1);
  expect(result.items.map(({ id }) => id)).toEqual(recent.slice(0, LIMITS.itemSearchItems).map(({ id }) => id));
});

test("search ranks by Done, score, last update and id, using the inbox's active approval places", async () => {
  const now = f.deps.now();
  expect((await f.request("/settings", "PATCH", { approvedActiveLimit: 1 })).status).toBe(200);
  const active = row({ title: "Atlas notes", state: "approved", approvedAt: now, updatedAt: now - 2 });
  const grouped = row({ title: "Atlas notes", state: "settled", updatedAt: now - 1 });
  const pinned = row({ title: "Atlas notes", state: "settled", updatedAt: now - 1 });
  const snoozed = row({ title: "A t l a s", snoozedAt: now });
  const done = row({ state: "settled" });
  const displaced = row({ state: "approved", approvedAt: now - 1, updatedAt: now - 1 });
  const tied = [grouped.id, pinned.id].sort();
  await seed([active, grouped, pinned, snoozed, done, displaced]);
  await f.db.transaction(async (q) => {
    const groupId = randomUUID();
    await q.insert(t.reviewGroups).values({ id: groupId, ownerId: f.ownerId, name: "Briefs" });
    await q.insert(t.reviewGroupMembers).values({ ownerId: f.ownerId, reviewId: grouped.id, groupId });
    await q.insert(t.reviewPins).values({ ownerId: f.ownerId, reviewId: pinned.id });
  });
  const result = await search("atlas");
  expect(result.items.map(({ id }) => id)).toEqual([...tied, active.id, snoozed.id, done.id, displaced.id]);
  const loaded = (await inbox()).items;
  for (const item of result.items) expect(item).toEqual(loaded.find(({ id }) => id === item.id));
  expect(result.items.find(({ id }) => id === active.id)).toMatchObject({
    list: "active",
    activeUntil: expect.any(String),
  });
  expect(result.items.find(({ id }) => id === displaced.id)).toMatchObject({ list: "done", activeUntil: null });
});

test("only the owner's listed items contribute to rows and total", async () => {
  const listed = row();
  const foreign = row({ ownerId: f.otherOwnerId });
  await seed([listed, foreign, row({ binnedAt: f.deps.now() }), row({ movedToUrl: "https://example.com/r/moved" })]);
  expect(await search("atlas")).toMatchObject({ total: 1, items: [{ id: listed.id }] });
  expect(await search("atlas", "foreign")).toMatchObject({ total: 1, items: [{ id: foreign.id }] });
});

test("search requires a valid q and reviewer read access", async () => {
  for (const q of [undefined, " \t", "x".repeat(LIMITS.doneQueryChars + 1), "x ".repeat(LIMITS.doneQueryWords + 1)]) {
    await error(await f.request("/items/search", "POST", { q }), 400, "invalid_request");
  }
  await error(await f.request("/items/search", "POST", { q: "atlas", extra: true }), 400, "invalid_request");
  await error(await f.request("/items/search", "POST", { q: "atlas" }, "agent"), 403, "forbidden");
});

test("GET does not serve item search results", async () => {
  await error(await f.request("/items/search?q=atlas", "GET"), 404, "not_found");
});

test("a cookie search requires the app origin", async () => {
  const { baseUrl } = f.deps.config;
  for (const origin of ["https://example.com", undefined]) {
    const headers = new Headers({
      Host: new URL(baseUrl).host,
      Cookie: "recense_session=synthetic",
      "Content-Type": "application/json",
    });
    if (origin) headers.set("Origin", origin);
    const response = await f.app.request(`${baseUrl}/api/v1/items/search`, {
      method: "POST",
      headers,
      body: JSON.stringify({ q: "atlas" }),
    });
    await error(response, 403, "bad_origin");
  }
});

test("search rejects bodies over the item query byte limit", async () => {
  await error(
    await f.request("/items/search", "POST", { q: "x".repeat(LIMITS.itemQueryRequestBytes) }),
    413,
    "too_large",
  );
});
