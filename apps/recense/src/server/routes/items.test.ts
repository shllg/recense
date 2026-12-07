import { randomUUID } from "node:crypto";
import {
  InboxList,
  ItemKindList,
  type ItemQueryDefinition,
  type ItemQueryNode,
  type ItemQueryRequest,
  ItemQueryResult,
  LIMITS,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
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

const all = { version: 1, sort: "updated", limit: null } as const;

function row(overrides: Partial<typeof t.reviews.$inferInsert> = {}) {
  const id = randomUUID();
  return {
    id,
    ownerId: f.ownerId,
    reviewKey: id,
    title: "Synthetic item",
    originInstanceId: f.instanceId,
    createdAt: f.deps.now(),
    updatedAt: f.deps.now(),
    ...overrides,
  };
}

async function seed(rows: ReturnType<typeof row>[]) {
  await f.db.transaction(async (q) => {
    for (let i = 0; i < rows.length; i += 100) {
      const batch = rows.slice(i, i + 100);
      await q.insert(t.reviews).values(batch);
      await q
        .insert(t.revisions)
        .values(batch.map(({ id, ownerId }) => ({ ownerId, reviewId: id, seq: 1, contentKey: randomUUID() })));
    }
  });
}

async function list(definition: ItemQueryDefinition = all, options: Omit<ItemQueryRequest, "definition"> = {}) {
  const response = await f.request("/items/query", "POST", { definition, ...options });
  expect(response.status).toBe(200);
  return ItemQueryResult.parse(await response.json());
}
const ids = (page: ItemQueryResult) => page.items.map((item) => item.id);
const condition = (field: "tag" | "group" | "machine" | "project", ...values: string[]): ItemQueryNode => ({
  field,
  op: "is",
  values,
});
const withFilter = (where: ItemQueryNode) => ({ ...all, where });

async function tag(name: string, ownerId = f.ownerId) {
  const id = randomUUID();
  await f.db.query((q) => q.insert(t.tags).values({ id, ownerId, name, nameKey: name, createdBy: "reviewer" }));
  return id;
}

test("a tag lists older done items and each pinned group member once, excluding moved and binned items", async () => {
  const now = f.deps.now();
  const old = row({ state: "settled", updatedAt: now - 365 * 86_400_000 });
  const grouped = row();
  const moved = row({ movedToUrl: "https://example.com/r/moved" });
  const binned = row({ binnedAt: now });
  await seed([old, grouped, moved, binned]);
  const evening = await tag("evening");
  const extra = await tag("other");
  const groupId = randomUUID();
  await f.db.transaction(async (q) => {
    await q.insert(t.reviewGroups).values({ id: groupId, ownerId: f.ownerId, name: "Group" });
    await q.insert(t.reviewGroupMembers).values({ groupId, ownerId: f.ownerId, reviewId: grouped.id });
    await q.insert(t.reviewPins).values({ ownerId: f.ownerId, reviewId: grouped.id });
    await q.insert(t.itemTags).values(
      [old, grouped, moved, binned].map((item) => ({
        itemId: item.id,
        tagId: evening,
        ownerId: f.ownerId,
        addedBy: "reviewer" as const,
      })),
    );
    await q.insert(t.itemTags).values([
      { ownerId: f.ownerId, itemId: grouped.id, tagId: evening, addedBy: "agent" },
      { ownerId: f.ownerId, itemId: f.reviewId, tagId: extra, addedBy: "agent" },
    ]);
  });
  const page = await list(withFilter(condition("tag", evening)));
  expect(ids(page)).toEqual([grouped.id, old.id]);
  expect(page.total).toBe(2);
  const inbox = InboxList.parse(await (await f.request("/reviews", "GET")).json());
  expect(page.items[0]).toEqual(inbox.items.find((item) => item.id === grouped.id));
  expect(inbox.items.map((item) => item.id)).not.toContain(old.id);
  expect(ids(await list(withFilter(condition("group", groupId))))).toEqual([grouped.id]);
  expect(ids(await list(withFilter(condition("tag", extra, evening)))).sort()).toEqual(
    [old.id, grouped.id, f.reviewId].sort(),
  );
  expect(ids(await list(withFilter({ field: "tag", op: "isNot", values: [evening] })))).toEqual([f.reviewId]);
});

test("kind, machine, project and text conditions compose, using the newest revision and repo fallback", async () => {
  const machine = { id: randomUUID(), name: "Workshop" };
  const repoId = randomUUID();
  await f.db.transaction(async (q) => {
    await q.insert(t.instances).values(machine);
    await q.insert(t.repos).values({ id: repoId, ownerId: f.ownerId, key: "a".repeat(64), name: "Parcel" });
  });
  const item = row({ title: "Shipping notes", branch: "issue-382", repoId, originInstanceId: machine.id });
  await seed([item]);
  await f.db.query((q) =>
    q
      .insert(t.revisions)
      .values({ ownerId: f.ownerId, reviewId: item.id, seq: 2, contentKey: randomUUID(), writeupEmpty: true }),
  );
  const pub = { field: "kind", op: "is", values: ["publish"] } satisfies ItemQueryNode;
  const fields: ItemQueryNode[] = [
    pub,
    condition("machine", machine.id),
    condition("project", "Parcel"),
    { field: "text", op: "matches", value: "shpng 382 wrk pcl" },
  ];
  for (const where of fields) expect(ids(await list(withFilter(where)))).toEqual([item.id]);
  expect(
    ids(
      await list(
        withFilter({
          all: [{ any: [condition("project", "Absent"), pub] }, { not: condition("machine", f.instanceId) }],
        }),
      ),
    ),
  ).toEqual([item.id]);
  expect(ids(await list(all, { search: "Parcel" }))).toEqual([item.id]);
  expect((await list(withFilter({ not: pub }))).items[0]?.kind).toBe("review");

  for (const send of [{ kind: "go", instruction: "Read this" }, { kind: "approve" }])
    expect((await f.request(`/reviews/${item.id}/sends`, "POST", { ...send, revision: 2 })).status).toBe(201);
  expect((await list(withFilter(pub))).items[0]).toMatchObject({ state: "approved", kind: "publish" });
});

test("temporary search narrows the sorted, limited list while Text matches runs before the limit", async () => {
  const rows = Array.from({ length: 21 }, (_, i) =>
    row({ project: "Batch", updatedAt: 200 - i, createdAt: 100 + i, title: i === 20 ? "Quartz" : "Notes" }),
  );
  await seed(rows);
  const where = condition("project", "Batch");
  expect(ids(await list({ ...all, where }))).toEqual(rows.map((r) => r.id));
  expect(ids(await list({ ...all, where, sort: "created" }))).toEqual(rows.map((r) => r.id).reverse());
  expect(await list({ ...all, where, limit: 20 }, { search: "Quartz" })).toMatchObject({ items: [], total: 0 });
  expect(ids(await list({ ...all, where: { field: "text", op: "matches", value: "Quartz" }, limit: 20 }))).toEqual([
    rows[20]?.id,
  ]);
});

test("250 items page by time and id with a constant total and a change time across all pages", async () => {
  const now = f.deps.now();
  const wake = now + 6000;
  const rows = Array.from({ length: 250 }, (_, i) =>
    row({
      project: "Page",
      updatedAt: 100 - Math.floor(i / 10),
      ...(i >= 248 ? { snoozedAt: now, snoozedUntil: i === 249 ? wake : wake + 100 } : {}),
    }),
  );
  await seed(rows);
  const ordered = rows.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  let cursor: string | undefined;
  for (const start of [0, 100, 200]) {
    const page = await list(withFilter(condition("project", "Page")), { cursor });
    expect(ids(page)).toEqual(ordered.slice(start, start + 100).map((row) => row.id));
    expect(page).toMatchObject({
      total: 250,
      nextChangeAt: new Date(wake).toISOString(),
      serverTime: new Date(now).toISOString(),
    });
    expect(page.nextCursor === null).toBe(start === 200);
    cursor = page.nextCursor ?? undefined;
  }
  expect((await list({ ...all, limit: 20 })).nextChangeAt).toBeNull();
  f.advance(7000);
  expect((await list()).nextChangeAt).toBeNull();
});

test("approval expiry follows the inbox's active approval places even when the filter hides their occupants", async () => {
  const now = f.deps.now();
  const rows = Array.from({ length: 6 }, (_, i) =>
    row({ state: "approved", approvedAt: now - i, project: i === 5 ? "Older" : "Recent" }),
  );
  await seed(rows);
  const inbox = InboxList.parse(await (await f.request("/reviews", "GET")).json());
  const recent = await list(withFilter(condition("project", "Recent")));
  expect(recent.nextChangeAt).toBe(new Date(now - 4 + inbox.approvedActiveHours * 3_600_000).toISOString());
  for (const item of recent.items) expect(item).toEqual(inbox.items.find(({ id }) => id === item.id));
  const older = await list(withFilter(condition("project", "Older")));
  expect(older.nextChangeAt).toBeNull();
  expect(older.items[0]).toMatchObject({ list: "done", activeUntil: null });
});

test("items, counts, choices and every referenced ID are scoped to the session owner", async () => {
  const machine = randomUUID();
  const group = randomUUID();
  const foreignTag = await tag("private", f.otherOwnerId);
  const deleted = await tag("deleted");
  await f.db.transaction(async (q) => {
    await q.insert(t.instances).values({ id: machine, name: "Other origin" });
    await q.insert(t.reviewGroups).values({ id: group, ownerId: f.otherOwnerId, name: "Other group" });
    await q.delete(t.tags).where(and(eq(t.tags.ownerId, f.ownerId), eq(t.tags.id, deleted)));
  });
  await seed([row({ ownerId: f.otherOwnerId, project: "Foreign", originInstanceId: machine })]);
  const page = await list();
  expect(ids(page)).toEqual([f.reviewId]);
  expect(page).toMatchObject({ total: 1, machines: [{ id: f.instanceId, name: "Synthetic instance" }], projects: [] });
  for (const [field, foreign] of [
    ["machine", machine],
    ["group", group],
    ["tag", foreignTag],
  ] as const) {
    for (const id of [foreign, randomUUID()]) {
      const node = condition(field, id);
      for (const where of [node, { not: { any: [{ field: "kind", op: "is", values: ["review"] }, node] } }])
        await error(await f.request("/items/query", "POST", { definition: { ...all, where } }), 404, "not_found");
    }
  }
  await error(
    await f.request("/items/query", "POST", {
      definition: withFilter({ field: "tag", op: "isNot", values: [deleted] }),
    }),
    404,
    "not_found",
  );
});

test("the routes require a reviewer session before looking up ids and list both kinds in order", async () => {
  const request = { definition: withFilter(condition("tag", randomUUID())) };
  for (const [path, method] of [
    ["/item-kinds", "GET"],
    ["/items/query", "POST"],
  ] as const) {
    await error(await f.request(path, method, method === "POST" ? request : undefined, "agent"), 403, "forbidden");
    const { baseUrl } = f.deps.config;
    const response = await f.app.request(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { Host: new URL(baseUrl).host, Origin: baseUrl },
    });
    await error(response, 401, "unauthorized");
  }
  const response = await f.request("/item-kinds", "GET");
  expect(response.status).toBe(200);
  expect(ItemKindList.parse(await response.json()).kinds).toMatchObject([
    { key: "review", capabilities: { approve: true, diff: true, send: true } },
    { key: "publish", capabilities: { approve: true, diff: false, send: true } },
  ]);
});

test("refuses malformed cursors, unknown syntax, excessive trees and oversized bodies", async () => {
  const node = condition("project", "Demo");
  for (const definition of [
    { ...all, version: 2 },
    { ...all, where: { ...node, field: "branch" } },
    { ...all, where: { ...node, op: "equal" } },
    withFilter({ not: { not: { not: { not: node } } } }),
    withFilter({ not: { all: Array(31).fill(node) } }),
    withFilter({
      all: Array.from({ length: 2 }, () =>
        condition("project", ...Array.from({ length: 25 }, (_, i) => String(i).padEnd(175, "x"))),
      ),
    }),
  ])
    await error(await f.request("/items/query", "POST", { definition }), 400, "invalid_request");
  for (const cursor of [
    "bad",
    "123",
    `001.${f.reviewId}`,
    `8640000000000001.${f.reviewId}`,
    `12.${f.reviewId}.x`,
    "123.wrong",
  ])
    await error(await f.request("/items/query", "POST", { definition: all, cursor }), 400, "invalid_request");
  await error(
    await f.request("/items/query", "POST", { definition: all, search: "x".repeat(LIMITS.itemQueryRequestBytes) }),
    413,
    "too_large",
  );
});
