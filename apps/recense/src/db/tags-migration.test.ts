import { sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { itemTags, reviews, tags } from "./schema.ts";
import { testDb } from "./test-support.ts";

test("the tag migration enforces owner keys, contributor roles and one assignment per contributor", async () => {
  const { db, ownerId, otherOwnerId, instanceId, cleanup } = await testDb();
  const itemId = crypto.randomUUID();
  const tagId = crypto.randomUUID();
  const foreign = crypto.randomUUID();
  const tag = { ownerId, name: "Later", nameKey: "later", createdBy: "reviewer" as const };
  const membership = { ownerId, itemId, tagId, addedBy: "reviewer" as const };
  try {
    await db.query(async (q) => {
      await q
        .insert(reviews)
        .values({ id: itemId, ownerId, originInstanceId: instanceId, reviewKey: "a".repeat(64), title: "Synthetic" });
      await q.insert(tags).values([
        { ...tag, id: tagId },
        { ...tag, id: foreign, ownerId: otherOwnerId },
      ]);
      await q.insert(itemTags).values([membership, { ...membership, addedBy: "agent" }]);
    });
    await expect(db.query((q) => q.insert(tags).values({ ...tag, name: "later" }))).rejects.toThrow();
    await expect(db.query((q) => q.insert(itemTags).values(membership))).rejects.toThrow();
    await expect(db.query((q) => q.insert(itemTags).values({ ...membership, tagId: foreign }))).rejects.toThrow();
    await expect(
      db.query((q) => q.insert(itemTags).values({ ...membership, ownerId: otherOwnerId, tagId: foreign })),
    ).rejects.toThrow();
    await expect(
      db.query((q) => q.run(sql`update tags set created_by='other' where owner_id=${ownerId}`)),
    ).rejects.toThrow();
    await expect(
      db.query((q) => q.run(sql`update item_tags set added_by='other' where owner_id=${ownerId} and added_by='agent'`)),
    ).rejects.toThrow();
    await expect(
      db.query((q) => q.insert(tags).values({ ...tag, nameKey: "another", createdInstanceId: crypto.randomUUID() })),
    ).rejects.toThrow();
  } finally {
    await cleanup();
  }
});
