import { z } from "zod";
import { fitsItemQueryByteLimit, ItemQueryDefinition } from "./items.ts";
import { LIMITS } from "./limits.ts";

const storedName = z
  .string()
  .min(1, "Enter a view name.")
  .refine((name) => [...name].length <= LIMITS.viewNameChars, `Use at most ${LIMITS.viewNameChars} characters.`);
export const ViewName = z
  .string()
  .refine((name) => !/\p{DI}/u.test(name), "Enter a view name.")
  .transform((name) => name.normalize("NFC").replace(/\s+/gu, " ").trim())
  .pipe(storedName.refine((name) => !/\p{C}/u.test(name), "Enter a view name."));
export type ViewName = z.infer<typeof ViewName>;

export const NewerItemDefinition = z
  .unknown()
  .refine(fitsItemQueryByteLimit)
  .pipe(z.looseObject({ version: z.int().min(2) }));
export type NewerItemDefinition = z.infer<typeof NewerItemDefinition>;
export const ItemViewDefinition = z.union([ItemQueryDefinition, NewerItemDefinition]);
export type ItemViewDefinition = z.infer<typeof ItemViewDefinition>;

export function isRunnableDefinition(definition: ItemViewDefinition): definition is ItemQueryDefinition {
  return definition.version === 1;
}

const revision = z.int().min(1);

export const ItemView = z
  .object({
    key: z.string().min(1).max(64),
    name: storedName,
    builtIn: z.boolean(),
    hidden: z.boolean(),
    revision: revision.nullable(),
    definition: ItemViewDefinition,
  })
  .refine((view) => view.builtIn === (view.revision === null));
export type ItemView = z.infer<typeof ItemView>;

const all = { version: 1, sort: "updated", limit: null } as const;
const builtIn = { builtIn: true, hidden: false, revision: null } as const;
export const BUILT_IN_VIEWS = [
  { key: "all", name: "All", ...builtIn, definition: all },
  {
    key: "reviews",
    name: "Reviews",
    ...builtIn,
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
    ...builtIn,
    definition: { ...all, where: { field: "kind", op: "is", values: ["publish"] } },
  },
] as const satisfies readonly ItemView[];

export function builtInView(key: string) {
  return BUILT_IN_VIEWS.find((view) => view.key === key);
}

const maxViews = BUILT_IN_VIEWS.length + LIMITS.savedViews;
export const ItemViewList = z.object({ views: z.array(ItemView).max(maxViews) });
export type ItemViewList = z.infer<typeof ItemViewList>;

export const CreateItemViewRequest = z.strictObject({ name: ViewName, definition: ItemQueryDefinition });
export type CreateItemViewRequest = z.infer<typeof CreateItemViewRequest>;
export const UpdateItemViewRequest = CreateItemViewRequest.partial()
  .extend({ revision: revision.optional() })
  .refine(({ name, definition }) => name !== undefined || definition !== undefined)
  .refine(({ definition, revision }) => definition === undefined || revision !== undefined);
export type UpdateItemViewRequest = z.infer<typeof UpdateItemViewRequest>;

export const SavedItemViewId = z.uuid().toLowerCase();
const viewKey = z.union([z.enum(BUILT_IN_VIEWS.map(({ key }) => key)), SavedItemViewId]);
const keys = z
  .array(viewKey)
  .max(maxViews)
  .refine((entries) => new Set(entries).size === entries.length);
export const ItemViewPreferences = z.strictObject({ order: keys, hidden: keys });
export type ItemViewPreferences = z.infer<typeof ItemViewPreferences>;
