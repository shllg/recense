import { randomUUID } from "node:crypto";
import {
  BinView,
  DoneView,
  InboxList,
  type ItemTagsChange,
  LIMITS,
  type ReviewEvent,
  ReviewView,
  TagIdentity,
  TagList,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import * as t from "../../db/schema.ts";
import { createToken, SESSION_MS } from "../auth/tokens.ts";
import { publishReview } from "../mailbox/lifecycle-support.ts";
import { error, mailboxFixture, nextWaiting } from "../mailbox/test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
});
afterEach(async () => {
  await f.blobCleanup();
  await f.cleanup();
});
async function create(name: string, who: "reviewer" | "foreign" = "reviewer") {
  const response = await f.request("/tags", "POST", { name }, who);
  expect(response.status).toBe(201);
  return TagIdentity.parse(await response.json());
}
const assignedByReviewer = (tag: TagIdentity) => ({ ...tag, addedBy: ["reviewer"] });
const list = async (who: "reviewer" | "foreign" = "reviewer") =>
  TagList.parse(await (await f.request("/tags", "GET", undefined, who)).json()).tags;
const view = async (id: string) => ReviewView.parse(await (await f.request(`/reviews/${id}`, "GET")).json());
const inbox = async () => InboxList.parse(await (await f.request("/reviews", "GET")).json()).items;
const assign = (itemId: string, tagId: string, method = "PUT", who: "reviewer" | "foreign" = "reviewer") =>
  f.request(`/items/${itemId}/tags/${tagId}`, method, undefined, who);
const batch = (itemId: string, change: ItemTagsChange, who: "reviewer" | "foreign" = "reviewer") =>
  f.request(`/items/${itemId}/tags`, "PATCH", change, who);
const post = (id: string, action: string, body?: unknown) => f.request(`/reviews/${id}/${action}`, "POST", body);
async function refusal(response: Response, message: string) {
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: { code: "invalid_state", message } });
}

