import type { ItemTag } from "@recense/contract";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Queries } from "../client.ts";
import { itemTags, tags } from "../schema.ts";

export { requireReview as requireItem } from "./thread-access.ts";

export async function listItemTags(ownerId: string, q: Queries, itemIds: string[]) {
  const result = new Map<string, ItemTag[]>();
  if (!itemIds.length) return result;
  const rows = await q
    .selectDistinct({ itemId: itemTags.itemId, id: tags.id, name: tags.name })
    .from(itemTags)
    .innerJoin(tags, and(eq(tags.ownerId, ownerId), eq(tags.id, itemTags.tagId)))
    .where(and(eq(itemTags.ownerId, ownerId), inArray(itemTags.itemId, itemIds)))
    .orderBy(asc(tags.nameKey), asc(tags.id));
  for (const { itemId, id, name } of rows) {
    const list = result.get(itemId);
    if (list) list.push({ id, name });
    else result.set(itemId, [{ id, name }]);
  }
  return result;
}
