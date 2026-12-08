import type { ItemTag } from "@recense/contract";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Queries } from "../client.ts";
import { itemTags, tags } from "../schema.ts";

export async function listItemTags(ownerId: string, q: Queries, itemIds: string[]) {
  const result = new Map<string, ItemTag[]>();
  if (!itemIds.length) return result;
  const rows = await q
    .select({ itemId: itemTags.itemId, id: tags.id, name: tags.name, addedBy: itemTags.addedBy })
    .from(itemTags)
    .innerJoin(tags, and(eq(tags.ownerId, ownerId), eq(tags.id, itemTags.tagId)))
    .where(and(eq(itemTags.ownerId, ownerId), inArray(itemTags.itemId, itemIds)))
    .orderBy(asc(itemTags.itemId), asc(tags.nameKey), asc(tags.id), desc(itemTags.addedBy));
  for (const { itemId, id, name, addedBy } of rows) {
    const list = result.get(itemId) ?? [];
    const previous = list.at(-1);
    if (previous?.id === id) previous.addedBy.push(addedBy);
    else list.push({ id, name, addedBy: [addedBy] });
    result.set(itemId, list);
  }
  return result;
}
