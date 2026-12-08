import { z } from "zod";
import { ItemQueryDefinition } from "./items.ts";

export const ItemView = z.object({
  key: z.string().min(1).max(64),
  name: z.string(),
  builtIn: z.boolean(),
  definition: ItemQueryDefinition,
});
export type ItemView = z.infer<typeof ItemView>;

export const ItemViewList = z.object({ views: z.array(ItemView) });
export type ItemViewList = z.infer<typeof ItemViewList>;

const all = { version: 1, sort: "updated", limit: null } as const;
export const BUILT_IN_VIEWS = [
  { key: "all", name: "All", builtIn: true, definition: all },
  {
    key: "reviews",
    name: "Reviews",
    builtIn: true,
    definition: {
      ...all,
      where: {
        any: [
          { field: "kind", op: "is", values: ["review"] },
          { field: "waiting", op: "is" },
        ],
      },
    },
  },
  {
    key: "pubs",
    name: "Pubs",
    builtIn: true,
    definition: { ...all, where: { field: "kind", op: "is", values: ["publish"] } },
  },
] as const satisfies readonly ItemView[];

export function builtInView(key: string) {
  return BUILT_IN_VIEWS.find((view) => view.key === key);
}
