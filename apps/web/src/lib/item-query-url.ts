import { DoneQuery, ItemQueryDefinition, type ItemTag, LIMITS } from "@recense/contract";
import type { HistoryState } from "@tanstack/react-router";

export const allItems: ItemQueryDefinition = { version: 1, sort: "updated", limit: null };

export type ItemsSearch = { items?: string; search?: string };
export function validateItemsSearch(input: Record<string, unknown>): ItemsSearch {
  return {
    // Preserve the distinction between an absent view and a specified, unknown view.
    items: input.items === undefined || typeof input.items === "string" ? input.items : "unknown",
    search: DoneQuery.shape.q.safeParse(input.search).data,
  };
}

export function encodeItemFilters(definition: ItemQueryDefinition) {
  const valid = ItemQueryDefinition.parse(definition);
  if (!valid.where && valid.sort === "updated" && valid.limit === null) return "";
  const bytes = new TextEncoder().encode(JSON.stringify(valid));
  return `filters=${btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")}`;
}

export function decodeItemFilters(hash: string): ItemQueryDefinition | null {
  if (!hash) return allItems;
  const prefix = "filters=";
  if (!hash.startsWith(prefix) || hash.length > prefix.length + Math.ceil((LIMITS.itemQueryBytes * 4) / 3)) return null;
  const encoded = hash.slice(prefix.length);
  if (!/^[a-zA-Z0-9_-]+$/.test(encoded)) return null;
  try {
    const bytes = Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
      char.charCodeAt(0),
    );
    const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return ItemQueryDefinition.safeParse(JSON.parse(json)).data ?? null;
  } catch {
    return null;
  }
}

function itemsTagDestination(tagId: string) {
  return {
    to: "/items" as const,
    hash: encodeItemFilters({ ...allItems, where: { field: "tag", op: "is", values: [tagId] } }),
  };
}

export function itemsTagUrl(tagId: string) {
  const { to, hash } = itemsTagDestination(tagId);
  return `${to}#${hash}`;
}

export function itemsTagLinkProps(tag: ItemTag) {
  return {
    ...itemsTagDestination(tag.id),
    "aria-label": `Show items tagged ${tag.name}`,
    activeOptions: { includeHash: true, exact: true },
    // A tag on its own filtered list still pushes an entry when the URL is identical.
    state: (previous: HistoryState) => ({ tagVisit: (previous.tagVisit ?? 0) + 1 }),
  };
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    itemsOrigin?: string;
    tagVisit?: number;
  }
}

/** Internal review navigation carries only the return address into the new entry. */
export function keepItemsOrigin(state: HistoryState): HistoryState {
  return state.itemsOrigin ? { itemsOrigin: state.itemsOrigin } : {};
}
