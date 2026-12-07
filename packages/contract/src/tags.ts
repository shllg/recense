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

/** Compare NFC tag names by full Unicode case folding, preserving dotless i. */
export function tagNameKey(name: string): string {
  return name
    .normalize("NFC")
    .split("\u0131")
    .map((part) => part.toLowerCase().toUpperCase().toLowerCase())
    .join("\u0131")
    .normalize("NFC");
}

export const ItemTag = z.object({ id: z.uuid(), name: storedName });
export type ItemTag = z.infer<typeof ItemTag>;
export const TagView = ItemTag.extend({ items: z.int().nonnegative() });
export type TagView = z.infer<typeof TagView>;
export const TagList = z.object({ tags: z.array(TagView).max(LIMITS.tags) });
export type TagList = z.infer<typeof TagList>;
export const TagRequest = z.strictObject({ name: TagName });
export type TagRequest = z.infer<typeof TagRequest>;

export const ItemTagsChange = z
  .strictObject({
    add: z.array(z.uuid()).max(LIMITS.itemTags),
    remove: z.array(z.uuid()).max(LIMITS.tags),
  })
  .refine(({ add, remove }) => {
    const ids = [...add, ...remove];
    return new Set(ids.map((id) => id.toLowerCase())).size === ids.length;
  }, "Each tag id may appear only once.");
export type ItemTagsChange = z.infer<typeof ItemTagsChange>;
