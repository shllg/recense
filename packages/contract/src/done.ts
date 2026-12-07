import { z } from "zod";
import { fuzzyQueryWords } from "./fuzzy-match.ts";
import { LIMITS } from "./limits.ts";
import { InboxItem } from "./views.ts";

export const DoneQuery = z
  .object({
    beforeAt: z.iso.datetime().optional(),
    beforeId: z.uuid().optional(),
    q: z
      .string()
      .min(1)
      .max(LIMITS.doneQueryChars)
      .refine((value) => fuzzyQueryWords(value).length <= LIMITS.doneQueryWords)
      .transform((value) => value.trim() || undefined)
      .optional(),
    kind: InboxItem.shape.kind.optional(),
    machine: z.uuid().optional(),
    project: z.string().min(1).max(LIMITS.titleChars).optional(),
  })
  .refine((query) => (query.beforeAt === undefined) === (query.beforeId === undefined));
export type DoneQuery = z.infer<typeof DoneQuery>;

export const DoneItem = InboxItem.pick({
  id: true,
  title: true,
  kind: true,
  origin: true,
  branch: true,
  tags: true,
  updatedAt: true,
  newestRevision: true,
}).extend({
  state: z.enum(["approved", "settled"]),
  project: z.string().nullable(),
});
export type DoneItem = z.infer<typeof DoneItem>;

export const DoneView = z.object({
  items: z.array(DoneItem).max(LIMITS.doneItems),
  total: z.int().nonnegative(),
  more: z.boolean(),
  machines: z.array(InboxItem.shape.origin),
  projects: z.array(z.string()),
});
export type DoneView = z.infer<typeof DoneView>;
