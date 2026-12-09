import { z } from "zod";
import { fuzzyQueryWords } from "./fuzzy-match.ts";
import { LIMITS } from "./limits.ts";
import { InboxItem } from "./views.ts";

export const ItemSearchQuery = z.object({
  q: z
    .string()
    .trim()
    .min(1)
    .max(LIMITS.doneQueryChars)
    .refine((value) => fuzzyQueryWords(value).length <= LIMITS.doneQueryWords),
});
export type ItemSearchQuery = z.infer<typeof ItemSearchQuery>;

export const ItemSearchResult = z.object({
  items: z.array(InboxItem).max(LIMITS.itemSearchItems),
  total: z.int().nonnegative(),
});
export type ItemSearchResult = z.infer<typeof ItemSearchResult>;
