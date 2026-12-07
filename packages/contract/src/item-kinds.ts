import type { ItemKindInfo, ItemKindKey } from "./items.ts";

export const ITEM_KINDS = [
  {
    key: "review",
    label: "Review",
    pluralLabel: "Reviews",
    icon: "file-diff",
    capabilities: { approve: true, diff: true, send: true },
  },
  {
    key: "publish",
    label: "Pub",
    pluralLabel: "Pubs",
    icon: "file-text",
    capabilities: { approve: true, diff: false, send: true },
  },
] as const satisfies readonly ItemKindInfo[];

export function itemKind(key: ItemKindKey) {
  return key === "review" ? ITEM_KINDS[0] : ITEM_KINDS[1];
}
