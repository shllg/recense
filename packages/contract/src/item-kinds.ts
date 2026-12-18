import type { ItemKindInfo, ItemKindKey } from "./items.ts";

import { type WriteupInput, writeupIsEmpty } from "./manifest.ts";

export function publishItemKind(input: {
  base?: string | null;
  writeup: WriteupInput;
  files: readonly { role: string }[];
}): ItemKindKey {
  if (input.base || !writeupIsEmpty(input.writeup)) return "review";
  return input.files.some((f) => f.role === "questions") && !input.files.some((f) => f.role === "doc")
    ? "ask"
    : "publish";
}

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
