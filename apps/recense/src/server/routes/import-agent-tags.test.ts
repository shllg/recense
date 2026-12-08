import { LIMITS, type ReviewEvent } from "@recense/contract";
import { and, eq } from "drizzle-orm";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { itemTags, reviews, tags } from "../../db/schema.ts";
import { error } from "../mailbox/test-support.ts";
import { bundle, importFixture, snapshot } from "./import-test-support.ts";

let f: Awaited<ReturnType<typeof importFixture>>;
beforeEach(async () => {
  f = await importFixture();
  onTestFinished(() => f.cleanup());
});

test.each([true, false])("only a first tagged import emits a tags event (tagged=%s)", async (tagged) => {
  const input = await bundle(f);
  const taggedInput = { ...input, agentTags: ["Evening"] };
  const events: ReviewEvent[] = [];
  const stop = f.deps.events?.subscribe(f.ownerId, null, (event) => events.push(event));
  try {
    expect((await f.importRequest("/import", tagged ? taggedInput : input)).status).toBe(201);
    expect(events.splice(0)).toEqual(tagged ? [{ type: "tags", reviewId: input.review.id }] : []);
    expect((await f.importRequest("/import", taggedInput)).status).toBe(200);
    expect(events).toEqual([]);
  } finally {
    stop?.();
  }
});

test("import refuses tag provenance in place of names", async () => {
  const input = await bundle(f);
  const before = await snapshot(f);
  for (const agentTags of [[{ name: "Evening", addedBy: "reviewer" }], { names: ["Evening"], createdBy: "reviewer" }])
    await error(await f.importRequest("/import", { ...input, agentTags }), 400, "invalid_request");
  expect(await snapshot(f)).toEqual(before);
  expect(await f.db.read((q) => q.select().from(tags).where(eq(tags.ownerId, f.ownerId)))).toEqual([]);
});

test("a machine name limit rolls back the imported item, new names and assignments together", async () => {
  const input = await bundle(f);
  await f.db.query((q) =>
    q.insert(tags).values(
      Array.from({ length: LIMITS.agentMachineTags - 1 }, (_, i) => ({
        ownerId: f.ownerId,
        name: String(i),
        nameKey: String(i),
        createdBy: "agent" as const,
        createdInstanceId: f.origin,
      })),
    ),
  );
  const names = () => f.db.read((q) => q.select().from(tags).where(eq(tags.ownerId, f.ownerId)).orderBy(tags.id));
  const before = await snapshot(f);
  const priorNames = await names();
  const response = await f.importRequest("/import", { ...input, agentTags: ["Evening", "Weekend"] });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    error: { code: "invalid_state", message: `A machine can create at most ${LIMITS.agentMachineTags} tag names.` },
  });
  expect(await snapshot(f)).toEqual(before);
  expect(await names()).toEqual(priorNames);
  expect(await f.db.read((q) => q.select().from(itemTags).where(eq(itemTags.ownerId, f.ownerId)))).toEqual([]);
});

test("a held review re-imported at the machine name limit is skipped", async () => {
  const input = await bundle(f);
  expect((await f.importRequest("/import", input)).status).toBe(201);
  await f.db.query((q) =>
    q.insert(tags).values(
      Array.from({ length: LIMITS.agentMachineTags }, (_, i) => ({
        ownerId: f.ownerId,
        name: String(i),
        nameKey: String(i),
        createdBy: "agent" as const,
        createdInstanceId: f.origin,
      })),
    ),
  );
  const names = () => f.db.read((q) => q.select().from(tags).where(eq(tags.ownerId, f.ownerId)).orderBy(tags.id));
  const assignments = () => f.db.read((q) => q.select().from(itemTags).where(eq(itemTags.ownerId, f.ownerId)));
  const before = await snapshot(f);
  const priorNames = await names();
  const priorAssignments = await assignments();

  const response = await f.importRequest("/import", { ...input, agentTags: ["Evening", "Weekend"] });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ skipped: true });
  expect(await snapshot(f)).toEqual(before);
  expect(await names()).toEqual(priorNames);
  expect(await assignments()).toEqual(priorAssignments);
});

test("a binned import keeps its activity time and agent tags, and deletion prevents their return", async () => {
  const input = await bundle(f);
  const review = { ...input.review, binnedAt: new Date(f.deps.now() - 500).toISOString() };
  const imported = { ...input, review, agentTags: ["Evening"] };
  expect((await f.importRequest("/import", imported)).status).toBe(201);
  const row = await f.db.read((q) =>
    q
      .select()
      .from(reviews)
      .where(and(eq(reviews.ownerId, f.ownerId), eq(reviews.id, review.id)))
      .get(),
  );
  expect(row).toMatchObject({ binnedAt: Date.parse(review.binnedAt), updatedAt: Date.parse(review.updatedAt) });
  const assignments = () => f.db.read((q) => q.select().from(itemTags).where(eq(itemTags.ownerId, f.ownerId)));
  expect(await assignments()).toMatchObject([{ itemId: review.id, addedBy: "agent" }]);
  expect((await f.request(`/reviews/${review.id}`, "DELETE")).status).toBe(204);
  const retry = await f.importRequest("/import", { ...imported, agentTags: ["Evening", "Weekend"] });
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual({ skipped: true, deleted: true });
  expect(await assignments()).toEqual([]);
  expect(await f.db.read((q) => q.select({ name: tags.name }).from(tags).where(eq(tags.ownerId, f.ownerId)))).toEqual([
    { name: "Evening" },
  ]);
});