test("names match ignoring case and counts include distinct items in the bin", async () => {
  const later = await create("later");
  const second = await create("Alpha");
  const match = await f.request("/tags", "POST", { name: " Later " });
  expect(match.status).toBe(200);
  expect(await match.json()).toEqual(later);
  await refusal(await f.request(`/tags/${later.id}`, "PATCH", { name: "ALPHA" }), "A tag with this name exists.");
  for (const name of ["Later", "Evening"]) {
    const changed = await f.request(`/tags/${later.id}`, "PATCH", { name });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ ...later, name });
  }
  const pub = await publishReview(f, { writeup: { overview: "", tldr: "", decisions: null, topics: {} } });
  for (const id of [pub.reviewId, f.reviewId]) expect((await assign(id, later.id)).status).toBe(204);
  await post(pub.reviewId, "bin");
  expect(await list()).toEqual([
    { ...second, createdBy: "reviewer", items: 0 },
    { ...later, createdBy: "reviewer", name: "Evening", items: 2 },
  ]);
  expect((await f.request(`/tags/${later.id}`, "DELETE")).status).toBe(204);
  await post(pub.reviewId, "restore");
  for (const id of [pub.reviewId, f.reviewId]) expect((await view(id)).tags).toEqual([]);
  expect(await list()).toEqual([{ ...second, createdBy: "reviewer", items: 0 }]);
});
test("creating STRASSE returns the existing tag with its original spelling", async () => {
  const tag = await create("Stra\u00dfe");
  const response = await f.request("/tags", "POST", { name: "STRASSE" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(tag);
});
test("the owner limit still permits picking a matching tag", async () => {
  await f.db.query((q) =>
    q.insert(t.tags).values(
      Array.from({ length: LIMITS.tags }, (_, i) => ({
        ownerId: f.ownerId,
        name: `T${i}`,
        nameKey: `t${i}`,
        createdBy: "reviewer" as const,
      })),
    ),
  );
  expect((await f.request("/tags", "POST", { name: "t0" })).status).toBe(200);
  await refusal(
    await f.request("/tags", "POST", { name: "extra" }),
    "You can have at most 200 tags. Delete one first.",
  );
  await create("extra", "foreign");
});
test("only one concurrent add gets the last place and repeated contributions still fit", async () => {
  const tags = await Promise.all(Array.from({ length: LIMITS.itemTags + 1 }, (_, i) => create(`Tag ${i}`)));
  const itemId = f.reviewId;
  await f.db.query((q) =>
    q
      .insert(t.itemTags)
      .values(
        tags.slice(0, -2).map(({ id }) => ({ ownerId: f.ownerId, itemId, tagId: id, addedBy: "agent" as const })),
      ),
  );
  const race = await Promise.all(tags.slice(-2).map((tag) => assign(itemId, tag.id)));
  expect(race.map((r) => r.status).sort()).toEqual([204, 409]);
  const refused = race.find((r) => r.status === 409);
  if (!refused) throw new Error("Missing limit refusal");
  await refusal(refused, "A review or pub can carry at most 16 tags. Remove one first.");
  const first = tags[0];
  if (!first) throw new Error("Missing assigned tag");
  for (let i = 0; i < 2; i++) expect((await assign(itemId, first.id)).status).toBe(204);
  expect((await view(itemId)).tags).toHaveLength(16);
  expect((await list()).find((tag) => tag.id === first.id)?.items).toBe(1);
  const contributions = () =>
    f.db.read((q) => q.select().from(t.itemTags).where(eq(t.itemTags.ownerId, f.ownerId)).all());
  expect((await contributions()).filter((row) => row.tagId === first.id)).toHaveLength(2);
  for (let i = 0; i < 2; i++) expect((await assign(itemId, first.id, "DELETE")).status).toBe(204);
  expect((await contributions()).filter((row) => row.tagId === first.id)).toHaveLength(0);
  expect((await view(itemId)).tags).toHaveLength(15);
});
test("a batch replaces every contributor's removed rows and emits one event without changing activity", async () => {
  const { reviewId, ownerId } = f;
  const previous = await create("Previous");
  const next = await create("Next");
  expect((await assign(reviewId, previous.id)).status).toBe(204);
  await f.db.query((q) =>
    q.insert(t.itemTags).values({ ownerId, itemId: reviewId, tagId: previous.id, addedBy: "agent" }),
  );
  const until = new Date(f.deps.now() + 86_400_000).toISOString();
  expect((await post(reviewId, "snooze", { until })).status).toBe(204);
  await publishReview(f);
  const before = await inbox();
  const detail = await view(reviewId);
  f.advance(1000);
  const events: ReviewEvent[] = [];
  const stop = f.deps.events?.subscribe(ownerId, null, (event) => events.push(event));
  try {
    expect((await batch(reviewId, { add: [next.id], remove: [previous.id] })).status).toBe(204);
    expect(events).toEqual([{ type: "tags", reviewId }]);
    expect(await view(reviewId)).toMatchObject({
      tags: [assignedByReviewer(next)],
      updatedAt: detail.updatedAt,
      snoozedUntil: until,
    });
    expect(await inbox()).toEqual(
      before.map((row) => (row.id === reviewId ? { ...row, tags: [assignedByReviewer(next)] } : row)),
    );
    const rows = await f.db.read((q) =>
      q
        .select({ tagId: t.itemTags.tagId, by: t.itemTags.addedBy })
        .from(t.itemTags)
        .where(and(eq(t.itemTags.ownerId, ownerId), eq(t.itemTags.itemId, reviewId))),
    );
    expect(rows).toEqual([{ tagId: next.id, by: "reviewer" }]);
    expect((await batch(reviewId, { add: [], remove: [] })).status).toBe(204);
    expect((await view(reviewId)).tags).toEqual([assignedByReviewer(next)]);
  } finally {
    stop?.();
  }
});
test("a refused batch preserves all assignments and emits no event", async () => {
  const current = await create("Current");
  const next = await create("Next");
  const foreign = await create("Foreign", "foreign");
  expect((await assign(f.reviewId, current.id)).status).toBe(204);
  const events: ReviewEvent[] = [];
  const stop = f.deps.events?.subscribe(f.ownerId, null, (event) => events.push(event));
  try {
    for (const change of [
      { add: [next.id, foreign.id], remove: [current.id] },
      { add: [next.id], remove: [current.id, foreign.id] },
    ]) {
      await error(await batch(f.reviewId, change), 404, "not_found");
      expect((await view(f.reviewId)).tags).toEqual([assignedByReviewer(current)]);
    }
    await error(await batch(f.reviewId, { add: [foreign.id], remove: [] }, "foreign"), 404, "unknown_review");
    await error(await batch(f.reviewId, { add: [next.id], remove: [next.id] }), 400, "invalid_request");
    expect(events).toEqual([]);
    expect((await view(f.reviewId)).tags).toEqual([assignedByReviewer(current)]);
  } finally {
    stop?.();
  }
});
test("concurrent batches respect the last place and swaps use the final distinct count", async () => {
  const initial = await Promise.all(Array.from({ length: LIMITS.itemTags - 1 }, (_, i) => create(`Tag ${i}`)));
  const [a, b, extra] = await Promise.all([create("Alpha"), create("Beta"), create("Extra")]);
  const itemId = f.reviewId;
  expect((await batch(itemId, { add: initial.map(({ id }) => id), remove: [] })).status).toBe(204);
  const race = await Promise.all([a, b].map(({ id }) => batch(itemId, { add: [id], remove: [] })));
  expect(race.map((response) => response.status).sort()).toEqual([204, 409]);
  const [winner, spare] = race[0]?.status === 204 ? [a, b] : [b, a];
  const before = (await view(itemId)).tags;
  expect(before).toHaveLength(LIMITS.itemTags);
  expect(before).toContainEqual(assignedByReviewer(winner));
  await refusal(
    await batch(itemId, { remove: [winner.id], add: [spare.id, extra.id] }),
    "A review or pub can carry at most 16 tags. Remove one first.",
  );
  expect((await view(itemId)).tags).toEqual(before);
  expect((await batch(itemId, { remove: [winner.id], add: [spare.id] })).status).toBe(204);
  expect(new Set((await view(itemId)).tags.map(({ id }) => id))).toEqual(
    new Set([...initial, spare].map(({ id }) => id)),
  );
});
test("missing and foreign rows are hidden on tag and item routes", async () => {
  const own = await create("Alpha");
  const other = await create("Alpha", "foreign");
  expect(await list()).toEqual([{ ...own, createdBy: "reviewer", items: 0 }]);
  expect(await list("foreign")).toEqual([{ ...other, createdBy: "reviewer", items: 0 }]);
  for (const id of [other.id, randomUUID(), "invalid"]) {
    await error(await f.request(`/tags/${id}`, "PATCH", { name: "Beta" }), 404, "not_found");
    await error(await f.request(`/tags/${id}`, "DELETE"), 404, "not_found");
    for (const method of ["PUT", "DELETE"]) await error(await assign(f.reviewId, id, method), 404, "not_found");
  }
  for (const method of ["PUT", "DELETE"]) {
    await error(await assign(f.reviewId, other.id, method, "foreign"), 404, "unknown_review");
    await error(await assign(randomUUID(), own.id, method), 404, "unknown_review");
    await error(await assign("bad", own.id, method), 404, "not_found");
  }
  const change = { add: [own.id], remove: [] };
  await error(await batch(randomUUID(), change), 404, "unknown_review");
  await error(await batch("bad", change), 404, "not_found");
});
async function checkAssignmentRefusals(code: "review_in_bin" | "review_moved") {
  const own = await create("Alpha");
  const foreign = await create("Alpha", "foreign");
  const missing = randomUUID();
  for (const apply of [
    (id: string) => assign(f.reviewId, id),
    (id: string) => assign(f.reviewId, id, "DELETE"),
    (id: string) => batch(f.reviewId, { add: [id], remove: [] }),
    (id: string) => batch(f.reviewId, { add: [], remove: [id] }),
  ]) {
    for (const tagId of [foreign.id, missing]) await error(await apply(tagId), 404, "not_found");
    await error(await apply(own.id), 409, code);
  }
  return own;
}
test("assignment checks tag ownership before the item's bin state", async () => {
  expect((await post(f.reviewId, "bin")).status).toBe(204);
  const own = await checkAssignmentRefusals("review_in_bin");
  expect((await post(f.reviewId, "restore")).status).toBe(204);
  expect((await assign(f.reviewId, own.id)).status).toBe(204);
  expect((await view(f.reviewId)).tags).toEqual([assignedByReviewer(own)]);
});
test("assignment checks tag ownership before reporting a moved item", async () => {
  await f.db.query((q) =>
    q
      .update(t.reviews)
      .set({ movedToUrl: "https://example.com/r/synthetic" })
      .where(and(eq(t.reviews.ownerId, f.ownerId), eq(t.reviews.id, f.reviewId))),
  );
  await checkAssignmentRefusals("review_moved");
});
test("all tag routes require a reviewer cookie", async () => {
  const admin = await createToken(f.db, f.ownerId, "admin");
  const deviceId = randomUUID();
  await f.db.query((q) =>
    q.insert(t.devices).values({ id: deviceId, ownerId: f.ownerId, kind: "browser", name: "Synthetic" }),
  );
  const reviewer = await createToken(f.db, f.ownerId, "reviewer", {
    deviceId,
    now: f.deps.now(),
    expiresAt: f.deps.now() + SESSION_MS,
  });
  for (const [path, method] of [
    ["/tags", "GET"],
    ["/tags", "POST"],
    ["/tags/bad", "PATCH"],
    ["/tags/bad", "DELETE"],
    ["/items/bad/tags", "PATCH"],
    ["/items/bad/tags/bad", "PUT"],
    ["/items/bad/tags/bad", "DELETE"],
  ] as const) {
    await error(await f.request(path, method, undefined, "agent"), 403, "forbidden");
    for (const [token, status] of [
      [admin, 403],
      [reviewer, 401],
    ] as const) {
      expect(
        (
          await f.app.request(`http://127.0.0.1:3636/api/v1${path}`, {
            method,
            headers: { Host: "127.0.0.1:3636", Authorization: `Bearer ${token.secret}` },
          })
        ).status,
      ).toBe(status);
    }
  }
});
test("tag changes preserve activity, list order, snooze and a waiting take", async () => {
  const tag = await create("evening");
  const other = await publishReview(f);
  const snooze = { until: new Date(f.deps.now() + 86_400_000).toISOString() };
  expect((await post(other.reviewId, "snooze", snooze)).status).toBe(204);
  const abort = new AbortController();
  const registered = nextWaiting(f.deps.events, f.ownerId, f.reviewId);
  const waiting = f.take(15, abort.signal);
  try {
    await registered;
    const before = await inbox();
    f.advance(1000);
    for (const method of ["PUT", "DELETE"]) {
      for (const id of [f.reviewId, other.reviewId]) expect((await assign(id, tag.id, method)).status).toBe(204);
      expect((await inbox()).map(({ tags, ...row }) => row)).toEqual(before.map(({ tags, ...row }) => row));
      expect((await view(other.reviewId)).snoozedUntil).toBe(snooze.until);
      expect((await view(f.reviewId)).agentWaiting).toBe(true);
    }
    await f.thread();
    await f.send();
    expect((await waiting).kind).toBe("go");
  } finally {
    abort.abort();
    await waiting.catch(() => {});
  }
});
test("inbox, review and Done carry ordered tags across lifecycle changes and deletion clears assignments", async () => {
  const { reviewId } = await publishReview(f);
  const z = await create("z");
  const a = await create("Alpha");
  for (const tag of [z, a]) expect((await assign(reviewId, tag.id)).status).toBe(204);
  expect((await inbox()).find((row) => row.id === reviewId)?.tags).toEqual([a, z].map(assignedByReviewer));
  for (const [action, body] of [
    ["snooze", { untilRevision: true }],
    ["retire", {}],
    ["reopen", undefined],
    ["sends", { kind: "approve", revision: 1 }],
  ] as const) {
    expect((await post(reviewId, action, body)).status).toBe(action === "sends" ? 201 : 204);
    expect((await view(reviewId)).tags).toEqual([a, z].map(assignedByReviewer));
  }
  const done = DoneView.parse(await (await f.request("/done", "GET")).json());
  expect(done.items.find((row) => row.id === reviewId)?.tags).toEqual([a, z].map(assignedByReviewer));
  expect((await publishReview(f)).revision).toBe(2);
  expect((await view(reviewId)).tags).toEqual([a, z].map(assignedByReviewer));
  await post(reviewId, "bin");
  await post(reviewId, "restore");
  expect((await view(reviewId)).tags).toEqual([a, z].map(assignedByReviewer));
  await assign(f.reviewId, a.id);
  expect((await f.request(`/reviews/${reviewId}`, "DELETE")).status).toBe(204);
  await post(f.reviewId, "bin");
  const bin = BinView.parse(await (await f.request("/bin", "GET")).json());
  expect((await f.request("/bin", "DELETE", { version: bin.version })).status).toBe(204);
  expect(await list()).toEqual([
    { ...a, createdBy: "reviewer", items: 0 },
    { ...z, createdBy: "reviewer", items: 0 },
  ]);
});
test("tag writes notify the owner and only assignments name the item", async () => {
  const seen: ReviewEvent[] = [];
  const stop = f.deps.events?.subscribe(f.ownerId, null, (event) => seen.push(event));
  try {
    const tag = await create("Morning");
    await assign(f.reviewId, tag.id);
    await assign(f.reviewId, tag.id, "DELETE");
    await f.request(`/tags/${tag.id}`, "PATCH", { name: "Evening" });
    await f.request(`/tags/${tag.id}`, "DELETE");
    expect(seen).toEqual([
      { type: "tags" },
      { type: "tags", reviewId: f.reviewId },
      { type: "tags", reviewId: f.reviewId },
      { type: "tags" },
      { type: "tags" },
    ]);
  } finally {
    stop?.();
  }
});
