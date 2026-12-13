import type { ItemQueryDefinition, TagIdentity } from "@recense/contract";
import type { HistoryState } from "@tanstack/react-router";
import { withConditions } from "./item-filters.ts";

export const allItems: ItemQueryDefinition = { version: 1, sort: "updated", limit: null };

export type ItemsSearch = { items?: string; search?: string | null };
export function validateItemsSearch(input: Record<string, unknown>): ItemsSearch {
  const { search } = input;
  return {
    // Preserve the distinction between an absent view and a specified, unknown view.
    items: input.items === undefined || typeof input.items === "string" ? input.items : "unknown",
    search: search === undefined || typeof search === "string" ? search : null,
  };
}

export function encodeItemFilters({ version, where, sort, limit }: ItemQueryDefinition, revision?: number) {
  if (version === 1 && revision === undefined && !where && sort === "updated" && limit === null) return "";
  const bytes = new TextEncoder().encode(JSON.stringify({ version, where, sort, limit }));
  return `filters=${btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")}${revision === undefined ? "" : `&revision=${revision}`}`;
}

function itemsTagDestination(tagId: string) {
  return {
    to: "/items" as const,
    hash: encodeItemFilters(withConditions(allItems, [{ field: "tag", op: "is", values: [tagId] }])),
  };
}

export function itemsTagUrl(tagId: string) {
  const { to, hash } = itemsTagDestination(tagId);
  return `${to}#${hash}`;
}

export function itemsTagLinkProps(tag: TagIdentity) {
  return {
    ...itemsTagDestination(tag.id),
    "aria-label": `Show items tagged ${tag.name}`,
    activeOptions: { includeHash: true, exact: true },
    // A tag on its own filtered list still pushes an entry when the URL is identical.
    state: (previous: HistoryState) => ({ tagVisit: (previous.tagVisit ?? 0) + 1 }),
  };
}

export function editViewLink(key: string) {
  return { to: "/items", search: { items: key }, state: { itemsFocus: "condition" } } as const;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    itemsFocus?: "condition" | "add";
    itemsOrigin?: string;
    itemsOriginKey?: string;
    tagVisit?: number;
  }
}

/** Keep the return address and its history entry across review tabs and deep links. */
export function keepItemsOrigin(state: HistoryState): HistoryState {
  return state.itemsOrigin ? { itemsOrigin: state.itemsOrigin, itemsOriginKey: state.itemsOriginKey } : {};
}
