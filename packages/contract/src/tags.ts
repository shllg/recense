import { z } from "zod";
import { LIMITS } from "./limits.ts";

const storedName = z
  .string()
  .min(1, "Enter a tag name.")
  .refine((name) => [...name].length <= LIMITS.tagNameChars, `Use at most ${LIMITS.tagNameChars} characters.`);

const characterMessage = "Use letters, numbers, spaces, - _ and .";
export const TagName = z
  .string()
  .refine((name) => !/\p{DI}/u.test(name), characterMessage)
  .transform((name) => name.normalize("NFC").replace(/\s+/gu, " ").trim())
  .pipe(
    storedName.refine(
      (name) => /[\p{L}\p{N}]/u.test(name) && /^(?:[\p{L}\p{N}]\p{M}*|[ ._-])+$/u.test(name),
      characterMessage,
    ),
  );
export type TagName = z.infer<typeof TagName>;

/** Fold case for owner-local name comparisons, including forms such as ß and ss. */
export function tagNameKey(name: string): string {
  return name.normalize("NFC").toUpperCase().toLowerCase().normalize("NFC");
}

export const ItemTag = z.object({ id: z.uuid(), name: storedName });
export type ItemTag = z.infer<typeof ItemTag>;
export const TagView = ItemTag.extend({ items: z.int().nonnegative() });
export type TagView = z.infer<typeof TagView>;
export const TagList = z.object({ tags: z.array(TagView).max(LIMITS.tags) });
export type TagList = z.infer<typeof TagList>;
export const TagRequest = z.strictObject({ name: TagName });
export type TagRequest = z.infer<typeof TagRequest>;
