import {
  BUILT_IN_VIEWS,
  type CreateItemViewRequest,
  ItemQueryDefinition,
  type ItemView,
  type ItemViewPreferences,
  LIMITS,
  tagNameKey,
  type UpdateItemViewRequest,
} from "@recense/contract";
import { and, asc, count, eq, sql } from "drizzle-orm";
import { ApiError } from "../../server/http/errors.ts";
import type { Db, Queries } from "../client.ts";
import { itemViewPreferences, itemViews } from "../schema.ts";

function savedView(row: typeof itemViews.$inferSelect, hidden: boolean): ItemView {
  return {
    key: row.id,
    name: row.name,
    builtIn: false,
    hidden,
    revision: row.revision,
    definition:
      row.definitionVersion === 1
        ? ItemQueryDefinition.parse(JSON.parse(row.definition))
        : { version: row.definitionVersion },
  };
}

export async function listItemViews(ownerId: string, q: Queries): Promise<ItemView[]> {
  const saved = await q
    .select()
    .from(itemViews)
    .where(eq(itemViews.ownerId, ownerId))
    .orderBy(asc(itemViews.createdAt), asc(itemViews.id));
  const preferences = await q.select().from(itemViewPreferences).where(eq(itemViewPreferences.ownerId, ownerId));
  const byKey = new Map(preferences.map((p) => [p.viewKey, p]));
  const hidden = (key: string) => byKey.get(key)?.hidden ?? false;
  const position = (key: string) => byKey.get(key)?.position ?? Number.MAX_SAFE_INTEGER;
  // The stable sort preserves the default order among keys without a position.
  return [
    ...BUILT_IN_VIEWS.map((view) => ({ ...view, hidden: hidden(view.key) })),
    ...saved.map((row) => savedView(row, hidden(row.id))),
  ].sort((a, b) => position(a.key) - position(b.key));
}

async function availableNameKey(ownerId: string, q: Queries, name: string, id?: string) {
  const key = tagNameKey(name);
  if (BUILT_IN_VIEWS.some((view) => tagNameKey(view.name) === key)) throw new ApiError("invalid_state", "view_exists");
  const existing = await q
    .select({ id: itemViews.id })
    .from(itemViews)
    .where(and(eq(itemViews.ownerId, ownerId), eq(itemViews.nameKey, key)))
    .get();
  if (existing && existing.id !== id) throw new ApiError("invalid_state", "view_exists");
  return key;
}

export function createItemView(ownerId: string, db: Db, { name, definition }: CreateItemViewRequest, now = Date.now()) {
  return db.transaction(async (q) => {
    const total = await q.select({ n: count() }).from(itemViews).where(eq(itemViews.ownerId, ownerId)).get();
    if ((total?.n ?? 0) >= LIMITS.savedViews) throw new ApiError("invalid_state", "view_limit");
    const nameKey = await availableNameKey(ownerId, q, name);
    const row = await q
      .insert(itemViews)
      .values({
        ownerId,
        name,
        nameKey,
        definitionVersion: definition.version,
        definition: JSON.stringify(definition),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return savedView(row, false);
  });
}

export function updateItemView(ownerId: string, db: Db, id: string, request: UpdateItemViewRequest, now = Date.now()) {
  return db.transaction(async (q) => {
    const ownedView = and(eq(itemViews.ownerId, ownerId), eq(itemViews.id, id));
    const existing = await q
      .select({ revision: itemViews.revision, hidden: itemViewPreferences.hidden })
      .from(itemViews)
      .leftJoin(
        itemViewPreferences,
        and(eq(itemViewPreferences.ownerId, ownerId), eq(itemViewPreferences.viewKey, itemViews.id)),
      )
      .where(ownedView)
      .get();
    if (!existing) throw new ApiError("not_found");
    const { name, definition, revision } = request;
    // A conflicting draft gets the stale revision response even if its proposed name is now taken.
    const current = revision === undefined || revision === existing.revision;
    const nameKey = name !== undefined && current ? await availableNameKey(ownerId, q, name, id) : undefined;
    const updated = await q
      .update(itemViews)
      .set({
        name,
        nameKey,
        definition: JSON.stringify(definition),
        definitionVersion: definition?.version,
        revision: sql`${itemViews.revision} + 1`,
        updatedAt: now,
      })
      .where(and(ownedView, revision === undefined ? undefined : eq(itemViews.revision, revision)))
      .returning()
      .get();
    if (!updated) throw new ApiError("stale_revision", "view_changed");
    return savedView(updated, existing.hidden ?? false);
  });
}

export function deleteItemView(ownerId: string, db: Db, id: string) {
  return db.transaction(async (q) => {
    const deleted = await q
      .delete(itemViews)
      .where(and(eq(itemViews.ownerId, ownerId), eq(itemViews.id, id)))
      .returning({ id: itemViews.id })
      .get();
    if (!deleted) throw new ApiError("not_found");
    await q
      .delete(itemViewPreferences)
      .where(and(eq(itemViewPreferences.ownerId, ownerId), eq(itemViewPreferences.viewKey, id)));
  });
}

export function setItemViewPreferences(ownerId: string, db: Db, { order, hidden }: ItemViewPreferences) {
  return db.transaction(async (q) => {
    const saved = await q.select({ key: itemViews.id }).from(itemViews).where(eq(itemViews.ownerId, ownerId));
    const known = new Set([...BUILT_IN_VIEWS, ...saved].map(({ key }) => key));
    const keys = new Set([...order, ...hidden]);
    for (const key of keys) if (!known.has(key)) throw new ApiError("not_found");

    await q.delete(itemViewPreferences).where(eq(itemViewPreferences.ownerId, ownerId));
    if (keys.size) {
      const positions = new Map(order.map((key, index) => [key, index]));
      const hiddenKeys = new Set(hidden);
      await q.insert(itemViewPreferences).values(
        Array.from(keys, (viewKey) => ({
          ownerId,
          viewKey,
          position: positions.get(viewKey) ?? null,
          hidden: hiddenKeys.has(viewKey),
        })),
      );
    }
    return listItemViews(ownerId, q);
  });
}
