import { LIMITS, tagNameKey } from "@recense/contract";
import { and, count, eq, sql } from "drizzle-orm";
import { ApiError } from "../../server/http/errors.ts";
import type { Queries } from "../client.ts";
import { tags } from "../schema.ts";

export const tagFields = { id: tags.id, name: tags.name };
export function tagWithKey(ownerId: string, q: Queries, key: string) {
  return q
    .select(tagFields)
    .from(tags)
    .where(and(eq(tags.ownerId, ownerId), eq(tags.nameKey, key)))
    .get();
}

export async function findOrCreateTag(
  ownerId: string,
  q: Queries,
  name: string,
  instanceId: string | null,
  now: number,
) {
  const nameKey = tagNameKey(name);
  const existing = await tagWithKey(ownerId, q, nameKey);
  if (existing) return { tag: existing, created: false };
  const total = await q.select({ n: count() }).from(tags).where(eq(tags.ownerId, ownerId)).get();
  if ((total?.n ?? 0) >= LIMITS.tags) throw new ApiError("invalid_state", "tag_limit");
  if (instanceId !== null) {
    const ownedAgentTags = and(eq(tags.ownerId, ownerId), eq(tags.createdBy, "agent"));
    const counts = await q
      .select({
        owner: count(),
        machine: count(sql`case when ${tags.createdInstanceId} = ${instanceId} then 1 end`),
      })
      .from(tags)
      .where(ownedAgentTags)
      .get();
    if ((counts?.owner ?? 0) >= LIMITS.agentTags) throw new ApiError("invalid_state", "agent_tag_limit");
    if ((counts?.machine ?? 0) >= LIMITS.agentMachineTags) throw new ApiError("invalid_state", "machine_tag_limit");
  }
  const tag = await q
    .insert(tags)
    .values({
      ownerId,
      name,
      nameKey,
      createdBy: instanceId === null ? "reviewer" : "agent",
      createdInstanceId: instanceId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: [tags.ownerId, tags.nameKey] })
    .returning(tagFields)
    .get();
  if (tag) return { tag, created: true };
  const match = await tagWithKey(ownerId, q, nameKey);
  if (!match) throw new ApiError("internal");
  return { tag: match, created: false };
}
