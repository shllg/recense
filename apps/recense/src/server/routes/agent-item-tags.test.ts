import { randomUUID } from "node:crypto";
import {
  AgentItemTags,
  AgentReviewList,
  Capabilities,
  LIMITS,
  PublishResponse,
  type ReviewEvent,
  ReviewView,
  TagList,
} from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { instances, reviews, tags } from "../../db/schema.ts";
import { error, mailboxFixture, nextWaiting } from "../mailbox/test-support.ts";

let f: Awaited<ReturnType<typeof mailboxFixture>>;
beforeEach(async () => {
  f = await mailboxFixture();
});
afterEach(async () => {
  await f.blobCleanup();
  await f.cleanup();
});
const publish = (patch: object) =>
  f.request(
    "/publish",
    "POST",
    {
      reviewKey: "a".repeat(64),
      title: "Synthetic report",
      branch: null,
      repo: null,
      base: null,
      head: null,
      files: [],
      topics: [],
      writeup: { overview: "Synthetic", tldr: "", decisions: null, topics: {} },
      ...patch,
    },
    "agent",
  );
const agentTags = (id: string, change?: object) =>
  f.request(`/agent/reviews/${id}/tags`, change ? "PATCH" : "GET", change, "agent");
const list = async () => TagList.parse(await (await f.request("/tags", "GET")).json()).tags;
const view = async (id: string) => ReviewView.parse(await (await f.request(`/reviews/${id}`, "GET")).json());
const agentList = async (tag: string, who: "agent" | "stranger" | "otherAgent" = "agent") =>
  AgentReviewList.parse(await (await f.request(`/agent/reviews?diff=0&tag=${tag}`, "GET", undefined, who)).json())
    .items;

test("publish creates one machine contribution and preserves all assignments on a revision without tags", async () => {
  const { reviewId: id } = f;
  const capabilities = Capabilities.parse(await (await f.request("/capabilities", "GET", undefined, "agent")).json());
  expect(capabilities.features).toContain("agent-tags");
  await error(await publish({ tags: [{ name: "Evening", addedBy: "reviewer" }] }), 400, "invalid_request");
  expect(await list()).toEqual([]);
  const provenance = { addedBy: "reviewer", createdBy: "reviewer", createdInstanceId: randomUUID() };
  const published = await publish({ tags: ["Evening"], ...provenance });
  expect(published.status).toBe(200);
  expect(PublishResponse.parse(await published.json()).revision).toBe(2);
  expect(await (await agentTags(id)).json()).toEqual({ tags: [{ name: "Evening", addedBy: ["agent"] }] });
  const [tag] = await list();
  if (!tag) throw new Error("Missing created tag");
  expect(tag).toMatchObject({ name: "Evening", createdBy: "agent", items: 1 });
  const row = await f.db.read((q) =>
    q
      .select({ machine: tags.createdInstanceId })
      .from(tags)
      .where(and(eq(tags.ownerId, f.ownerId), eq(tags.id, tag.id)))
      .get(),
  );
  expect(row?.machine).toBe(f.instanceId);
  expect((await f.request(`/items/${id}/tags/${tag.id}`, "PUT")).status).toBe(204);
  expect((await publish(provenance)).status).toBe(200);
  expect(await (await agentTags(id)).json()).toEqual({ tags: [{ name: "Evening", addedBy: ["reviewer", "agent"] }] });
  expect(await (await agentTags(id, { remove: ["missing", "evening"] })).json()).toEqual({
    tags: [{ name: "Evening", addedBy: ["reviewer"] }],
  });
  expect((await agentList("EVENING")).map((item) => item.id)).toEqual([id]);
  expect((await agentTags(id, { add: ["evening"] })).status).toBe(200);
  expect((await f.request(`/items/${id}/tags/${tag.id}`, "DELETE")).status).toBe(204);
  expect(await (await agentTags(id)).json()).toEqual({ tags: [] });
});

