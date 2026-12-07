import { DoneQuery, ItemQueryDefinition, LIMITS } from "@recense/contract";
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

export function itemsTagUrl(tagId: string) {
  return `/items#${encodeItemFilters({ ...allItems, where: { field: "tag", op: "is", values: [tagId] } })}`;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    itemsOrigin?: string;
  }
}

/** Internal review navigation carries only the return address into the new entry. */
export function keepItemsOrigin(state: HistoryState): HistoryState {
  return state.itemsOrigin ? { itemsOrigin: state.itemsOrigin } : {};
}
