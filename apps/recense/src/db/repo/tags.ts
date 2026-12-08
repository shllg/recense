import { type ItemTagsChange, LIMITS, tagNameKey } from "@recense/contract";
import { and, asc, countDistinct, eq, inArray } from "drizzle-orm";
import { ApiError } from "../../server/http/errors.ts";
import type { Db, Queries } from "../client.ts";
import { itemTags, tags } from "../schema.ts";
import { requireItem } from "./items.ts";
import { findOrCreateTag, tagFields, tagWithKey } from "./tag-names.ts";

async function requireTag(ownerId: string, q: Queries, id: string) {
  const tag = await q
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.ownerId, ownerId), eq(tags.id, id)))
    .get();
  if (!tag) throw new ApiError("not_found");
}
export function listTags(ownerId: string, q: Queries) {
  return q
    .select({ ...tagFields, createdBy: tags.createdBy, items: countDistinct(itemTags.itemId) })
    .from(tags)
    .leftJoin(itemTags, and(eq(itemTags.ownerId, ownerId), eq(itemTags.tagId, tags.id)))
    .where(eq(tags.ownerId, ownerId))
    .groupBy(tags.id)
    .orderBy(asc(tags.nameKey), asc(tags.id))
    .all();
}
export function createTag(ownerId: string, db: Db, name: string, now: number) {
  return db.transaction((q) => findOrCreateTag(ownerId, q, name, null, now));
}
export function renameTag(ownerId: string, db: Db, id: string, name: string, now: number) {
  return db.transaction(async (q) => {
    await requireTag(ownerId, q, id);
    const nameKey = tagNameKey(name);
    const match = await tagWithKey(ownerId, q, nameKey);
    if (match && match.id !== id) throw new ApiError("invalid_state", "tag_exists");
    await q
      .update(tags)
      .set({ name, nameKey, updatedAt: now })
      .where(and(eq(tags.ownerId, ownerId), eq(tags.id, id)));
    return { id, name };
  });
}
export function deleteTag(ownerId: string, db: Db, id: string) {
  return db.transaction(async (q) => {
    await requireTag(ownerId, q, id);
    await q.delete(itemTags).where(and(eq(itemTags.ownerId, ownerId), eq(itemTags.tagId, id)));
    await q.delete(tags).where(and(eq(tags.ownerId, ownerId), eq(tags.id, id)));
  });
}
export function changeItemTags(ownerId: string, db: Db, itemId: string, { add, remove }: ItemTagsChange, now: number) {
  return db.transaction(async (q) => {
    for (const tagId of [...add, ...remove]) await requireTag(ownerId, q, tagId);
    await requireItem(ownerId, q, itemId);
    const item = and(eq(itemTags.ownerId, ownerId), eq(itemTags.itemId, itemId));
    const current = await q.selectDistinct({ id: itemTags.tagId }).from(itemTags).where(item);
    const final = new Set(current.map(({ id }) => id));
    for (const id of remove) final.delete(id);
    for (const id of add) final.add(id);
    if (final.size > LIMITS.itemTags) throw new ApiError("invalid_state", "item_tag_limit");
    if (remove.length) await q.delete(itemTags).where(and(item, inArray(itemTags.tagId, remove)));
    if (add.length) {
      await q
        .insert(itemTags)
        .values(add.map((tagId) => ({ ownerId, itemId, tagId, addedBy: "reviewer" as const, createdAt: now })))
        .onConflictDoNothing();
    }
  });
}
export function addItemTag(ownerId: string, db: Db, itemId: string, tagId: string, now: number) {
  return changeItemTags(ownerId, db, itemId, { add: [tagId], remove: [] }, now);
}
export function removeItemTag(ownerId: string, db: Db, itemId: string, tagId: string) {
  return db.transaction(async (q) => {
    await requireTag(ownerId, q, tagId);
    await requireItem(ownerId, q, itemId);
    await q
      .delete(itemTags)
      .where(and(eq(itemTags.ownerId, ownerId), eq(itemTags.itemId, itemId), eq(itemTags.tagId, tagId)));
  });
}