test("publish emits a tags event only for revisions carrying tags", async () => {
  const { ownerId, reviewId } = f;
  const events: ReviewEvent[] = [];
  const stop = f.deps.events?.subscribe(ownerId, null, (event) => events.push(event));
  try {
    expect((await publish({ tags: ["Evening"] })).status).toBe(200);
    expect((await publish({})).status).toBe(200);
    expect(events).toEqual([
      { type: "publish", reviewId, revision: 2 },
      { type: "tags", reviewId },
      { type: "publish", reviewId, revision: 3 },
    ]);
  } finally {
    stop?.();
  }
});

test("tag changes emit just the tags event and preserve snooze, revision history, activity and a waiting take", async () => {
  const second = PublishResponse.parse(await (await publish({ reviewKey: "b".repeat(64) })).json()).reviewId;
  expect((await f.request(`/reviews/${second}/snooze`, "POST", { untilRevision: true })).status).toBe(204);
  const abort = new AbortController();
  const registered = nextWaiting(f.deps.events, f.ownerId, f.reviewId);
  const waiting = f.take(15, abort.signal);
  try {
    await registered;
    const events: ReviewEvent[] = [];
    const stop = f.deps.events?.subscribe(f.ownerId, null, (e) => events.push(e));
    try {
      for (const id of [second, f.reviewId]) {
        const before = await view(id);
        f.advance(1000);
        const result = await agentTags(id, { add: ["later"] });
        expect(AgentItemTags.parse(await result.json())).toEqual({ tags: [{ name: "later", addedBy: ["agent"] }] });
        const after = await view(id);
        expect(after).toMatchObject({
          updatedAt: before.updatedAt,
          revisions: before.revisions,
          snoozed: id === second,
          agentWaiting: id === f.reviewId,
        });
      }
      expect(events).toEqual([second, f.reviewId].map((reviewId) => ({ type: "tags", reviewId })));
    } finally {
      stop?.();
    }
    await f.thread();
    await f.send();
    expect((await waiting).kind).toBe("go");
    expect((await publish({ reviewId: second, tags: ["evening"] })).status).toBe(200);
    expect((await view(second)).snoozed).toBe(false);
  } finally {
    abort.abort();
    await waiting.catch(() => {});
  }
});

test.each(["agent contributions", "distinct tags"])(
  "a publish over the limit for %s rolls back the revision and new names",
  async (limit) => {
    if (limit === "agent contributions") {
      const add = Array.from({ length: LIMITS.agentItemTags }, (_, i) => `Agent ${i}`);
      expect((await agentTags(f.reviewId, { add })).status).toBe(200);
    } else {
      const ids = await f.db.query((q) =>
        q
          .insert(tags)
          .values(
            Array.from({ length: LIMITS.itemTags }, (_, i) => ({
              ownerId: f.ownerId,
              name: String(i),
              nameKey: String(i),
              createdBy: "reviewer" as const,
            })),
          )
          .returning({ id: tags.id }),
      );
      expect(
        (await f.request(`/items/${f.reviewId}/tags`, "PATCH", { add: ids.map((row) => row.id), remove: [] })).status,
      ).toBe(204);
    }
    const names = await list();
    const before = await view(f.reviewId);
    await error(await publish({ tags: ["extra"] }), 409, "invalid_state");
    expect(await list()).toEqual(names);
    expect(await view(f.reviewId)).toEqual(before);
  },
);

test.each(["owner", "machine"])("concurrent changes respect the last agent-created name for the %s", async (limit) => {
  const limitCount = limit === "owner" ? LIMITS.agentTags : LIMITS.agentMachineTags;
  const others = [randomUUID(), randomUUID(), randomUUID()];
  await f.db.query((q) => q.insert(instances).values(others.map((id) => ({ id, name: "Another machine" }))));
  await f.db.query((q) =>
    q.insert(tags).values(
      Array.from({ length: limitCount - 1 }, (_, i) => ({
        ownerId: f.ownerId,
        name: String(i),
        nameKey: String(i),
        createdBy: "agent" as const,
        createdInstanceId: limit === "machine" ? f.instanceId : others[i % others.length],
      })),
    ),
  );
  const results = await Promise.all(["first", "second"].map((name) => agentTags(f.reviewId, { add: [name] })));
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  const refused = results.find((r) => r.status === 409);
  expect(await refused?.json()).toMatchObject({
    error: { code: "invalid_state", message: expect.stringContaining(String(limitCount)) },
  });
  expect(await list()).toHaveLength(limitCount);
  expect((await agentTags(f.reviewId, { add: ["0"] })).status).toBe(200);
});

