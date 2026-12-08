import { AgentItemTags, type AgentItemTagsChange, LIMITS, tagNameKey } from "@recense/contract";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { ApiError } from "../../server/http/errors.ts";
import type { Queries } from "../client.ts";
import { itemTags, reviews, tags } from "../schema.ts";
import { listItemTags } from "./item-tags.ts";
import { findOrCreateTag } from "./tag-names.ts";

/** Caller holds a write transaction for changes or a read snapshot for a lookup. */
export async function changeAgentItemTags(
  ownerId: string,
  q: Queries,
  instanceId: string | null,
  itemId: string,
  change: AgentItemTagsChange | null,
  now: number,
): Promise<AgentItemTags> {
  if (instanceId === null) throw new ApiError("unknown_review");
  const item = await q
    .select({ movedToUrl: reviews.movedToUrl })
    .from(reviews)
    .where(
      and(
        eq(reviews.ownerId, ownerId),
        eq(reviews.id, itemId),
        eq(reviews.originInstanceId, instanceId),
        isNull(reviews.binnedAt),
      ),
    )
    .get();
  if (!item) throw new ApiError("unknown_review");
  if (change && item.movedToUrl) throw new ApiError("review_moved");
  return writeAgentItemTags(ownerId, q, instanceId, itemId, change, now);
}

/** The caller has scoped the item to this owner and machine in the same transaction. */
export async function writeAgentItemTags(
  ownerId: string,
  q: Queries,
  instanceId: string,
  itemId: string,
  change: AgentItemTagsChange | null,
  now: number,
): Promise<AgentItemTags> {
  if (change?.remove.length) {
    const removed = q
      .select({ id: tags.id })
      .from(tags)
      .where(and(eq(tags.ownerId, ownerId), inArray(tags.nameKey, change.remove.map(tagNameKey))));
    await q
      .delete(itemTags)
      .where(
        and(
          eq(itemTags.ownerId, ownerId),
          eq(itemTags.itemId, itemId),
          eq(itemTags.addedBy, "agent"),
          inArray(itemTags.tagId, removed),
        ),
      );
  }
  for (const name of change?.add ?? []) {
    const { tag } = await findOrCreateTag(ownerId, q, name, instanceId, now);
    await q
      .insert(itemTags)
      .values({ ownerId, itemId, tagId: tag.id, addedBy: "agent", createdAt: now })
      .onConflictDoNothing();
  }
  const assigned = (await listItemTags(ownerId, q, [itemId])).get(itemId) ?? [];
  if (change && assigned.length > LIMITS.itemTags) throw new ApiError("invalid_state", "item_tag_limit");
  if (change && assigned.filter((tag) => tag.addedBy.includes("agent")).length > LIMITS.agentItemTags)
    throw new ApiError("invalid_state", "agent_item_tag_limit");
  return AgentItemTags.parse({ tags: assigned });
}
