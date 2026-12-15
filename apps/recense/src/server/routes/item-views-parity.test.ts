import { randomUUID } from "node:crypto";
import { InboxList, type ItemQueryNode, ItemQueryResult, inboxItemMatcher } from "@recense/contract";
import { expect, test } from "vitest";
import * as t from "../../db/schema.ts";
import { mailboxFixture } from "../mailbox/test-support.ts";

type Condition = Extract<ItemQueryNode, { field: string }>;

test("inbox rows and Items queries select the same ids for every view condition", async ({ onTestFinished }) => {
  const f = await mailboxFixture();
  onTestFinished(() => f.cleanup());
  const { ownerId } = f;
  const now = f.deps.now();
  const day = 86_400_000;
  const machine = randomUUID();
  const tag = randomUUID();
  const group = randomUUID();
  const parcel = { id: randomUUID(), ownerId, key: "a".repeat(64), name: "Parcel" };
  const ledger = { id: randomUUID(), ownerId, key: "b".repeat(64), name: "Ledger" };

  function row(title: string, patch: Partial<typeof t.reviews.$inferInsert> = {}) {
    const id = randomUUID();
    return {
      id,
      ownerId,
      reviewKey: id,
      originInstanceId: f.instanceId,
      createdAt: now,
      updatedAt: now,
      title,
      ...patch,
    };
  }
  const pub = row("Quartz notes", {
    originInstanceId: machine,
    project: "Shipping",
    branch: "release",
    repoId: parcel.id,
    createdAt: now - 8 * day,
  });
  const asleep = row("Inventory", {
    branch: "main",
    repoId: ledger.id,
    snoozedAt: now,
    snoozedUntil: now + day,
    updatedAt: now - 8 * day,
  });
  const rows = [
    pub,
    asleep,
    row("Awake", { snoozedAt: now - day, snoozedUntil: now - 1 }),
    row("Until revision", { snoozedAt: now }),
    row("Signed off", { state: "approved", approvedAt: now - day }),
    row("Retired", { state: "settled" }),
  ];
  await f.db.transaction(async (q) => {
    await q.insert(t.instances).values({ id: machine, name: "Workshop" });
    await q.insert(t.repos).values([parcel, ledger]);
    await q.insert(t.reviews).values(rows);
    await q.insert(t.revisions).values(
      rows.map(({ id }) => ({
        ownerId,
        reviewId: id,
        seq: 1,
        contentKey: randomUUID(),
        writeupEmpty: id === pub.id,
      })),
    );
    await q.insert(t.tags).values({ ownerId, id: tag, name: "Evening", nameKey: "evening", createdBy: "reviewer" });
    await q.insert(t.itemTags).values({ ownerId, itemId: asleep.id, tagId: tag, addedBy: "reviewer" });
    await q.insert(t.reviewGroups).values({ ownerId, id: group, name: "Dispatch" });
    await q.insert(t.reviewGroupMembers).values({ ownerId, reviewId: asleep.id, groupId: group });
    await q.insert(t.reviewPins).values({ ownerId, reviewId: f.reviewId });
    await q.insert(t.agentWaiters).values({ ownerId, reviewId: pub.id, expiresAt: now + day });
  });

  async function serverIds(where?: ItemQueryNode) {
    const response = await f.request("/items/query", "POST", {
      definition: { version: 2, sort: "updated", limit: null, where },
    });
    expect(response.status).toBe(200);
    const page = ItemQueryResult.parse(await response.json());
    expect(page.nextCursor).toBeNull();
    return new Set(page.items.map(({ id }) => id));
  }

  const response = await f.request("/reviews", "GET");
  expect(response.status).toBe(200);
  const inbox = InboxList.parse(await response.json());
  const inboxIds = new Set(inbox.items.map(({ id }) => id));
  expect(await serverIds()).toEqual(inboxIds);
  expect(inboxIds).toEqual(new Set([f.reviewId, ...rows.map(({ id }) => id)]));

  function times(field: "created" | "updated"): Condition[] {
    const at = new Date(now - 7 * day).toISOString();
    return [
      { field, op: "inLast", days: 7 },
      { field, op: "notInLast", days: 7 },
      { field, op: "before", at },
      { field, op: "after", at },
    ];
  }
  const cases = {
    kind: [{ field: "kind", op: "is", values: ["publish"] }],
    waiting: [{ field: "waiting", op: "is" }],
    tag: [{ field: "tag", op: "is", values: [tag] }],
    group: [{ field: "group", op: "is", values: [group] }],
    machine: [{ field: "machine", op: "is", values: [machine] }],
    project: [{ field: "project", op: "is", values: ["Shipping"] }],
    text: [{ field: "text", op: "matches", value: "quartz" }],
    state: [
      { field: "state", op: "is", values: ["open"] },
      { field: "state", op: "is", values: ["approved"] },
      { field: "state", op: "is", values: ["settled"] },
    ],
    snoozed: [{ field: "snoozed", op: "is" }],
    pinned: [{ field: "pinned", op: "is" }],
    branch: [{ field: "branch", op: "is", values: ["release"] }],
    repository: [{ field: "repository", op: "is", values: [ledger.key] }],
    created: times("created"),
    updated: times("updated"),
  } satisfies Record<Condition["field"], Condition[]>;

  const clock = Date.parse(inbox.serverTime);
  async function check(where: ItemQueryNode) {
    const ids = await serverIds(where);
    const matches = inboxItemMatcher(where);
    const matched = inbox.items.filter((item) => matches(item, clock));
    const label = JSON.stringify(where);
    expect(new Set(matched.map(({ id }) => id)), label).toEqual(ids);
    expect(ids.size, label).toBeGreaterThan(0);
    expect(ids.size, label).toBeLessThan(inboxIds.size);
    return ids;
  }
  for (const where of Object.values(cases).flat()) {
    const ids = await check(where);
    if (where.op === "is") await check({ ...where, op: "isNot" });
    if (where.op === "notInLast") {
      // The old inbox matcher used the update time for both conditions.
      expect(ids).toEqual(new Set([where.field === "created" ? pub.id : asleep.id]));
    }
  }
  await check({ all: [{ any: [...cases.waiting, ...cases.pinned] }, { not: { field: "snoozed", op: "is" } }] });
});