test("tag reads, changes and filtered lists hide other machines, other owners and binned items", async () => {
  expect((await agentTags(f.reviewId, { add: ["evening"] })).status).toBe(200);
  for (const who of ["stranger", "otherAgent", "agent"] as const) {
    if (who === "agent") expect((await f.request(`/reviews/${f.reviewId}/bin`)).status).toBe(204);
    const path = `/agent/reviews/${f.reviewId}/tags`;
    await error(await f.request(path, "GET", undefined, who), 404, "unknown_review");
    await error(await f.request(path, "PATCH", { add: ["later"] }, who), 404, "unknown_review");
    expect(await agentList("evening", who)).toEqual([]);
  }
  for (const id of ["bad", randomUUID()]) {
    await error(await agentTags(id), 404, "unknown_review");
    await error(await agentTags(id, { add: ["later"] }), 404, "unknown_review");
  }
  expect((await list()).map((t) => t.name)).toEqual(["evening"]);
});

test("a moved local copy keeps its readable tags and refuses changes", async () => {
  const { reviewId, ownerId } = f;
  expect((await agentTags(reviewId, { add: ["Evening"] })).status).toBe(200);
  await f.db.query((q) =>
    q
      .update(reviews)
      .set({ movedToUrl: `https://hub.example/r/${reviewId}` })
      .where(and(eq(reviews.ownerId, ownerId), eq(reviews.id, reviewId))),
  );
  await error(await agentTags(reviewId, { add: ["Later"], remove: ["Evening"] }), 409, "review_moved");
  const read = await agentTags(reviewId);
  expect(read.status).toBe(200);
  expect(await read.json()).toEqual({ tags: [{ name: "Evening", addedBy: ["agent"] }] });
  expect((await list()).map((tag) => tag.name)).toEqual(["Evening"]);
});

test("a tag filter applies before the page limit and validates the query and bounded change body", async () => {
  expect((await agentTags(f.reviewId, { add: ["evening"] })).status).toBe(200);
  await f.db.query((q) =>
    q.insert(reviews).values(
      Array.from({ length: LIMITS.agentReviews }, (_, i) => ({
        ownerId: f.ownerId,
        originInstanceId: f.instanceId,
        reviewKey: randomUUID().replaceAll("-", "").repeat(2),
        title: "Newer",
        updatedAt: f.deps.now() + i + 1000,
      })),
    ),
  );
  expect(await agentList("Evening")).toMatchObject([
    { id: f.reviewId, tags: [{ name: "evening", addedBy: ["agent"] }] },
  ]);
  expect(await agentList("unknown")).toEqual([]);
  for (const query of ["tag=evening&tag=evening", "tag=%2F"])
    await error(await f.request(`/agent/reviews?${query}`, "GET", undefined, "agent"), 400, "invalid_request");
  await error(await agentTags(f.reviewId, { add: ["x".repeat(16384)] }), 413, "too_large");
});

test("a bearer cannot reach reviewer tag counts, groups, pins or item queries", async () => {
  for (const [path, method] of [
    ["/tags", "GET"],
    ["/reviews", "GET"],
    ["/items/query", "POST"],
    ["/groups", "POST"],
    [`/reviews/${f.reviewId}/group`, "PUT"],
    [`/reviews/${f.reviewId}/pin`, "PUT"],
  ] as const)
    await error(await f.request(path, method, undefined, "agent"), 403, "forbidden");
});
