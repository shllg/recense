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
  {
    key: "ask",
    label: "Ask",
    pluralLabel: "Asks",
    icon: "message-circle-question",
    capabilities: { approve: false, diff: false, send: true },
  },
] as const satisfies readonly ItemKindInfo[];

export function itemKind(key: ItemKindKey) {
  const kind = ITEM_KINDS.find((kind) => kind.key === key);
  if (!kind) throw new Error(`Unknown item kind: ${key}`);
  return kind;
}
