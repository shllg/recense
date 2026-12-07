import type { ItemQueryDefinition, ItemTag } from "@recense/contract";
import type { HistoryState } from "@tanstack/react-router";

export const allItems: ItemQueryDefinition = { version: 1, sort: "updated", limit: null };

export type ItemsSearch = { items?: string; search?: string | null };
export function validateItemsSearch(input: Record<string, unknown>): ItemsSearch {
  const { search } = input;
  return {
    // Preserve the distinction between an absent view and a specified, unknown view.
    items: input.items === undefined || typeof input.items === "string" ? input.items : "unknown",
    search:
      search === undefined
        ? undefined
        : typeof search === "string" || typeof search === "number" || typeof search === "boolean"
          ? String(search)
          : null,
  };
}

export function encodeItemFilters({ version, where, sort, limit }: ItemQueryDefinition) {
  if (!where && sort === "updated" && limit === null) return "";
  const bytes = new TextEncoder().encode(JSON.stringify({ version, where, sort, limit }));
  return `filters=${btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")}`;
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
