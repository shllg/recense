import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  BUILT_IN_VIEWS,
  InboxList,
  ItemBranchResult,
  ItemKindList,
  ItemProjectResult,
  type ItemQueryDefinition,
  type ItemQueryNode,
  type ItemQueryRequest,
  ItemQueryResult,
  LIMITS,
  requiredItemQueryVersion,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Queries } from "../../db/client.ts";
import * as t from "../../db/schema.ts";
import { error, mailboxFixture, observeTake } from "../mailbox/test-support.ts";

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

async function seed(rows: ReturnType<typeof row>[], kind: "review" | "publish" = "review") {
  await f.db.transaction(async (q) => {
    for (let i = 0; i < rows.length; i += 100) {
      const batch = rows.slice(i, i + 100);
      await q.insert(t.reviews).values(batch);
      await q.insert(t.revisions).values(
        batch.map(({ id, ownerId }) => ({
          ownerId,
          reviewId: id,
          seq: 1,
          contentKey: randomUUID(),
          writeupEmpty: kind === "publish",
        })),
      );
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
const withFilter = (where: ItemQueryNode) => ({ ...all, version: requiredItemQueryVersion(where), where });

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

test("the Reviews view counts and sorts a pub during a live take and its grace period, even between writes", async () => {
  f.advance(60_000);
  const pub = row();
  const idle = row({ updatedAt: pub.updatedAt + 1 });
  await seed([pub, idle], "publish");
  const reviews = BUILT_IN_VIEWS[1].definition;
  expect(ids(await list(reviews))).toEqual([f.reviewId]);

  const events = f.deps.events;
  if (!events) throw new Error("Missing review events");
  const stop = events.beginWaiting(f.ownerId, pub.id, 1);
  try {
    expect(await list(reviews)).toMatchObject({
      items: [
        { id: pub.id, agentWaiting: true },
        { id: f.reviewId, agentWaiting: false },
      ],
      total: 2,
    });
    expect(await list({ ...reviews, limit: 1 })).toMatchObject({ items: [{ id: pub.id }], total: 1 });
    expect(await list({ ...reviews, limit: 1 }, { search: "review" })).toMatchObject({ items: [], total: 0 });
    expect(ids(await list(withFilter({ field: "waiting", op: "isNot" })))).toEqual([idle.id, f.reviewId]);
    stop();
    expect(await list(withFilter({ field: "waiting", op: "is" }))).toMatchObject({
      items: [{ id: pub.id, agentWaiting: true }],
      total: 1,
    });
  } finally {
    stop();
    events.endGrace(f.ownerId, pub.id);
  }
  expect(ids(await list(reviews))).toEqual([f.reviewId]);
});

test("a stored direct-mode waiter affects Reviews until expiry and schedules a refresh even under negation", async () => {
  const pub = row();
  await seed([pub], "publish");
  const now = f.deps.now();
  const expiry = now + 3_000;
  const later = now + 5_000;
  await f.db.query((q) =>
    q
      .insert(t.agentWaiters)
      .values([later, expiry].map((expiresAt) => ({ ownerId: f.ownerId, reviewId: pub.id, expiresAt }))),
  );
  const reviews = BUILT_IN_VIEWS[1].definition;
  const idle = withFilter({ not: { field: "waiting", op: "is" } });
  expect(await list(idle)).toMatchObject({ items: [{ id: f.reviewId }], nextChangeAt: new Date(expiry).toISOString() });
  const page = await list(reviews);
  expect(page.total).toBe(2);
  expect(page.items.find((item) => item.id === pub.id)).toMatchObject({ kind: "publish", agentWaiting: true });
  expect(page.nextChangeAt).toBe(new Date(expiry).toISOString());
  expect((await list()).nextChangeAt).toBeNull();

  f.advance(expiry - now);
  expect(await list(reviews)).toMatchObject({ total: 2, nextChangeAt: new Date(later).toISOString() });
  f.advance(later - expiry);
  expect(await list(reviews)).toMatchObject({ items: [{ id: f.reviewId }], total: 1, nextChangeAt: null });
  expect((await list(idle)).total).toBe(2);
});

test("waiting membership and total are evaluated before a five-item limit", async () => {
  const rows = Array.from({ length: 10 }, (_, updatedAt) => row({ updatedAt }));
  await seed(rows);
  const waiting = rows.slice(0, 6);
  await f.db.query((q) =>
    q.insert(t.agentWaiters).values(
      waiting.map(({ id }) => ({
        ownerId: f.ownerId,
        reviewId: id,
        expiresAt: f.deps.now() + 60_000,
      })),
    ),
  );
  const definition = withFilter({ field: "waiting", op: "is" });
  expect((await list(definition)).total).toBe(6);
  const limited = await list({ ...definition, limit: 5 });
  expect(ids(limited)).toEqual(
    waiting
      .slice(1)
      .reverse()
      .map(({ id }) => id),
  );
  expect(limited.total).toBe(5);
  expect(limited.items.every((item) => item.agentWaiting)).toBe(true);
});

test("a hidden evening item returns at its snooze end", async () => {
  const now = f.deps.now();
  const wake = now + 3000;
  const asleep = row({ snoozedAt: now, snoozedUntil: wake });
  const indefinite = row({ snoozedAt: now });
  await seed([asleep, indefinite]);
  const evening = await tag("evening");
  await f.db.query((q) =>
    q.insert(t.itemTags).values(
      [asleep, indefinite].map(({ id }) => ({
        ownerId: f.ownerId,
        itemId: id,
        tagId: evening,
        addedBy: "reviewer" as const,
      })),
    ),
  );
  const definition = withFilter({ all: [condition("tag", evening), { field: "snoozed", op: "isNot" }] });
  expect(await list(definition)).toMatchObject({ items: [], nextChangeAt: new Date(wake).toISOString() });
  expect(await list(withFilter({ not: { any: [{ field: "snoozed", op: "is" }] } }))).toMatchObject({
    nextChangeAt: new Date(wake).toISOString(),
  });
  f.advance(wake - now);
  expect(await list(definition)).toMatchObject({ items: [{ id: asleep.id, snoozed: false }], nextChangeAt: null });
});

test("a seven-day window drops the item at the exact boundary and its complement gains it", async () => {
  const now = f.deps.now();
  const item = row({ updatedAt: now - 7 * 86_400_000 + 1, project: "Parcel" });
  await seed([item]);
  const query = (op: "inLast" | "notInLast") =>
    list(
      withFilter({
        all: [condition("project", "Parcel"), { any: [{ field: "updated", op, days: 7 }] }],
      }),
    );
  const nextChangeAt = new Date(now + 1).toISOString();
  expect(await query("inLast")).toMatchObject({ items: [{ id: item.id }], nextChangeAt });
  expect(await query("notInLast")).toMatchObject({ items: [], nextChangeAt });
  f.advance(1);
  expect(ids(await query("inLast"))).toEqual([]);
  expect(ids(await query("notInLast"))).toEqual([item.id]);
});

test("an approval in Done and a retired review match their distinct stored states", async () => {
  const approved = row({ state: "approved", approvedAt: f.deps.now() - 7 * 86_400_000 });
  const retired = row({ state: "settled" });
  await seed([approved, retired]);
  expect(await list(withFilter({ field: "state", op: "is", values: ["approved"] }))).toMatchObject({
    items: [{ id: approved.id, list: "done" }],
  });
  expect(ids(await list(withFilter({ field: "state", op: "is", values: ["settled"] })))).toEqual([retired.id]);
  expect(ids(await list(withFilter({ field: "state", op: "isNot", values: ["approved", "settled"] })))).toEqual([
    f.reviewId,
  ]);
});

test("pin, branch, repository and creation filters use the owner's candidates", async () => {
  const now = f.deps.now();
  const recent = now - 1000;
  const repo = (char: string, ownerId = f.ownerId) => ({
    id: randomUUID(),
    ownerId,
    key: char.repeat(64),
    name: "Parcel",
  });
  const first = repo("b");
  const second = repo("a");
  const foreign = repo("c", f.otherOwnerId);
  await f.db.query((q) => q.insert(t.repos).values([first, second, foreign]));
  const pinned = row({ branch: "topic", repoId: first.id, createdAt: recent });
  const older = row({ branch: "main", repoId: second.id, createdAt: now - 8 * 86_400_000 });
  await seed([pinned, older, row({ branch: "other", repoId: foreign.id, ownerId: f.otherOwnerId })]);
  await f.db.query((q) => q.insert(t.reviewPins).values({ ownerId: f.ownerId, reviewId: pinned.id }));
  const page = await list(withFilter({ field: "pinned", op: "is" }));
  expect(ids(page)).toEqual([pinned.id]);
  expect(page.branches).toEqual(["main", "topic"]);
  expect(page.repositories).toEqual([second, first].map(({ key, name }) => ({ id: key, name })));
  for (const where of [
    { field: "pinned", op: "is" },
    { field: "branch", op: "is", values: ["topic", "absent"] },
    { field: "repository", op: "is", values: [first.key, foreign.key] },
  ] satisfies ItemQueryNode[]) {
    expect(ids(await list(withFilter(where)))).toEqual([pinned.id]);
    expect(ids(await list(withFilter({ ...where, op: "isNot" }))).sort()).toEqual([older.id, f.reviewId].sort());
  }
  const created = (node: ItemQueryNode) =>
    list(withFilter({ all: [{ field: "repository", op: "is", values: [first.key, second.key] }, node] }));
  const at = new Date(recent).toISOString();
  expect(ids(await created({ field: "created", op: "before", at }))).toEqual([older.id]);
  expect(ids(await created({ field: "created", op: "after", at }))).toEqual([pinned.id]);
  expect(ids(await created({ field: "created", op: "inLast", days: 7 }))).toEqual([pinned.id]);
  expect(ids(await created({ field: "created", op: "notInLast", days: 7 }))).toEqual([older.id]);
});

describe.each([
  { field: "branch", resultField: "branches", maxChars: LIMITS.pathChars },
  { field: "project", resultField: "projects", maxChars: LIMITS.titleChars },
] as const)("$field choices", ({ field, resultField, maxChars }) => {
  const path = `/items/${resultField}`;
  async function search(q: string) {
    const response = await f.request(path, "POST", { q });
    expect(response.status).toBe(200);
    const body = await response.json();
    return field === "branch" ? ItemBranchResult.parse(body).branches : ItemProjectResult.parse(body).projects;
  }

  test("the items page carries the 20 most recent names and search can find older ones", async () => {
    const names = Array.from({ length: 24 }, (_, i) => `atlas/alpha-${String(i + 1).padStart(2, "0")}`);
    const updatedAt = f.deps.now();
    await seed([
      ...names.map((name, i) => row({ [field]: name, updatedAt: updatedAt - 100 + i })),
      row({ [field]: "atlas/alpha-01", updatedAt }),
      row({ [field]: "atlas/Zeta", updatedAt }),
      row({ [field]: "atlas/hidden-foreign", ownerId: f.otherOwnerId }),
      row({ [field]: "atlas/hidden-binned", binnedAt: updatedAt }),
      row({ [field]: "atlas/hidden-moved", movedToUrl: "https://example.com/r/moved" }),
    ]);
    // The refreshed name ties with Zeta. Uppercase sorts first in code-unit order.
    const recent = ["atlas/Zeta", "atlas/alpha-01", ...names.slice(1).reverse()].slice(0, 20);
    const page = await list(withFilter({ field, op: "is", values: ["atlas/alpha-02"] }));
    expect(page.total).toBe(1);
    expect(page[resultField]).toEqual(recent);
    expect(await search("atlas/")).toEqual(recent);
    expect(await search("  PHA-02  ")).toEqual(["atlas/alpha-02"]);
    expect(await search("hidden")).toEqual([]);
  });

  test("search keeps an older exact match ahead of 21 newer prefix matches", async () => {
    const newer = Array.from({ length: 21 }, (_, i) => `release-${String(i + 1).padStart(2, "0")}`);
    const now = f.deps.now();
    await seed([
      row({ [field]: "release", updatedAt: now - 22 }),
      ...newer.map((name, i) => row({ [field]: name, updatedAt: now - 21 + i })),
    ]);
    const expected = ["release", ...newer.slice(-19).reverse()];
    expect(await search("release")).toEqual(expected);
    expect(await search("RELEASE")).toEqual(expected);
  });

  test("search ranks an exact name with trailing whitespace ahead of 20 newer prefix matches", async () => {
    const exact = "release\u00a0";
    const newer = Array.from({ length: 20 }, (_, i) => `release-${String(i + 1).padStart(2, "0")}`);
    const now = f.deps.now();
    await seed([
      row({ [field]: exact, updatedAt: now - 20 }),
      ...newer.map((name, i) => row({ [field]: name, updatedAt: now - 19 + i })),
    ]);
    expect(await search(exact)).toEqual([exact, ...newer.slice(1).reverse()]);
  });

  test("search keeps the exact spelling ahead of 21 newer case variants", async () => {
    const variants = Array.from({ length: 21 }, (_, i) => {
      const mask = i + 1;
      return Array.from("release", (letter, bit) => (mask & (1 << bit) ? letter.toUpperCase() : letter)).join("");
    });
    const now = f.deps.now();
    await seed([
      row({ [field]: "release", updatedAt: now - 22 }),
      ...variants.map((name, i) => row({ [field]: name, updatedAt: now - 21 + i })),
    ]);
    const newest = variants.slice(-19).reverse();
    expect(await search("release")).toEqual(["release", ...newest]);
    expect(await search("Release")).toEqual(["Release", ...newest]);
  });

  test("search ranks a prefix before a newer match inside a name", async () => {
    const now = f.deps.now();
    await seed([
      row({ [field]: "Alpha-old", updatedAt: now - 1 }),
      row({ [field]: "atlas/alpha-new", updatedAt: now }),
    ]);
    expect(await search("alpha")).toEqual(["Alpha-old", "atlas/alpha-new"]);
  });

  test("search rejects invalid and oversized requests", async () => {
    const invalid = [{ q: "" }, { q: "x".repeat(maxChars + 1) }, {}, { q: "alpha", extra: true }];
    if (field === "branch") invalid.push({ q: "   " });
    for (const body of invalid) await error(await f.request(path, "POST", body), 400, "invalid_request");
    await error(await f.request(path, "POST", { q: "x".repeat(LIMITS.itemQueryRequestBytes) }), 413, "too_large");
  });
});

test("project search returns an older whitespace-only name first when typed exactly", async () => {
  const project = "\u00a0";
  const recent = Array.from({ length: LIMITS.itemProjectChoices }, (_, i) => `atlas-${i}`);
  const now = f.deps.now();
  await seed([
    row({ project, updatedAt: now - recent.length }),
    ...recent.map((name, i) => row({ project: name, updatedAt: now - i })),
  ]);
  expect((await list()).projects).toEqual(recent);
  const response = await f.request("/items/projects", "POST", { q: project });
  expect(response.status).toBe(200);
  expect(ItemProjectResult.parse(await response.json()).projects).toEqual([project, ...recent.slice(0, -1)]);
});

test("project search finds an older repository-name fallback and the project filter matches its review", async () => {
  const harbor = { id: randomUUID(), ownerId: f.ownerId, key: "a".repeat(64), name: "harbor-docs" };
  const dotGit = { id: randomUUID(), ownerId: f.ownerId, key: "b".repeat(64), name: ".git" };
  const foreign = { id: randomUUID(), ownerId: f.otherOwnerId, key: "c".repeat(64), name: "harbor-foreign" };
  await f.db.query((q) => q.insert(t.repos).values([harbor, dotGit, foreign]));
  const now = f.deps.now();
  const recent = Array.from({ length: LIMITS.itemProjectChoices }, (_, i) => `atlas-${i}`);
  const legacy = row({ project: null, repoId: harbor.id, updatedAt: now - recent.length });
  await seed([
    legacy,
    ...recent.map((project, i) => row({ project, updatedAt: now - i })),
    row({ project: null, repoId: dotGit.id }),
    row({ project: null, repoId: foreign.id, ownerId: f.otherOwnerId }),
  ]);
  expect((await list()).projects).toEqual(recent);
  for (const [q, projects] of [
    ["harbor", [harbor.name]],
    [".git", []],
  ] as const) {
    const response = await f.request("/items/projects", "POST", { q });
    expect(response.status).toBe(200);
    expect(ItemProjectResult.parse(await response.json()).projects).toEqual(projects);
  }
  expect(ids(await list(withFilter(condition("project", harbor.name))))).toEqual([legacy.id]);
});

test("another owner's live and stored waits leave waiting membership, total and next change alone", async () => {
  const waiting = withFilter({ field: "waiting", op: "is" });
  const idle = withFilter({ field: "waiting", op: "isNot" });
  const mine = row();
  const foreign = row({ ownerId: f.otherOwnerId });
  await seed([mine, foreign]);
  const now = f.deps.now();
  const expiresAt = now + 5_000;
  await f.db.query((q) => q.insert(t.agentWaiters).values({ ownerId: f.ownerId, reviewId: f.reviewId, expiresAt }));
  const expected = {
    items: [{ id: f.reviewId, agentWaiting: true }],
    total: 1,
    nextChangeAt: new Date(expiresAt).toISOString(),
  };
  expect(await list(waiting)).toMatchObject(expected);

  const foreignWait = { ownerId: f.otherOwnerId, expiresAt: now + 1_000 };
  await expect(
    f.db.query((q) => q.insert(t.agentWaiters).values({ ...foreignWait, reviewId: mine.id })),
  ).rejects.toMatchObject({ cause: { message: expect.stringContaining("FOREIGN KEY constraint failed") } });
  await f.db.query((q) => q.insert(t.agentWaiters).values({ ...foreignWait, reviewId: foreign.id }));
  const events = f.deps.events;
  if (!events) throw new Error("Missing review events");
  const stop = events.beginWaiting(f.otherOwnerId, mine.id, 1);
  try {
    const { result, reads } = await observeTake(() => list(waiting));
    expect(result).toMatchObject(expected);
    expect(await list(idle)).toMatchObject({
      items: [{ id: mine.id, agentWaiting: false }],
      total: 1,
      nextChangeAt: expected.nextChangeAt,
    });
    // The owner-scoped candidates would hide a foreign waiter fetched by an unscoped lookup.
    const waiterReads = reads.filter(({ query }) => query.includes('from "agent_waiters"'));
    expect(waiterReads.map(({ rows }) => rows)).toEqual([1]);
  } finally {
    stop();
    events.endGrace(f.otherOwnerId, mine.id);
  }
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
  // An unlisted wake after the active approvals expire cannot affect the older, inactive approval.
  await seed([row({ snoozedAt: now, snoozedUntil: now + 24 * 3_600_000 })]);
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

test("the routes require a reviewer session before looking up ids and list the item kinds in order", async () => {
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
    { key: "ask", capabilities: { approve: false, diff: false, send: true } },
  ]);
});

test("refuses malformed cursors, unknown syntax, excessive trees and oversized bodies", async () => {
  const node = condition("project", "Demo");
  for (const definition of [
    { ...all, version: 3 },
    { ...all, where: { field: "pinned", op: "is" } },
    { ...all, where: { ...node, field: "unknown" } },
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

test("a direct-mode commit between tag selection and hydration never mixes the snapshots", async () => {
  const binned = row();
  await seed([binned]);
  const tagId = await tag("marked");
  await f.db.query((q) =>
    q.insert(t.itemTags).values(
      [binned.id, f.reviewId].map((itemId) => ({
        ownerId: f.ownerId,
        itemId,
        tagId,
        addedBy: "agent" as const,
      })),
    ),
  );
  const writer = new DatabaseSync(f.file);
  const remove = writer.prepare("DELETE FROM item_tags WHERE owner_id = ? AND item_id = ?");
  const bin = writer.prepare("UPDATE reviews SET binned_at = ? WHERE owner_id = ? AND id = ?");
  const prepare = DatabaseSync.prototype.prepare;
  let committed = false;
  const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, statement) {
    // The filter has read the assignments and is about to check their tag still exists.
    if (!committed && statement.includes('from "tags"')) {
      writer.exec("BEGIN IMMEDIATE");
      remove.run(f.ownerId, f.reviewId);
      bin.run(f.deps.now(), f.ownerId, binned.id);
      writer.exec("COMMIT");
      committed = true;
    }
    return prepare.call(this, statement);
  });
  const marked = withFilter(condition("tag", tagId));
  try {
    const before = await list(marked);
    expect(committed).toBe(true);
    expect(ids(before).sort()).toEqual([f.reviewId, binned.id].sort());
    for (const item of before.items) expect(item.tags).toEqual([{ id: tagId, name: "marked", addedBy: ["agent"] }]);
    expect(await list(marked)).toMatchObject({ total: 0, items: [] });
  } finally {
    spy.mockRestore();
    writer.close();
  }
});

test("plain reads see the commit while item queries wait for the held snapshot", async () => {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const current = vi.fn();
  const readTitle = (q: Queries) =>
    q
      .select({ title: t.reviews.title })
      .from(t.reviews)
      .where(and(eq(t.reviews.ownerId, f.ownerId), eq(t.reviews.id, f.reviewId)))
      .get();
  const held = f.db.readSnapshot(async (q) => {
    const before = await readTitle(q);
    started.resolve();
    // Test only: hold the WAL read mark across a concurrent write to check isolation and queued reads.
    await resume.promise;
    expect(await readTitle(q)).toEqual(before);
  }, current);
  await started.promise;
  const readNextTitle = vi.fn(readTitle);
  const nextTitle = f.db.readSnapshot(readNextTitle);
  const pages = Promise.all([list(), list()]);
  try {
    await f.db.transaction(
      async (q) => {
        await q
          .update(t.reviews)
          .set({ title: "After commit" })
          .where(and(eq(t.reviews.ownerId, f.ownerId), eq(t.reviews.id, f.reviewId)));
      },
      { offThread: true },
    );
    expect((await f.review())?.title).toBe("After commit");
    expect(readNextTitle).not.toHaveBeenCalled();
  } finally {
    resume.resolve();
    await held;
  }
  expect(current).not.toHaveBeenCalled();
  expect(await nextTitle).toEqual({ title: "After commit" });
  for (const page of await pages) expect(page.items[0]?.title).toBe("After commit");
});

test("pages share one owner-scoped evaluation until a write changes the database", async () => {
  const rows = Array.from({ length: LIMITS.itemQueryPage + 1 }, (_, i) => row({ project: "Paged", updatedAt: i }));
  await seed(rows);
  await seed([row({ project: "Paged", ownerId: f.otherOwnerId })]);
  const filter = withFilter(condition("project", "Paged"));
  const spy = vi.spyOn(DatabaseSync.prototype, "prepare");
  // The unpaged candidate scan reads creation time for both sort orders. Row hydration selects by id.
  const scans = () =>
    spy.mock.calls.filter(
      ([statement]) =>
        statement.includes('from "reviews" inner join "revisions"') &&
        statement.includes('"created_at"') &&
        !statement.includes('"reviews"."id" in ('),
    ).length;
  try {
    const first = await list(filter);
    expect(scans()).toBe(1);
    const cursor = first.nextCursor ?? undefined;
    expect(cursor).toBeTruthy();
    const second = await list(filter, { cursor });
    expect(second.total).toBe(rows.length);
    const [lastItem] = second.items;
    if (!lastItem) throw new Error("Missing second page item");
    expect(scans()).toBe(1);
    const foreign = await f.request("/items/query", "POST", { definition: filter }, "foreign");
    expect(ItemQueryResult.parse(await foreign.json()).total).toBe(1);
    expect(scans()).toBe(2);
    await f.db.query((q) =>
      q
        .update(t.reviews)
        .set({ project: "Elsewhere" })
        .where(and(eq(t.reviews.ownerId, f.ownerId), eq(t.reviews.id, lastItem.id))),
    );
    expect(await list(filter, { cursor })).toMatchObject({ total: rows.length - 1, items: [] });
    expect(scans()).toBe(3);
  } finally {
    spy.mockRestore();
  }
});

test("a filtered-out wake takes the last active place from a listed approval", async () => {
  const now = f.deps.now();
  const wake = now + 3000;
  // The fixture already holds one open, awake review.
  await seed(Array.from({ length: LIMITS.inboxItems - 2 }, () => row()));
  await seed([
    row({ snoozedAt: now, snoozedUntil: wake }),
    row({ state: "approved", approvedAt: now, project: "Signed" }),
  ]);
  const filter = withFilter(condition("project", "Signed"));
  expect(await list(filter)).toMatchObject({ items: [{ list: "active" }], nextChangeAt: new Date(wake).toISOString() });
  f.advance(wake - now);
  expect(await list(filter)).toMatchObject({ items: [{ list: "done" }], nextChangeAt: null });
});

test.each([
  { hours: 0, limit: 5, ageHours: 0 },
  { hours: 12, limit: 0, ageHours: 0 },
  { hours: 12, limit: 5, ageHours: 12 },
])(
  "a filtered-out wake skips an inactive approval at $hours hours, limit $limit and age $ageHours",
  async ({ hours, limit, ageHours }) => {
    const now = f.deps.now();
    await seed([
      row({ snoozedAt: now, snoozedUntil: now + 3000 }),
      row({ state: "approved", approvedAt: now - ageHours * 3_600_000, project: "Signed" }),
    ]);
    expect(
      (await f.request("/settings", "PATCH", { approvedActiveHours: hours, approvedActiveLimit: limit })).status,
    ).toBe(200);
    expect(await list(withFilter(condition("project", "Signed")))).toMatchObject({
      items: [{ list: "done" }],
      nextChangeAt: null,
    });
  },
);
